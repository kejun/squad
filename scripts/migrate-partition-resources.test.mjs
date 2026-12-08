import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./migrate-partition-resources.mjs', import.meta.url));
const base = "'../src/task/map-scheduling.js'";
const destination = "'../src/task/partition-resources.js'";

function fixture(t, change = {}) {
  const root = mkdtempSync(join(tmpdir(), 'squad-partition-codemod-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = spawnSync('git', ['init', '--quiet'], { cwd: root, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const sources = {
    'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@map': ['./src/task/map-scheduling.ts'] } }, include: ['src', 'examples', 'web'] }),
    'src/task/map-scheduling.ts': "export { partitionResources } from './partition-resources.js';\nexport const stay = 'stay';\n",
    'src/task/partition-resources.ts': "export function partitionResources() { return []; }\n",
    'examples/check.ts': `// example for the original public alias
import { partitionResources as pick, stay } from ${base};
export const result = [pick(), stay];
type Moved = typeof import(${base}).partitionResources;
`,
    'examples/check.mjs': `import { partitionResources as load } from ${base};\nconsole.log(load());\n`,
    'web/component.tsx': "export { partitionResources as resources, stay } from '@map';\n",
    'web/consumer.tsx': "import { resources } from './component.js';\nexport const result = resources();\n",
    'web/type.ts': `import type { partitionResources } from ${base};\nexport type Moved = typeof partitionResources;\n`,
    'web/legacy.ts': "import * as scheduling from '@map';\nexport const legacy = scheduling.partitionResources;\n",
    ...change,
  };
  for (const [name, contents] of Object.entries(sources)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  return {
    read: name => readFileSync(join(root, name), 'utf8'),
    run: (mode, expected = 0) => {
      const result = spawnSync(process.execPath, [script, mode], { cwd: root, encoding: 'utf8' });
      assert.equal(result.status, expected, result.stderr || result.stdout);
      return JSON.parse(result.stdout);
    },
    sources,
  };
}

test('migrates bindings and type queries, preserves aliases and exports, and is idempotent', t => {
  const { read, run, sources } = fixture(t);
  const suggested = run('--dry-run');
  assert.deepEqual(suggested.files, ['examples/check.mjs', 'examples/check.ts', 'web/component.tsx', 'web/type.ts']);
  assert.deepEqual(suggested.compatibility.map(item => item.file), ['web/legacy.ts']);
  assert.equal(read('examples/check.ts'), sources['examples/check.ts']);

  assert.deepEqual(run('--apply').changes, suggested.changes);
  assert.equal(read('examples/check.ts'), `// example for the original public alias
import { stay } from ${base};
import { partitionResources as pick } from ${destination};
export const result = [pick(), stay];
type Moved = typeof import(${destination}).partitionResources;
`);
  assert.equal(read('examples/check.mjs'), `import { partitionResources as load } from ${destination};\nconsole.log(load());\n`);
  assert.equal(read('web/component.tsx'), `export { stay } from '@map';\nexport { partitionResources as resources } from ${destination};\n`);
  assert.equal(read('web/consumer.tsx'), sources['web/consumer.tsx']);
  assert.equal(read('web/type.ts'), `import type { partitionResources } from ${destination};\nexport type Moved = typeof partitionResources;\n`);
  assert.deepEqual(run('--apply').files, []);
  assert.equal(read('web/legacy.ts'), sources['web/legacy.ts']);
});

test('reports unresolved modules and conflicting declarations before writing', t => {
  const { read, run, sources } = fixture(t, {
    'src/task/map-scheduling.ts': "export function partitionResources() { return ['different']; }\nexport const stay = 'stay';\n",
    'web/unresolved.ts': "import { partitionResources } from '@absent';\nexport const result = partitionResources();\n",
  });

  const report = run('--apply', 1);
  assert(report.conflicts.some(item => item.file === 'src/task/map-scheduling.ts'));
  assert(report.unresolved.some(item => item.file === 'web/unresolved.ts'));
  assert.equal(read('examples/check.ts'), sources['examples/check.ts']);
});
