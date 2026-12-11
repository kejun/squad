import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { CommandResult } from '../src/engine.js';
import { WorkFailure, type WorkAdapter } from '../src/runner.js';
import type { Intent, TaskContext } from '../src/types.js';
import { createWebServer } from '../src/web/http.js';
import { WebService } from '../src/web/service.js';
import { fixtureCheck } from './delivery-protocol-fixture.js';
import { configuration } from './helpers.js';

type Review = 'toolFailure' | 'unverified' | 'failed' | 'passed' | 'revoked';

/** A real collaboration, HTTP message route and SQLite-backed WebService. Only member responses are scripted. */
export async function createPublicationContinuationHost(checks: number, reviews: Review[] = ['toolFailure', 'passed'],
  beforeReview?: (review: Review) => Promise<void>) {
  const config = configuration({ checks, retries: 0 });
  config.inputAnalysis = { enabled: false };
  config.deliveryReport = 'summary';
  config.reviewCollaborativeDelivery = true;
  const calls: Intent[] = [];
  let nextReview = 0;
  const adapter: WorkAdapter = { async execute(work, _signal, scope) {
    calls.push(work);
    if (work.kind === 'assistance') return { type: 'answer', text: '已用原件核对两处日期。' };
    if (work.kind === 'owner') {
      if (calls.length === 1) return { type: 'help', requestId: 'source', target: 'B', question: '核对日期', expected: '核对结论' };
      if (work.epoch > calls[0]!.epoch) return { type: 'askUser', question: '请确认新一轮修订范围。' };
      const text = work.payload.publicationRevision ? '修订后的日期说明。' : '日期说明与来源。';
      return { type: 'deliver', text, artifactIds: [], artifacts: [{ name: 'dates.md', content: text }] };
    }
    assert.equal(work.kind, 'check');
    const review = reviews[nextReview++];
    assert(review, 'An unrequested check was started');
    await beforeReview?.(review);
    if (review === 'toolFailure' || review === 'revoked') {
      const code = review === 'toolFailure' ? 'INVALID_TOOL_REQUEST' : 'CHECK_EVIDENCE_REVOKED';
      throw new WorkFailure(code, false, false, undefined, code);
    }
    const output = fixtureCheck(work.payload.candidate);
    if (review === 'unverified') {
      assert(scope.beginReadFinalization?.('toolRequestRejected'));
      scope.authorizeAdditionalRequest('check-with-saved-materials', 'readFinalization');
      const criterion = output.criteriaResults[0]!;
      Object.assign(criterion, { status: 'unverified', reason: '核检只能核对已保存的资料。' });
    }
    if (review === 'failed') {
      const criterion = output.criteriaResults.find(item => item.criterionId.endsWith(':publication'))!;
      Object.assign(criterion, { status: 'failed', reason: '成稿缺少已查得的日期。' });
    }
    return output;
  } };
  const service = new WebService(config, ':memory:', adapter);
  const room = service.createRoom('发布核检恢复').id;
  const task = 'task:initial';
  const server = createWebServer(service);
  const close = async () => {
    try { if (server.listening) await new Promise<void>(resolve => server.close(() => resolve())); }
    finally { await service.close(); }
  };
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const submit = async (payload: object, requestOrigin = origin) => {
      const result = await fetch(`${origin}/api/rooms/${room}/messages`, { method: 'POST',
        headers: { 'content-type': 'application/json', origin: requestOrigin }, body: JSON.stringify(payload), signal: AbortSignal.timeout(5000) });
      return { status: result.status, data: await result.json() as CommandResult & { error?: string } };
    };
    const view = () => service.engine.view(room, task)!;
    const state = () => view().context;
    const waitForOutcome = async (outcome: TaskContext['outcome']) => {
      const deadline = Date.now() + 3000;
      while (state().outcome !== outcome) {
        assert(Date.now() < deadline, `Expected ${outcome}, got ${view().phase}: ${state().reason}`);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return state();
    };
    const continueTask = (id = 'continue') => submit({ id, text: '继续执行当前任务', mentions: [], intent: 'continue', replyToTaskId: task });
    const start = await submit({ id: 'initial', text: '请汇总已经核实的日期' });
    assert.equal(start.status, 200, start.data.error);
    const before = await waitForOutcome('partial');
    assert(before.candidate?.revision);
    return { service, room, task, origin, calls, before, continueTask, submit, state, view, waitForOutcome, close };
  } catch (error) { await close(); throw error; }
}
