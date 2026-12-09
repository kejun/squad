import type { TaskView } from '../engine.js';
import { localAwaitingApproval, localPhysicalPending, localUnsettled } from '../local-operation.js';
import { hostRetryBatchRetirable } from '../host-retry.js';
import type { Intent, TaskContext, TeamConfig } from '../types.js';
import { reviewWasReplaced } from './assistance.js';
import { workLaneAvailable } from './facts.js';
import { taskProtocolChanged } from './protocol.js';
import { processingWindow, progressCoordinationAllowed, taskHumanGate, windowExpired } from './resilience.js';
import { readProgressWake } from './read-progress.js';
import { modelNetworkClaimProblem, modelNetworkDeferred, modelNetworkWakeTimes } from './model-network.js';
import { readPrerequisiteClaimProblem, readPrerequisiteWakeTimes } from './read-prerequisite-scheduling.js';

export const windowExpiryUnobserved = (c: TaskContext) => c.outcome === null && !processingWindow(c).failure;

export function readFinalizationWake(c: TaskContext, work: Intent, at: number): number | undefined {
  const wake = readProgressWake(work, at);
  if (wake === undefined) return;
  if (c.stopped || c.outcome !== null || taskHumanGate(c) || localUnsettled(work) || work.toolLoop?.pending
    || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion || windowExpired(c, at)
    || work.deadline !== null && at >= work.deadline) return;
  return wake;
}

/** An unrelated inflight member still owns the handoff boundary. A late result may need retirement. */
export function handoffReady(c: TaskContext, config: TeamConfig): boolean {
  const result = c.results.find(item => !item.consumed);
  if (!result || taskProtocolChanged(c.config, config)) return false;
  if (c.stopped || c.outcome !== null) return true;
  if (taskHumanGate(c) && c.assists.some(h => h.id === result.requestId &&
    (c.review?.parallel && h.reviewId === c.review.id || reviewWasReplaced(c, h)))) return false;
  return !c.intents.some(i => !i.discussionId && i.kind !== 'cancel' && i.status === 'inflight' && i.payload.requestId !== result.requestId);
}

export function pendingWork(view: TaskView, config: TeamConfig, at = Date.now()): Intent[] {
  const kind: Partial<Record<TaskView['phase'], Intent['kind'][]>> = {
    interpreting: ['interpretation'], running: ['owner', 'tool'], waitingAssistance: ['assistance'], coordinating: ['facilitator'], checking: ['check'],
  };
  const compatible = !taskProtocolChanged(view.context.config, config);
  return view.context.intents.filter(i => i.status === 'pending' && !localAwaitingApproval(i) && (i.kind === 'cancel'
    || (compatible && !view.context.stopped && view.context.outcome === null && (i.discussionId || kind[view.phase]?.includes(i.kind))
      && workLaneAvailable(view.context, i) && !modelNetworkClaimProblem(view.context, i, at) && !readPrerequisiteClaimProblem(view.context, i, at))));
}

export function nextTaskWake(view: TaskView, config: TeamConfig, at: number): number | null {
  if (view.phase === 'queued') return null;
  if (view.phase === 'ended' && !view.context.resilience?.cleanup.some(item => item.state === 'pending')
    && !view.context.intents.some(work => localPhysicalPending(work) || work.replay === 'unsafe' && ['inflight', 'uncertain'].includes(work.status))) return null;
  if (taskProtocolChanged(view.context.config, config) && !taskHumanGate(view.context)) return at;
  const r = view.context.resilience;
  const supervision = [taskHumanGate(view.context) && !r?.cleanup.some(item => item.state === 'pending') ? null : r?.nextSupervisionAt,
    ...(r?.cleanup.filter(item => item.state === 'pending').map(item => item.nextCheckAt) ?? []),
    ...(windowExpiryUnobserved(view.context) ? [processingWindow(view.context).hardDeadline] : [])]
    .filter((n): n is number => typeof n === 'number');
  const earliest = (values: number[]) => [...values, ...supervision].reduce<number | null>((min, n) => min === null || n < min ? n : min, null);
  if (view.phase === 'ended') return earliest([]);
  if (!view.context.stopped && hostRetryBatchRetirable(view.context)) return at;
  const discussing = view.context.discussion && !['delivered', 'cancelled'].includes(view.context.discussion.status);
  const retryDeadlines = (view.context.hostRetryRequests ?? []).filter(r => r.status === 'pending' || r.status === 'active' && !r.operationId).map(r => r.deadline);
  if (view.phase === 'waitingHuman' && !discussing) return earliest(retryDeadlines);
  if (handoffReady(view.context, config)) return at;
  const work = view.context.intents.filter(i => i.kind !== 'cancel' && !localPhysicalPending(i) && !modelNetworkDeferred(i)
    && ['pending', 'inflight'].includes(i.status) && i.deadline !== null).map(i => i.deadline!);
  if (!view.context.stopped && view.context.outcome === null) work.push(...modelNetworkWakeTimes(view.context, at), ...readPrerequisiteWakeTimes(view.context, at));
  for (const intent of view.context.intents) {
    const readWake = readFinalizationWake(view.context, intent, at);
    if (readWake !== undefined) work.push(readWake);
  }
  work.push(...retryDeadlines);
  for (const intent of view.context.intents) for (const op of intent.localOperations ?? []) {
    if ((op.status === 'awaitingApproval' || op.status === 'queued' && op.approval?.status === 'approved') && op.approval) work.push(op.approval.expiresAt);
    if (op.deadline !== undefined && ['queued', 'awaitingApproval'].includes(op.status)) work.push(op.deadline);
  }
  if (view.phase === 'running' && progressCoordinationAllowed(view.context, Math.max(at, view.context.nextCheckAt)))
    work.push(view.context.nextCheckAt);
  return earliest(work);
}
