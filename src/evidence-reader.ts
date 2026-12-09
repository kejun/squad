import { createHash } from 'node:crypto';
import { cliOutputTruncated } from './cli-output.js';
import type { LocalAction, LocalOperation, LocalToolResult } from './local-operation.js';
import { codePointLength, savedPageCodePoints } from './saved-page.js';
import { artifactForWork, documentIdentity } from './task/delivery.js';
import { evidenceMetadata, evidenceMetadataForStream, evidencePageFeedback, evidencePageForModel, evidenceSource, savedCommandOutput,
  workspaceTextSnapshot, type CapturedEvidenceStream, type EvidenceStream, type WorkspaceTextSnapshot } from './task/evidence.js';
import type { Intent, TaskContext } from './types.js';

export { codePointLength, savedPageCodePoints };
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function capturedStream(value: unknown): CapturedEvidenceStream | undefined {
  if (typeof value !== 'string') return undefined;
  return { capturedContentHash: sha256(value), bytes: Buffer.byteLength(value, 'utf8'), chars: Array.from(value).length };
}

/** Measure only the redacted, bounded text that the runtime will persist in this receipt. */
export function attachCapturedEvidence(result: LocalToolResult): LocalToolResult {
  const stdout = capturedStream(result.data.stdout);
  const stderr = capturedStream(result.data.stderr);
  if (!stdout && !stderr) return result;
  return { ...result, data: { ...result.data, capturedEvidence: { stdout, stderr } } };
}

function workspaceCoverage(workspaceText: WorkspaceTextSnapshot, offset: number, text: string) {
  const { sourceId, sourceVersion, start: first, totalCodePoints, sourceComplete } = workspaceText;
  return { sourceId, sourceVersion, start: first + offset, end: first + offset + codePointLength(text),
    totalCodePoints, sourceComplete, unit: 'codepoint' };
}

function streamCoverage(data: Record<string, unknown>, stream: EvidenceStream, totalCodePoints: number,
  { sourceComplete, resourceId }: { sourceComplete: boolean; resourceId?: string | null }) {
  return { sourceId: sourceComplete && resourceId ? resourceId : `capture:${stream}`, sourceVersion: data.capturedContentHash,
    start: data.offset, end: data.end, totalCodePoints, sourceComplete, unit: 'codepoint' };
}

/** Page zero is delivered by the workspace capture and uses the same cursor as later evidence reads. */
export function workspaceTextReceipt(operationId: string, stdout: string, workspaceText: WorkspaceTextSnapshot): LocalToolResult {
  const page = savedPage(stdout, [operationId, 'stdout'], undefined, 'EVIDENCE', {});
  const { offset, end, text, nextCursor, atSavedBoundary } = page.data;
  return attachCapturedEvidence({ ok: true, code: stdout.length || !workspaceText.atSourceEnd ? 'WORKSPACE_TEXT_PAGE' : 'WORKSPACE_TEXT_END',
    data: { stdout, workspaceText, truncated: !workspaceText.sourceComplete, capturedContentHash: page.data.capturedContentHash,
      offset, end, nextCursor, atSavedBoundary, atSourceEnd: atSavedBoundary === true && workspaceText.atSourceEnd, sourceComplete: workspaceText.sourceComplete,
      coverage: workspaceCoverage(workspaceText, Number(offset), String(text)) } });
}

/** Called only after the persisted read intent is claimed. Never opens logs or runs a command. */
export function readSavedEvidence(c: TaskContext, work: Intent, action: Extract<LocalAction, { type: 'readEvidence' }>): LocalToolResult {
  const source = evidenceSource(c, work, action.sourceOperationId);
  if (!source) return { ok: false, code: 'EVIDENCE_UNAVAILABLE', data: {} };
  const feedback = evidencePageFeedback(c, work, action);
  if (feedback) return feedback;
  const evidence = evidenceMetadataForStream(evidenceMetadata(c, source), action.stream);
  if (evidence.status === 'failed') return { ok: false, code: 'EVIDENCE_SOURCE_FAILED', data: { evidence, failureCode: source.operation.result!.code } };
  const text = source.operation.result!.data[action.stream];
  if (typeof text !== 'string') return { ok: false, code: 'EVIDENCE_CONTENT_MISSING', data: { evidence, stream: action.stream } };
  const page = savedPage(text, [source.operation.id, action.stream], action.cursor ?? undefined, 'EVIDENCE', { evidence, stream: action.stream });
  if (!page.ok) return page;
  const snapshot = workspaceTextSnapshot(source.operation);
  const coverage = snapshot ? workspaceCoverage(snapshot, Number(page.data.offset), String(page.data.text))
    : streamCoverage(page.data, action.stream, codePointLength(text), evidence);
  return { ...page, data: { ...page.data, coverage } };
}

/** Project saved output directly. Pages made here are never recorded as read operations. */
export function savedCommandPagesForModel(operation: LocalOperation) {
  if (operation.action.type !== 'runCli' || operation.status !== 'succeeded' || !operation.result?.ok) return [];
  const { id, result } = operation;
  return (['stdout', 'stderr'] as const).flatMap(stream => {
    const body = result.data[stream];
    if (typeof body !== 'string' || !body) return [];
    const truncated = cliOutputTruncated(result.data, stream);
    const completeness = truncated === undefined ? 'unknown' : truncated ? 'truncated' : 'complete';
    const evidence = { command: { type: 'runCli' }, completeness, sourceComplete: false };
    const totalCodePoints = codePointLength(body);
    const pages: ReturnType<typeof evidencePageForModel>[] = [];
    let cursor: string | undefined;
    do {
      const { data } = savedPage(body, [id, stream], cursor, 'EVIDENCE', { evidence });
      const coverage = streamCoverage(data, stream, totalCodePoints, evidence);
      pages.push(evidencePageForModel({ operationId: id, sourceOperationId: id, stream }, { ...data, coverage }, String(data.text)));
      cursor = typeof data.nextCursor === 'string' ? data.nextCursor : undefined;
    } while (cursor);
    return pages;
  });
}

/** A distinct reference namespace prevents artifact IDs from being interpreted as operation IDs. */
export function readSavedArtifact(c: TaskContext, work: Intent, action: Extract<LocalAction, { type: 'readArtifact' }>): LocalToolResult {
  const artifact = artifactForWork(c, work, action.artifactId);
  if (!artifact) return { ok: false, code: 'ARTIFACT_UNAVAILABLE', data: {} };
  return savedPage(artifact.content, ['artifact', artifact.id], action.cursor, 'ARTIFACT', {
    artifact: { artifactId: artifact.id, documentId: documentIdentity(artifact), revision: artifact.revision ?? 1, goalVersion: artifact.goalVersion },
    ...(artifact.sourceEvidence ? { sourceEvidence: artifact.sourceEvidence } : {}),
  });
}

export function savedPage(text: string, identity: string[], cursor: string | undefined, type: 'EVIDENCE' | 'ARTIFACT' | 'CHECK_SOURCE', metadata: Record<string, unknown>): LocalToolResult {
  const codepoints = Array.from(text);
  const pageSize = savedPageCodePoints;
  const capturedContentHash = sha256(text);
  const cursorKey = sha256(JSON.stringify([...identity, capturedContentHash]));
  const offset = cursor === undefined ? 0 : Number(cursor.split(':')[1]);
  if (cursor !== undefined && (cursor !== `${cursorKey}:${offset}` || offset >= codepoints.length || offset % pageSize !== 0)) {
    return { ok: false, code: `${type}_CURSOR_INVALID`, data: metadata };
  }
  const end = Math.min(offset + pageSize, codepoints.length);
  const nextCursor = end < codepoints.length ? `${cursorKey}:${end}` : null;
  const evidence = metadata.evidence as { atSourceEnd?: boolean; sourceComplete?: boolean } | undefined;
  const data = {
    ...metadata, capturedContentHash, offset, end, text: codepoints.slice(offset, end).join(''), nextCursor, atSavedBoundary: nextCursor === null,
    ...(evidence ? { atSourceEnd: nextCursor === null && evidence.atSourceEnd === true, sourceComplete: evidence.sourceComplete === true } : {}),
  };
  return { ok: true, code: `${type}_PAGE`, data: { ...data, ...savedCommandOutput(data) } };
}
