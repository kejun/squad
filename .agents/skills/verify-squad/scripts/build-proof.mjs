import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const proofPath = 'dist/web/build-proof.json';
const inputPaths = [
  'package.json', 'package-lock.json', '.npmrc', 'patches', 'packages',
  'tsconfig.json', 'team.config.ts', 'src', 'examples', 'scripts', 'web',
  '.agents/skills/verify-squad/scripts/build-proof.mjs',
];
const optionalInputs = new Set(['.npmrc']);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const stat = path => lstatSync(path, { throwIfNoEntry: false });

function files(root, path, include = () => true) {
  const info = stat(join(root, path));
  if (info?.isDirectory()) {
    return readdirSync(join(root, path)).sort()
      .map(name => join(path, name)).filter(include)
      .flatMap(child => files(root, child, include));
  }
  assert(info?.isFile(), `Expected a regular file or directory: ${path}`);
  return [path];
}

function describe(root, path, prefix = '.') {
  const bytes = readFileSync(join(root, path));
  return { path: relative(prefix, path).split(sep).join('/'), bytes: bytes.length, sha256: hash(bytes) };
}

// npm installs dependencies inside workspace packages as well as at the root.
// The lockfile describes those dependencies, and each clean build installs them.
const isSourcePath = path => basename(path) !== 'node_modules';

function sourceInputs(root) {
  return inputPaths
    .filter(path => !optionalInputs.has(path) || stat(join(root, path)))
    .flatMap(path => files(root, path, isSourcePath))
    .map(path => describe(root, path));
}

export function copyBuildInputs(root, destination) {
  assert.notEqual(resolve(root), resolve(destination), 'Use an isolated build checkout');
  for (const path of inputPaths) {
    const source = join(root, path);
    const target = join(destination, path);
    rmSync(target, { recursive: true, force: true });
    if (stat(source)) cpSync(source, target, { recursive: true, verbatimSymlinks: true, filter: isSourcePath });
  }
}

function bundles(root) {
  return files(root, 'dist/web')
    .filter(path => path !== join('dist/web', 'build-proof.json'))
    .map(path => describe(root, path, 'dist/web'));
}

function buildVariables(env) {
  return Object.keys(env).filter(key =>
    key.startsWith('VITE_') || ['NODE_ENV', 'SOURCE_DATE_EPOCH'].includes(key)
  ).sort().map(key => [key, env[key]]);
}

// The compilers use absolute Node paths and locked packages. Do not pass
// ambient loaders, executable overrides, or user credentials to the build.
export function buildEnvironment(env = process.env) {
  const paths = ['PATH', 'Path', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP'];
  return Object.fromEntries([
    ...paths.filter(key => env[key] !== undefined).map(key => [key, env[key]]),
    ...buildVariables(env),
    ['TZ', 'UTC'], ['LC_ALL', 'C'],
  ]);
}

function toolchain(root) {
  const installers = process.platform === 'win32'
    ? [process.execPath, [join(process.execPath, '..', 'node_modules/npm/bin/npm-cli.js'), '--version']]
    : ['npm', ['--version']];
  const packages = ['typescript', 'vite', '@vitejs/plugin-react', 'esbuild', 'rollup'];
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    libc: process.report.getReport().header.glibcVersionRuntime ?? null,
    npm: execFileSync(installers[0], installers[1], { cwd: root, encoding: 'utf8' }).trim(),
    packages: packages.map(name => {
      const manifest = readFileSync(join(root, 'node_modules', name, 'package.json'));
      return { name, version: JSON.parse(manifest).version, sha256: hash(manifest) };
    }),
  };
}

export function captureSource(root = process.cwd(), env = process.env) {
  const inputs = sourceInputs(root);
  const tools = toolchain(root);
  const environment = Object.fromEntries(buildVariables(env).map(([key, value]) => [key, hash(value)]));
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  return {
    source,
    sourceInputSha256: hash(JSON.stringify({ inputs, toolchain: tools, environment })),
    inputs, toolchain: tools, environment,
  };
}

export function recordBuild(root, before) {
  const current = captureSource(root);
  assert.deepEqual(current, before, 'Build inputs changed during build; rebuild from stable inputs');
  const proof = { ...current, bundles: bundles(root) };
  assert(proof.bundles.length > 1 && proof.bundles.some(file => file.path === 'index.html'), 'A production web bundle must exist');
  const temporaryProof = join(root, 'dist', `web-build-proof-${process.pid}.tmp`);
  try {
    writeFileSync(temporaryProof, JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporaryProof, join(root, proofPath));
  } finally {
    rmSync(temporaryProof, { force: true });
  }
  return proof;
}

export function verifyBuild(root = process.cwd(), env = process.env) {
  const path = join(root, proofPath);
  assert(stat(path)?.isFile(), 'Production web build proof is missing; run npm run build');
  const { bundles: recordedBundles, ...recordedInputs } = JSON.parse(readFileSync(path, 'utf8'));
  const actualInputs = captureSource(root, env);
  assert.equal(recordedInputs.source, actualInputs.source, 'Build must belong to this source commit; run npm run build');
  assert.deepEqual(recordedInputs, actualInputs, 'Build inputs changed; run npm run build');
  assert.deepEqual(recordedBundles, bundles(root), 'Built assets changed after the recorded build');
  return { ...recordedInputs, bundles: recordedBundles };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const proof = verifyBuild();
  console.log(`Verified ${proof.bundles.length} production web files at ${proof.source}`);
}
