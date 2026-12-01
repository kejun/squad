import type { LocalAction, LocalOperation } from '../local-operation.js';
import { sameResourceIdentity, verifiedResourceAcquisition, type HostAcquisition } from '../resource-acquisition.js';
import type { Intent, TaskContext } from '../types.js';
import type { EvidenceStream } from './evidence.js';
import type { ToolLoopFinalization } from './tool-loop.js';

export const readExplorationLimit = 8;
export const readStallMs = 90_000;
export const readFinalizationMs = 30_000;
export type ReadFinalizationReason = 'coverageComplete' | 'duplicateRead' | 'coverageStalled' | 'deadline' | 'evidenceProtocol' | ToolLoopFinalization;
export interface ReadFinalization {
  reason: ReadFinalizationReason;
  deadline: number;
  requestUsed: boolean;
}
export interface ReadProgress {
  reservations: number;
  duplicateOutputs: number;
  lastAdvancedAt?: number;
  advances?: number;
  opaqueVersions?: Partial<Record<EvidenceStream, string>>;
  scopeComplete?: true;
  finalization?: ReadFinalization;
}

function tracksReads(work: Intent): boolean {
  return ['owner', 'assistance', 'facilitator', 'check'].includes(work.kind) && work.payload.resultAggregation !== 'group';
}

function readProgress(work: Intent): ReadProgress {
  return work.readProgress ??= { reservations: 0, duplicateOutputs: 0 };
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

export function reserveReadExploration(work: Intent): void {
  const progress = work.readProgress;
  if (progress?.lastAdvancedAt !== undefined && !progress.finalization) progress.reservations++;
}

export function readFinalizationReason(work: Intent, at: number): ReadFinalizationReason | undefined {
  const progress = work.readProgress;
  if (progress?.finalization) return progress.finalization.reason;
  if (progress?.scopeComplete) return 'coverageComplete';
  if (work.toolLoop?.stopReason) return work.toolLoop.stopReason;
  if (!progress) return;
  if (progress.duplicateOutputs >= 2) return 'duplicateRead';
  if (progress.reservations >= readExplorationLimit) return 'coverageStalled';
  if (progress.lastAdvancedAt !== undefined && at >= progress.lastAdvancedAt + readStallMs) return 'deadline';
}

export function beginReadFinalization(work: Intent, at: number, protocolFailure?: 'evidenceProtocol'): void {
  const reason = readFinalizationReason(work, at) ?? protocolFailure;
  if (reason) readProgress(work).finalization ??= { reason, deadline: Math.min(work.deadline ?? Infinity, at + readFinalizationMs), requestUsed: false };
}

export function readProgressWake(work: Intent, at: number): number | undefined {
  if (work.status !== 'inflight' || work.readProgress?.finalization) return;
  if (readFinalizationReason(work, at)) return at;
  const advanced = work.readProgress?.lastAdvancedAt;
  return advanced === undefined ? undefined : advanced + readStallMs;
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
  progress.reservations = 0;
  progress.duplicateOutputs = 0;
}

function assignedScopeComplete(work: Intent, operations: readonly LocalOperation[]): boolean {
  if (work.kind !== 'assistance' || !work.evidenceRefs?.length || (work.payload.resourceRequirements as unknown[] | undefined)?.length) return false;
  return work.evidenceRefs.every(ref => {
    const pages = operations.filter(op => op.action.type === 'readEvidence' && op.action.sourceOperationId === ref && op.action.stream === 'stdout' && op.result?.code === 'EVIDENCE_PAGE');
    const last = pages.find(op => op.result?.data.nextCursor === null);
    if (last?.result?.data.offset === 0 && last.result.data.text === '') return true;
    const tail = last && coverage(last);
    const workspace = (last?.result?.data.evidence as { workspaceText?: { start?: unknown } } | undefined)?.workspaceText;
    const start = nonnegative(workspace?.start) ? workspace.start : 0;
    return !!tail && reaches(pages.flatMap(op => {
      const window = coverage(op);
      return window && window.sourceVersion === tail.sourceVersion ? [window] : [];
    }), start, tail.end);
  });
}

function opaqueSource(operation: LocalOperation): boolean {
  const data = operation.result?.data.evidence as { command?: { type?: string };
    acquisitions?: { status?: string; complete?: boolean; verifier?: unknown; contentHash?: string }[] } | undefined;
  return operation.action.type === 'readEvidence' && data?.command?.type !== 'readWorkspaceText'
    && !(Array.isArray(data?.acquisitions) && data.acquisitions.some(item => item?.status === 'acquired' && item.complete && item.verifier && item.contentHash));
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

export function observeSettledRead(work: Intent, operationId: string, at: number): void {
  if (!tracksReads(work) || work.readProgress?.finalization) return;
  const operations = work.localOperations ?? [];
  const current = operations.find(op => op.id === operationId);
  if (!current) return;
  const window = coverage(current);
  const read = current.action;
  if (read.type === 'readEvidence' && work.evidenceRefs?.includes(read.sourceOperationId) && assignedScopeComplete(work, operations))
    readProgress(work).scopeComplete = true;
  if (window) {
    if (read.type === 'readEvidence' && opaqueSource(current)) {
      if (work.evidenceRefs?.includes(read.sourceOperationId)) window.sourceId = `assigned:${read.sourceOperationId}:${read.stream}`;
      else {
        const versions = readProgress(work).opaqueVersions ??= {};
        const version = versions[read.stream] ??= window.sourceVersion;
        if (version !== window.sourceVersion) return;
      }
    }
    const previous = operations.flatMap(op => {
      if (op.id === operationId) return [];
      const prior = coverage(op);
      if (prior && op.action.type === 'readEvidence' && work.evidenceRefs?.includes(op.action.sourceOperationId) && opaqueSource(op))
        prior.sourceId = `assigned:${op.action.sourceOperationId}:${op.action.stream}`;
      return prior && prior.sourceId === window.sourceId && prior.sourceVersion === window.sourceVersion ? [prior] : [];
    });
    if (!reaches(previous, window.start, window.end)) advance(work, at);
    return;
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
