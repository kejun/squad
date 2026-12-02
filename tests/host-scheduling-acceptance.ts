import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { WebService } from '../src/web/service.js';
import { SqliteStore } from '../src/store.js';
import { LocalRuntime } from '../src/local-runtime.js';
import { configuration, Harness, passFixtureCheck } from './helpers.js';
import { LocalFixture } from './local-tools-fixture.js';
import { unverifiedReadLimit } from '../src/task/document-read.js';
import { type Intent } from '../src/types.js';
import type { MeasurementSink } from '../src/measurement.js';
import { WorkRunner, type WorkAdapter } from '../src/runner.js';
import { parseCliAcquisitionReaders } from '../src/acquisition-readers.js';

const goal = { text: '核查资料', constraints: [], criteria: ['资料可用'], requiredArtifacts: 0 };

export class IdleRooms {
  private constructor(readonly root: string, readonly service: WebService, readonly runtime: LocalRuntime,
    readonly history: string, readonly light: string, readonly entries: string[]) {}
  reads = 0;
  static async create() {
    const root = await mkdtemp(join(tmpdir(), 'squad-idle-scheduler-'));
    const runtime = await LocalRuntime.create({ dataRoot: join(root, 'runtime'), skillRoots: [], cliCatalog: [], catalogRefreshIntervalMs: 0,
      acquireServiceLock: false, backend: { available: false, async execute() { assert.fail('不应启动 CLI'); } } });
    mock.timers.enable({ apis: ['setTimeout'] });
    const entries: string[] = [];
    const adapter: WorkAdapter = { async execute(work) { entries.push(work.id); return { type: 'askUser', question: '请确认资料' }; } };
    const svc = new WebService(configuration(), join(root, 'service.sqlite'), adapter, undefined, false, runtime);
    await svc.ready();
    const history = svc.createRoom('历史').id, light = svc.createRoom('新任务').id;
    for (let n = 0; n < 8; n++) {
      const task = svc.engine.submit(history, { id: 'old-' + n, text: goal.text, goal }).taskId!;
      const work = svc.engine.claim(history, task, svc.engine.pending(history, task)[0]!.id)!;
      assert(svc.engine.send(history, task, { type: 'DELIVER', id: 'done-' + n, workId: work.id, fence: work, at: Date.now(), text: '资料已核查', artifactIds: [] }).ok);
      passFixtureCheck(svc.engine, history, task, 'check-' + n, Date.now());
    }
    assert(svc.engine.setRoomArchived(history, 'archive', true).ok);
    return new IdleRooms(root, svc, runtime, history, light, entries);
  }
  async advance() {
    const rooms = [this.light, this.service.createRoom('并发任务二').id, this.service.createRoom('并发任务三').id];
    for (const [i, id] of rooms.entries()) assert(this.service.submit(id, { id: 'light-' + i, text: goal.text, goal }).ok);
    const store = this.service.engine.store, read = store.read.bind(store);
    store.read = id => { if (id === this.history) this.reads++; return read(id); };
    await turn();
    assert.equal(this.entries.length, 1, '在两个房间的任务之间让出事件循环');
    for (let i = 0; i < 8; i++) { mock.timers.tick(1000); await turn(); }
  }
  assertProgress() { assert.equal(new Set(this.entries).size, 3); assert.equal(this.entries.length, 3); assert.equal(this.reads, 0); assert(this.service.health().healthy); }
  async close() { mock.timers.reset(); await this.service.close(); await this.runtime.close(); await rm(this.root, { recursive: true, force: true }); }
}

export class WaitingTask {
  second: Intent | undefined;
  private constructor(readonly root: string, readonly h: Harness, readonly db: DatabaseSync, readonly kind: string) {}
  static async create(kind: string) {
    const root = await mkdtemp(join(tmpdir(), 'squad-wait-scheduler-'));
    const path = join(root, 'state.sqlite'), db = new DatabaseSync(path), h = new Harness(configuration({ workTimeoutMs: 1000 }), new SqliteStore(path), 10000);
    const fixture = new WaitingTask(root, h, db, kind);
    if (kind === '物理命令') {
      const w = h.claim('owner'), op = h.engine.requestLocal(h.room, h.task, w.id, w.attempt, { type: 'runCli', executable: 'cat', args: ['source'] }, [], 'project');
      const claim = h.engine.claimLocal(h.room, h.task, w.id, op.id, w.attempt);
      assert(h.event({ type: 'LOCAL_STARTED', intentId: w.id, operationId: op.id, sessionId: claim.operation!.sessionId! }).ok);
      h.now = w.deadline! + 1;
    } else {
      assert(h.event({ type: 'USER_INPUT', text: '并行核对', reviewTargets: ['B', 'builder-1'], reviewParallel: true }).ok);
      const planner = h.claim('facilitator');
      assert(h.event({ type: 'COORDINATE', workId: planner.id, fence: planner, decision: { action: 'review', question: '核查资料', expected: '依据', reason: '并行' } }).ok);
      const first = h.claim('assistance'); fixture.second = h.claim('assistance'); fixture.record(first);
    }
    db.exec('CREATE TABLE write_probe(n INTEGER); INSERT INTO write_probe VALUES(0); CREATE TRIGGER count_room_writes AFTER UPDATE ON rooms BEGIN UPDATE write_probe SET n=n+1; END;');
    return fixture;
  }
  private record(w: Intent) { assert(this.h.event({ type: 'RECORD_RESULT', workId: w.id, requestId: String(w.payload.requestId),
    resultId: w.id, status: 'success', answer: '资料结果', fence: w }).ok); }
  check() {
    const { h } = this;
    for (let i = 0; i < 3; i++) {
      const wake = h.engine.nextWake(h.room);
      assert(wake === null || wake > h.now); assert.equal(h.engine.flushResults(h.room, h.task), false);
      h.engine.tick(h.room); h.now++;
    }
  }
  settle() {
    assert.equal(this.db.prepare('SELECT n FROM write_probe').get()!.n, 0);
    const { h } = this;
    if (this.second) {
      this.record(this.second); assert(h.engine.flushResults(h.room, h.task)); assert(h.engine.flushResults(h.room, h.task));
      assert.equal(h.engine.flushResults(h.room, h.task), false);
    } else {
      const w = h.context().intents[0]!, op = w.localOperations![0]!;
      assert(h.event({ type: 'LOCAL_RESULT', intentId: w.id, operationId: op.id, sessionId: op.sessionId!,
        result: { ok: true, code: 'succeeded', data: {} }, settled: true, effectsKnown: true }).ok);
      assert(h.engine.nextWake(h.room)! <= h.now); h.engine.tick(h.room);
      assert(!h.context().intents.some(i => i.id === w.id && i.status === 'inflight'));
    }
  }
  async close() { this.db.close(); this.h.store.close(); await rm(this.root, { recursive: true, force: true }); }
}

export class DocumentAttempts {
  private constructor(readonly f: LocalFixture, readonly exact: boolean, readonly name: string, readonly previousPath: string | undefined) {}
  starts = 0; decisions = 0;
  readonly url = 'https://example.org/docs/one';
  static async create(exact: boolean) {
    const name = exact ? 'squad-fixture-document-reader' : 'yuque';
    const readers = exact ? parseCliAcquisitionReaders([{ id: 'document', version: '1', command: name, argsPrefix: ['document'],
      format: 'json-document', resource: { kind: 'document-argument', index: 1, service: 'fixture', namespace: 'docs' } }]) : [];
    const f = await LocalFixture.create('方案师', true, false, { ordinaryLimit: 40, runtimeOptions: { cliCatalog: [], acquisitionReaders: readers } });
    const fixture = new DocumentAttempts(f, exact, name, process.env.PATH);
    await writeFile(join(f.source, 'document.json'), JSON.stringify({ id: 'one', body: 'x'.repeat(5500) }));
    await writeFile(join(f.root, name), exact ? '#!/bin/sh\nexec /bin/cat document.json\n' : '#!/bin/sh\nprintf "window-%s" "$5"\n', { mode: 0o700 });
    process.env.PATH = f.root + ':' + fixture.previousPath;
    f.h.room = 'documents';
    f.h.task = f.h.engine.submit(f.h.room, { id: 'document-task', text: goal.text, goal: { ...goal,
      resourceRequirements: [{ resource: { kind: 'url', url: fixture.url }, freshness: 'current' }] } }).taskId!;
    return fixture;
  }
  async read(mode: 'sequential' | 'concurrent' | 'revoked' = 'sequential') {
    const f = this.f, w = f.h.engine.pending(f.h.room, f.h.task)[0]!;
    let revoked = false;
    f.beforeModelResponse = async (request, n) => {
      assert(n <= 10, '读取必须有界');
      if (mode === 'revoked' && !revoked && this.starts === 1) {
        assert(f.h.engine.revokeHostSession(f.h.room, f.h.task, f.h.context().hostSession!.id, 'revoke-original').ok);
        revoked = true;
      }
      const finish = request.messages.some(m => m.content.includes('"type":"evidence_read_limit"'));
      f.replies.push(finish ? { type: 'answer', text: this.exact ? '已核实固定文档。' : '正文覆盖不足，保留已取得片段。' }
        : { type: 'runCli', executable: this.name, args: this.exact ? ['document', 'one'] : ['show', 'doc', this.url, '--window', String(n * 2500)] });
    };
    const observe: MeasurementSink = (_ctx, event) => {
      if (event.phase === 'local.processStarted') this.starts++;
      if (event.phase !== 'local.approvalRequired' || event.sessionApproved) return;
      this.decisions++;
      const decision = f.h.engine.decideHostApproval(f.h.room, f.h.task, w.id, event.operationId, event.approvalId, 'approveSession', 'fixture-grant-' + this.decisions);
      assert(decision.ok); f.runtime.notifyWorkspace('approval:' + event.operationId);
    };
    const runner = mode === 'concurrent' ? new WorkRunner(f.h.engine, { execute: async (_work, signal, scope) => {
      await Promise.all(Array.from({ length: 6 }, () => scope.localTools!.invoke({ type: 'runCli', executable: this.name, args: ['document', 'one'] }, [], signal)));
      return { type: 'deliver', text: '已核实固定文档。', artifactIds: [] };
    } }, () => f.h.now, globalThis.fetch, undefined, f.runtime, observe) : f.runner(undefined, observe);
    await runner.runOne(f.h.room, f.h.task, w.id);
    if (mode === 'revoked') {
      assert(revoked);
      assert(!f.requests.some(request => request.messages.some(message => message.content.includes('"type":"evidence_read_recovery"'))),
        'The earlier receipt of the same fully read command body cannot provide another source');
    }
  }
  assertResult(expectedStarts = this.exact ? 1 : unverifiedReadLimit) {
    const { f } = this, w = f.h.context().intents[0]!;
    assert.equal(this.decisions, this.exact ? expectedStarts : 1); assert.equal(f.backend.calls.length, 0);
    assert.equal(this.starts, expectedStarts);
    assert.equal(w.localOperations!.filter(op => op.action.type === 'runCli').length, this.starts);
    assert(f.requests.length <= this.starts + 5); assert(f.h.context().candidate?.text.includes(this.exact ? '已核实' : '覆盖不足'));
    if (this.exact) {
      assert.equal(w.hostAcquisitions!.filter(a => a.status === 'acquired').length, expectedStarts);
      const pages = w.localOperations!.filter(op => op.result?.code === 'EVIDENCE_PAGE');
      assert(pages.length >= 2 && pages.at(-1)!.result!.data.nextCursor === null);
      assert.equal(pages.map(p => p.result!.data.text).join(''), w.localOperations![0]!.result!.data.stdout);
      assert(w.localOperations!.some(op => op.action.type === 'readEvidence' && op.result?.code === 'EVIDENCE_PAGE_ALREADY_READ'));
    } else assert(!w.hostAcquisitions?.some(a => a.status === 'acquired'));
  }
  async close() { if (this.previousPath === undefined) delete process.env.PATH; else process.env.PATH = this.previousPath; await this.f.close(); }
}
