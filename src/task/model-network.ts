import { localUnsettled } from '../local-operation.js';
import type { Intent, MapPartitionRun, ModelNetworkRetry, TaskContext, TaskEvent } from '../types.js';
import { canRetryDeliveryCheck, requestBudgetProblem, reserveDeliveryRetry } from './budget.js';
import { deliveryInterruptionPending, hasDeliveryRetryPermit, isBoundedCheck } from './delivery.js';
import { workLaneAvailable } from './facts.js';
import { processingWindow, taskHumanGate } from './resilience.js';
import { readPrerequisiteDeferred } from './read-prerequisite.js';

const retryDelays = [2_000, 5_000, 15_000] as const;
const recoveryWindowMs = 120_000;
const staggerMs = 1_000;
const httpRetryCodes = new Set(['MODEL_HTTP_408', 'MODEL_HTTP_429', 'MODEL_HTTP_500', 'MODEL_HTTP_502', 'MODEL_HTTP_503', 'MODEL_HTTP_504']);
type Wait = Extract<TaskEvent, { type: 'MODEL_NETWORK_WAIT' }>;
type Success = Extract<TaskEvent, { type: 'MODEL_NETWORK_OK' }>;
type Decision = Extract<TaskEvent, { type: 'MODEL_NETWORK_DECISION' }>;

export const retryableModelHttpCode = (code: string): boolean => httpRetryCodes.has(code);

export function modelNetworkDeferred(work: Intent | undefined): boolean {
  return work?.status === 'pending' && (work.modelRetry?.status === 'waiting' || work.modelRetry?.status === 'paused');
}

function currentWork(c: TaskContext, work: Intent): boolean {
  return work.epoch === c.epoch && work.goalVersion === c.goalVersion
    && (!work.discussionId || work.discussionId === c.discussion?.id && !['cancelled', 'delivered'].includes(c.discussion.status));
}

function gateway(work: Intent): string | undefined {
  return work.model?.service.baseUrl ? new URL(work.model.service.baseUrl).origin : undefined;
}

/** Stable across snapshot replay and staggered across tasks and attempts. */
function retryJitter(work: Intent): number {
  let value = work.attempt;
  for (let i = 0; i < work.id.length; i++) value = Math.imul(value ^ work.id.charCodeAt(i), 16777619);
  return (value >>> 0) % 251;
}

function routePeers(c: TaskContext, work: Intent): Intent[] {
  const route = gateway(work);
  return c.intents.filter(peer => peer !== work && currentWork(c, peer) && gateway(peer) === route);
}

function routeRetryAfter(c: TaskContext, work: Intent): number {
  return routePeers(c, work).reduce((latest, peer) => modelNetworkDeferred(peer)
    ? Math.max(latest, peer.modelRetry?.retryAfterAt ?? 0) : latest, 0);
}

function retryDeadline(c: TaskContext, work: Intent, retry: ModelNetworkRetry): number {
  const window = processingWindow(c);
  return Math.min(retry.startedAt + recoveryWindowMs, work.deadline ?? Infinity, window.hardDeadline, window.repairDeadline ?? Infinity);
}

function retryCapacity(c: TaskContext, work: Intent, at: number): boolean {
  if (isBoundedCheck(work))
    return !deliveryInterruptionPending(c) && (hasDeliveryRetryPermit(c, work) || canRetryDeliveryCheck(c, work, at));
  return c.usage.retries < c.config.limits.retries && !requestBudgetProblem(c, work);
}

function mustPause(c: TaskContext, work: Intent, retry: ModelNetworkRetry, at: number): boolean {
  return retry.retries >= retryDelays.length || Math.max(at, retry.retryAt ?? at) >= retryDeadline(c, work, retry)
    || !retryCapacity(c, work, at);
}

export function mapNetworkSlots(c: TaskContext, parts: readonly MapPartitionRun[]): number {
  return parts.filter(part => {
    const work = c.intents.find(item => item.id === part.workId);
    return ['running', 'uncertain'].includes(part.status) && !modelNetworkDeferred(work) && !readPrerequisiteDeferred(work);
  }).length;
}

/** A due continuation keeps its member and has first use of a freed map slot. */
export function mapNetworkResumeTargets(c: TaskContext, parts: readonly MapPartitionRun[], at: number): Set<string> {
  const routes = new Set<string>();
  const targets = new Set<string>();
  for (const part of parts) {
    const work = c.intents.find(item => item.id === part.workId);
    if (!work || work.status !== 'pending' || work.modelRetry?.status !== 'waiting'
      || !workLaneAvailable(c, work) || modelNetworkClaimProblem(c, work, at)) continue;
    const route = gateway(work);
    if (!route || routes.has(route)) continue;
    routes.add(route);
    targets.add(work.target);
  }
  return targets;
}

export function modelNetworkClaimProblem(c: TaskContext, work: Intent, at: number): string | null {
  const retry = work.modelRetry;
  if (retry?.status === 'paused' || retry?.status === 'waiting' && mustPause(c, work, retry, at)) return 'MODEL_NETWORK_PAUSED';
  if (retry?.status !== 'waiting') return null;
  if (retry.retryAt! > at) return 'MODEL_NETWORK_NOT_DUE';
  if (routePeers(c, work).some(peer => peer.status === 'inflight' && peer.modelRetry?.status === 'probing'))
    return 'MODEL_NETWORK_PROBE_PENDING';
  const plan = c.discussion?.mapReduce;
  if (work.discussionId && plan?.queue?.some(part => part.workId === work.id) && mapNetworkSlots(c, plan.queue) >= plan.concurrency!)
    return 'WORK_BUSY';
  return null;
}

function safeNetworkWork(c: TaskContext, work: Intent): boolean {
  return currentWork(c, work) && !!work.model && work.kind !== 'tool' && work.kind !== 'cancel' && work.replay !== 'unsafe'
    && !localUnsettled(work) && !work.localCheckpoint?.pendingOperationId && !work.readProgress?.finalization;
}

function resumedRetry(c: TaskContext, work: Intent, at: number): ModelNetworkRetry | undefined {
  const retry = work.modelRetry;
  if (retry?.status !== 'paused' || !modelNetworkDeferred(work) || !safeNetworkWork(c, work)) return;
  const next = { ...retry, status: 'waiting' as const, startedAt: at, retries: 0,
    retryAt: Math.max(at, retry.retryAfterAt ?? at, routeRetryAfter(c, work)) };
  return mustPause(c, work, next, at) ? undefined : next;
}

export function modelNetworkDecisionProblem(c: TaskContext, e: Decision): string | null {
  if (e.decision !== 'retry' && e.decision !== 'partial') return 'INVALID_MODEL_NETWORK_DECISION';
  if (!c.intents.some(work => modelNetworkDeferred(work) && work.modelRetry?.status === 'paused' && currentWork(c, work)))
    return 'MODEL_NETWORK_NOT_PAUSED';
  if (e.decision === 'partial') return null;
  return c.intents.some(work => resumedRetry(c, work, e.at)) ? null : 'MODEL_NETWORK_RETRY_UNAVAILABLE';
}

export function modelNetworkEventProblem(c: TaskContext, e: Wait | Success | Decision): string | null {
  if (c.stopped || c.outcome !== null) return 'MODEL_NETWORK_WORK_UNAVAILABLE';
  if (taskHumanGate(c)) return 'HUMAN_GATE_REQUIRED';
  if (e.type === 'MODEL_NETWORK_DECISION') return modelNetworkDecisionProblem(c, e);
  const work = c.intents.find(item => item.id === e.intentId);
  if (!work || work.status !== 'inflight' || work.requestCount <= 0 || !safeNetworkWork(c, work))
    return 'MODEL_NETWORK_WORK_UNAVAILABLE';
  if (e.attempt !== work.attempt || e.fence?.epoch !== c.epoch || e.fence.goalVersion !== c.goalVersion)
    return 'STALE_ATTEMPT';
  if (e.type === 'MODEL_NETWORK_OK') {
    if (e.at >= processingWindow(c).hardDeadline) return 'WINDOW_EXPIRED';
    if (work.deadline !== null && e.at >= work.deadline) return 'WORK_EXPIRED';
    return work.modelRetry?.status === 'probing' ? null : 'MODEL_NETWORK_WORK_UNAVAILABLE';
  }
  if (e.stage === 'http' ? !retryableModelHttpCode(e.code) : !['request', 'body'].includes(e.stage) || e.code !== 'MODEL_NETWORK_ERROR')
    return 'INVALID_MODEL_NETWORK_FAILURE';
  if (e.retryAfterMs !== undefined && (!Number.isSafeInteger(e.retryAfterMs) || e.retryAfterMs < 0 || !Number.isSafeInteger(e.at + e.retryAfterMs)))
    return 'INVALID_MODEL_NETWORK_FAILURE';
  if (e.checkpoint !== undefined && (!Array.isArray(e.checkpoint) || e.checkpoint.some(item => !item
    || !['user', 'assistant'].includes(item.role) || typeof item.content !== 'string' || Object.keys(item).length !== 2)
    || JSON.stringify(e.checkpoint).length > 1_900_000)) return 'INVALID_MODEL_NETWORK_CHECKPOINT';
  return null;
}

function waitingPeers(c: TaskContext, work: Intent): Intent[] {
  return routePeers(c, work).filter(peer => modelNetworkDeferred(peer) && peer.modelRetry?.status === 'waiting')
    .sort((left, right) => left.modelRetry!.retryAt! - right.modelRetry!.retryAt!);
}

export function deferModelNetwork(c: TaskContext, work: Intent, e: Wait): void {
  const previous = work.modelRetry?.status === 'probing' ? work.modelRetry : undefined;
  const retries = previous?.retries ?? 0;
  const retryAfterAt = e.retryAfterMs === undefined ? undefined : e.at + e.retryAfterMs;
  const peers = waitingPeers(c, work);
  const retryAt = Math.max(e.at + (retryDelays[retries] ?? 0) + retryJitter(work), retryAfterAt ?? e.at, routeRetryAfter(c, work),
    ...peers.map(peer => peer.modelRetry!.retryAt!));
  const retry: ModelNetworkRetry = {
    status: 'waiting', stage: e.stage, code: e.code, startedAt: previous?.startedAt ?? e.at, deferredAt: e.at, retries, retryAt,
    ...(retryAfterAt === undefined ? {} : { retryAfterAt }),
    ...((e.checkpoint ?? previous?.checkpoint) ? { checkpoint: structuredClone(e.checkpoint ?? previous!.checkpoint!) } : {}),
  };
  if (mustPause(c, work, retry, e.at)) retry.status = 'paused';
  work.modelRetry = retry;
  work.status = 'pending';
  if (work.kind === 'interpretation') {
    const input = c.inputAnalyses?.find(item => item.workId === work.id);
    if (input) input.status = 'pending';
  }
  for (const peer of peers) peer.modelRetry!.retryAt = retryAt;
}

export function claimModelNetwork(c: TaskContext, work: Intent, at: number): void {
  if (work.modelRetry?.status !== 'waiting') return;
  if (work.readProgress?.lastAdvancedAt !== undefined)
    work.readProgress.lastAdvancedAt += Math.max(0, at - work.modelRetry.deferredAt);
  work.modelRetry.deferredAt = at;
  work.modelRetry.status = 'probing';
  work.modelRetry.retries++;
  if (isBoundedCheck(work)) {
    if (!hasDeliveryRetryPermit(c, work)) reserveDeliveryRetry(c, work);
  } else c.usage.retries++;
}

export function completeModelNetworkProbe(c: TaskContext, work: Intent, at: number): void {
  work.modelRetry!.status = 'recovered';
  const peers = waitingPeers(c, work);
  for (const [index, peer] of peers.entries())
    peer.modelRetry!.retryAt = Math.max(peer.modelRetry!.retryAt!, at + (index + 1) * staggerMs);
}

export function resumeModelNetwork(c: TaskContext, at: number): void {
  for (const work of c.intents) {
    const retry = resumedRetry(c, work, at);
    if (retry) work.modelRetry = retry;
  }
}

export function taskHasModelNetworkWait(c: TaskContext): boolean {
  return !c.stopped && c.outcome === null && c.intents.some(work => modelNetworkDeferred(work) && currentWork(c, work));
}

export function modelNetworkNeedsSweep(c: TaskContext, at: number): boolean {
  return !c.stopped && c.outcome === null && c.intents.some(work => modelNetworkDeferred(work)
    && currentWork(c, work) && work.modelRetry?.status === 'waiting' && mustPause(c, work, work.modelRetry, at));
}

export function pauseExhaustedModelNetwork(c: TaskContext, at: number): void {
  for (const work of c.intents) if (modelNetworkDeferred(work) && currentWork(c, work)
    && work.modelRetry?.status === 'waiting' && mustPause(c, work, work.modelRetry, at)) work.modelRetry.status = 'paused';
}

export function modelNetworkWakeTimes(c: TaskContext, at: number): number[] {
  return c.intents.flatMap(work => {
    const retry = work.modelRetry;
    if (!modelNetworkDeferred(work) || !currentWork(c, work) || retry?.status !== 'waiting') return [];
    if (mustPause(c, work, retry, at)) return [at];
    return retry.retryAt! > at ? [retry.retryAt!, retryDeadline(c, work, retry)] : [retryDeadline(c, work, retry)];
  });
}

export function recoverModelNetworkProbe(work: Intent): void {
  if (work.modelRetry?.status !== 'probing') return;
  work.modelRetry.status = 'waiting';
}

export function modelNetworkPartialMaterial(c: TaskContext): { content: string; gaps: string[] } {
  const round = c.discussion?.goalVersion === c.goalVersion && c.discussion.epoch === c.epoch ? c.discussion : undefined;
  const queue = round?.mapReduce?.queue ?? [];
  const completed = queue.filter(part => ['succeeded', 'partial'].includes(part.status)).flatMap(part => {
    const result = round?.results.find(item => item.id === part.resultRef);
    return result?.answer.trim() ? [`## 分片 ${part.partitionId}\n\n${result.answer}`] : [];
  });
  const deferred = c.intents.filter(work => modelNetworkDeferred(work) && currentWork(c, work));
  const gaps = queue.filter(part => part.status !== 'succeeded').map(part => {
    const retry = deferred.find(work => work.id === part.workId)?.modelRetry;
    const reason = retry?.code ?? part.reason;
    return `分片 ${part.partitionId} ${part.status === 'partial' ? '仅完成部分' : '未完成'}${reason ? `（${reason}）` : ''}`;
  });
  for (const work of deferred) if (!queue.some(part => part.workId === work.id))
    gaps.push(`${work.target} 的工作未完成（${work.modelRetry!.code}）`);
  return { content: completed.join('\n\n'), gaps };
}
