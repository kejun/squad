import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildEnvironment, captureSource, copyBuildInputs, verifyBuild } from './build-proof.mjs';

const root = process.cwd();
assert(process.argv.length <= 3, 'Usage: node reproduce-build.mjs [new-evidence-directory]');
const evidence = resolve(process.argv[2] ?? join('test-results/web-build-reproducibility', `${Date.now()}-${process.pid}`));
assert(!existsSync(evidence), 'Use a new build evidence directory');
mkdirSync(evidence, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), 'squad-build-repro-'));
const checkouts = [];
const report = { status: 'running', runs: [], controls: [] };
const proofPath = 'dist/web/build-proof.json';

function writeJson(name, value) {
  writeFileSync(join(evidence, name + '.json'), JSON.stringify(value, null, 2) + '\n');
}

function run(label, command, args, cwd, env = process.env) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 240_000, maxBuffer: 8 * 1024 * 1024 });
  writeFileSync(join(evidence, label + '.log'), (result.stdout ?? '') + (result.stderr ?? '') + (result.error ?? ''));
  assert.ifError(result.error);
  assert.equal(result.signal, null, `${label} was interrupted`);
  assert.equal(result.status, 0, `${label} failed; see ${join(evidence, label + '.log')}`);
}

function newCheckout(path, source) {
  const checkout = join(scratch, path);
  execFileSync('git', ['worktree', 'add', '--detach', checkout, source], { cwd: root, stdio: 'pipe' });
  checkouts.push(checkout);
  assert(!existsSync(join(checkout, 'dist')) && !existsSync(join(checkout, 'node_modules')), 'A clean checkout must have no prior build or installation');
  copyBuildInputs(root, checkout);
  return checkout;
}

function offlineBuild(label, checkout, cache, hostNetwork) {
  const home = join(scratch, label + '-home');
  const tmp = join(scratch, label + '-tmp');
  mkdirSync(home);
  mkdirSync(tmp);
  const env = {
    ...buildEnvironment(), HOME: home, TMPDIR: tmp, XDG_CACHE_HOME: join(home, 'cache'),
    npm_config_cache: cache, npm_config_update_notifier: 'false',
  };
  const startedAt = new Date().toISOString();
  const networkProof = join(evidence, label + '.network');
  const entry = { label, checkout, startedAt, status: 'running' };
  report.runs.push(entry);
  // Both npm lifecycle scripts and the production build run without access
  // to the host network. npm's offline flag also prevents cache misses
  // from triggering retries for network access.
  run(label, 'unshare', ['--user', '--map-root-user', '--net', '--fork', '--kill-child', 'sh', '-ec', `
    actual_network=$(readlink /proc/self/ns/net)
    printf '%s\n' "$actual_network" > "$1"
    test "$actual_network" != "$2"
    test "$(wc -l < /proc/net/route)" -le 1
    npm ci --offline --ignore-scripts=false --include=dev --include=optional --no-audit --no-fund
    "$3" scripts/build.mjs
  `, 'build-repro', networkProof, hostNetwork, process.execPath], checkout, env);
  const proof = verifyBuild(checkout, env);
  entry.networkNamespace = readFileSync(networkProof, 'utf8').trim();
  entry.status = 'verified';
  writeJson(label + '.build-proof', proof);
  return proof;
}

function rejects(checkout, name, expected, check) {
  assert.throws(check, { name: 'AssertionError', message: expected }, name);
  verifyBuild(checkout);
  report.controls.push({ name, detected: true, restored: true });
  appendFileSync(join(evidence, 'controls.log'), name + ': detected and restored\n');
}

function mutateFile(checkout, path, name, expected, update) {
  const full = join(checkout, path);
  const original = readFileSync(full);
  rejects(checkout, name, expected, () => {
    update(full);
    try {
      verifyBuild(checkout);
    } finally {
      writeFileSync(full, original);
    }
  });
}

try {
  assert.equal(process.platform, 'linux', 'Offline reproducibility requires Linux network namespaces');
  const hostNetwork = readlinkSync('/proc/self/ns/net');
  report.hostNetwork = hostNetwork;
  const source = captureSource(root);
  report.source = source.source;
  report.sourceInputSha256 = source.sourceInputSha256;
  const cache = execFileSync('npm', ['config', 'get', 'cache'], { cwd: root, encoding: 'utf8' }).trim();
  assert(cache, 'npm must provide a dependency cache');

  const prefetch = newCheckout('dependency-prefetch', source.source);
  const first = newCheckout('first', source.source);
  const second = newCheckout('different path/second', source.source);
  assert.deepEqual(captureSource(root), source, 'Build inputs changed while staging isolated checkouts');
  // Prefetch locked tarballs before starting either clean installation.
  run('prefetch', 'npm', ['ci', '--ignore-scripts', '--prefer-offline', '--cache', cache,
    '--include=dev', '--include=optional', '--no-audit', '--no-fund'], prefetch);
  const firstProof = offlineBuild('first', first, cache, hostNetwork);
  const secondProof = offlineBuild('second', second, cache, hostNetwork);
  assert.notEqual(report.runs[0].checkout, report.runs[1].checkout);
  assert.notEqual(report.runs[0].startedAt, report.runs[1].startedAt);
  assert.equal(firstProof.sourceInputSha256, source.sourceInputSha256, 'Fresh installation must match declared inputs and tooling');
  assert.deepEqual(firstProof, secondProof, 'Offline manifests must match');
  const bundlePaths = firstProof.bundles.map(file => join('dist/web', file.path));
  for (const path of [...bundlePaths, proofPath]) {
    assert(readFileSync(join(first, path)).equals(readFileSync(join(second, path))), `Offline output bytes differ: ${path}`);
  }
  report.byteIdenticalFiles = bundlePaths.length + 1;

  const inputChanged = /Build inputs changed/;
  const assetsChanged = /Built assets changed/;
  mutateFile(first, 'scripts/check-runner.mjs', 'changed build runner', inputChanged,
    path => appendFileSync(path, '\n// Build proof control\n'));
  mutateFile(first, 'patches/sandbox-runtime-0.0.81.json', 'changed dependency patch', inputChanged,
    path => appendFileSync(path, '\n'));
  rejects(first, 'changed Vite environment', inputChanged, () =>
    verifyBuild(first, { ...process.env, VITE_SQUAD_BUILD_PROOF_CONTROL: 'changed after build' }));
  mutateFile(first, 'dist/web/index.html', 'tampered output', assetsChanged,
    path => appendFileSync(path, '<!-- Build proof control -->'));
  mutateFile(first, 'dist/web/index.html', 'missing output', assetsChanged, path => rmSync(path));
  const extraFile = join(first, 'dist/web/unrecorded.js');
  rejects(first, 'unexpected output', assetsChanged, () => {
    writeFileSync(extraFile, '// Unrecorded output', { flag: 'wx' });
    try {
      verifyBuild(first);
    } finally {
      rmSync(extraFile);
    }
  });
  report.status = 'verified';
} catch (error) {
  report.status = 'failed';
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  const cleanupErrors = [];
  for (const checkout of checkouts) {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', checkout], { cwd: root, stdio: 'pipe' });
    } catch (error) {
      cleanupErrors.push(error.message);
    }
  }
  rmSync(scratch, { recursive: true, force: true });
  report.cleanup = { scratchRemoved: !existsSync(scratch), errors: cleanupErrors };
  if (cleanupErrors.length) {
    report.status = 'failed';
    process.exitCode = 1;
  }
  writeJson('run', report);
  console.log(`Web build reproducibility: ${report.status} (${evidence})`);
  if (report.error) console.error(report.error);
}
