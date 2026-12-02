import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { CloudflareWebTools, WorkRunner, type Intent, type TaskContext } from '../src/index.js';
import { processingWindow, taskHumanGate } from '../src/task/resilience.js';
import { hostAction, approvalModel } from './host-approval-model-fixture.js';
import { hostUntil } from './host-approval-fixture.js';
import { MapReduceFixture, mapIntent } from './map-reduce-fixture.js';
import { modelResponse } from './model-regeneration-fixture.js';

const savedUrl = 'https://docs.fixture.example/saved.md';
const deferredUrl = 'https://docs.fixture.example/deferred.md';

export class DeferredToolAdmissionFixture extends MapReduceFixture {
  private readonly fetched: string[] = [];
  private readonly admissions: { workId: string; attempt: number; callId: string; code: string; ok: boolean }[] = [];
  private readonly runner: WorkRunner;
  private readonly toolRequest = new AbortController();
  private releaseDeferredReply: (() => Promise<void>) | undefined;
  private betaRequests = 0;
  private betaSettled = false;
  private runs: Promise<boolean>[] = [];
  private readonly approvalWorkers = new Set<string>();
  private needsSecondApproval = false;
  private betaId = '';
  private deferredIdentity?: { workId: string; attempt: number; callId: string };
  private readonly approvals: { workId: string; operationId: string; id: string }[] = [];
  private savedReceipts: NonNullable<Intent['hostAcquisitions']> = [];
  private before!: { usage: TaskContext['usage']; requestCount: number; window: ReturnType<typeof processingWindow> };

  constructor() {
    super(undefined, true);
    const reply = this.response!;
    this.response = request => {
      if (request.kind === 'interpretation' && this.needsSecondApproval) {
        const spec = mapIntent();
        spec.decomposition!.partitions.push({ id: 'gamma', objective: '研究第三个独立来源', expectedOutput: '第三份证据与出处' });
        return modelResponse({ type: 'interpretation', spec });
      }
      if (request.kind !== 'assistance' || (request.context.partition as { id?: string })?.id !== 'beta') return reply(request);
      this.betaRequests++;
      if (this.betaRequests === 1) return modelResponse({ type: 'web_fetch', url: savedUrl });
      if (this.betaRequests === 3) return modelResponse({ type: 'answer', text: '已核对两份资料并保留来源', status: 'success' });
      assert.equal(this.betaRequests, 2);
      return new Response(new ReadableStream<Uint8Array>({
        start: controller => {
          this.releaseDeferredReply = async () => {
            const bytes = await modelResponse({ type: 'web_fetch', url: deferredUrl }).arrayBuffer();
            controller.enqueue(new Uint8Array(bytes));
            controller.close();
          };
        },
        cancel: () => { this.releaseDeferredReply = undefined; },
      }));
    };
    const sourceTools = new CloudflareWebTools({ env: {}, transport: async url => {
      const address = String(url);
      assert([savedUrl, deferredUrl].includes(address));
      this.fetched.push(address);
      return new Response(`# 核查资料\n\n保留事实和出处 ${address}。`, { headers: { 'content-type': 'text/markdown' } });
    } });
    const admit = this.engine.admitToolCall.bind(this.engine);
    this.engine.admitToolCall = (room, task, work, callId, call) => {
      const receipt = admit(room, task, work, callId, call);
      this.admissions.push({ workId: work.id, attempt: work.attempt, callId, code: receipt.code, ok: receipt.ok && !receipt.duplicate });
      return receipt;
    };
    this.runner = new WorkRunner(this.engine, {
      supportsReadFinalization: true,
      execute: (work, signal, scope) => {
        if (this.approvalWorkers.has(work.id)) return this.awaitSyntheticHostApproval(work, signal);
        return this.adapter.execute(work, signal, { ...scope,
          webFetch: (input, requestSignal) => scope.webFetch(input, input.url === deferredUrl
            ? AbortSignal.any([requestSignal, this.toolRequest.signal]) : requestSignal),
        });
      },
    }, () => this.now, undefined, sourceTools);
  }

  private async awaitSyntheticHostApproval(work: Intent, signal: AbortSignal): Promise<never> {
    signal.throwIfAborted();
    const operation = this.engine.requestLocal(this.room, this.task, work.id, work.attempt, hostAction, [], `synthetic-approval-workspace:${work.id}`);
    const claim = this.engine.claimLocal(this.room, this.task, work.id, operation.id, work.attempt);
    assert(claim.response.ok && claim.operation?.sessionId, claim.response.code);
    const approval = { ...approvalModel().op!.approval!, id: `concurrent-approval:${work.id}`, expiresAt: this.now + 600_000 };
    const reply = this.event({ type: 'LOCAL_APPROVAL_REQUIRED', intentId: work.id, operationId: operation.id,
      sessionId: claim.operation.sessionId, approval, fence: work });
    assert(reply.ok, reply.code);
    this.approvals.push({ workId: work.id, operationId: operation.id, id: approval.id });
    // The synthetic host process never starts. Only the other partition uses a real tool adapter.
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }

  private beta() {
    const work = this.context().intents.find(item => item.id === this.betaId);
    assert(work, 'Original source partition is still available');
    return work;
  }

  async startParallel(needsSecondApproval = false) {
    this.needsSecondApproval = needsSecondApproval;
    await this.recognize();
    const [alpha, beta, gamma] = this.pending('assistance');
    assert(alpha && beta);
    assert.notEqual(alpha.target, beta.target);
    this.betaId = beta.id;
    this.runs.push(this.runner.runOne(this.room, this.task, beta.id).finally(() => { this.betaSettled = true; }));
    await hostUntil(() => this.releaseDeferredReply, release => release !== undefined);
    assert.deepEqual(this.fetched, [savedUrl]);
    this.savedReceipts = structuredClone(this.beta().hostAcquisitions ?? []);
    assert.equal(this.savedReceipts.length, 1);
    assert.equal(this.savedReceipts[0]!.workId, beta.id);
    await this.startApprover(alpha, 1);
    if (needsSecondApproval) {
      assert(gamma && gamma.target !== beta.target && gamma.target !== alpha.target);
      await this.startApprover(gamma, 2);
    }
    const context = this.context();
    assert.equal(context.intents.filter(work => work.status === 'inflight' && work.discussionId).length, this.approvals.length + 1);
    assert.equal(taskHumanGate(context)?.operationId, this.approvals[0]!.operationId);
    this.before = { usage: context.usage, requestCount: this.beta().requestCount, window: processingWindow(context) };
  }

  private async startApprover(work: Intent, expectedApprovals: number) {
    this.approvalWorkers.add(work.id);
    this.runs.push(this.runner.runOne(this.room, this.task, work.id));
    await hostUntil(() => this.approvals.length, count => count === expectedApprovals);
  }

  async attemptTool() {
    assert(this.releaseDeferredReply);
    await this.releaseDeferredReply();
    this.releaseDeferredReply = undefined;
    const rejected = await hostUntil(() => this.admissions.find(item => item.workId === this.betaId && item.code === 'HUMAN_GATE_REQUIRED'), receipt => receipt !== undefined);
    assert(rejected && !rejected.ok);
    this.deferredIdentity = { workId: rejected.workId, attempt: rejected.attempt, callId: rejected.callId };
    await setImmediate();
  }

  assertStillWaiting() {
    assert(this.deferredIdentity);
    const work = this.beta();
    assert.equal(work.status, 'inflight');
    assert.equal(work.attempt, this.deferredIdentity.attempt);
    assert.equal(this.betaSettled, false);
    assert.deepEqual(this.fetched, [savedUrl]);
    assert(!this.admissions.some(item => item.callId === this.deferredIdentity!.callId && item.ok));
  }

  assertNoWaitCosts() {
    const context = this.context();
    assert.deepEqual(this.beta().hostAcquisitions, this.savedReceipts);
    assert.deepEqual(context.usage, this.before.usage);
    assert.equal(this.beta().requestCount, this.before.requestCount);
    assert.equal(this.betaRequests, 2);
    assert(!context.discussion?.results.some(result => result.status === 'failed'));
  }

  private decide(index: number, commandId: string, approvalId = this.approvals[index]!.id) {
    const approval = this.approvals[index]!;
    return this.engine.decideHostApproval(this.room, this.task, approval.workId, approval.operationId, approvalId, 'approve', commandId);
  }

  async unrelatedDecisions() {
    assert(this.submit('同意继续，供后续核对参考', { id: 'ordinary-reply', intent: 'supplement' }).ok);
    assert.equal(this.decide(0, 'stale-approval', 'no-longer-current-approval').code, 'HOST_APPROVAL_MISMATCH');
    await setImmediate();
  }

  assertNoConsent() {
    this.assertStillWaiting();
    assert.equal(this.hostOperation()?.status, 'awaitingApproval');
    assert.equal(this.hostOperation()?.startedAt, undefined);
  }

  approve(index = 0) {
    const response = this.decide(index, `current-approval:${index}`);
    assert(response.ok, response.code);
  }

  async assertWaitingOnSecondApproval() {
    await setImmediate();
    assert.equal(taskHumanGate(this.context())?.operationId, this.approvals[1]!.operationId);
    this.assertStillWaiting();
    this.assertNoWaitCosts();
  }

  async assertResumed() {
    await hostUntil(() => this.betaSettled, Boolean);
    assert(this.deferredIdentity);
    assert.deepEqual(this.fetched, [savedUrl, deferredUrl]);
    const accepted = this.admissions.filter(item => item.callId === this.deferredIdentity!.callId && item.ok);
    assert.deepEqual(accepted, [{ ...this.deferredIdentity, code: 'OK', ok: true }]);
    assert.equal(this.betaRequests, 3);
    assert.equal(this.beta().attempt, this.deferredIdentity.attempt);
    assert.equal(this.context().discussion?.results.find(result => result.workId === this.betaId)?.status, 'success');
    assert.equal(this.beta().requestCount, this.before.requestCount + 2, 'Only the execution of the deferred tool and the next model turn consume quotas');
    assert.equal(this.context().usage.ordinary, this.before.usage.ordinary + 2);
    assert.equal(this.context().usage.retries, this.before.usage.retries);
  }

  private hostOperation() {
    const approval = this.approvals[0]!;
    return this.context().intents.find(item => item.id === approval.workId)?.localOperations?.find(item => item.id === approval.operationId);
  }

  async expireToolRequest() {
    this.toolRequest.abort(new DOMException('本次工具请求超过短期限', 'TimeoutError'));
    await setImmediate();
  }

  async assertExpiredToolDidNotResume() {
    await hostUntil(() => this.betaSettled, Boolean);
    this.assertNoLateEffects();
  }

  async invalidateAndTryLateApproval(boundary: string) {
    if (boundary === '人类停止任务') {
      assert(this.event({ type: 'STOP', id: 'stop-waiting' }).ok);
      this.runner.abortExecutions(this.room, this.task);
    } else {
      assert.equal(boundary, '处理窗口到期');
      this.now = this.before.window.hardDeadline;
      assert(this.event({ type: 'SUPERVISE', trigger: 'timer' }).ok);
    }
    assert.equal(this.decide(0, 'late-approval').ok, false);
    await hostUntil(() => this.betaSettled, Boolean);
  }

  assertNoLateEffects() {
    assert.deepEqual(this.fetched, [savedUrl]);
    assert.equal(this.hostOperation()?.startedAt, undefined);
    assert.deepEqual(this.beta().hostAcquisitions, this.savedReceipts);
    assert.equal(this.betaRequests, 2);
    assert(!this.admissions.some(item => item.callId === this.deferredIdentity!.callId && item.ok));
  }

  assertWindowUnchanged() {
    const { id, hardDeadline, authorizationId } = processingWindow(this.context());
    assert.equal(id, this.before.window.id);
    assert.equal(hardDeadline, this.before.window.hardDeadline);
    assert.equal(authorizationId, this.before.window.authorizationId);
  }

  async shutdown() {
    this.runner.detachExecutions();
    await Promise.allSettled(this.runs);
    this.close();
  }
}
