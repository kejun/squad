import type { Intent, TaskContext, TaskEvent } from '../types.js';
import { observeReadPrerequisite, validReadPrerequisiteObservation, type WebReadProbe } from './read-prerequisite.js';

export interface ToolLoopCall { fingerprint: string; readOnly: boolean; exploratory?: true }
export interface SavedWebPage { evidenceId: string; start: number; end: number }
export interface WebReadPrerequisite {
  key: string; kind: 'rate_limited' | 'gateway_unavailable' | 'ready' | 'unconfirmed';
  retryAfterMs?: number; operationId: string; webRequest?: WebReadProbe;
}
export interface ToolLoopObservation {
  digest: string;
  similarity?: { facts: string; vector: [feature: number, weight: number][] };
  useful: boolean;
  progress?: boolean;
  /** A recognized failure or refusal handled by a tool-specific recovery rule. */
  managedFailure?: true;
  /** An authorized alternate can still advance a stalled evidence read. */
  evidenceAlternate?: true;
  savedWebPage?: SavedWebPage;
  webPrerequisite?: WebReadPrerequisite;
}
export type ToolLoopFinalization = 'toolCallRepeated' | 'toolCallOscillation' | 'toolCallStalled';
export type ToolLoopEvent = { intentId: string; attempt: number; callId: string } & (
  { type: 'ADMIT_TOOL_CALL'; call: ToolLoopCall } | { type: 'OBSERVE_TOOL_CALL'; observation: ToolLoopObservation }
);

interface ToolLoopRecord { call: ToolLoopCall; observation?: ToolLoopObservation }
export interface ToolLoopState {
  sequence: number;
  pending?: { callId: string; attempt: number; call: ToolLoopCall };
  history: ToolLoopRecord[];
  noProgress: number;
  stopReason?: ToolLoopFinalization;
}

const maxPatternPeriod = 4;
const historyLimit = 2 * maxPatternPeriod;
const noProgressLimit = 8;
const sha256 = /^[a-f0-9]{64}$/;
const digest = (value: unknown): value is string => typeof value === 'string' && sha256.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function validCall(value: unknown): value is ToolLoopCall {
  return record(value) && Object.keys(value).every(key => ['fingerprint', 'readOnly', 'exploratory'].includes(key))
    && digest(value.fingerprint) && typeof value.readOnly === 'boolean'
    && (value.exploratory === undefined || value.exploratory === true && value.readOnly);
}

function validSimilarity(value: unknown): value is NonNullable<ToolLoopObservation['similarity']> {
  if (!record(value) || Object.keys(value).some(key => key !== 'facts' && key !== 'vector') || !digest(value.facts)
    || !Array.isArray(value.vector) || value.vector.length === 0 || value.vector.length > 64) return false;
  let previous = -1;
  for (const pair of value.vector) {
    if (!Array.isArray(pair) || pair.length !== 2) return false;
    const [feature, weight] = pair as unknown[];
    if (typeof feature !== 'number' || !Number.isSafeInteger(feature) || feature <= previous || feature > 0xffff_ffff
      || typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0 || weight > 65_535) return false;
    previous = feature;
  }
  return true;
}

function validSavedWebPage(value: unknown): value is SavedWebPage {
  return record(value) && Object.keys(value).every(key => ['evidenceId', 'start', 'end'].includes(key))
    && typeof value.evidenceId === 'string' && !!value.evidenceId
    && typeof value.start === 'number' && Number.isSafeInteger(value.start) && value.start >= 0
    && typeof value.end === 'number' && Number.isSafeInteger(value.end) && value.end > value.start;
}

function validObservation(value: unknown): value is ToolLoopObservation {
  return record(value) && Object.keys(value).every(key => ['digest', 'similarity', 'useful', 'progress', 'managedFailure', 'evidenceAlternate', 'savedWebPage', 'webPrerequisite'].includes(key))
    && digest(value.digest) && typeof value.useful === 'boolean'
    && (value.progress === undefined || typeof value.progress === 'boolean')
    && (value.managedFailure === undefined || value.managedFailure === true && !value.useful && value.progress !== true)
    && (value.evidenceAlternate === undefined || value.evidenceAlternate === true && !value.useful && value.progress !== true)
    && (value.savedWebPage === undefined || value.managedFailure === undefined && validSavedWebPage(value.savedWebPage))
    && (value.similarity === undefined || validSimilarity(value.similarity));
}

function validWebReadPrerequisite(c: TaskContext, work: Intent, observation: ToolLoopObservation): boolean {
  const fact = observation.webPrerequisite;
  if (fact === undefined) return true;
  if (!validReadPrerequisiteObservation(fact) || typeof fact.operationId !== 'string'
    || !['rate_limited', 'gateway_unavailable', 'ready', 'unconfirmed'].includes(fact.kind)) return false;
  const tool = fact.key.split(':', 1)[0];
  const prefix = `request:${work.id}:${work.attempt}:`;
  const request = fact.operationId.startsWith(prefix) && /^(web_search|web_fetch):[1-9][0-9]{0,8}$/.exec(fact.operationId.slice(prefix.length));
  if (!request || tool !== request[1] && tool !== 'web_egress'
    || !c.trace.some(item => item.event === 'CONSUME' && item.detail === fact.operationId && !!item.webRoute)) return false;
  if (fact.kind === 'ready' || fact.kind === 'unconfirmed') {
    const probe = work.readPrerequisiteRetry;
    return fact.webRequest === undefined && fact.retryAfterMs === undefined && probe?.status === 'probing'
      && probe.key === fact.key && probe.probeRequestId === fact.operationId;
  }
  const invocation = fact.webRequest;
  return observation.managedFailure === true && invocation !== undefined && invocation.type === request[1] && validWebReadProbe(invocation);
}

function validWebReadProbe(probe: WebReadProbe): boolean {
  if (Object.keys(probe).some(key => key !== 'type' && key !== 'input') || !record(probe.input)) return false;
  if (probe.type === 'web_search') {
    const { query, limit } = probe.input;
    return Object.keys(probe.input).every(key => key === 'query' || key === 'limit')
      && typeof query === 'string' && query.length > 0 && query.length <= 1024
      && typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 && limit <= 5;
  }
  const { url, offset, format } = probe.input;
  return Object.keys(probe.input).every(key => key === 'url' || key === 'offset' || key === 'format')
    && typeof url === 'string' && url.length > 0 && url.length <= 2000
    && typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 && (format === 'auto' || format === 'raw');
}

export function nextToolCallId(work: Intent): string {
  return `${work.id}:tool-call:${(work.toolLoop?.sequence ?? 0) + 1}`;
}

export function toolLoopEventProblem(c: TaskContext, e: TaskEvent & ToolLoopEvent): string | null {
  const work = c.intents.find(item => item.id === e.intentId);
  if (c.stopped) return 'STOPPED';
  if (c.outcome !== null || work?.status !== 'inflight') return 'WORK_NOT_INFLIGHT';
  if (!e.fence || e.fence.epoch !== work.epoch || e.fence.goalVersion !== work.goalVersion
    || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion) return 'STALE_FENCE';
  if (work.attempt !== e.attempt) return 'STALE_ATTEMPT';
  if (!['owner', 'assistance', 'facilitator', 'check', 'tool'].includes(work.kind)) return 'TOOL_CALL_NOT_ALLOWED';
  if (e.type === 'ADMIT_TOOL_CALL') {
    if (work.toolLoop?.pending) return 'TOOL_CALL_PENDING';
    if (e.callId !== nextToolCallId(work) || !validCall(e.call)) return 'INVALID_TOOL_CALL';
  } else {
    const active = work.toolLoop?.pending;
    if (!active || active.callId !== e.callId || active.attempt !== e.attempt) return 'TOOL_CALL_NOT_PENDING';
    if (!validObservation(e.observation) || !active.call.readOnly && e.observation.webPrerequisite
      || !validWebReadPrerequisite(c, work, e.observation)) return 'INVALID_TOOL_OBSERVATION';
  }
  return null;
}

/** Sparse cosine is compared only for equal critical facts and comparison context. */
function similarOutput(a: ToolLoopObservation, b: ToolLoopObservation): boolean {
  if (a.digest === b.digest) return true;
  if (!a.similarity || !b.similarity || a.similarity.facts !== b.similarity.facts) return false;
  const left = a.similarity.vector, right = b.similarity.vector;
  let i = 0, j = 0, dot = 0;
  while (i < left.length && j < right.length) {
    const [feature, weight] = left[i]!;
    const [otherFeature, otherWeight] = right[j]!;
    if (feature === otherFeature) { dot += weight * otherWeight; i++; j++; }
    else if (feature < otherFeature) i++;
    else j++;
  }
  if (dot === 0) return false;
  const norm2 = (vector: typeof left) => vector.reduce((sum, [, weight]) => sum + weight ** 2, 0);
  return dot / Math.sqrt(norm2(left) * norm2(right)) >= 0.90;
}

function recurrence(history: readonly ToolLoopRecord[]): ToolLoopFinalization | undefined {
  let start = history.length;
  while (start > 0 && history[start - 1]!.observation) start--;
  const settled = history.slice(start);
  const latest = settled.at(-1)?.call;
  if (!latest) return;
  const limit = latest.readOnly ? 2 : 3;
  if (settled.length >= limit && settled.slice(-limit).every(item => item.call.fingerprint === latest.fingerprint
    && item.call.readOnly === latest.readOnly && !item.observation?.managedFailure)) return 'toolCallRepeated';
  for (let period = 2; period <= maxPatternPeriod && settled.length >= period * 2; period++) {
    const recent = settled.slice(-period * 2);
    const pattern = recent.slice(0, period);
    if (new Set(pattern.map(item => item.call.fingerprint)).size <= 1) continue;
    if (pattern.every((item, index) => {
      const next = recent[index + period]!;
      return item.call.fingerprint === next.call.fingerprint
        && (!next.call.exploratory || !next.observation!.useful || similarOutput(item.observation!, next.observation!));
    })) return 'toolCallOscillation';
  }
}

function append(state: ToolLoopState, item: ToolLoopRecord): void {
  state.history.push(item);
  if (state.history.length > historyLimit) state.history.shift();
  if (state.noProgress >= noProgressLimit) state.stopReason ??= 'toolCallStalled';
}

export function applyToolLoopEvent(work: Intent, e: TaskEvent & ToolLoopEvent, verifiedProgress = false, c?: TaskContext): void {
  const state = work.toolLoop ??= { sequence: 0, history: [], noProgress: 0 };
  if (e.type === 'ADMIT_TOOL_CALL') {
    state.sequence++;
    state.pending = { callId: e.callId, attempt: e.attempt, call: { ...e.call } };
    return;
  }
  const item = { call: state.pending!.call, observation: structuredClone(e.observation) };
  if (verifiedProgress) item.observation.progress = true;
  delete state.pending;
  if (c && e.observation.webPrerequisite) observeReadPrerequisite(c, work, e.observation.webPrerequisite, e.at);
  if (state.stopReason) return;
  if (item.observation.progress) {
    state.noProgress = 0;
    state.history = [item];
    return;
  }
  const novel = item.observation.useful && !state.history.some(prior =>
    prior.observation?.useful && similarOutput(prior.observation, item.observation));
  // Search results help choose a source. A changing result list alone does not verify one.
  state.noProgress = novel && !item.call.exploratory ? 0 : state.noProgress + 1;
  append(state, item);
  if (item.observation.evidenceAlternate || novel && item.call.exploratory) return;
  const progressIndex = state.history.findIndex(prior => prior.observation?.progress === true);
  const pattern = recurrence(state.history.slice(progressIndex + 1));
  if (pattern) state.stopReason = pattern;
}

/** An abandoned permit contributed no usable result. It cannot authorize another attempt's I/O. */
export function retireToolLoopAdmission(work: Intent): void {
  const state = work.toolLoop;
  if (!state?.pending || state.pending.attempt >= work.attempt) return;
  const { call } = state.pending;
  delete state.pending;
  if (!state.stopReason) {
    state.noProgress++;
    append(state, { call });
  }
}
