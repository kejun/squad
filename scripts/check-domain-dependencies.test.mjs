import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-domain-dependencies.mjs', import.meta.url));
const prerequisite = 'src/task/read-prerequisite.ts';
const scheduling = 'src/task/map-scheduling.ts';

function runChecker(t, sources, overrides = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'squad-domain-dependencies-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const files = {
    'package.json': JSON.stringify({ type: 'module' }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', paths: { '@bridge': ['./src/task/bridge.tsx'] }, ...overrides },
      include: ['src'],
    }),
    [prerequisite]: 'export const ready = true;',
    [scheduling]: 'export const queue = [];',
    ...sources,
  };
  for (const [path, content] of Object.entries(files)) {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
}

test('pure runtime dependencies and type-only imports and re-exports pass', t => {
  const result = runChecker(t, {
    [prerequisite]: `
      import type { DatabaseSync } from 'node:sqlite';
      import { type Queue, type Marker } from './map-scheduling.js';
      export { type DatabaseSync } from 'node:sqlite';
      export type * from 'node:sqlite';
      export type Indirect = import('node:sqlite').DatabaseSync;
      interface View extends Marker<DatabaseSync> {}
      class Base<T> {}
      export class ReadyView extends Base<import('node:sqlite').DatabaseSync> implements View {}
      export function ready(queue: Queue, store: DatabaseSync) { return !!queue && !!store; }
    `,
    [scheduling]: `import { ready } from './read-prerequisite.js';
export type Queue = number[]; export interface Marker<T> { marker?: T } export const rule = ready;`,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /read-prerequisite\.ts: 1 local runtime module/);
  assert.match(result.stdout, /map-scheduling\.ts: 2 local runtime module/);
});

test('direct SQLite imports with any value binding block the domain', t => {
  const result = runChecker(t, {
    [prerequisite]: "import { type StatementSync, DatabaseSync } from 'node:sqlite'; export const db = DatabaseSync;",
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /read-prerequisite\.ts:1 import "node:sqlite": Node built-in/);
});

test('a TSX alias and re-export cannot hide a transitive I/O dependency', t => {
  const result = runChecker(t, {
    [scheduling]: "export { read } from '@bridge';",
    'src/task/bridge.tsx': "export { readFileSync as read } from 'fs';",
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /map-scheduling\.ts:1 export "@bridge" -> src\/task\/bridge\.tsx:1 export "fs": Node built-in/);
});

test('a literal dynamic import follows local dependencies to the I/O module', t => {
  const result = runChecker(t, {
    [scheduling]: "export const load = () => import('./bridge.cjs');",
    'src/task/bridge.cts': "import fs = require('node:fs'); export = fs;",
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /map-scheduling\.ts:1 import\(\) "\.\/bridge\.cjs" -> src\/task\/bridge\.cts:1 import = require "node:fs": Node built-in/);
});

test('class heritage evaluates the base expression in declarations and expressions', t => {
  const result = runChecker(t, {
    [prerequisite]: `export class FromSqlite extends (process.getBuiltinModule('node:sqlite').DatabaseSync) {}
export const FromStream = class extends (await import('node:stream')).Readable {};`,
  });

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /read-prerequisite\.ts:1 process\.getBuiltinModule\(\) "node:sqlite": Node built-in/);
  assert.match(result.stderr, /read-prerequisite\.ts:2 import\(\) "node:stream": Node built-in/);
});

test('destructuring built-in loaders is reported as an indirect dependency', t => {
  const result = runChecker(t, {
    [scheduling]: "export const load = () => import('./bridge.cjs');",
    'src/task/bridge.cts': `const { getBuiltinModule: load } = process;
const { require: fromModule } = module;
let fromGlobal;
({ ['require']: fromGlobal } = globalThis);`,
  });

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /bridge\.cts:1 indirect process\.getBuiltinModule\(\): Runtime module specifier must be a literal/);
  assert.match(result.stderr, /bridge\.cts:2 indirect require\(\): Runtime module specifier must be a literal/);
  assert.match(result.stderr, /bridge\.cts:4 indirect require\(\): Runtime module specifier must be a literal/);
});

test('opaque, aliased and unresolved runtime module loads are all reported', t => {
  const result = runChecker(t, {
    [prerequisite]: `export const load = (name: string) => import(name);
const loadRequire = require;
export { loadRequire };
import './missing.js';`,
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /read-prerequisite\.ts:1 import\(\): Runtime module specifier must be a literal/);
  assert.match(result.stderr, /read-prerequisite\.ts:2 indirect require\(\): Runtime module specifier must be a literal/);
  assert.match(result.stderr, /read-prerequisite\.ts:4 import "\.\/missing\.js": Cannot resolve runtime dependency/);
});

test('only allowlisted external packages can enter the domain graph', t => {
  const result = runChecker(t, {
    [prerequisite]: "import 'zod'; import 'fixture-io';",
    'node_modules/zod/package.json': JSON.stringify({ name: 'zod', version: '1.0.0', main: 'index.js' }),
    'node_modules/zod/index.js': 'module.exports = {};',
    'node_modules/fixture-io/package.json': JSON.stringify({ name: 'fixture-io', version: '1.0.0', main: 'index.js' }),
    'node_modules/fixture-io/index.js': 'module.exports = {};',
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /import "fixture-io": External dependency is outside the task domain allowlist/);
  assert.doesNotMatch(result.stderr, /import "zod"/);
});

test('a transitive runtime edge from prerequisite state back to scheduling is blocked', t => {
  const result = runChecker(t, {
    [prerequisite]: "export { queue } from '@bridge';",
    'src/task/bridge.tsx': "export { queue } from './map-scheduling.js';",
    [scheduling]: "import './read-prerequisite.js'; export const queue = [];",
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /read-prerequisite\.ts:1 export "@bridge" -> src\/task\/bridge\.tsx:1 export "\.\/map-scheduling\.js": Read prerequisite decisions cannot depend on partition scheduling/);
});

test('verbatim module syntax preserves runtime loading for inline type-only bindings', t => {
  const result = runChecker(t, {
    [scheduling]: "import { type DatabaseSync } from 'node:sqlite'; export type Store = DatabaseSync;",
  }, { verbatimModuleSyntax: true });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /map-scheduling\.ts:1 import "node:sqlite": Node built-in/);
});
