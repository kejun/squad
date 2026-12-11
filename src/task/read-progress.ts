import type { LocalAction, LocalOperation } from '../local-operation.js';
import { sameResourceIdentity, verifiedResourceAcquisition, type HostAcquisition } from '../resource-acquisition.js';
import type { Intent, TaskContext } from '../types.js';
import { evidenceSource, inheritedEvidencePages, isEvidenceReadStalled, workspaceTextSnapshot, type EvidenceStream } from './evidence.js';
import type { SavedWebPage, ToolLoopFinalization } from './tool-loop.js';

export const readExplorationLimit = 8;
export const readStallMs = 90_000;
export const evidencePageStallLimit = 2;
export type ReadProtocolFailure = 'evidenceProtocol' | 'toolRequestRejected';
export type ReadFinalizationReason = 'coverageComplete' | 'duplicateRead' | 'coverageStalled' | 'deadline' | ReadProtocolFailure | ToolLoopFinalization;
export interface ReadFinalization {
  reason: ReadFinalizationReason;
  requestUsed: boolean;
}
export interface ReadProgress {
  operationsWithoutProgress?: number;
  duplicateOutputs: number;
  lastAdvancedAt?: number;
  advances?: number;
  evidencePageStall?: { sourceOperationId: string; stream: EvidenceStream; count: number };
  webPageCoverage?: Coverage[];
  scopeComplete?: true;
  finalization?: ReadFinalization;
}

function tracksReads(work: Intent): boolean {
  return ['owner', 'assistance', 'facilitator', 'check'].includes(work.kind) && work.payload.resultAggregation !== 'group';
}

function readProgress(work: Intent): ReadProgress {
  return work.readProgress ??= { duplicateOutputs: 0 };
}

export function activateReadProgress(work: Intent, at: number, action?: LocalAction): void {
  if (!tracksReads(work)) return;
  if (action ? action.type === 'readEvidence' || action.type === 'readWorkspaceText'
    : work.kind === 'assistance' && (work.evidenceRefs?.length || (work.payload.resourceRequirements as unknown[] | undefined)?.length)) {
    readProgress(work).lastAdvancedAt ??= at;
  }
}

/** Automatically delegating the same assigned source set cannot reopen a closed read scope. */
export function inheritClosedReadScope(c: TaskContext, work: Intent): void {
  if (work.kind !== 'assistance' || !work.evidenceRefs?.length) return;
  const help = c.assists.find(item => item.id === work.payload.requestId);
  if (!help || help.retryOf) return;
  const refs = new Set(work.evidenceRefs);
  const previous = c.intents.find(candidate => candidate.kind === 'assistance' && candidate.status === 'done'
    && candidate.epoch === work.epoch && candidate.goalVersion === work.goalVersion && candidate.readProgress?.finalization
    && candidate.evidenceRefs?.length === refs.size && candidate.evidenceRefs.every(ref => refs.has(ref)));
  if (!previous?.readProgress?.finalization) return;
  work.readProgress = structuredClone(previous.readProgress);
  work.readProgress.finalization!.requestUsed = true;
}

export function countReadOperation(work: Intent): void {
  const progress = work.readProgress;
  if (progress?.lastAdvancedAt !== undefined && !progress.finalization)
    progress.operationsWithoutProgress = (progress.operationsWithoutProgress ?? 0) + 1;
}

export function readStallDeadline(work: Intent): number | undefined {
  const lastAdvancedAt = work.readProgress?.lastAdvancedAt;
  return lastAdvancedAt === undefined ? undefined : lastAdvancedAt + readStallMs;
}

export function readFinalizationReason(work: Intent, at: number): ReadFinalizationReason | undefined {
  const progress = work.readProgress;
  if (progress?.finalization) return progress.finalization.reason;
  if (progress?.scopeComplete) return 'coverageComplete';
  if (work.toolLoop?.stopReason) return work.toolLoop.stopReason;
  if (!progress) return;
  if (progress.duplicateOutputs >= 2) return 'duplicateRead';
  if ((progress.operationsWithoutProgress ?? 0) >= readExplorationLimit) return 'coverageStalled';
  const deadline = readStallDeadline(work);
  if (deadline !== undefined && at >= deadline) return 'deadline';
}

export function beginReadFinalization(work: Intent, at: number, protocolFailure?: ReadProtocolFailure): void {
  const reason = readFinalizationReason(work, at) ?? protocolFailure;
  if (reason) readProgress(work).finalization ??= { reason, requestUsed: false };
}

export function readProgressWake(work: Intent, at: number): number | undefined {
  if (work.status !== 'inflight' || work.readProgress?.finalization) return;
  if (readFinalizationReason(work, at)) return at;
  return readStallDeadline(work);
}

interface Coverage { sourceId: string; sourceVersion: string; start: number; end: number }
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function coverage(operation: LocalOperation): Coverage | undefined {
  const result = operation.result;
  if (operation.status !== 'succeeded' || !result?.ok) return;
  if (!(operation.action.type === 'readEvidence' && result.code === 'EVIDENCE_PAGE'
    || operation.action.type === 'readArtifact' && result.code === 'ARTIFACT_PAGE'
    || operation.action.type === 'readWorkspaceText' && result.code === 'WORKSPACE_TEXT_PAGE')) return;
  const supplied = result.data.coverage as Partial<Coverage & { totalCodePoints: number; unit: string }> | undefined;
  if (supplied) {
    if (typeof supplied.sourceId === 'string' && !!supplied.sourceId && typeof supplied.sourceVersion === 'string' && !!supplied.sourceVersion
      && supplied.unit === 'codepoint' && nonnegative(supplied.totalCodePoints) && nonnegative(supplied.start) && nonnegative(supplied.end)
      && supplied.end > supplied.start && supplied.end <= supplied.totalCodePoints)
      return { sourceId: supplied.sourceId, sourceVersion: supplied.sourceVersion, start: supplied.start, end: supplied.end };
    return;
  }
  const { capturedContentHash, offset, text } = result.data;
  if (!['EVIDENCE_PAGE', 'ARTIFACT_PAGE'].includes(result.code) || typeof capturedContentHash !== 'string' || !nonnegative(offset) || typeof text !== 'string' || !text) return;
  const sourceId = operation.action.type === 'readArtifact' ? operation.action.artifactId
    : operation.action.type === 'readEvidence' ? `capture:${operation.action.stream}` : operation.action.type;
  return { sourceId, sourceVersion: capturedContentHash, start: offset, end: offset + Array.from(text).length };
}

function reaches(existing: Coverage[], start: number, end: number): boolean {
  for (const interval of existing.sort((a, b) => a.start - b.start)) {
    if (interval.start > start) return false;
    start = Math.max(start, interval.end);
    if (start >= end) return true;
  }
  return start >= end;
}

function advance(work: Intent, at: number): void {
  const progress = readProgress(work);
  progress.lastAdvancedAt = at;
  progress.advances = (progress.advances ?? 0) + 1;
  progress.operationsWithoutProgress = 0;
  progress.duplicateOutputs = 0;
  delete progress.evidencePageStall;
}

function assignedScopeComplete(work: Intent, operations: readonly LocalOperation[]): boolean {
  if (work.kind !== 'assistance' || !work.evidenceRefs?.length || (work.payload.resourceRequirements as unknown[] | undefined)?.length) return false;
  return work.evidenceRefs.every(ref => {
    const pages = operations.filter(op => (op.action.type === 'readEvidence' && op.action.sourceOperationId === ref
      && op.action.stream === 'stdout' && op.result?.code === 'EVIDENCE_PAGE') || (op.id === ref && workspaceTextSnapshot(op)));
    const last = pages.find(op => op.result?.data.nextCursor === null);
    const lastPage = last?.result?.data;
    if (lastPage?.offset === 0 && (lastPage.text ?? lastPage.stdout) === '') return true;
    const tail = last && coverage(last);
    const workspace = last && (workspaceTextSnapshot(last)
      ?? (lastPage?.evidence as { workspaceText?: { start?: unknown } } | undefined)?.workspaceText);
    const start = nonnegative(workspace?.start) ? workspace.start : 0;
    return !!tail && reaches(pages.flatMap(op => {
      const window = coverage(op);
      return window && window.sourceVersion === tail.sourceVersion ? [window] : [];
    }), start, tail.end);
  });
}

function effectObserved(operation: LocalOperation): boolean {
  const data = operation.result?.data;
  return !!data && (data.artifact !== undefined || data.outputFilesTruncated === true || Array.isArray(data.outputFiles) && data.outputFiles.length > 0);
}

function repeatableOutput(operation: LocalOperation): readonly [stdout: string, stderr: string] | undefined {
  if (operation.action.type !== 'runCli' || operation.status !== 'succeeded' || !operation.result?.ok || effectObserved(operation)) return;
  const { stdout, stderr, documentReaderBinding } = operation.result.data;
  if (documentReaderBinding) return;
  const out = typeof stdout === 'string' ? stdout : '';
  const err = typeof stderr === 'string' ? stderr : '';
  if (out || err) return [out, err];
}

export function observeSettledRead(c: TaskContext, work: Intent, operationId: string, at: number): void {
  if (!tracksReads(work) || work.readProgress?.finalization) return;
  const operations = work.localOperations ?? [];
  const current = operations.find(op => op.id === operationId);
  if (!current) return;
  const window = coverage(current);
  const read = current.action;
  const assigned = read.type === 'readEvidence' && work.evidenceRefs?.includes(read.sourceOperationId);
  const saved = window || assigned ? [...operations, ...inheritedEvidencePages(c, work)] : operations;
  if (assigned && assignedScopeComplete(work, saved))
    readProgress(work).scopeComplete = true;
  if (window) {
    const previous = saved.flatMap(op => {
      if (op.id === operationId) return [];
      const prior = coverage(op);
      return prior && prior.sourceId === window.sourceId && prior.sourceVersion === window.sourceVersion ? [prior] : [];
    });
    if (!reaches(previous, window.start, window.end)) {
      advance(work, at);
      return;
    }
  }
  if (read.type === 'readEvidence' && (current.result?.code === 'EVIDENCE_PAGE' || isEvidenceReadStalled(current.result?.code))) {
    const progress = readProgress(work), previous = progress.evidencePageStall;
    const { sourceOperationId, stream } = read;
    progress.evidencePageStall = { sourceOperationId, stream,
      count: previous?.sourceOperationId === sourceOperationId && previous.stream === stream ? previous.count + 1 : 1 };
  }
  if (work.kind !== 'assistance') return;
  if (effectObserved(current) && work.readProgress?.lastAdvancedAt === undefined && work.readProgress) work.readProgress.duplicateOutputs = 0;
  const output = repeatableOutput(current);
  if (output && operations.some(op => {
    if (op.id === operationId) return false;
    const prior = repeatableOutput(op);
    return prior?.[0] === output[0] && prior[1] === output[1];
  })) readProgress(work).duplicateOutputs++;
}

export function observeReadAcquisition(work: Intent, acquisition: HostAcquisition, at: number): void {
  if (!tracksReads(work) || work.readProgress?.finalization || !verifiedResourceAcquisition(acquisition)) return;
  const previous = work.hostAcquisitions?.some(item => verifiedResourceAcquisition(item)
    && sameResourceIdentity(item.resource, acquisition.resource) && item.contentHash === acquisition.contentHash);
  if (!previous) advance(work, at);
}

/** Web fetch offsets index the saved string. They do not use the local page's code-point units. */
export function observeSavedWebPage(c: TaskContext, work: Intent, page: SavedWebPage, at: number, alreadyAdvanced: boolean): boolean {
  if (!tracksReads(work) || work.readProgress?.finalization) return false;
  const receipt = evidenceSource(c, work, page.evidenceId)?.acquisition;
  if (receipt?.source !== 'webFetch' || receipt.resource?.kind !== 'url' || !receipt.contentHash
    || !verifiedResourceAcquisition(receipt) || page.end > receipt.content.length) return false;
  const progress = readProgress(work);
  const window = { sourceId: receipt.resource.url, sourceVersion: receipt.contentHash, start: page.start, end: page.end };
  const prior = progress.webPageCoverage ?? [];
  const sameSource = (range: Coverage) => range.sourceId === window.sourceId && range.sourceVersion === window.sourceVersion;
  if (prior.some(range => sameSource(range) && range.start <= window.start && range.end >= window.end)) return false;
  const remaining: Coverage[] = [];
  for (const range of prior) {
    if (!sameSource(range) || range.end < window.start || range.start > window.end) remaining.push(range);
    else {
      window.start = Math.min(window.start, range.start);
      window.end = Math.max(window.end, range.end);
    }
  }
  progress.webPageCoverage = [...remaining, window];
  if (!alreadyAdvanced) advance(work, at);
  return true;
}
