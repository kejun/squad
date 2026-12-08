import type { LocalOperation } from '../local-operation.js';
import { localPhysicalPending, localUnsettled } from '../local-operation-state.js';
import type { Intent, TaskContext, TaskEvent } from '../types.js';
import { schedulingState } from './map-scheduling-state.js';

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
export type ReadPrerequisiteState = {
  key: string;
  kind?: FailureKind;
  failedAt?: number;
  failureOperationId?: string;
} & (
  | { status: 'unverified' | 'exhausted'; owner?: never; retryAt?: never; readyUntil?: never }
  | { status: 'validating'; owner: string; retryAt?: never; readyUntil?: never }
  | { status: 'waiting'; owner: string; retryAt: number; readyUntil?: never }
  | { status: 'ready'; owner?: never; retryAt?: never; readyUntil: number }
);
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

export function readPrerequisiteStates(c: TaskContext): ReadPrerequisiteState[] {
  return c.discussion?.mapReduce?.scheduling?.readPrerequisites ?? [];
}

export function readPrerequisiteStateFor(c: TaskContext, key: string) {
  return readPrerequisiteStates(c).find(item => item.key === key);
}

export function readPrerequisiteFailure(c: TaskContext, key: string): { at: number; operationId?: string } | undefined {
  const failure = readPrerequisiteStateFor(c, key);
  if (failure?.failedAt === undefined) return;
  return { at: failure.failedAt, ...(failure.failureOperationId ? { operationId: failure.failureOperationId } : {}) };
}

function saveState(c: TaskContext, state: ReadPrerequisiteState): void {
  const scheduling = schedulingState(c);
  scheduling.readPrerequisites = [...readPrerequisiteStates(c).filter(item => item.key !== state.key), state];
}

function removeState(c: TaskContext, key: string): void {
  schedulingState(c).readPrerequisites = readPrerequisiteStates(c).filter(item => item.key !== key);
}

function previousFailure(state: ReadPrerequisiteState | undefined) {
  return { ...(state?.kind ? { kind: state.kind } : {}), ...(state?.failedAt === undefined ? {} : { failedAt: state.failedAt }),
    ...(state?.failureOperationId ? { failureOperationId: state.failureOperationId } : {}) };
}

export function currentReadPartition(c: TaskContext, work: Intent): boolean {
  return !c.stopped && c.outcome === null && !c.resilience?.frozen && work.replay === 'safe' && work.kind === 'assistance'
    && work.epoch === c.epoch && work.goalVersion === c.goalVersion && work.discussionId === c.discussion?.id
    && c.discussion?.status === 'collecting' && !!c.discussion.mapReduce?.queue?.some(part =>
      part.workId === work.id && ['running', 'uncertain'].includes(part.status));
}

export function readPrerequisiteValidatingOwner(c: TaskContext, key: string) {
  const owner = c.intents.find(work => work.id === readPrerequisiteStateFor(c, key)?.owner);
  return owner && currentReadPartition(c, owner) && ['inflight', 'pending', 'uncertain'].includes(owner.status) ? owner : undefined;
}

export function partitionReadPathProblem(c: TaskContext, work: Intent, key: string, at: number): string | null {
  if (!currentReadPartition(c, work)) return null;
  const state = readPrerequisiteStateFor(c, key);
  if (state?.status === 'exhausted') return 'READ_PREREQUISITE_EXHAUSTED';
  if (state?.status === 'waiting') return work.readPrerequisiteRetry?.key === key && work.readPrerequisiteRetry.status === 'probing'
    && state.owner === work.id && state.retryAt <= at ? null : 'READ_PREREQUISITE_WAIT';
  if (state?.status === 'validating' && readPrerequisiteValidatingOwner(c, key) && state.owner !== work.id)
    return 'READ_PREREQUISITE_WAIT';
  return null;
}

export function readPrerequisiteFailureReason(c: TaskContext, key: string): string {
  const kind = readPrerequisiteStateFor(c, key)?.kind;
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

export function observeReadPrerequisite(c: TaskContext, work: Intent, observation: ReadPrerequisiteObservation, at: number): void {
  if (!currentReadPartition(c, work)) return;
  const { key, kind, operationId } = observation, state = readPrerequisiteStateFor(c, key);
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
    if (Number.isSafeInteger(retryAfter) && retryAfter > state.retryAt) state.retryAt = retryAfter;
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
export function readPrerequisiteEventProblem(c: TaskContext, e: PathEvent, hardDeadline: number): string | null {
  const work = c.intents.find(item => item.id === e.intentId);
  if (!work || work.status !== 'inflight' || !currentReadPartition(c, work)) return 'READ_PREREQUISITE_UNAVAILABLE';
  if (work.attempt !== e.attempt || e.fence?.epoch !== c.epoch || e.fence?.goalVersion !== c.goalVersion) return 'STALE_ATTEMPT';
  if (!validPathKey(e.key)) return 'INVALID_READ_PREREQUISITE_PATH';
  if (work.deadline !== null && e.at >= work.deadline || e.at >= hardDeadline) return 'WORK_EXPIRED';
  const problem = partitionReadPathProblem(c, work, e.key, e.at);
  if (e.type === 'READ_PREREQUISITE_CLAIM') return problem;
  if (localUnsettled(work) || work.toolLoop?.pending) return 'LOCAL_OPERATION_PENDING';
  return problem === 'READ_PREREQUISITE_WAIT' ? null : problem;
}

export function applyReadPrerequisiteEvent(c: TaskContext, e: PathEvent): void {
  const work = c.intents.find(item => item.id === e.intentId)!;
  const state = readPrerequisiteStateFor(c, e.key);
  if (e.type === 'READ_PREREQUISITE_CLAIM') {
    work.readPrerequisiteClaimKey = e.key;
    if (state?.status !== 'waiting' && !(state?.status === 'ready' && state.readyUntil > e.at))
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

export function canReuseReadPrerequisiteClaim(work: Intent): boolean {
  return work.readPrerequisiteRetry?.charged === true && work.requestCount === 0;
}

export function claimReadPrerequisiteWork(c: TaskContext, work: Intent, at: number): void {
  if (!readPrerequisiteDeferred(work)) return;
  const retry = work.readPrerequisiteRetry!, state = readPrerequisiteStateFor(c, retry.key);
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
  const state = readPrerequisiteStateFor(c, retry.key);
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
    const state = readPrerequisiteStateFor(c, path.key);
    if (!state) continue;
    const work = c.intents.find(item => item.id === state.owner);
    if (work && localPhysicalPending(work)) continue;
    removeState(c, path.key);
    for (const item of c.intents) if (item.readPrerequisiteRetry?.key === path.key) delete item.readPrerequisiteRetry;
  }
}

/** The scheduler supplies current capacity and authorization policy. The state owner decides how stale routes settle. */
export function readPrerequisiteSweep(c: TaskContext, at: number,
  canProbe: (work: Intent, state: Extract<ReadPrerequisiteState, { status: 'waiting' }>) => boolean) {
  return readPrerequisiteStates(c).flatMap((state): { key: string; next?: ReadPrerequisiteState }[] => {
    if (state.status === 'validating' && !readPrerequisiteValidatingOwner(c, state.key)) {
      return state.failedAt === undefined ? [{ key: state.key }]
        : [{ key: state.key, next: { key: state.key, status: 'unverified', ...previousFailure(state) } }];
    }
    if (state.status !== 'waiting') return [];
    const owner = c.intents.find(work => work.id === state.owner);
    if (!owner || !currentReadPartition(c, owner) || ['done', 'cancelled'].includes(owner.status)
      || readPrerequisiteDeferred(owner) && state.retryAt <= at && !canProbe(owner, state)) {
      return [{ key: state.key, next: { key: state.key, status: 'exhausted', ...previousFailure(state) } }];
    }
    return [];
  });
}

export function applyReadPrerequisiteSweep(c: TaskContext, changes: ReturnType<typeof readPrerequisiteSweep>) {
  for (const { key, next } of changes) {
    if (next) saveState(c, next);
    else removeState(c, key);
  }
}
