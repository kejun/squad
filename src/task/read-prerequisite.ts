import { localEnabled, localPhysicalPending, localUnsettled, type LocalOperation } from '../local-operation.js';
import type { Intent, MapPartitionRun, TaskContext, TaskEvent } from '../types.js';
import { workLaneAvailable } from './facts.js';
import { partitionResources, schedulingState } from './map-scheduling.js';
import { requestBudgetProblem } from './budget.js';
import { mapNetworkSlots } from './model-network.js';
import { processingWindow, taskHumanGate } from './resilience.js';

export interface ReadPrerequisitePath {
  key: string;
  kind: 'cli' | 'web';
  executable?: string;
  execution?: 'host' | 'sandbox';
  cliScope?: { environment: string; backend: string };
  available?: boolean;
  pilot?: boolean;
  urlPrefix?: string;
  service?: string;
}

type FailureKind = 'device_authorization' | 'rate_limited' | 'gateway_unavailable';
export type WebReadProbe = { type: 'web_search'; input: { query: string; limit?: number } }
  | { type: 'web_fetch'; input: { url: string; offset?: number; format?: 'auto' | 'raw' } };
export interface ReadPrerequisiteObservation {
  key: string;
  kind: FailureKind | 'ready' | 'unconfirmed';
  retryAfterMs?: number;
  operationId?: string;
  webRequest?: WebReadProbe;
}
export interface ReadPrerequisiteState {
  key: string;
  status: 'unverified' | 'validating' | 'ready' | 'waiting' | 'exhausted';
  owner?: string;
  kind?: FailureKind;
  retryAt?: number;
  readyUntil?: number;
  failedAt?: number;
  failureOperationId?: string;
}
export interface ReadPrerequisiteRetry {
  key: string;
  status: 'waiting' | 'probing';
  deferredAt: number;
  probeOperationId?: string;
  webRequest?: WebReadProbe;
  probeRequestId?: string;
  charged?: true;
}

const deviceRetryMs = 20_000;
const readinessLifetimeMs = 60_000;

function validPathKey(key: unknown): key is string {
  return typeof key === 'string' && /^(?:cli|web_search|web_fetch|web_egress):[a-f0-9]{64}$/.test(key);
}

export function validReadPrerequisiteObservation(input: unknown): input is ReadPrerequisiteObservation {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const item = input as ReadPrerequisiteObservation;
  return validPathKey(item.key) && Object.keys(item).every(key => ['key', 'kind', 'retryAfterMs', 'operationId', 'webRequest'].includes(key))
    && ['device_authorization', 'rate_limited', 'gateway_unavailable', 'ready', 'unconfirmed'].includes(item.kind)
    && (item.retryAfterMs === undefined || Number.isSafeInteger(item.retryAfterMs) && item.retryAfterMs >= 0)
    && (item.operationId === undefined || typeof item.operationId === 'string' && !!item.operationId)
    && (item.webRequest === undefined || item.key.startsWith('web_') && !!item.webRequest && typeof item.webRequest === 'object');
}

function states(c: TaskContext): ReadPrerequisiteState[] {
  return c.discussion?.mapReduce?.scheduling?.readPrerequisites ?? [];
}

function stateFor(c: TaskContext, key: string) {
  return states(c).find(item => item.key === key);
}

export function readPrerequisiteFailure(c: TaskContext, key: string): { at: number; operationId?: string } | undefined {
  const failure = stateFor(c, key);
  if (failure?.failedAt === undefined) return;
  return { at: failure.failedAt, ...(failure.failureOperationId ? { operationId: failure.failureOperationId } : {}) };
}

function saveState(c: TaskContext, state: ReadPrerequisiteState): void {
  const scheduling = schedulingState(c);
  scheduling.readPrerequisites = [...states(c).filter(item => item.key !== state.key), state];
}

function removeState(c: TaskContext, key: string): void {
  schedulingState(c).readPrerequisites = states(c).filter(item => item.key !== key);
}

function previousFailure(state: ReadPrerequisiteState | undefined) {
  return { ...(state?.kind ? { kind: state.kind } : {}), ...(state?.failedAt === undefined ? {} : { failedAt: state.failedAt }),
    ...(state?.failureOperationId ? { failureOperationId: state.failureOperationId } : {}) };
}

function currentPartition(c: TaskContext, work: Intent): boolean {
  return !c.stopped && c.outcome === null && !c.resilience?.frozen && work.replay === 'safe' && work.kind === 'assistance'
    && work.epoch === c.epoch && work.goalVersion === c.goalVersion && work.discussionId === c.discussion?.id
    && c.discussion?.status === 'collecting' && !!c.discussion.mapReduce?.queue?.some(part =>
      part.workId === work.id && ['running', 'uncertain'].includes(part.status));
}

export function partitionReadPaths(c: TaskContext, partitionId: string): ReadPrerequisitePath[] {
  const resources = partitionResources(c, partitionId);
  if (!resources.length) return [];
  return (c.readingPaths ?? []).filter(path => resources.every(resource =>
    resource.kind === 'url' ? !!path.urlPrefix && resource.url.startsWith(path.urlPrefix)
      : resource.kind === 'document' && resource.service === path.service));
}

function knownPath(c: TaskContext, part: MapPartitionRun, target?: string): ReadPrerequisitePath | undefined {
  const paths = partitionReadPaths(c, part.partitionId).filter(path => path.available !== false
    && (!target || path.kind !== 'cli' || localEnabled(c.config, target)));
  const bindings = new Map(paths.map(path => [path.key, path]));
  return bindings.size === 1 ? bindings.values().next().value : undefined;
}

function validatingOwner(c: TaskContext, key: string) {
  const owner = c.intents.find(work => work.id === stateFor(c, key)?.owner);
  return owner && currentPartition(c, owner) && ['inflight', 'pending', 'uncertain'].includes(owner.status) ? owner : undefined;
}

export function partitionReadPathProblem(c: TaskContext, work: Intent, key: string, at: number): string | null {
  if (!currentPartition(c, work)) return null;
  const state = stateFor(c, key);
  if (state?.status === 'exhausted') return 'READ_PREREQUISITE_EXHAUSTED';
  if (state?.status === 'waiting') return work.readPrerequisiteRetry?.key === key && work.readPrerequisiteRetry.status === 'probing'
    && state.owner === work.id && state.retryAt! <= at ? null : 'READ_PREREQUISITE_WAIT';
  if (state?.status === 'validating' && validatingOwner(c, key) && state.owner !== work.id)
    return 'READ_PREREQUISITE_WAIT';
  return null;
}

export function partitionReadDispatchProblem(c: TaskContext, part: MapPartitionRun, at: number, target?: string): string | null {
  const path = knownPath(c, part, target);
  if (!path) return null;
  const state = stateFor(c, path.key);
  if (state?.status === 'exhausted') return 'READ_PREREQUISITE_EXHAUSTED';
  if (state?.status === 'waiting') return 'READ_PREREQUISITE_WAIT';
  if (path.kind !== 'cli' || path.executable !== 'yuque' || path.pilot === false) return null;
  if (state?.status === 'ready' && state.readyUntil! > at) return null;
  if (state?.status === 'validating' && validatingOwner(c, path.key)) return 'READ_PREREQUISITE_WAIT';
  return c.discussion!.mapReduce!.queue!.some(peer => peer !== part && peer.status === 'running' && knownPath(c, peer, peer.target)?.key === path.key)
    ? 'READ_PREREQUISITE_WAIT' : null;
}

export function readPrerequisiteFailureReason(c: TaskContext, key: string): string {
  const kind = stateFor(c, key)?.kind;
  return kind === 'device_authorization' || key.startsWith('cli:')
    ? '语雀设备授权未就绪，无法确认当前读取路径'
    : kind === 'rate_limited' ? '读取路径仍受 Web 配额限流'
      : '读取路径的共用网关或出口仍不可用';
}

function releaseReadPrerequisiteRetry(work: Intent, key: string): void {
  if (work.readPrerequisiteRetry?.key !== key) return;
  if (canReuseReadPrerequisiteClaim(work)) work.readPrerequisiteRetry.status = 'waiting';
  else delete work.readPrerequisiteRetry;
}

export function exhaustedReadPrerequisite(c: TaskContext, part: MapPartitionRun, at: number): string | undefined {
  const work = c.intents.find(item => item.id === part.workId);
  if (part.status === 'queued') {
    const path = knownPath(c, part);
    if (path && partitionReadDispatchProblem(c, part, at) === 'READ_PREREQUISITE_EXHAUSTED')
      return readPrerequisiteFailureReason(c, path.key);
  }
  if (readPrerequisiteDeferred(work) && stateFor(c, work!.readPrerequisiteRetry!.key)?.status === 'exhausted')
    return readPrerequisiteFailureReason(c, work!.readPrerequisiteRetry!.key);
}

export function observeReadPrerequisite(c: TaskContext, work: Intent, observation: ReadPrerequisiteObservation, at: number): void {
  if (!currentPartition(c, work)) return;
  const { key, kind, operationId } = observation, state = stateFor(c, key);
  if (kind === 'unconfirmed') {
    if (state?.owner === work.id && (state.status === 'validating'
      || state.status === 'waiting' && work.readPrerequisiteRetry?.key === key && work.readPrerequisiteRetry.status === 'probing')) {
      if (state.failedAt === undefined) removeState(c, key);
      else saveState(c, { key, status: 'unverified', ...previousFailure(state) });
      releaseReadPrerequisiteRetry(work, key);
    }
    return;
  }
  if (kind === 'ready') {
    saveState(c, { key, status: 'ready', readyUntil: at + readinessLifetimeMs, ...previousFailure(state) });
    releaseReadPrerequisiteRetry(work, key);
    return;
  }
  if (state?.status === 'exhausted') return;
  const retry = work.readPrerequisiteRetry;
  if (state?.status === 'waiting' && retry?.key === key && retry.status === 'probing' && state.owner === work.id) {
    saveState(c, { key, status: 'exhausted', kind, failedAt: at, ...(operationId ? { failureOperationId: operationId } : {}) });
    if (work.status === 'pending') retry.status = 'waiting';
    return;
  }
  if (state?.status === 'waiting') {
    const retryAfter = at + (observation.retryAfterMs ?? 0);
    if (Number.isSafeInteger(retryAfter) && retryAfter > state.retryAt!) state.retryAt = retryAfter;
    return;
  }
  const retryAt = at + (kind === 'device_authorization' ? deviceRetryMs : observation.retryAfterMs ?? deviceRetryMs);
  if (!Number.isSafeInteger(retryAt)) return;
  saveState(c, { key, status: 'waiting', owner: work.id, retryAt, kind, failedAt: at,
    ...(operationId ? { failureOperationId: operationId } : {}) });
  work.readPrerequisiteRetry = { key, status: 'waiting', deferredAt: at,
    ...(key.startsWith('cli:') && operationId ? { probeOperationId: operationId } : {}),
    ...(observation.webRequest ? { webRequest: structuredClone(observation.webRequest) } : {}) };
}

export function observeLocalReadPrerequisite(c: TaskContext, work: Intent, operation: LocalOperation, at: number): void {
  const observation = operation.result?.data.readPrerequisite;
  if (operation.action.type !== 'runCli' || !['succeeded', 'failed'].includes(operation.status)
    || !validReadPrerequisiteObservation(observation) || !observation.key.startsWith('cli:') || observation.operationId !== undefined
    || observation.kind === 'rate_limited' || observation.kind === 'gateway_unavailable'
    || observation.kind === 'ready' && operation.status !== 'succeeded'
    || observation.kind === 'device_authorization' && (operation.status !== 'failed' || operation.startedAt === undefined)) return;
  observeReadPrerequisite(c, work, { ...observation, operationId: operation.id }, at);
}

export function releaseRefusedReadPrerequisite(c: TaskContext, work: Intent, operation: LocalOperation, at: number): void {
  const key = work.readPrerequisiteClaimKey;
  if (key && operation.action.type === 'runCli' && operation.action.executable === 'yuque' && operation.action.args[0] === 'show'
    && operation.action.args[1] === 'doc' && operation.startedAt === undefined
    && ['HOST_APPROVAL_DENIED', 'HOST_APPROVAL_EXPIRED', 'HOST_APPROVAL_STALE'].includes(operation.result?.code ?? ''))
    observeReadPrerequisite(c, work, { key, kind: 'unconfirmed' }, at);
}

type PathEvent = Extract<TaskEvent, { type: 'READ_PREREQUISITE_CLAIM' | 'READ_PREREQUISITE_DEFER' }>;
export function readPrerequisiteEventProblem(c: TaskContext, e: PathEvent): string | null {
  const work = c.intents.find(item => item.id === e.intentId);
  if (!work || work.status !== 'inflight' || !currentPartition(c, work)) return 'READ_PREREQUISITE_UNAVAILABLE';
  if (work.attempt !== e.attempt || e.fence?.epoch !== c.epoch || e.fence?.goalVersion !== c.goalVersion) return 'STALE_ATTEMPT';
  if (!validPathKey(e.key)) return 'INVALID_READ_PREREQUISITE_PATH';
  if (work.deadline !== null && e.at >= work.deadline || e.at >= processingWindow(c).hardDeadline) return 'WORK_EXPIRED';
  const problem = partitionReadPathProblem(c, work, e.key, e.at);
  if (e.type === 'READ_PREREQUISITE_CLAIM') return problem;
  if (localUnsettled(work) || work.toolLoop?.pending) return 'LOCAL_OPERATION_PENDING';
  return problem === 'READ_PREREQUISITE_WAIT' ? null : problem;
}

export function applyReadPrerequisiteEvent(c: TaskContext, e: PathEvent): void {
  const work = c.intents.find(item => item.id === e.intentId)!;
  const state = stateFor(c, e.key);
  if (e.type === 'READ_PREREQUISITE_CLAIM') {
    work.readPrerequisiteClaimKey = e.key;
    if (state?.status !== 'waiting' && !(state?.status === 'ready' && state.readyUntil! > e.at))
      saveState(c, { key: e.key, status: 'validating', owner: work.id, ...previousFailure(state) });
    return;
  }
  if (work.readPrerequisiteRetry?.key !== e.key)
    work.readPrerequisiteRetry = { key: e.key, status: 'waiting', deferredAt: e.at };
  else work.readPrerequisiteRetry.status = 'waiting';
  work.status = 'pending';
}

export function readPrerequisiteDeferred(work: Intent | undefined): boolean {
  return work?.status === 'pending' && work.readPrerequisiteRetry?.status === 'waiting';
}

function probeAllowed(c: TaskContext, work: Intent, state: ReadPrerequisiteState, at: number): boolean {
  return (work.deadline === null || at < work.deadline) && state.retryAt! <= at
    && (state.key.startsWith('cli:') ? localEnabled(c.config, work.target) : c.config.webTools?.enabled !== false)
    && (work.readPrerequisiteRetry?.charged || c.usage.retries < c.config.limits.retries)
    && (canReuseReadPrerequisiteClaim(work) || !requestBudgetProblem(c, work));
}

export function canReuseReadPrerequisiteClaim(work: Intent): boolean {
  return work.readPrerequisiteRetry?.charged === true && work.requestCount === 0;
}

export function readPrerequisiteClaimProblem(c: TaskContext, work: Intent, at: number): string | null {
  if (!readPrerequisiteDeferred(work)) return null;
  const retry = work.readPrerequisiteRetry!, state = stateFor(c, retry.key);
  if (!state || state.status === 'ready' || state.status === 'unverified') return null;
  if (state.status === 'exhausted') return 'READ_PREREQUISITE_EXHAUSTED';
  if (state.status === 'validating') return validatingOwner(c, retry.key) ? 'READ_PREREQUISITE_WAIT' : null;
  if (state.owner !== work.id || !probeAllowed(c, work, state, at)) return 'READ_PREREQUISITE_WAIT';
  const plan = c.discussion!.mapReduce!;
  return mapNetworkSlots(c, plan.queue!) >= plan.concurrency! ? 'WORK_BUSY' : null;
}

export function claimReadPrerequisiteWork(c: TaskContext, work: Intent, at: number): void {
  if (!readPrerequisiteDeferred(work)) return;
  const retry = work.readPrerequisiteRetry!, state = stateFor(c, retry.key);
  if (work.readProgress?.lastAdvancedAt !== undefined)
    work.readProgress.lastAdvancedAt += Math.max(0, at - retry.deferredAt);
  if (state?.status !== 'waiting') { delete work.readPrerequisiteRetry; return; }
  retry.status = 'probing';
  if (!retry.charged) { c.usage.retries++; retry.charged = true; }
}

export function consumeReadPrerequisiteClaim(work: Intent, e: Extract<TaskEvent, { type: 'CONSUME' }>): void {
  const retry = work.readPrerequisiteRetry;
  if (retry?.status === 'waiting' && retry.charged) delete work.readPrerequisiteRetry;
  if (retry?.status === 'probing' && retry.webRequest?.type === e.capability) retry.probeRequestId = e.id;
}

export function recoverReadPrerequisiteWork(c: TaskContext, work: Intent, at: number): void {
  const retry = work.readPrerequisiteRetry;
  if (retry?.status !== 'probing' || localUnsettled(work)) return;
  const state = stateFor(c, retry.key);
  if (retry.probeRequestId && state?.status === 'waiting')
    saveState(c, { key: retry.key, status: 'exhausted', ...previousFailure(state) });
  retry.status = 'waiting';
  retry.deferredAt = at;
}

export function replaceReadPrerequisitePaths(c: TaskContext, paths: ReadPrerequisitePath[]): void {
  const current = new Set(paths.map(path => path.key));
  const removed = (c.readingPaths ?? []).filter(path => !current.has(path.key));
  c.readingPaths = structuredClone(paths);
  for (const path of removed) {
    const state = stateFor(c, path.key);
    if (!state) continue;
    const work = c.intents.find(item => item.id === state.owner);
    if (work && localPhysicalPending(work)) continue;
    removeState(c, path.key);
    for (const item of c.intents) if (item.readPrerequisiteRetry?.key === path.key) delete item.readPrerequisiteRetry;
  }
}

export function readPrerequisiteResumeTargets(c: TaskContext, at: number): Set<string> {
  return new Set(c.intents.filter(work => readPrerequisiteDeferred(work) && currentPartition(c, work)
    && workLaneAvailable(c, work) && !readPrerequisiteClaimProblem(c, work, at)).map(work => work.target));
}

export function readPrerequisiteWakeTimes(c: TaskContext, at: number): number[] {
  if (c.stopped || c.outcome !== null || taskHumanGate(c)) return [];
  return states(c).flatMap(state => {
    if (state.status !== 'waiting') return [];
    const work = c.intents.find(item => item.id === state.owner);
    if (!work || !currentPartition(c, work) || !readPrerequisiteDeferred(work)) return [];
    return state.retryAt! > at || workLaneAvailable(c, work) && !readPrerequisiteClaimProblem(c, work, at)
      || readPrerequisiteNeedsSweep(c, at) ? [state.retryAt!] : [];
  });
}

export function readPrerequisiteNeedsSweep(c: TaskContext, at: number): boolean {
  if (c.stopped || c.outcome !== null || taskHumanGate(c)) return false;
  return states(c).some(state => {
    if (state.status !== 'waiting') return state.status === 'validating' && !validatingOwner(c, state.key);
    const owner = c.intents.find(work => work.id === state.owner);
    return !owner || !currentPartition(c, owner) || ['done', 'cancelled'].includes(owner.status)
      || readPrerequisiteDeferred(owner) && state.retryAt! <= at && !probeAllowed(c, owner, state, at);
  });
}

export function sweepReadPrerequisites(c: TaskContext, at: number): void {
  if (c.stopped || c.outcome !== null || taskHumanGate(c)) return;
  for (const state of states(c)) {
    if (state.status === 'validating' && !validatingOwner(c, state.key)) {
      if (state.failedAt === undefined) removeState(c, state.key);
      else saveState(c, { key: state.key, status: 'unverified', ...previousFailure(state) });
    }
    if (state.status !== 'waiting') continue;
    const owner = c.intents.find(work => work.id === state.owner);
    if (!owner || !currentPartition(c, owner) || ['done', 'cancelled'].includes(owner.status)
      || readPrerequisiteDeferred(owner) && state.retryAt! <= at && !probeAllowed(c, owner, state, at))
      saveState(c, { key: state.key, status: 'exhausted', ...previousFailure(state) });
  }
}
