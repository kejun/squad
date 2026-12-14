import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { After, Before, Given } from '@cucumber/cucumber';
import type { SpecWorld } from './steps.js';
import { piFixture } from '../pi-fixture.js';
import { piBrowser } from '../pi-reentry-browser-case.mjs';

const browser = new WeakSet<SpecWorld>();
const timeout = { timeout: 45_000 };
Before({ tags: '@BT_D07' }, function (this: SpecWorld) { browser.add(this); });
const identities = new WeakMap<SpecWorld, () => void>();
After({ ...timeout, tags: '@durability' }, async function (this: SpecWorld, { result }) {
  try {
    if (result?.status === 'PASSED') identities.get(this)?.();
  } finally {
    if (browser.has(this)) await piBrowser(this).close();
    else await piFixture(this).dispose();
  }
});

// Reconstruct keys from the independently committed business rows, including attempts
// issued by a process we killed. An empty Pi database or a fresh key on retry must fail.
function verifyIdentities(path: string) {
  const team = new DatabaseSync(path, { readOnly: true });
  const pi = new DatabaseSync(path + '.pi.sqlite', { readOnly: true });
  const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  try {
    const ids = new Map<string, { room: string; keys: Set<string> }>();
    for (const row of team.prepare('SELECT id, data FROM rooms').iterate()) {
      const room = String(row.id);
      const keys = new Set<string>();
      const { tasks } = JSON.parse(String(row.data));
      for (const id of Object.keys(tasks)) {
        for (const work of tasks[id].snapshot.context.intents) keys.add(digest(room, id, work.id));
      }
      ids.set(digest(room), { room, keys });
    }
    const records = pi.prepare("SELECT record FROM tasks WHERE json_extract(record,'$.kind')='squad.dispatch'").all();
    assert(records.length > 0, 'Expected persisted Pi execution or wake');
    for (const row of records) {
      const { input } = JSON.parse(String(row.record));
      const owner = ids.get(input.room);
      assert(owner, 'Pi task must belong to its original room');
      if (input.at !== undefined) assert.equal(input.key, digest(owner.room, String(input.at)));
      else assert(owner.keys.has(input.key), 'Pi key must match a stable Squad work identity');
    }
  } finally { team.close(); pi.close(); }
}

Given('后端使用已锁定版本的 Pi Durable 与持久存储', timeout, async function (this: SpecWorld) {
  const entry = createRequire(import.meta.url).resolve('@earendil-works/pi-durable');
  const info = JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8'));
  assert.equal(info.version, '1.4.0');
  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).dependencies[info.name], info.version);
  if (browser.has(this)) await piBrowser(this).open();
  else await piFixture(this).reopen();
});

Given('所有请求具有稳定身份', function (this: SpecWorld) {
  const host = browser.has(this) ? piBrowser(this).host.service.piDurableHost : piFixture(this).host;
  assert(host?.healthy);
  assert.equal(host.wake().active, false);
  const path = browser.has(this) ? piBrowser(this).host.database : piFixture(this).path;
  identities.set(this, () => verifyIdentities(path));
});

Given('测试可以在命名检查点终止并重新启动同一个后端', function (this: SpecWorld) {
  const path = browser.has(this) ? piBrowser(this).host.database : piFixture(this).path;
  assert(statSync(path).isFile());
  assert(statSync(path + '.pi.sqlite').isFile());
});
