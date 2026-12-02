import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { persistTask, restoreTask } from '../src/task.machine.js';
import { LocalModel } from './local-model-fixture.js';
import { MapQueueModel } from './map-queue-fixture.js';
import type { Intent } from '../src/types.js';

const requestId = (work: Intent, number: number) => `request:${work.id}:${work.attempt}:web_fetch:${number}`;
const route = 'a'.repeat(64), alternateRoute = 'b'.repeat(64);
export function consumeWeb(m: LocalModel, number: number, webRoute?: string) {
  const work = m.c.intents.find(item => item.id === m.work.id)!;
  const id = requestId(work, number);
  const consumption = { type: 'CONSUME' as const, id, intentId: work.id, capability: 'web_fetch' as const, fence: work, attempt: work.attempt, webRoute };
  assert(m.send(consumption).ok);
  return id;
}
export function recordFailure(m: LocalModel, id: string) {
  const work = m.c.intents.find(item => item.id === m.work.id)!;
  return m.send({ type: 'RECORD_TOOL_FAILURE', intentId: work.id, requestId: id, tool: 'web_fetch',
    code: 'WEB_TOOL_UNSUPPORTED_RESOURCE', fence: work, attempt: work.attempt });
}
export function recoveryModel() {
  const m = new LocalModel();
  assert(m.send({ type: 'CONSUME', intentId: m.work.id, fence: m.work, attempt: m.work.attempt }).ok);
  return m;
}
export function modelRecoveryAllowed() {
  const m = recoveryModel(), first = consumeWeb(m, 1), usage = structuredClone(m.c.usage);
  assert(recordFailure(m, first).ok, 'A known failed web call must allow a bounded alternative decision');
  assert.deepEqual(m.c.usage, usage, 'Saving feedback must not charge or refund execution');
  assert.deepEqual(m.c.intents[0]!.toolRecovery?.failures, [{ requestId: first, tool: 'web_fetch', code: 'WEB_TOOL_UNSUPPORTED_RESOURCE', attempt: 1, at: m.at }]);
  assert(m.send({ type: 'CONSUME', intentId: m.work.id, fence: m.work, attempt: m.work.attempt }).ok);
  assert.equal(m.c.usage.ordinary, usage.ordinary + 1);
  assert.equal(m.c.usage.retries, 0);
  return m;
}
export function modelRecoveryBound() {
  const m = recoveryModel();
  assert(recordFailure(m, consumeWeb(m, 1, route)).ok);
  assert(recordFailure(m, consumeWeb(m, 2, route)).ok);
  const third = consumeWeb(m, 3, route);
  assert(recordFailure(m, third).ok);
  assert.equal(recordFailure(m, third).code, 'DUPLICATE_TOOL_FAILURE');
  assert.equal(m.c.intents[0]!.toolRecovery?.failures.length, 3);
  assert.equal(m.send({ type: 'CONSUME', intentId: m.work.id, fence: m.work, attempt: m.work.attempt }).code, 'TOOL_RECOVERY_EXHAUSTED');
  return m;
}
export function modelRecoveryIndependentRoutes() {
  const m = recoveryModel();
  assert(recordFailure(m, consumeWeb(m, 1, route)).ok);
  assert(recordFailure(m, consumeWeb(m, 2, route)).ok);
  const third = consumeWeb(m, 3, alternateRoute);
  const usage = structuredClone(m.c.usage);
  assert(recordFailure(m, third).ok);
  assert.deepEqual(m.c.usage, usage);
  assert.deepEqual(m.c.intents[0]!.toolRecovery?.failures.map(failure => failure.webRoute), [route, route, alternateRoute]);
  assert(m.send({ type: 'CONSUME', intentId: m.work.id, fence: m.work, attempt: m.work.attempt }).ok);
  return m;
}
export function modelRecoveryExhaustedRestart() {
  const m = modelRecoveryBound(), usage = structuredClone(m.c.usage);
  assert(m.send({ type: 'ARTIFACT', artifact: { id: 'before-recovery', name: '已有资料.md', content: '已保存的阶段成果' } }).ok);
  m.c.config.limits.ordinary = m.c.usage.ordinary;
  assert(m.send({ type: 'RECOVER', config: m.c.config }).ok);
  assert(m.send({ type: 'CLAIM', intentId: m.work.id }).ok);
  const reclaimed = m.c.intents.find(work => work.id === m.work.id)!;
  assert.deepEqual(m.c.usage, usage);
  assert.equal(reclaimed.attempt, 2);
  assert.equal(m.send({ type: 'CONSUME', intentId: reclaimed.id, fence: reclaimed, attempt: reclaimed.attempt }).code, 'TOOL_RECOVERY_EXHAUSTED');
  assert(m.send({ type: 'WORK_FAILED', intentId: reclaimed.id, fence: reclaimed, attempt: reclaimed.attempt,
    code: 'TOOL_RECOVERY_EXHAUSTED', transient: false, reason: '已保存网页路线耗尽' }).ok);
  assert.equal(m.c.outcome, 'partial');
  return m;
}
export function modelRecoveryExhaustedCheckRestart(checks: number) {
  const m = new LocalModel(input => { input.config.limits.checks = checks; });
  assert(m.send({ type: 'DELIVER', workId: m.work.id, fence: m.work, attempt: m.work.attempt, text: '等待检查的候选', artifactIds: [] }).ok);
  const check = m.c.intents.find(work => work.kind === 'check' && work.status === 'pending')!;
  assert(m.send({ type: 'CLAIM', intentId: check.id }).ok);
  m.work = m.c.intents.find(work => work.id === check.id)!;
  assert(recordFailure(m, consumeWeb(m, 1, route)).ok);
  assert(recordFailure(m, consumeWeb(m, 2, route)).ok);
  assert(recordFailure(m, consumeWeb(m, 3, route)).ok);
  const usage = structuredClone(m.c.usage);
  assert(m.send({ type: 'RECOVER', config: m.c.config }).ok);
  assert(m.send({ type: 'CLAIM', intentId: m.work.id }).ok);
  const reclaimed = m.c.intents.find(work => work.id === check.id)!;
  assert.equal(reclaimed.attempt, 2);
  assert.equal(m.send({ type: 'CONSUME', intentId: reclaimed.id, fence: reclaimed, attempt: reclaimed.attempt }).code, 'TOOL_RECOVERY_EXHAUSTED');
  assert(m.send({ type: 'WORK_FAILED', intentId: reclaimed.id, fence: reclaimed, attempt: reclaimed.attempt,
    code: 'TOOL_RECOVERY_EXHAUSTED', transient: false, reason: '已保存网页路线耗尽' }).ok);
  assert.deepEqual(m.c.usage, usage);
  assert.equal(m.c.intents.find(work => work.id === check.id)?.status, 'done');
  return m;
}
export function modelRecoveryFailureWithNoBudget() {
  const m = recoveryModel(), id = consumeWeb(m, 1, route), usage = structuredClone(m.c.usage);
  m.c.config.limits.ordinary = m.c.usage.ordinary;
  assert(recordFailure(m, id).ok);
  assert.equal(m.c.intents[0]!.toolRecovery?.failures[0]?.requestId, id);
  assert.equal(m.send({ type: 'CONSUME', intentId: m.work.id, fence: m.work, attempt: m.work.attempt }).code, 'BUDGET_EXHAUSTED');
  assert.deepEqual(m.c.usage, usage);
  return m;
}
export function preparedRecoveryFeedback() {
  const m = recoveryModel(), first = consumeWeb(m, 1);
  assert(recordFailure(m, first).ok);
  return { m, first };
}
export function modelRecoveryRestart({ m, first } = preparedRecoveryFeedback()) {
  m.snapshot = restoreTask(JSON.parse(JSON.stringify(persistTask(m.snapshot))));
  assert.equal(recordFailure(m, first).code, 'DUPLICATE_TOOL_FAILURE');
  assert.equal(m.c.intents[0]!.toolRecovery?.failures.length, 1);
  assert(m.send({ type: 'RECOVER', config: m.c.config }).ok);
  const pending = m.c.intents.find(work => work.id === m.work.id)!;
  assert(m.send({ type: 'CLAIM', intentId: pending.id }).ok);
  m.work = m.c.intents.find(work => work.id === pending.id)!;
  const next = consumeWeb(m, 1);
  assert(recordFailure(m, next).ok);
  assert.equal(m.c.intents[0]!.toolRecovery?.failures.length, 2);
  return m;
}
const boundaryCodes: Record<string, string> = {
  '已停止': 'STOPPED', '旧目标': 'STALE_FENCE', '旧尝试': 'STALE_ATTEMPT', '截止时间已到': 'WORK_EXPIRED',
  '网页权限撤销': 'WEB_TOOLS_DISABLED',
  '本地物理效果不明': 'WORK_NOT_INFLIGHT', '检查角色网页权限撤销': 'WEB_TOOLS_NOT_ALLOWED',
};
export function modelRecoveryBoundary(boundary: string) {
  const m = recoveryModel(), id = consumeWeb(m, 1), work = structuredClone(m.work);
  if (boundary === '已停止') assert(m.send({ type: 'STOP' }).ok);
  if (boundary === '旧目标') m.c.goalVersion++;
  if (boundary === '旧尝试') m.c.intents[0]!.attempt++;
  if (boundary === '截止时间已到') m.at = m.c.intents[0]!.deadline!;
  if (boundary === '网页权限撤销') m.c.config.webTools = { enabled: false };
  if (boundary === '本地物理效果不明') {
    assert(m.request().ok); assert(m.claim().ok); assert(m.result({ effectsKnown: false }).ok);
  }
  if (boundary === '检查角色网页权限撤销') {
    m.c.intents[0]!.kind = 'check';
    (m.c.intents[0]!.payload.capabilities as Record<string, unknown>).webFetch = false;
  }
  const before = structuredClone(m.c.usage);
  const reply = m.send({ type: 'RECORD_TOOL_FAILURE', intentId: work.id, requestId: id, tool: 'web_fetch',
    code: 'WEB_TOOL_UNSUPPORTED_RESOURCE', fence: work, attempt: work.attempt });
  assert.equal(reply.code, boundaryCodes[boundary], boundary);
  assert.equal(m.c.intents[0]!.toolRecovery, undefined);
  assert.deepEqual(m.c.usage, before);
  return m;
}
export function preparedRecoveryReservation() {
  const m = new MapQueueModel(), work = m.start();
  const id = requestId(work, 1);
  const consumption = { type: 'CONSUME' as const, id, intentId: work.id, capability: 'web_fetch' as const, fence: work, attempt: work.attempt };
  assert(m.send(consumption).ok);
  const current = m.context;
  const pending = current.intents.filter(item => item.discussionId === current.discussion!.id && item.status === 'pending' && item.id !== work.id).length;
  const queued = m.queue.filter(part => part.status === 'queued').length;
  current.config.limits.ordinary = current.usage.ordinary + 1 + pending + queued + 1;
  return { m, work, id };
}
export function modelRecoveryReservation({ m, work, id } = preparedRecoveryReservation()) {
  const current = m.context;
  const before = structuredClone(current.usage);
  const reply = m.send({ type: 'RECORD_TOOL_FAILURE', intentId: work.id, requestId: id, tool: 'web_fetch',
    code: 'WEB_TOOL_UNSUPPORTED_RESOURCE', fence: work, attempt: work.attempt });
  assert(reply.ok);
  assert.equal(m.send({ type: 'CONSUME', intentId: work.id, fence: work, attempt: work.attempt }).code, 'DISCUSSION_BUDGET_RESERVED');
  assert.deepEqual(m.context.usage, before);
  assert.equal(m.context.intents.find(item => item.id === work.id)!.toolRecovery?.failures[0]?.requestId, id);
  return m;
}
export function toolRecoveryModelGate() {
  modelRecoveryAllowed(); modelRecoveryBound(); modelRecoveryRestart(); modelRecoveryReservation();
  modelRecoveryIndependentRoutes(); modelRecoveryFailureWithNoBudget(); modelRecoveryExhaustedRestart();
  modelRecoveryExhaustedCheckRestart(3); modelRecoveryExhaustedCheckRestart(12);
  for (const boundary of Object.keys(boundaryCodes)) modelRecoveryBoundary(boundary);
  return { paths: 16, persistence: 'each public event' };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(toolRecoveryModelGate()));
