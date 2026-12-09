import type { CheckMaterials } from './delivery-acceptance.js';
import { savedPage } from './evidence-reader.js';
import type { LocalToolResult } from './local-operation.js';
import { savedPageCursor } from './saved-page.js';
import { evidenceMetadataForStream } from './task/evidence.js';

export const checkSourceConstraints = {
  sourceIdMaxLength: 4096,
  streams: ['content', 'stdout', 'stderr'],
  cursor: savedPageCursor,
} as const;
type CheckSourceRead = { sourceId: string; stream?: typeof checkSourceConstraints.streams[number]; cursor?: string };
export const checkSourceFields = ['sourceId', 'stream', 'cursor'] as const;

export function checkModelInput(materials: CheckMaterials, publicationReview = false) {
  const { requirements, candidate, artifacts, rawInputs, evidence, references, reviewRecords, verification,
    sourceArtifact, missingResources, retryDiagnostic } = materials;
  const directInputIds = new Set(rawInputs.map(input => input.id));
  const modelRequirements = publicationReview ? requirements.map(item =>
    item.sources.length && item.sources.every(source => source.kind === 'input' && directInputIds.has(source.id))
      ? { ...item, text: '' } : item) : requirements;
  const sourceIndex = [
    ...evidence.map(({ id, metadata }) => ({ id, kind: metadata?.command?.type ?? 'evidence',
      resourceId: metadata?.resourceId, completeness: metadata?.completeness,
      ...(metadata?.command?.type === 'runCli' ? { stderrCompleteness: metadata.stderrCompleteness } : {}),
      ...(metadata?.acquisitions?.length ? { acquisitionIds: metadata.acquisitions.map(item => item.id) } : {}) })),
    ...(references ?? []).map(({ id, kind, unavailable }) => ({ id, kind, ...(unavailable ? { unavailable } : {}) })),
    ...(reviewRecords ?? []).map(({ id, contribution }) => ({ id, kind: 'review',
      ...(publicationReview && contribution ? { contribution } : {}) })),
    ...artifacts.filter(item => item.background).map(({ id, name }) => ({ id, kind: 'backgroundArtifact', name })),
    ...(verification ? [{ id: verification.id, kind: 'verification', status: verification.status, code: verification.code }] : []),
  ];
  return { requirements: modelRequirements, candidate, artifacts: artifacts.filter(item => !item.background), rawInputs, sourceIndex,
    ...(sourceArtifact ? { sourceArtifact } : {}), ...(missingResources?.length ? { missingResources } : {}),
    ...(retryDiagnostic ? { retryDiagnostic } : {}) };
}

export function checkSourceReadProblems(value: Record<string, unknown>): string[] {
  const fields: string[] = [];
  const { sourceIdMaxLength, streams, cursor } = checkSourceConstraints;
  if (Object.keys(value).some(key => !['type', ...checkSourceFields].includes(key))) fields.push('additionalProperties');
  if (typeof value.sourceId !== 'string' || !value.sourceId.trim() || value.sourceId.length > sourceIdMaxLength || value.sourceId.includes('\0')) fields.push('sourceId');
  if (value.stream !== undefined && !streams.some(stream => stream === value.stream)) fields.push('stream');
  if (value.cursor !== undefined && (typeof value.cursor !== 'string' || !cursor.test(value.cursor))) fields.push('cursor');
  return fields;
}

export function validCheckSourceRead(value: Record<string, unknown>): value is Record<string, unknown> & CheckSourceRead {
  return checkSourceReadProblems(value).length === 0;
}

/** Pages are selected from the already bound materials, independent of live filesystem and web privileges. */
export function readCheckSource(materials: CheckMaterials, { sourceId, stream, cursor }: CheckSourceRead): LocalToolResult {
  const { evidence, references, reviewRecords, artifacts, verification, candidate } = materials;
  const receipt = evidence.find(item => item.id === sourceId || item.metadata?.acquisitions?.some(acquisition => acquisition.id === sourceId));
  const reference = references?.find(item => item.id === sourceId && !item.unavailable);
  const review = reviewRecords?.find(item => item.id === sourceId);
  const background = artifacts.find(item => item.id === sourceId && item.background);
  const verified = verification?.id === sourceId ? verification : undefined;
  const selectedStream = stream ?? (receipt || verified ? 'stdout' : 'content');
  const text = selectedStream === 'content' ? reference?.content ?? review?.content ?? background?.content
    : receipt?.[selectedStream] ?? verified?.[selectedStream] ?? (selectedStream === 'stdout' ? review?.stdout : undefined);
  const { stdout: _stdout, stderr: _stderr, ...verificationMetadata } = verified ?? {};
  const sourceEvidence = receipt?.metadata && evidenceMetadataForStream(receipt.metadata, selectedStream);
  const metadata = { sourceId, stream: selectedStream, ...(receipt ? { evidence: sourceEvidence } : {}),
    ...(verified ? { verification: verificationMetadata } : {}) };
  return text === undefined ? { ok: false, code: 'CHECK_SOURCE_UNAVAILABLE', data: metadata }
    : savedPage(text, [candidate.revision, sourceId, selectedStream], cursor, 'CHECK_SOURCE', metadata);
}
