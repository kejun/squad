import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { TeamEngine } from '../../src/engine.js';
import { readSavedEvidence } from '../../src/evidence-reader.js';
import { LocalRuntime } from '../../src/local-runtime.js';
import { OpenAICompatibleAdapter } from '../../src/model-adapter.js';
import { WorkRunner } from '../../src/runner.js';
import { SqliteStore } from '../../src/store.js';
import type { Intent, TaskContext } from '../../src/types.js';
import { Harness, saveEvidence } from '../helpers.js';
import { localConfig } from '../local-tools-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

type Boundary = '收尾领取前重启' | '收尾领取后重启' | '收尾请求在途时停止' | '旧收尾阶段时限已过' | '生成跨过旧收尾阶段时限';
const body = '经过工作授权分配且已保存的原始证据。';
const realAnswer = '已从原始证据核对本次分配范围，未取得其他资料。';
const lateAnswer = '迟到结果不得结算：late-closeout-reply';

function completion<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

class CloseoutRecoveryFixture {
  private readonly database: string;
  private store: SqliteStore;
  readonly h: Harness;
  private runtime?: LocalRuntime;
  private runner?: WorkRunner;
  private running?: Promise<boolean>;
  private readonly requestStarted = completion<void>();
  private readonly providerReply = completion<Response>();
  private sourceId = '';
  private workId = '';
  private pageId = '';
  private modelRequests = 0;
  private authorizedRequests = 0;
  private ordinaryAtBoundary = 0;
  private retriesAtBoundary = 0;
  private reads = 0;

  constructor(readonly root: string, readonly boundary: Boundary) {
    this.database = join(root, 'team.sqlite');
    this.store = new SqliteStore(this.database);
    this.h = new Harness(localConfig(), this.store, 100);
  }

  private work() {
    const work = this.h.context().intents.find(intent => intent.id === this.workId);
    assert(work);
    return work;
  }

  private requestEvent(work: Intent) {
    return { intentId: work.id, attempt: work.attempt, fence: { epoch: work.epoch, goalVersion: work.goalVersion } };
  }

  private pendingFinalization() {
    const finalization = this.work().readProgress?.finalization;
    assert(finalization);
    return finalization;
  }

  private async openRuntime() {
    this.runtime = await LocalRuntime.create({
      dataRoot: join(this.root, 'runtime'), skillRoots: [], cliCatalog: [],
      backend: { available: true, execute: async () => { throw new Error('Closeout must not launch a command'); } },
      clock: () => this.h.now,
    });
  }

  async prepare() {
    const owner = this.h.claim('owner');
    this.sourceId = saveEvidence(this.h, owner, body);
    assert(this.h.event({ type: 'HELP', caller: owner.target, target: 'B', requestId: 'verify-captured-evidence',
      question: '只核对这份已保存的材料', expected: '核对范围和剩余缺口', refs: [this.sourceId], workId: owner.id,
      fence: owner, attempt: owner.attempt }).ok);
    const helper = this.h.engine.pending(this.h.room, this.h.task).find(work => work.kind === 'assistance');
    assert(helper);
    this.workId = helper.id;
    await this.openRuntime();
    if (this.boundary === '收尾请求在途时停止') {
      await this.startHeldRequest();
    } else {
      this.preparePersistedFinalization();
    }
    this.ordinaryAtBoundary = this.h.context().usage.ordinary;
    this.retriesAtBoundary = this.h.context().usage.retries;
  }

  private readAction() { return { type: 'readEvidence', sourceOperationId: this.sourceId, stream: 'stdout' } as const; }

  private preparePersistedFinalization() {
    const { engine, room, task } = this.h;
    const work = this.h.claim('assistance');
    const action = this.readAction();
    const page = engine.requestLocal(room, task, work.id, work.attempt, action, []);
    const claim = engine.claimLocal(room, task, work.id, page.id, work.attempt);
    assert(claim.response.ok && claim.operation?.sessionId);
    const result = readSavedEvidence(this.h.context(), this.work(), action);
    assert.equal(result.code, 'EVIDENCE_PAGE');
    assert.equal(result.data.nextCursor, null);
    assert(this.h.event({ type: 'LOCAL_RESULT', intentId: work.id, operationId: page.id, sessionId: claim.operation.sessionId,
      result, settled: true, effectsKnown: true }).ok);
    this.pageId = page.id;
    const begin = engine.beginReadFinalization(room, task, work);
    assert(begin.ok, begin.code);
    assert.equal(this.pendingFinalization().requestUsed, false);
    if (this.boundary === '旧收尾阶段时限已过') {
      const oldDeadline = this.h.now + 30_000;
      this.store.transact(room, transaction => {
        const stored = transaction.room.tasks[task] as { snapshot: { context: TaskContext } };
        const oldWork = stored.snapshot.context.intents.find(item => item.id === work.id);
        const finalization = oldWork?.readProgress?.finalization;
        assert(finalization);
        Object.assign(finalization, { deadline: oldDeadline });
      });
      this.h.now = oldDeadline + 1;
    }
    if (this.boundary === '收尾领取后重启') {
      const reserve = this.h.event({ type: 'CONSUME', ...this.requestEvent(work), readFinalization: true });
      assert(reserve.ok, reserve.code);
      assert.equal(this.pendingFinalization().requestUsed, true);
    }
  }

  private makeRunner(hold: boolean) {
    const adapter = new OpenAICompatibleAdapter(this.h.config, {
      clock: () => this.h.now,
      transport: async (_url, init) => {
        this.modelRequests++;
        const finalization = this.work().readProgress?.finalization;
        if (!finalization?.requestUsed) {
          assert(hold && ++this.reads <= 2, 'Only permitted finalization may dispatch after recovery');
          return modelResponse(this.readAction());
        }
        this.authorizedRequests++;
        const request = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
        const materials = request.messages.filter(message => message.role === 'user').map(message => JSON.parse(message.content));
        assert(materials.some(value => value.type === 'evidence_read_limit' && value.schema));
        const page = materials.find(value => value.type === 'saved_evidence_page' && value.sourceOperationId === this.sourceId)
          ?? materials.find(value => value.type === 'local_tool_result' && value.code === 'EVIDENCE_PAGE'
            && value.data?.evidence?.sourceOperationId === this.sourceId)?.data;
        assert.partialDeepStrictEqual(page, { text: body, offset: 0, end: Array.from(body).length, nextCursor: null });
        if (!hold) return modelResponse({ type: 'answer', text: realAnswer });
        this.requestStarted.resolve();
        // Deliberately ignore abort like a provider that raced cancellation.
        return this.providerReply.promise;
      },
    });
    return new WorkRunner(this.h.engine, adapter, () => this.h.now, undefined, undefined, this.runtime);
  }

  private async startHeldRequest() {
    this.runner = this.makeRunner(true);
    this.running = this.runner.runOne(this.h.room, this.h.task, this.workId);
    await Promise.race([this.requestStarted.promise, this.running.then(() => {
      assert.fail(`The work ended before starting finalization: ${this.h.context().reason}`);
    })]);
    assert.equal(this.pendingFinalization().requestUsed, true);
    const page = this.work().localOperations?.find(operation => operation.result?.code === 'EVIDENCE_PAGE');
    assert(page);
    this.pageId = page.id;
  }

  private async reopen() {
    await this.runtime?.close();
    this.store.close();
    this.store = new SqliteStore(this.database);
    this.h.engine = new TeamEngine(this.store, this.h.config, () => this.h.now);
    this.h.engine.recover(this.h.room);
    await this.openRuntime();
  }

  async recoverOrStop() {
    if (this.boundary === '收尾请求在途时停止') {
      assert(this.h.event({ type: 'STOP' }).ok);
      assert.equal(this.h.context().stopped, true);
      const cancel = this.h.engine.pending(this.h.room, this.h.task).find(work => work.kind === 'cancel');
      if (cancel) assert(await this.runner!.runOne(this.h.room, this.h.task, cancel.id));
      this.providerReply.resolve(modelResponse({ type: 'answer', text: lateAnswer }));
      await this.running;
      return;
    }
    await this.reopen();
    assert.equal(this.pendingFinalization().requestUsed, this.boundary === '收尾领取后重启');
    if (this.boundary === '生成跨过旧收尾阶段时限') {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      // Advance the work clock while exercising a real, accelerated abort if a stage timer is reintroduced.
      const accelerated = mock.method(AbortSignal, 'timeout', (ms: number) => timeout(ms === 30_000 ? 1 : ms));
      try {
        await this.startHeldRequest();
        this.h.now += 110_000;
        await delay(10);
        this.providerReply.resolve(modelResponse({ type: 'answer', text: realAnswer }));
        await this.running;
      } finally {
        accelerated.mock.restore();
      }
    } else {
      this.runner = this.makeRunner(false);
      await this.runner.runOne(this.h.room, this.h.task, this.workId);
    }
    this.h.engine.flushResults(this.h.room, this.h.task);
    assert.equal(await this.runner!.runOne(this.h.room, this.h.task, this.workId), false);
  }

  assertPreserved() {
    const context = this.h.context();
    const source = context.intents.flatMap(work => work.localOperations ?? []).find(operation => operation.id === this.sourceId);
    const page = this.work().localOperations?.find(operation => operation.id === this.pageId);
    assert.equal(source?.result?.data.stdout, body);
    assert.equal(source?.status, 'succeeded');
    assert.equal(page?.result?.data.text, body);
    assert.equal(page?.result?.data.nextCursor, null);
    assert.equal(this.pendingFinalization().requestUsed, true);
    assert.equal(this.authorizedRequests, this.boundary === '收尾领取后重启' ? 0 : 1);
    assert.equal(this.modelRequests, this.reads + this.authorizedRequests);
    const unusedRecovery = this.boundary !== '收尾领取后重启' && this.boundary !== '收尾请求在途时停止';
    assert.equal(context.usage.ordinary, this.ordinaryAtBoundary + (unusedRecovery ? 1 : 0));
    assert.equal(context.usage.retries, this.retriesAtBoundary);
    const assist = context.assists.find(item => item.id === 'verify-captured-evidence');
    assert(assist);
    assert.deepEqual(context.intents.filter(item => item.kind === 'assistance' && item.payload.requestId === assist.id)
      .map(item => item.id), [this.workId]);
    if (unusedRecovery) {
      assert.equal(assist.status, 'success');
      assert.equal(assist.answer, realAnswer);
    } else if (this.boundary === '收尾领取后重启') {
      assert.equal(assist.status, 'partial');
      assert(assist.answer?.trim());
    } else {
      assert.equal(assist.status, 'cancelled');
    }
    assert(['done', 'cancelled'].includes(this.work().status));
  }

  assertNoLateAdvance() {
    const context = this.h.context();
    assert(!context.messages.some(message => message.text.includes(lateAnswer)));
    assert(!context.assists.some(assist => assist.answer?.includes(lateAnswer)));
    assert(!context.results.some(result => result.answer.includes(lateAnswer)));
    if (this.boundary === '收尾请求在途时停止') {
      assert.equal(context.outcome, 'stopped');
      assert.equal(context.candidate, null);
    }
  }

  async close() {
    this.runner?.detachExecutions();
    this.providerReply.resolve(modelResponse({ type: 'answer', text: lateAnswer }));
    await this.running?.catch(() => {});
    try { await this.runtime?.close(); }
    finally {
      this.store.close();
      await rm(this.root, { recursive: true, force: true });
    }
  }
}

const cases = new WeakMap<SpecWorld, CloseoutRecoveryFixture>();
function fixture(world: SpecWorld) {
  const current = cases.get(world);
  assert(current);
  return current;
}
After(async function (this: SpecWorld) { await cases.get(this)?.close(); });

Given('只读取证进入收尾时遇到「{word}」', async function (this: SpecWorld, boundary: Boundary) {
  const current = new CloseoutRecoveryFixture(await mkdtemp(join(tmpdir(), 'squad-closeout-recovery-')), boundary);
  cases.set(this, current);
  await current.prepare();
});
Given('已保存的证据收尾遇到「{word}」', async function (this: SpecWorld, boundary: Boundary) {
  const current = new CloseoutRecoveryFixture(await mkdtemp(join(tmpdir(), 'squad-closeout-recovery-')), boundary);
  cases.set(this, current);
  await current.prepare();
});
When('系统恢复或结算这次工作', async function (this: SpecWorld) { await fixture(this).recoverOrStop(); });
Then('应保留原证据且每个工作最多获准一次收尾', function (this: SpecWorld) { fixture(this).assertPreserved(); });
Then('停止后的模型回包不得推进结果', function (this: SpecWorld) { fixture(this).assertNoLateAdvance(); });
