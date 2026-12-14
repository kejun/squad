import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PiDurableHost } from '../../src/pi-durable.ts';
import { reconcileUncertainTools } from '../../src/pi-reconciliation.ts';
import { TeamEngine, MemoryStore, SqliteStore, WorkRunner, WorkFailure } from '../../src/index.ts';
import { Harness, configuration } from '../../tests/helpers.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = name => readFileSync(join(root, name), 'utf8');

function verifyGraph(directory) {
  assert(process.env.TLA2TOOLS_JAR, 'Set TLA2TOOLS_JAR to TLA+ Tools v1.7.4');
  const jar = resolve(process.env.TLA2TOOLS_JAR);
  assert.equal(createHash('sha256').update(readFileSync(jar)).digest('hex'),
    '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88');
  const config = source('specs/tla/PiDurable.cfg');
  writeFileSync(join(directory, 'PiDurable.tla'), source('specs/tla/PiDurable.tla'));
  for (const [mutation, property] of Object.entries({
    none: null, forgetKey: 'UniqueTicket', trustOrphan: 'PermitRequired', replayWrite: 'NoBlindReplay',
    trustForeign: 'ReceiptBound', wakeStarts: 'PermitRequired', loseWake: 'Progress',
  })) {
    writeFileSync(join(directory, 'test.cfg'), config.replace('"none"', JSON.stringify(mutation)));
    const { status, stdout, stderr, error } = spawnSync('java', [
      '-XX:+UseParallelGC', '-cp', jar, 'tlc2.TLC', '-workers', '1', '-coverage', '1', '-config', 'test.cfg', 'PiDurable.tla',
    ], { cwd: directory, encoding: 'utf8', timeout: 60_000 });
    if (error) throw error;
    if (property) {
      const temporal = property === 'Progress';
      const failure = temporal ? 'Temporal properties were violated.' : 'Invariant ' + property + ' is violated.';
      assert(status === (temporal ? 13 : 12) && stdout.includes(failure), stdout + stderr);
      console.log(mutation, property, [...stdout.matchAll(/^State \d+: <(\w+) line/gm)].map(m => m[1]).join(' → '));
      continue;
    }
    assert.equal(status, 0, stdout + stderr);
    assert.match(stdout, /Finished checking temporal properties/);
    assert.match(stdout, /Model checking completed. No error has been found/);
    const stats = stdout.match(/^\d+ states generated, (\d+) distinct states found, 0 states left on queue\./m);
    assert.equal(Number(stats?.[1]), 456, 'Review graph bounds and reachability');
    console.log(stats[0]);
    for (const action of ['Admit', 'Duplicate', 'Bind', 'Retire', 'Claim', 'Start', 'Fail', 'Timeout', 'Unknown',
      'Cancelled', 'Retry', 'Offline', 'Reopen', 'NoReceipt', 'Lookup', 'Wake', 'OK']) {
      const line = stdout.split('\n').find(row => row.startsWith('<' + action + ' line'));
      assert.match(line, /: \d+:[1-9]\d*$/);
      console.log(line);
    }
  }
}

// Replay representative schedules on the actual Pi scheduler and two Squad
// stores. Waiting for completion uses a bounded observation, never a fake wake.
async function replay(directory, sqlite, scenario, Host = PiDurableHost, reconcile = reconcileUncertainTools) {
  const path = join(mkdtempSync(join(directory, 'replay-')), 'team.sqlite');
  const write = scenario === 'write';
  let store = sqlite ? new SqliteStore(path) : new MemoryStore();
  const h = new Harness(configuration({ retries: 1 }), store);
  const calls = [], wakes = [];
  const open = async () => {
    const runner = new WorkRunner(h.engine, { execute: async work => {
      calls.push(work.attempt);
      if (write) throw new WorkFailure('lost receipt', true, true);
      return { type: 'settled' };
    } }, () => 0);
    return Host.open(path + '.pi', h.engine, () => runner, { now: () => 0, onWake: room => wakes.push(room) });
  };
  let host;
  try {
    assert(h.event({ type: 'TOOL', tool: write ? 'writeArtifact' : 'read', replay: write ? 'unsafe' : 'safe', payload: {} }).ok);
    const work = h.engine.pending(h.room, h.task).find(w => w.kind === 'tool');
    assert(work);
    const key = [h.room, h.task, work.id];
    const status = () => h.context().intents.find(w => w.id === work.id).status;
    host = await open();
    const [first, duplicate] = await Promise.all([host.admit(...key), host.admit(...key)]);
    assert.equal(duplicate, first, 'UniqueTicket');
    if (scenario === 'stop') assert(h.event({ type: 'STOP' }).ok);
    if (scenario === 'read') {
      const claimed = h.claim('tool');
      assert(h.engine.beginExecution(h.room, h.task, claimed));
    }
    await host.close();
    if (sqlite) { store.close(); store = new SqliteStore(path); }
    h.engine = new TeamEngine(store, h.config, () => 0);
    h.engine.recover(h.room);
    if (scenario === 'parked') {
      // Reproduce the persisted state after Pi's one-shot restart-limit report.
      const db = new DatabaseSync(path + '.pi');
      try {
        assert.equal(db.prepare("UPDATE tasks SET record=json_set(record,'$.restarts',5) WHERE id=? AND status='pending'").run(first).changes, 1);
      } finally { db.close(); }
      await assert.rejects(open, /PI_DURABLE_BLOCKED: task \d+ \(restart_limit\)/);
      assert.deepEqual(calls, []);
      assert.equal(status(), 'pending');
      return;
    }
    host = await open();
    assert.equal(await host.activeTaskId(...key), first);
    if (scenario === 'stop' || scenario === 'unbound') {
      // Even a freshly submitted ticket cannot revive stopped work. In the
      // unbound case a wake restores only the room mapping.
      if (scenario === 'stop') assert.equal(await host.admit(...key), first);
      await host.schedule(h.room, 0);
      const deadline = Date.now() + 5000;
      while (!wakes.length || await host.activeTaskId(...key) !== undefined) {
        assert(Date.now() < deadline, 'Progress');
        await delay(10);
      }
      assert.deepEqual(wakes, [h.room]);
      assert.deepEqual(calls, [], 'PermitRequired');
      if (scenario === 'stop') assert.equal(h.context().outcome, 'stopped');
      else assert.equal(status(), 'pending');
      return;
    }
    host.bindRoom(h.room);
    assert.equal(await host.admit(...key), first);
    assert(await host.runOne(...key));
    assert.equal(await host.activeTaskId(...key), undefined);
    assert.deepEqual(calls, [write ? 1 : 2]);
    assert.equal(status(), write ? 'uncertain' : 'done');
    if (!write) return;
    const lookup = delta => reconcile(h.engine, h.room, async k => ({
      ...k, attempt: k.attempt + delta, source: 'lookup', status: 'succeeded', resultId: 'R1',
    }), () => 0);
    await lookup(1);
    assert.equal(status(), 'uncertain', 'ReceiptBound');
    assert.equal(await host.runOne(...key), false);
    await lookup(0);
    assert.equal(status(), 'done');
    assert.deepEqual(calls, [1], 'NoBlindReplay');
  } finally {
    try { await host?.close(); } finally { store.close(); }
  }
}

// Mutate isolated copies. A loader failure or a different assertion cannot
// satisfy a control. Neither production file is ever edited.
async function verifyImplementation(directory) {
  symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'), 'junction');
  async function mutate(file, before, after) {
    const original = source('src/' + file + '.ts');
    assert.equal(original.split(before).length, 2, 'Guard moved in ' + file);
    const path = join(directory, file + '.mts');
    writeFileSync(path, original.replace(before, after));
    return import(pathToFileURL(path).href);
  }
  const { PiDurableHost: withoutDedup } = await mutate('pi-durable', 'if (prior !== undefined)', 'if (false)');
  const { reconcileUncertainTools: withoutAttempt } = await mutate('pi-reconciliation', 'receipt.attempt !== key.attempt', 'false');
  for (const sqlite of [false, true]) {
    for (const scenario of ['read', 'write', 'stop', 'unbound', 'parked']) await replay(directory, sqlite, scenario);
    await assert.rejects(replay(directory, sqlite, 'read', withoutDedup), { code: 'ERR_ASSERTION', message: /^UniqueTicket\b/ });
    await assert.rejects(replay(directory, sqlite, 'write', PiDurableHost, withoutAttempt),
      { code: 'ERR_ASSERTION', message: /^ReceiptBound\b/, actual: 'done', expected: 'uncertain' });
    await replay(directory, sqlite, 'read');
    await replay(directory, sqlite, 'write');
    console.log(sqlite ? 'SQLite' : 'MemoryStore', 'Pi replay, live-key and receipt controls, original replay passed');
  }
}

const directory = mkdtempSync(join(tmpdir(), 'squad-pi-tlc-'));
const started = performance.now();
try {
  verifyGraph(directory);
  await verifyImplementation(directory);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log('Pi durable checks completed in', Math.round(performance.now() - started), 'ms');
