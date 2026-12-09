import { localEnabled, type Intent, type MapPartitionRun, type TaskContext } from '../types.js';
import { requestBudgetProblem } from './budget.js';
import { workLaneAvailable } from './facts.js';
import { mapNetworkSlots } from './model-network.js';
import { partitionReadPaths } from './partition-resources.js';
import { applyReadPrerequisiteSweep, canReuseReadPrerequisiteClaim, currentReadPartition, readPrerequisiteDeferred,
  readPrerequisiteFailureReason, readPrerequisiteStateFor, readPrerequisiteStates, readPrerequisiteSweep,
  readPrerequisiteValidatingOwner, type ReadPrerequisitePath, type ReadPrerequisiteState } from './read-prerequisite.js';
import { taskHumanGate } from './resilience.js';

function knownPath(c: TaskContext, part: MapPartitionRun, target?: string): ReadPrerequisitePath | undefined {
  const paths = partitionReadPaths(c, part.partitionId).filter(path => path.available !== false
    && (!target || path.kind !== 'cli' || localEnabled(c.config, target)));
  const bindings = new Map(paths.map(path => [path.key, path]));
  return bindings.size === 1 ? bindings.values().next().value : undefined;
}

export function partitionReadDispatchProblem(c: TaskContext, part: MapPartitionRun, at: number, target?: string): string | null {
  const path = knownPath(c, part, target);
  if (!path) return null;
  const state = readPrerequisiteStateFor(c, path.key);
  if (state?.status === 'exhausted') return 'READ_PREREQUISITE_EXHAUSTED';
  if (state?.status === 'waiting') return 'READ_PREREQUISITE_WAIT';
  if (path.kind !== 'cli' || path.executable !== 'yuque' || path.pilot === false) return null;
  if (state?.status === 'ready' && state.readyUntil > at) return null;
  if (state?.status === 'validating' && readPrerequisiteValidatingOwner(c, path.key)) return 'READ_PREREQUISITE_WAIT';
  return c.discussion!.mapReduce!.queue!.some(peer => peer !== part && peer.status === 'running' && knownPath(c, peer, peer.target)?.key === path.key)
    ? 'READ_PREREQUISITE_WAIT' : null;
}

export function exhaustedReadPrerequisite(c: TaskContext, part: MapPartitionRun, at: number): string | undefined {
  const work = c.intents.find(item => item.id === part.workId);
  if (part.status === 'queued') {
    const path = knownPath(c, part);
    if (path && partitionReadDispatchProblem(c, part, at) === 'READ_PREREQUISITE_EXHAUSTED')
      return readPrerequisiteFailureReason(c, path.key);
  }
  if (readPrerequisiteDeferred(work) && readPrerequisiteStateFor(c, work!.readPrerequisiteRetry!.key)?.status === 'exhausted')
    return readPrerequisiteFailureReason(c, work!.readPrerequisiteRetry!.key);
}

function probeAllowed(c: TaskContext, work: Intent, state: Extract<ReadPrerequisiteState, { status: 'waiting' }>, at: number): boolean {
  return (work.deadline === null || at < work.deadline) && state.retryAt <= at
    && (state.key.startsWith('cli:') ? localEnabled(c.config, work.target) : c.config.webTools?.enabled !== false)
    && (work.readPrerequisiteRetry?.charged || c.usage.retries < c.config.limits.retries)
    && (canReuseReadPrerequisiteClaim(work) || !requestBudgetProblem(c, work));
}

export function readPrerequisiteClaimProblem(c: TaskContext, work: Intent, at: number): string | null {
  if (!readPrerequisiteDeferred(work)) return null;
  const retry = work.readPrerequisiteRetry!, state = readPrerequisiteStateFor(c, retry.key);
  if (!state || state.status === 'ready' || state.status === 'unverified') return null;
  if (state.status === 'exhausted') return 'READ_PREREQUISITE_EXHAUSTED';
  if (state.status === 'validating') return readPrerequisiteValidatingOwner(c, retry.key) ? 'READ_PREREQUISITE_WAIT' : null;
  if (state.owner !== work.id || !probeAllowed(c, work, state, at)) return 'READ_PREREQUISITE_WAIT';
  const plan = c.discussion!.mapReduce!;
  return mapNetworkSlots(c, plan.queue!) >= plan.concurrency! ? 'WORK_BUSY' : null;
}

export function readPrerequisiteResumeTargets(c: TaskContext, at: number): Set<string> {
  return new Set(c.intents.filter(work => readPrerequisiteDeferred(work) && currentReadPartition(c, work)
    && workLaneAvailable(c, work) && !readPrerequisiteClaimProblem(c, work, at)).map(work => work.target));
}

export function readPrerequisiteWakeTimes(c: TaskContext, at: number): number[] {
  if (c.stopped || c.outcome !== null || taskHumanGate(c)) return [];
  return readPrerequisiteStates(c).flatMap(state => {
    if (state.status !== 'waiting') return [];
    const work = c.intents.find(item => item.id === state.owner);
    if (!work || !currentReadPartition(c, work) || !readPrerequisiteDeferred(work)) return [];
    return state.retryAt > at || workLaneAvailable(c, work) && !readPrerequisiteClaimProblem(c, work, at)
      || readPrerequisiteNeedsSweep(c, at) ? [state.retryAt] : [];
  });
}

function dueReadPrerequisiteChanges(c: TaskContext, at: number) {
  if (c.stopped || c.outcome !== null || taskHumanGate(c)) return [];
  return readPrerequisiteSweep(c, at, (work, state) => probeAllowed(c, work, state, at));
}

export function readPrerequisiteNeedsSweep(c: TaskContext, at: number): boolean {
  return dueReadPrerequisiteChanges(c, at).length > 0;
}

export function sweepReadPrerequisites(c: TaskContext, at: number): void {
  applyReadPrerequisiteSweep(c, dueReadPrerequisiteChanges(c, at));
}
