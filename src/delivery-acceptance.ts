import { z } from 'zod';
import { requestedFiles, type RequestedFile } from './artifact-request.js';
import { isLongResult } from './presentation.js';
import type { DeliveryEvidenceSource } from './task/evidence.js';
import type { ArtifactSourceMetadata, Candidate, InputAnalysis, InputReference, ReviewHandoff, TaskContext, TaskEvent } from './types.js';
import type { SourceItem } from './source-items.js';
import type { ResourceRequirement } from './resource-acquisition.js';
import { stageSources } from './task/stages.js';
import { publicationCriterion, reviewsCollaborativePublication } from './task/publication-review.js';

export type CriterionSource = { kind: 'goal' | 'input' | 'publication'; id: string };
export type AcceptanceCriterion = { id: string; text: string; goalVersion: number; sources: CriterionSource[] };
export type CriterionJudgment = { criterionId: string; source?: { id: string; quote: string } } & (
  | { status: 'passed'; reason?: string }
  | { status: 'failed' | 'unverified'; reason: string; affectedFields?: string[] }
);
export type DeliveryAcceptance = { revision: string; criteria: AcceptanceCriterion[] };
export type CheckReferenceSource = { id: string; taskId: string; kind: InputReference['kind']; content: string; unavailable?: true };
export interface CheckReviewSource {
  id: string;
  content: string;
  stdout?: string;
  contribution?: { member: string; usable: boolean };
}

/** Host-generated location only: never retain rejected model text or unknown IDs. */
export interface CheckDiagnostic {
  code: string;
  criterionId?: string;
  missingCriterionIds?: string[];
  outputIssue?: import('./types.js').ModelOutputIssue;
  invalidFields?: readonly string[];
  fieldRequirements?: Readonly<Record<string, string>>;
  sourceId?: string;
  quoteLength?: number;
  location?: { field: 'stdout' | 'stderr' | 'content'; offset: number; matchedPrefixLength: number };
}
export interface CheckDiagnosticRecord { attempt: number; candidateRevision: string; diagnostic: CheckDiagnostic }

function mapReviewSources(c: TaskContext): CheckReviewSource[] {
  const round = c.discussion;
  if (!round?.mapReduce || round.stage || round.goalVersion !== c.goalVersion || round.status !== 'delivered') return [];
  const plan = round.mapReduce;
  return round.results.flatMap(result => {
    const assignment = plan.assignments.find(item => item.target === result.target);
    const partition = plan.partitions.find(item => item.id === (result.partitionId ?? assignment?.partitionId));
    if (!partition) return [];
    const artifacts = c.artifacts.filter(item => result.artifactIds.includes(item.id) && item.goalVersion === round.goalVersion)
      .map(({ id, name, content }) => ({ id, name, content }));
    return [{ id: result.id ?? `${round.id}:member:${result.target}`,
      contribution: { member: result.target, usable: (result.status === 'success' || result.status === 'partial')
        && Boolean(result.answer?.trim() || artifacts.length) },
      stdout: ['Question:', partition.objective, 'Expected:', partition.expectedOutput, 'Answer:', result.answer,
        ...artifacts.flatMap(item => ['Artifact:', item.name, item.content])].join('\n'),
      content: JSON.stringify({ discussionId: round.id, member: result.target, status: result.status,
        goalVersion: round.goalVersion, epoch: round.epoch, partition, question: partition.objective,
        expected: partition.expectedOutput, answer: result.answer, reason: result.reason, artifacts }),
    }];
  });
}

/** Freeze accepted current-goal collaboration records; these prove process, not correctness. */
export function checkReviewSources(c: TaskContext): CheckReviewSource[] {
  const reviews = c.assists.filter(review => review.goalVersion === c.goalVersion && review.consumed
    && review.resultId && review.answer !== undefined && ['success', 'partial', 'failed'].includes(review.status))
    .map(review => {
      const artifacts = c.artifacts.filter(artifact => review.artifactIds?.includes(artifact.id) && artifact.goalVersion === c.goalVersion)
        .map(({ id, name, content }) => ({ id, name, content }));
      return {
        id: review.resultId!,
        contribution: { member: review.target, usable: (review.status === 'success' || review.status === 'partial')
          && Boolean(review.answer?.trim() || artifacts.length) },
        stdout: ['Question:', review.question, 'Expected:', review.expected, 'Answer:', review.answer!,
          ...artifacts.flatMap(artifact => ['Artifact:', artifact.name, artifact.content])].join('\n'),
        content: JSON.stringify({ requestId: review.id, member: review.target, status: review.status,
          goalVersion: review.goalVersion, epoch: review.epoch, question: review.question, expected: review.expected,
          answer: review.answer, reason: review.reason, artifacts }),
      };
    });
  const stages = stageSources(c);
  const stageReviews = stages.results.map(result => {
    const artifacts = c.artifacts.filter(artifact => result.artifactIds.includes(artifact.id) && stages.readable.has(artifact.id))
      .map(({ id, name, content }) => ({ id, name, content }));
    return { id: result.id,
      content: JSON.stringify({ ...result, usable: stages.usable.has(result.id), artifacts }),
      stdout: artifacts.map(artifact => artifact.content).join('\n') };
  });
  return [...reviews, ...mapReviewSources(c), ...stageReviews];
}

export interface CheckMaterials {
  executionNotes?: string[];
  missingResources?: ResourceRequirement[];
  sourceArtifact?: ArtifactSourceMetadata;
  requirements: AcceptanceCriterion[];
  candidate: { revision: string; text: string; summary?: string };
  artifacts: { id: string; name: string; content: string; sourceItems?: SourceItem[]; background?: boolean }[];
  evidence: DeliveryEvidenceSource[];
  references?: CheckReferenceSource[];
  reviewRecords?: CheckReviewSource[];
  rawInputs: { id: string; text: string }[];
  previousResults: CriterionJudgment[];
  summaryChangedFrom?: string;
  reviewHandoff?: ReviewHandoff;
  verification?: { id: string; stdout?: string; stderr?: string; workspaceRevision?: string; status?: 'passed' | 'failed'; code?: string };
  retryDiagnostic?: CheckDiagnostic;
}

export function checkCitationSources({ evidence, references, reviewRecords, verification, rawInputs }: Pick<CheckMaterials, 'evidence' | 'references' | 'reviewRecords' | 'verification'> & Partial<Pick<CheckMaterials, 'rawInputs'>>) {
  return [...evidence, ...(references ?? []), ...(reviewRecords ?? []), ...(verification ? [verification] : []),
    ...(rawInputs ?? []).map(({ id, text }) => ({ id, content: text }))];
}

// Historical snapshot and presentation contracts. New check work never reads coverage or assessments.
export type DeliveryReference = { kind: 'candidateText' } | { kind: 'draft'; index: number } | { kind: 'artifact' | 'evidence'; id: string };
export type DeliveryGapKind = 'missing_evidence' | 'missing_source' | 'refresh_required' | 'version_conflict' | 'content_error' | 'missing_requirement';
export type DeliveryGap = { criterionId: string | null; candidateRevision: string; kind: DeliveryGapKind; reason: string; refs: DeliveryReference[] };
export function deliveryGapMessage(reason: string): string {
  return ({ MISSING_ARTIFACTS: '尚未提供要求的全部文件', MISSING_OR_STALE_ARTIFACT: '引用的文件不存在或不属于当前目标',
    MISSING_MARKDOWN_REVISION: '尚未生成本轮要求的 Markdown 修订稿' } as Record<string, string>)[reason] ?? reason;
}
export type DeliveryAssessment = { candidateRevision: string; judgments: { criterionId: string; status: 'passed' | 'gap' | 'unknown' }[]; gaps: DeliveryGap[] };

type Delivery = Extract<TaskEvent, { type: 'DELIVER' }>;
export const deliveryRevision = (c: TaskContext, e: Delivery) => `${c.taskId}:candidate:${e.id}`;

type AddCriterion = (text: string, source: CriterionSource, key: string) => void;
export const sourceRevisionRequirement = '根据固定来源原文完成本轮修改，保留未被用户要求更改的内容，并交付本任务新生成的非空 Markdown 文档。';
const sourceExtractionRequirement = '依据固定来源原文覆盖用户指定的提炼范围，遵守本轮要求的交付格式。';

function addInputCriteria(add: AddCriterion, input: InputAnalysis, initial: InputAnalysis | undefined) {
  const source: CriterionSource = { kind: 'input', id: input.id };
  const key = `input:${input.id}`;
  if (input !== initial) add(input.spec?.objective ?? input.rawText, source, `${key}:objective`);
  if (!input.spec) return;
  input.spec.constraints.forEach((text, i) => add(text, source, `${key}:constraint:${i}`));
  input.spec.expectedOutputs.forEach((text, i) => add(text, source, `${key}:output:${i}`));
  input.spec.acceptanceCriteria.forEach((text, i) => add(text, source, `${key}:criterion:${i}`));
}

export function acceptanceCriteria(c: TaskContext): AcceptanceCriterion[] {
  const criteria = new Map<string, AcceptanceCriterion>();
  const inputs = (c.inputAnalyses ?? []).filter(input => input.goalVersion === c.goalVersion && input.status === 'resolved' && input.action !== 'review');
  const initial = inputs.find(input => input.action === 'request');
  const legacyOrigin = !c.goalInputId && c.goalVersion > 1
    ? c.inputAnalyses?.find(input => input.goalVersion === c.goalVersion) : undefined;
  const goalSource: CriterionSource = { kind: 'goal', id: c.goalInputId ?? initial?.id
    ?? (legacyOrigin?.action === 'supplement' && legacyOrigin.rawText === c.goal.text ? legacyOrigin.id : c.messages[0]?.id ?? c.taskId) };
  const add: AddCriterion = (text, source, key) => {
    const normalized = text.trim();
    if (!normalized) return;
    const current = criteria.get(normalized);
    if (current) {
      if (!current.sources.some(item => item.kind === source.kind && item.id === source.id)) current.sources.push(source);
    } else {
      const id = `G${c.goalVersion}:${key}`;
      criteria.set(normalized, { id, text: normalized, goalVersion: c.goalVersion, sources: [source] });
    }
  };
  const objective = initial?.spec?.objective;
  add(initial && c.goal.text.trim() === initial.rawText.trim() && objective ? objective : c.goal.text, goalSource, 'goal:text');
  c.goal.constraints.forEach((text, i) => add(text, goalSource, `goal:constraint:${i}`));
  c.goal.criteria.forEach((text, i) => add(text, goalSource, `goal:criterion:${i}`));
  if (c.sourceArtifact?.purpose === 'extract') add(sourceExtractionRequirement, goalSource, 'goal:source-extraction');
  else if (c.sourceArtifact) add(sourceRevisionRequirement, goalSource, 'goal:source-revision');
  for (const input of inputs) addInputCriteria(add, input, initial);
  if (reviewsCollaborativePublication(c)) add(publicationCriterion, { kind: 'publication', id: c.taskId }, 'publication');
  return [...criteria.values()];
}

/** A user constraint may have the same wording and own the merged criterion's ID. */
export function publicationCriteria(c: TaskContext) {
  return acceptanceCriteria(c).filter(item => item.sources.some(source => source.kind === 'publication'));
}

const nonempty = z.string().regex(/\S/);
const judgmentFields = {
  criterionId: nonempty,
  source: z.strictObject({ id: nonempty, quote: nonempty.max(400) }).optional(),
};
export const judgmentsSchema = z.array(z.discriminatedUnion('status', [
  z.strictObject({ ...judgmentFields, status: z.literal('passed'), reason: nonempty.optional() }),
  z.strictObject({ ...judgmentFields, status: z.enum(['failed', 'unverified']), reason: nonempty,
    affectedFields: z.array(nonempty).min(1).optional() }),
]));

export function validCriterionJudgments(value: unknown): value is CriterionJudgment[] {
  return judgmentsSchema.safeParse(value).success;
}

const criterionRequirements: Record<string, string> = {
  criterionId: 'Use the exact ID of a supplied requirement.',
  status: 'Use passed, failed or unverified.',
  reason: 'Provide a nonempty reason for failed or unverified. For passed, omit it or provide a nonempty string.',
  affectedFields: 'For localized findings use a nonempty list of text, summary or exact deliverable artifact IDs.',
  source: 'Omit source or provide an object with id and a verbatim quote.',
  id: 'Use an exact source ID from the supplied source index or material you read.',
  quote: 'Provide a nonempty verbatim quote of at most 400 characters.',
  additionalProperties: 'Remove keys outside the check judgment schema.',
};
/** Only known schema keys and array positions cross the diagnostic boundary. */
export function criterionFieldProblems(value: unknown): Record<string, string> {
  if (!Array.isArray(value)) return { criteriaResults: 'Provide an array with one judgment per supplied requirement.' };
  const parsed = judgmentsSchema.safeParse(value);
  if (parsed.success) return {};
  return Object.fromEntries(parsed.error.issues.slice(0, 12).map(({ path, code }) => {
    const [index, ...keys] = path;
    const root = typeof index === 'number' ? `criteriaResults[${index}]` : 'criteriaResults';
    const names = keys.filter((key): key is string => typeof key === 'string' && Object.hasOwn(criterionRequirements, key));
    if (code === 'unrecognized_keys') names.push('additionalProperties');
    const expected = criterionRequirements[names.at(-1) ?? ''] ?? 'Provide a judgment object with criterionId and status.';
    return [[root, ...names].join('.'), expected];
  }));
}

export function judgmentsProblem(criteria: readonly AcceptanceCriterion[], results: unknown,
  sources: readonly { id: string; stdout?: string; stderr?: string; content?: string }[]): string | null {
  return judgmentsDiagnostic(criteria, results, sources)?.code ?? null;
}

type CitationSource = { id: string; stdout?: string; stderr?: string; content?: string };

export function judgmentsDiagnostic(criteria: readonly AcceptanceCriterion[], results: unknown,
  _sources: readonly CitationSource[]): CheckDiagnostic | null {
  if (!validCriterionJudgments(results)) return { code: 'CHECK_INVALID_CRITERIA_RESULTS' };
  const remaining = new Set(criteria.map(item => item.id));
  for (const item of results) {
    if (!remaining.delete(item.criterionId)) return { code: 'CHECK_UNKNOWN_OR_DUPLICATE_CRITERION' };
  }
  return remaining.size ? { code: 'CHECK_MISSING_CRITERION', missingCriterionIds: [...remaining] } : null;
}

const gap = (candidateRevision: string, kind: DeliveryGapKind, reason: string, criterionId: string | null = null, refs: DeliveryReference[] = []): DeliveryGap =>
  ({ candidateRevision, criterionId, kind, reason, refs });

const fileFormats = {
  html: { label: 'HTML 文件', name: /\.html?$/i },
  markdown: { label: 'Markdown 文件', name: /\.(?:md|markdown)$/i },
};

function fileRequirementLabel(requirement: RequestedFile): string {
  switch (requirement.kind) {
    case 'attachment': return '附件';
    case 'name': return requirement.name;
    case 'format': return fileFormats[requirement.format].label;
  }
}

function matchesRequestedFile(requirement: RequestedFile, name: string): boolean {
  switch (requirement.kind) {
    case 'attachment': return true;
    case 'name': return name === requirement.name;
    case 'format': return fileFormats[requirement.format].name.test(name);
  }
}

function currentFileInputs(c: TaskContext): string[] {
  const analyses = c.inputAnalyses ?? [];
  const firstInput = new Map<number, InputAnalysis>();
  for (const input of analyses) if (!firstInput.has(input.goalVersion)) firstInput.set(input.goalVersion, input);
  const decisions = new Set(c.trace.filter(entry => entry.event === 'HUMAN_DECISION').map(entry => entry.detail));
  // A version begun by a human decision continues the same goal. A goal replacement starts a new set of requirements.
  let version = c.goalVersion;
  while (version > 1) {
    const input = firstInput.get(version);
    if (!input || !decisions.has(input.id)) break;
    version--;
  }
  const initial = firstInput.get(version);
  const inputs = analyses.filter(input => input.goalVersion >= version && input.goalVersion <= c.goalVersion
    && input.status === 'resolved' && input.action !== 'review').map(input => input.rawText);
  if (!initial || initial.status === 'cancelled' && initial.action !== 'review') inputs.unshift(c.goal.text);
  return inputs;
}

export function deliveryPreflight(c: TaskContext, e: Delivery, reuseCandidateFiles = false) {
  const revision = deliveryRevision(c, e);
  const drafts = e.artifacts?.length ? e.artifacts : !c.sourceArtifact && !reuseCandidateFiles && isLongResult(e.text)
    ? [{ name: 'result.md', content: e.text }] : [];
  const listed = new Set(e.artifactIds);
  const gaps: DeliveryGap[] = [];
  const available = c.artifacts.filter(artifact => listed.has(artifact.id) && artifact.goalVersion === c.goalVersion
    && artifact.id !== c.sourceArtifact?.artifactId && !!artifact.content.trim());
  const required = requestedFiles(currentFileInputs(c));
  const deliverableFiles = [...available, ...drafts.filter(draft => !!draft.content.trim())];
  const missing = new Set(required.filter(requirement => !deliverableFiles.some(file => matchesRequestedFile(requirement, file.name)))
    .map(fileRequirementLabel));
  for (const label of missing) gaps.push(gap(revision, 'missing_requirement', `缺少 ${label}`));
  if (deliverableFiles.length < c.goal.requiredArtifacts && (!missing.size || c.goal.requiredArtifacts > required.length))
    gaps.push(gap(revision, 'missing_requirement', 'MISSING_ARTIFACTS'));
  const availableIds = new Set(available.map(artifact => artifact.id));
  for (const id of listed) {
    if (!availableIds.has(id)) gaps.push(gap(revision, 'version_conflict', 'MISSING_OR_STALE_ARTIFACT', null, [{ kind: 'artifact', id }]));
  }
  if (c.sourceArtifact && c.sourceArtifact.purpose !== 'extract' && ![...drafts, ...available].some(isMarkdownRevision))
    gaps.push(gap(revision, 'missing_requirement', 'MISSING_MARKDOWN_REVISION'));
  const author = c.intents.find(work => work.id === e.workId && work.kind === 'owner'
    && work.epoch === c.epoch && work.goalVersion === c.goalVersion);
  const criteria = structuredClone(author?.payload.acceptanceCriteria ?? acceptanceCriteria(c));
  return { drafts, gaps, missingRequestedFiles: missing.size > 0, acceptance: { revision, criteria } satisfies DeliveryAcceptance };
}

export function isMarkdownRevision(artifact: { name: string; content: string }): boolean {
  return /\.(?:md|markdown)$/i.test(artifact.name) && !!artifact.content.trim();
}

export function deliveryJudgments(c: TaskContext, revision: string | undefined): readonly CriterionJudgment[] {
  if (!revision) return [];
  return [...c.intents].reverse().find(work => work.kind === 'check' && work.criteriaResults
    && work.goalVersion === c.goalVersion
    && (work.payload.candidate as Candidate | undefined)?.revision === revision)?.criteriaResults ?? [];
}

function unverifiedRequirements(candidate: Candidate, revision: string) {
  return (candidate.acceptance?.criteria ?? []).map(criterion => gap(revision, 'missing_evidence', `未核实：${criterion.text}`, criterion.id));
}

export function currentDeliveryIssues(c: TaskContext): DeliveryGap[] {
  const candidate = c.candidate;
  if (!c.deliveryCycle || !candidate?.revision) return c.deliveryGaps ?? [];
  const revision = candidate.revision;
  const judgments = deliveryJudgments(c, revision);
  const issues = judgments.flatMap(item => item.status === 'passed' ? [] : [gap(revision,
    item.status === 'unverified' ? 'missing_evidence' : 'content_error', item.reason, item.criterionId,
    item.source ? [{ kind: 'evidence', id: item.source.id }] : [])]);
  for (const finding of candidate.deliveryFindings ?? []) {
    issues.push(gap(revision, finding.kind === 'missing_requirement' ? 'missing_requirement' : 'content_error', finding.reason));
  }
  if (candidate.deliveryIssue) {
    const { code, detail } = candidate.deliveryIssue;
    const kind = code === 'MISSING_ARTIFACTS' ? 'missing_requirement' : code.includes('ARTIFACT') ? 'version_conflict' : 'missing_evidence';
    issues.push(gap(revision, kind, detail ?? code));
    if (c.config.deliveryReport !== 'summary' && c.outcome && kind === 'missing_evidence' && !judgments.length)
      issues.push(...unverifiedRequirements(candidate, revision));
  }
  return issues;
}
