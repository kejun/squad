import type { CheckMaterials } from './delivery-acceptance.js';
import { savedPage } from './evidence-reader.js';
import type { LocalToolResult } from './local-operation.js';
import { savedPageCodePoints, savedPageCursor } from './saved-page.js';
import { savedContextTextLimit } from './budget-defaults.js';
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
    sourceArtifact, missingResources, retryDiagnostic, reviewHandoff } = materials;
  const directInputs = new Map(rawInputs.map(input => [input.id, input.text]));
  const modelRequirements = publicationReview ? requirements.map(item => {
    const fromParser = item.sources.length > 0 && item.sources.every(source => source.kind === 'input' && directInputs.has(source.id));
    if (fromParser && !item.sources.some(source => directInputs.get(source.id)?.includes(item.text))) {
      return { ...item, text: '' }; // Retain the ID and point the checker to what the user actually requested.
    }
    return item;
  }) : requirements;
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
    ...(publicationReview && materials.summaryChangedFrom ? { summaryChangedFrom: materials.summaryChangedFrom } : {}),
    ...(publicationReview && reviewHandoff?.candidateRevision === candidate.revision ? { reviewHandoff } : {}),
    ...(sourceArtifact ? { sourceArtifact } : {}), ...(missingResources?.length ? { missingResources } : {}),
    ...(retryDiagnostic ? { retryDiagnostic } : {}) };
}

/** Bounded excerpts from the frozen sources for the final turn, when the checker can no longer page them. */
export function checkCloseoutSources(materials: CheckMaterials) {
  const excerpts: { sourceId: string; stream: string; text: string; excerptTruncated: boolean; status?: string; completeness?: string }[] = [];
  let remaining = savedContextTextLimit;
  const append = (sourceId: string, stream: string, body?: string, status?: string, completeness?: string) => {
    if (!body || remaining <= 0) return;
    const text = Array.from(body.slice(0, savedPageCodePoints * 2)).slice(0, savedPageCodePoints).join('');
    const excerpt = { sourceId, stream, text, excerptTruncated: text.length < body.length,
      ...(status ? { status } : {}), ...(completeness ? { completeness } : {}) };
    const size = Buffer.byteLength(JSON.stringify(excerpt)) + 1;
    if (size > remaining) return;
    excerpts.push(excerpt);
    remaining -= size;
  };
  for (const source of materials.evidence) {
    append(source.id, 'stdout', source.stdout, source.metadata?.status, source.metadata?.completeness);
    append(source.id, 'stderr', source.stderr, source.metadata?.status, source.metadata?.stderrCompleteness);
  }
  if (materials.verification) {
    const { id, stdout, stderr, status } = materials.verification;
    append(id, 'stdout', stdout, status);
    append(id, 'stderr', stderr, status);
  }
  for (const source of materials.references ?? []) if (!source.unavailable) append(source.id, 'content', source.content);
  for (const source of materials.reviewRecords ?? []) {
    append(source.id, 'content', source.content);
    append(source.id, 'stdout', source.stdout);
  }
  for (const artifact of materials.artifacts) if (artifact.background) append(artifact.id, 'content', artifact.content);
  return excerpts;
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
  const streamText = (name: typeof selectedStream) => name === 'content' ? reference?.content ?? review?.content ?? background?.content
    : receipt?.[name] ?? verified?.[name] ?? (name === 'stdout' ? review?.stdout : undefined);
  const text = streamText(selectedStream);
  const { stdout: _stdout, stderr: _stderr, ...verificationMetadata } = verified ?? {};
  const sourceEvidence = receipt?.metadata && evidenceMetadataForStream(receipt.metadata, selectedStream);
  const metadata = { sourceId, stream: selectedStream, ...(receipt ? { evidence: sourceEvidence } : {}),
    ...(verified ? { verification: verificationMetadata } : {}) };
  if (text === undefined) {
    const availableStreams = checkSourceConstraints.streams.filter(name => streamText(name) !== undefined);
    return { ok: false, code: 'CHECK_SOURCE_UNAVAILABLE', data: { ...metadata, availableStreams } };
  }
  return savedPage(text, [candidate.revision, sourceId, selectedStream], cursor, 'CHECK_SOURCE', metadata);
}
