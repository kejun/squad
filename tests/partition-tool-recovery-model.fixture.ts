import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import type { Intent } from '../src/types.js';
import { ResilientPartitionModel } from './partition-resilience-model-fixture.js';
import { recordPartitionWebObservation } from './partition-web-auth-model-fixture.js';

const exhaustedReason = '网页工具重选次数用尽（TOOL_RECOVERY_EXHAUSTED，WEB_TOOL_UNSUPPORTED_RESOURCE）';
const bodies = ['铁路线路的可核对正文', '车站时段的可核对正文'];
const expiredBody = '旧执行尝试的私有内容';

function exhaustAllowedRecovery(model: ResilientPartitionModel, work: Intent) {
  for (const index of [10, 11, 12]) {
    const requestId = `request:${work.id}:${work.attempt}:web_fetch:${index}`;
    const consume = { type: 'CONSUME' as const, id: requestId, intentId: work.id, capability: 'web_fetch' as const, attempt: work.attempt, fence: work };
    assert(model.send(consume).ok);
    const feedback = model.send({ type: 'RECORD_TOOL_FAILURE', intentId: work.id, requestId, tool: 'web_fetch',
      code: 'WEB_TOOL_UNSUPPORTED_RESOURCE', attempt: work.attempt, fence: work });
    assert.equal(feedback.code, index === 12 ? 'TOOL_RECOVERY_EXHAUSTED' : 'OK');
  }
}

function settleExhaustion(model: ResilientPartitionModel, work: Intent, change: { attempt?: number; resultUncertain?: boolean } = {}) {
  return model.send({ type: 'WORK_FAILED', intentId: work.id, attempt: work.attempt, fence: work,
    code: 'TOOL_RECOVERY_EXHAUSTED', reason: exhaustedReason, transient: false, ...change });
}

function resultFor(model: ResilientPartitionModel, work: Intent) {
  return model.context.discussion!.results.find(item => item.workId === work.id);
}

export function partitionRecoveryModel(material = '两份当前正文') {
  const model = new ResilientPartitionModel(input => { input.config.webTools = { enabled: true }; });
  let work = model.start();
  const url = model.url(work);
  const receipts: ReturnType<typeof recordPartitionWebObservation>[] = [];
  if (material === '两份当前正文') {
    receipts.push(recordPartitionWebObservation(model, work, 1, url, bodies[0]!));
    receipts.push(recordPartitionWebObservation(model, work, 2, url + '?page=2', bodies[1]!));
  } else if (material === '登录拒绝页') {
    const login = recordPartitionWebObservation(model, work, 1, url, '<title>Login</title><input type="password">');
    assert.equal(login.status, 'authentication_required');
  } else if (material === '其他分片的正文') {
    const peer = model.start();
    const receipt = recordPartitionWebObservation(model, peer, 1, model.url(peer), expiredBody);
    assert.equal(receipt.status, 'acquired');
  } else if (material === '旧执行尝试的正文') {
    const receipt = recordPartitionWebObservation(model, work, 1, url, expiredBody);
    assert.equal(receipt.status, 'acquired');
    assert(model.send({ type: 'RECOVER', config: model.context.config }).ok);
    work = model.start(model.pending('assistance').find(item => item.id === work.id));
    assert.equal(work.attempt, 2);
    assert(work.hostAcquisitions?.some(item => item.id === receipt.id && item.attempt === 1));
  } else assert.equal(material, '没有已保存正文');

  exhaustAllowedRecovery(model, work);
  return { model, work, receipts, before: structuredClone(model.context.usage) };
}
export type PartitionRecoveryModelCase = ReturnType<typeof partitionRecoveryModel>;

export function applyPartitionRecovery({ model, work, before }: PartitionRecoveryModelCase) {
  const reply = settleExhaustion(model, work);
  assert(reply.ok, reply.code);
  // This conclusion closes a slot. The original queued partitions can refill it and reserve one assist.
  assert.equal(model.context.usage.ordinary, before.ordinary);
  assert.equal(model.context.usage.retries, before.retries);
  assert.equal(model.context.intents.filter(item => item.id === work.id).length, 1);
}

export function assertPartitionEvidence({ model, work, receipts }: PartitionRecoveryModelCase) {
  const result = resultFor(model, work)!;
  assert.equal(result.status, 'partial');
  assert.match(result.reason ?? '', /尚未核实.*TOOL_RECOVERY_EXHAUSTED/);
  for (const receipt of receipts) {
    assert(result.answer.includes(receipt.id));
    assert(receipt.resource.kind === 'url' && result.answer.includes(receipt.resource.url));
    assert(result.answer.includes(receipt.content));
  }
  assert.deepEqual(model.context.intents.find(item => item.id === work.id)!.hostAcquisitions, receipts);
  assert.equal(model.queue.find(part => part.workId === work.id)?.status, 'partial');
}

export function finishPartitionRecovery({ model, work }: PartitionRecoveryModelCase) {
  while (model.pending('assistance').length) {
    const current = model.start();
    assert(model.send({ type: 'DISCUSSION_RESULT', discussionId: current.discussionId!, workId: current.id, fence: current, attempt: current.attempt,
      text: '独立分片结果', status: 'success' }).ok);
  }
  const summary = model.pending('discussionSummary')[0]!;
  assert(summary);
  const round = (summary.payload.discussion as typeof model.context.discussion) ?? model.context.discussion!;
  assert.equal(round.results.find(item => item.workId === work.id)?.status, 'partial');
  assert(round.results.some(item => item.workId === work.id && item.answer.includes(bodies[0]!)));
}

export function assertPartitionFailed({ model, work }: PartitionRecoveryModelCase) {
  const result = resultFor(model, work)!;
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, exhaustedReason);
  assert.equal(result.answer, '');
  assert.deepEqual(result.artifactIds, []);
}

export function deliverBoundary(caseData: PartitionRecoveryModelCase, boundary: string) {
  const { model, work } = caseData;
  if (boundary === '工作期限到期') model.sequence = work.deadline! - 1;
  return settleExhaustion(model, work, boundary === '未确认外部副作用' ? { resultUncertain: true }
    : boundary === '旧尝试迟到' ? { attempt: work.attempt - 1 } : {});
}

export function assertBoundary(caseData: PartitionRecoveryModelCase, outcome: string, reply: ReturnType<typeof deliverBoundary>) {
  const { model, work } = caseData;
  const current = model.context.intents.find(item => item.id === work.id)!;
  if (outcome === '待核对') {
    assert(reply.ok); assert.equal(current.status, 'uncertain');
  } else if (outcome === '拒绝') {
    assert.equal(reply.code, 'STALE_ATTEMPT'); assert.equal(current.status, 'inflight');
  } else {
    assert.equal(outcome, '失败');
    assert(reply.ok);
    assert.equal(current.status, 'done');
    assert.equal(resultFor(model, work)?.status, 'failed');
  }
  const result = resultFor(model, work);
  assert(!result?.answer);
  assert.equal(result?.artifactIds.length ?? 0, 0);
  assert.deepEqual(current.hostAcquisitions, caseData.receipts);
}

export function partitionToolRecoveryModelGate() {
  const positive = partitionRecoveryModel();
  applyPartitionRecovery(positive); assertPartitionEvidence(positive); finishPartitionRecovery(positive);
  for (const material of ['没有已保存正文', '登录拒绝页', '其他分片的正文', '旧执行尝试的正文']) {
    const scenario = partitionRecoveryModel(material); applyPartitionRecovery(scenario); assertPartitionFailed(scenario);
  }
  for (const [boundary, outcome] of [['未确认外部副作用', '待核对'], ['工作期限到期', '失败'], ['旧尝试迟到', '拒绝']] as const) {
    const scenario = partitionRecoveryModel(); assertBoundary(scenario, outcome, deliverBoundary(scenario, boundary));
  }
  return { paths: 8, model: 'real taskMachine with persisted snapshot round-trip per event' };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(partitionToolRecoveryModelGate()));
