import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [root, output, selectedBackend] = process.argv.slice(2);
const { TeamEngine, MemoryStore, SqliteStore } = await import(pathToFileURL(join(resolve(root), 'src/index.ts')));
const { localModelInput } = await import(pathToFileURL(join(resolve(root), 'tests/local-model-fixture.ts')));
const config = localModelInput().config;
const room = 'authority';
const task = 'task:host-receipt';
const workspace = 'project';
const stamps = {
  readPrerequisite: { key: `cli:${'a'.repeat(64)}`, kind: 'ready' },
  cliExecutionScope: { environment: 'b'.repeat(64), backend: 'c'.repeat(64) },
};

function check(backend, type, stamp) {
  const directory = mkdtempSync(join(tmpdir(), 'squad-authority-stamped-'));
  const database = join(directory, 'state.sqlite');
  let store = backend === 'sqlite' ? new SqliteStore(database) : new MemoryStore();
  let engine = new TeamEngine(store, config, () => 1);
  const view = () => engine.view(room, task).context;
  try {
    assert(engine.submit(room, { id: 'host-receipt', text: '核对资料' }).ok);
    const work = engine.claim(room, task, engine.pending(room, task)[0].id);
    assert(work && engine.beginExecution(room, task, work));
    const requested = engine.requestLocal(room, task, work.id, work.attempt, { type: 'runCli',
      executable: 'yuque', args: ['show', 'doc', 'team/book/page'], execution: 'sandbox' }, [], workspace);
    const claim = engine.claimLocal(room, task, work.id, requested.id, work.attempt);
    assert(claim.response.ok && claim.operation?.sessionId);
    const ids = { intentId: work.id, operationId: requested.id, sessionId: claim.operation.sessionId };
    assert(engine.send(room, task, { id: 'local-start', at: 1, type: 'LOCAL_STARTED', ...ids }).ok);
    const operation = () => view().intents.find(item => item.id === work.id).localOperations[0];
    if (type === 'LOCAL_RECONCILE') {
      if (backend === 'sqlite') {
        store.close();
        store = new SqliteStore(database);
      }
      engine = new TeamEngine(store, config, () => 2);
      engine.recover(room);
    }
    const original = structuredClone(view());
    const before = type === 'LOCAL_RECONCILE' ? 'uncertain' : 'running';
    assert.equal(operation().status, before);
    const probeLease = () => store.transact('competitor', tx => tx.acquireWorkspace(workspace, 'competitor'));
    assert.equal(probeLease(), false, 'The started or unreconciled operation retains its workspace lease');

    const result = { ok: true, code: 'succeeded', data: { [stamp]: stamps[stamp], stdout: 'saved text' } };
    const event = { id: 'same-result-id', at: 2, type, ...ids, result,
      ...(type === 'LOCAL_RESULT' ? { settled: true, effectsKnown: true } : { resolution: 'receipt', detail: 'trusted journal receipt' }) };
    const response = engine.send(room, task, event);
    assert.equal(response.code, 'HOST_ONLY_EVENT', `Authority:stamped-result:${backend}:${type}:${stamp}:public event must fail`);
    assert.deepEqual(view(), original, 'A rejected stamped result must leave the operation and prior debit unchanged');
    assert.equal(probeLease(), false, 'A rejected stamped result must not release the existing workspace lease');
    const saved = engine.recordLocalReadResult(room, task, event);
    assert(saved.ok && !saved.duplicate, 'The trusted host can still submit the same event ID after the public refusal');
    assert.equal(operation().status, 'succeeded');
    assert.deepEqual(operation().result, result);
    assert.deepEqual(view().usage, original.usage);
    assert.equal(probeLease(), true, 'A trusted known receipt releases the lease after settlement');
    return { backend, type, stamp, before, publicCode: response.code, trustedReceiptSaved: true,
      debitUnchanged: true, leaseReleasedByTrustedReceipt: true };
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

const records = (selectedBackend ? [selectedBackend] : ['memory', 'sqlite']).flatMap(backend =>
  ['LOCAL_RESULT', 'LOCAL_RECONCILE'].flatMap(type => Object.keys(stamps).map(stamp => check(backend, type, stamp))));
writeFileSync(output, JSON.stringify({ status: 'verified', records }, null, 2));
console.log(JSON.stringify({ status: 'verified', cases: records.length, models: 0, spawned: 0 }));
