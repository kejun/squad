import { z } from 'zod';
import { maximumMapPartitions } from '../budget-defaults.js';
import { criterionRefsSchema } from '../input-intent.js';
import { compactMessage } from '../presentation.js';
import { codePointLength, savedPageCodePoints } from '../saved-page.js';
import type { DiscussionRound, Intent, TaskContext, TaskEvent } from '../types.js';
import { workEvidenceIds } from './evidence.js';
import { capabilities, discussionActive, hasOrdinary, unresolvedInput } from './facts.js';
import { hostRetryReservation } from '../host-retry.js';
import { advanceMapQueue } from './map-queue.js';
import { mapReduceCapacity } from './map-reduce-capacity.js';
import { createMapRound } from './map-reduce.js';
import { bindPartitionCriteria } from './partition-criteria.js';
import { finish, message, ownerWithEvidenceHandoff, release, saveReports } from './operations.js';
import { taskHumanGate } from './resilience.js';

const text = z.string().trim().min(1).max(32_000);
const input = z.strictObject({ id: text, optional: z.boolean().optional() });
const inputs = z.array(input).max(64);
const replacement = z.string().trim().max(32_000).optional();
const partition = z.strictObject({ id: text, objective: text, expectedOutput: text, criterionRefs: criterionRefsSchema,
  inputs: inputs.optional(), replaces: replacement });
const stageFields = { name: text, inputs };
export const stageStepSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), ...stageFields, text, replaces: replacement }),
  z.strictObject({ action: z.literal('split'), ...stageFields, synthesis: text,
    partitions: z.array(partition).min(1).max(maximumMapPartitions)
      .refine(parts => new Set(parts.map(part => part.id)).size === parts.length) }),
]);
export type StageStep = z.infer<typeof stageStepSchema>;
type StageInput = z.infer<typeof input>;
type StageEvent = Extract<TaskEvent, { type: 'STAGE_RESULT' }>;

export interface StageRound {
  inputs: Record<string, StageInput[]>;
  replaces: Record<string, string>;
}

export interface StageResult {
  id: string;
  name: string;
  goalVersion: number;
  inputs: StageInput[];
  artifactIds: string[];
  evidenceIds: string[];
  status: 'success' | 'partial' | 'failed' | 'timeout' | 'cancelled';
  workId?: string;
  target?: string;
  roundId?: string;
  partition?: { id: string; objective: string; expectedOutput: string };
  reason?: string;
  replaces?: string;
}

export interface StageHistory {
  name: string;
  goalVersion: number;
  results: StageResult[];
  handoffs: { roundId: string; ownerWorkId: string | null }[];
  reason?: string;
}

function currentResults(c: TaskContext) {
  return (c.stages?.results ?? []).filter(result => result.goalVersion === c.goalVersion);
}

/** References point backwards to stored versions. Supersession also invalidates dependent results. */
export function stageSources(c: TaskContext) {
  const results = currentResults(c);
  const replaced = new Set(results.flatMap(result => result.replaces && result.status === 'success' ? [result.replaces] : []));
  const currentArtifacts = new Set<string>();
  for (const artifact of c.artifacts) {
    if (artifact.goalVersion !== c.goalVersion) continue;
    if (artifact.replacesArtifactId) currentArtifacts.delete(artifact.replacesArtifactId);
    currentArtifacts.add(artifact.id);
  }
  const derivedArtifacts = new Set(results.flatMap(result => result.artifactIds));
  const usable = new Set([...currentArtifacts].filter(id => !derivedArtifacts.has(id)));
  const readable = new Set(usable);
  for (const result of results) {
    if (replaced.has(result.id) || result.inputs.some(ref => !ref.optional && !usable.has(ref.id))) continue;
    if (result.status !== 'success' && result.status !== 'partial') continue;
    const ids = [result.id, ...result.artifactIds.filter(id => currentArtifacts.has(id))];
    for (const id of ids) readable.add(id);
    if (result.status === 'success') for (const id of ids) usable.add(id);
  }
  return { results, usable, readable };
}

function scopedInputs(shared: StageInput[], specific: StageInput[] = []) {
  const refs = new Map(shared.map(ref => [ref.id, ref]));
  for (const ref of specific) {
    if (!refs.has(ref.id) || !ref.optional) refs.set(ref.id, ref);
  }
  return [...refs.values()];
}

export function stageEventProblem(c: TaskContext, e: StageEvent): string | null {
  const work = c.intents.find(item => item.id === e.workId);
  if (!e.fence || e.attempt === undefined || work?.kind !== 'owner' || work.target !== c.owner || work.status !== 'inflight' || !work.requestCount)
    return 'STAGE_OWNER_REQUIRED';
  if (discussionActive(c) || unresolvedInput(c) || c.inputs.some(note => !note.applied) || taskHumanGate(c)
    || c.review && !['complete', 'cancelled'].includes(c.review.status)) return 'STAGE_NOT_READY';
  return stageStepSchema.safeParse(e.step).success ? null : 'INVALID_STAGE_RESULT';
}

function stageStepBlocker(c: TaskContext, step: StageStep): string | undefined {
  const { results, usable } = stageSources(c);
  const allInputs = step.action === 'save' ? step.inputs : step.partitions.flatMap(part => scopedInputs(step.inputs, part.inputs));
  const missing = allInputs.find(ref => !ref.optional && !usable.has(ref.id));
  if (missing) return `必需阶段输入缺失或已失效：${missing.id}。请选择已保存的适用成果。若基于用户给定的事实且无需引用已保存成果，使用空的 inputs 数组。`;
  if (step.action === 'save') {
    if (step.replaces && (!results.some(result => result.id === step.replaces)
      || results.some(result => result.replaces === step.replaces && result.status === 'success')
      || allInputs.some(ref => ref.id === step.replaces))) return '请选择可以替换的当前目标成果并引用其有效输入。';
    return undefined;
  }
  const replacements = step.partitions.filter(part => part.replaces);
  if (replacements.length && (replacements.length !== step.partitions.length
    || replacements.some(part => usable.has(part.replaces!) || !results.some(result => result.id === part.replaces && result.partition?.id === part.id))
    || results.some(result => result.status === 'success' && replacements.some(part => result.replaces === part.replaces))
    || new Set(replacements.map(part => part.replaces)).size !== replacements.length))
    return '请只补查已失败或失效的分片，并保留适用的成果。';
  if (replacements.length && c.usage.replans >= c.config.limits.replans) return '重新规划额度已用尽。请直做可完成的部分。';
  return undefined;
}

function resume(c: TaskContext, e: TaskEvent, step: StageStep, reason?: string, predecessor?: Intent) {
  if (reason) {
    c.stages!.reason = reason;
    message(c, e, 'facilitator', reason, 'notice');
  }
  if (!hasOrdinary(c)) {
    finish(c, e, 'partial', '执行请求额度已用尽，已保留当前阶段成果。');
    return undefined;
  }
  return ownerWithEvidenceHandoff(c, e, { ...(reason ? { stageFallback: { step, reason } } : {}) }, predecessor);
}

export function applyStageResult(c: TaskContext, e: StageEvent): void {
  const step = stageStepSchema.parse(e.step);
  const predecessor = c.intents.find(work => work.id === e.workId)!;
  release(c, e.workId);
  c.stages ??= { name: step.name, goalVersion: c.goalVersion, results: [], handoffs: [] };
  c.stages.name = step.name;
  c.stages.goalVersion = c.goalVersion;
  delete c.stages.reason;
  const blocker = stageStepBlocker(c, step);
  if (blocker) { resume(c, e, step, blocker, predecessor); return; }
  if (step.action === 'save') {
    const previous = currentResults(c).find(result => result.id === step.replaces);
    const artifactIds = saveReports(c, e, '', c.owner, [{ name: '阶段成果.md', content: step.text }]);
    const result: StageResult = { id: `stage-result:${predecessor.id}:${predecessor.attempt}`, name: step.name, goalVersion: c.goalVersion, inputs: step.inputs, artifactIds,
      evidenceIds: workEvidenceIds(c, predecessor.id), status: 'success', workId: predecessor.id, target: c.owner,
      ...(step.replaces ? { replaces: step.replaces } : {}), ...(previous?.partition ? { partition: previous.partition } : {}) };
    c.stages.results.push(result);
    message(c, e, c.owner, `已保存阶段成果：${step.name}`, 'notice', { artifactIds });
    resume(c, e, step, undefined, predecessor);
    return;
  }

  const capacity = mapReduceCapacity(c, hostRetryReservation(c), 1);
  if (step.partitions.length < 2 || step.partitions.length > capacity) {
    const reason = step.partitions.length < 2 ? '请直做这一项工作。'
      : '可用成员或分片额度不足。请继续处理力所能及的部分。';
    resume(c, e, step, reason, predecessor);
    return;
  }
  const plan = { kind: 'mapReduce' as const, synthesis: step.synthesis,
    partitions: step.partitions.map(({ id, objective, expectedOutput, criterionRefs }) => ({ id, objective, expectedOutput,
      ...(criterionRefs ? { criterionRefs } : {}) })) };
  const round = createMapRound(c, `stage:${predecessor.id}:${predecessor.attempt}`, step.name, plan);
  bindPartitionCriteria(round, predecessor.payload.acceptanceCriteria ?? [], 'id');
  round.stage = {
    inputs: Object.fromEntries(step.partitions.map(part => [part.id, scopedInputs(step.inputs, part.inputs)])),
    replaces: Object.fromEntries(step.partitions.flatMap(part => part.replaces ? [[part.id, part.replaces]] : [])),
  };
  if (step.partitions.some(part => part.replaces)) c.usage.replans++;
  c.discussion = round;
  advanceMapQueue(c, e);
  message(c, e, 'facilitator', `已安排阶段分片：${step.name}`, 'notice');
}

function sourceArtifacts(c: TaskContext, ids: readonly string[], allowPartial = false) {
  const sources = stageSources(c);
  const available = allowPartial ? sources.readable : sources.usable;
  const requested = new Set(ids.flatMap(id => available.has(id)
    ? sources.results.find(result => result.id === id)?.artifactIds ?? [id] : []));
  const artifacts = c.artifacts.filter(item => requested.has(item.id));
  const inline = artifacts.reduce((size, item) => size + codePointLength(item.content), 0) <= savedPageCodePoints;
  return artifacts.map(({ id, name, content }) => ({ id, name, ...(inline ? { content } : { summary: compactMessage(content) }) }));
}

export function stagePartitionPayload(c: TaskContext, partitionId: string, target: string) {
  const refs = c.discussion!.stage!.inputs[partitionId] ?? [];
  const usable = stageSources(c).usable;
  return { goal: c.goal, stage: { name: c.discussion!.request, inputs: refs, missingOptionalInputs: refs.filter(ref => !usable.has(ref.id)).map(ref => ref.id) },
    artifacts: sourceArtifacts(c, refs.map(ref => ref.id)), capabilities: capabilities(c, target),
    refs: refs.flatMap(ref => usable.has(ref.id) ? currentResults(c).find(result => result.id === ref.id)?.evidenceIds ?? [] : []) };
}

export function stageOwnerContext(c: TaskContext) {
  if (c.stages?.goalVersion !== c.goalVersion) return {};
  const { results, usable } = stageSources(c);
  return { stageProgress: { name: c.stages.name, reason: c.stages.reason,
    results: results.map(result => ({ ...result, usable: usable.has(result.id) })),
    sources: sourceArtifacts(c, results.map(result => result.id), true) } };
}

export function stageHandoff(c: TaskContext, e: TaskEvent, round: DiscussionRound) {
  const history = c.stages!;
  if (!round.stage || history.handoffs.some(item => item.roundId === round.id)) return;
  const groupedSources = Object.values(round.mapReduce!.resultAggregation ?? {}).flatMap(group => group.sources);
  // The ready guard admits this transition only at the owner's existing safe boundary.
  for (const definition of round.mapReduce!.partitions) {
    const part = round.mapReduce!.queue!.find(item => item.partitionId === definition.id)!;
    const result = round.results.find(item => item.id === part.resultRef);
    const work = c.intents.find(item => item.id === part.workId);
    const id = result?.id ?? `${round.id}:partition:${part.partitionId}`;
    const grouped = groupedSources.find(source => source.resultRef === result?.id);
    const artifactIds = [...new Set([...(result?.artifactIds ?? []), ...(grouped?.artifactIds ?? [])])];
    if (result?.answer && !c.artifacts.some(artifact => artifactIds.includes(artifact.id) && artifact.content === result.answer)) {
      artifactIds.push(...saveReports(c, { ...e, id, ...(work ? { workId: work.id } : {}) }, '', result.target,
        [{ name: '分片原始答复.md', content: result.answer }]));
    }
    const replaces = round.stage.replaces[part.partitionId];
    history.results.push({ id, name: round.request, goalVersion: round.goalVersion, inputs: round.stage.inputs[part.partitionId] ?? [],
      artifactIds, evidenceIds: work ? workEvidenceIds(c, work.id) : [], status: result?.status ?? (part.status === 'timeout' ? 'timeout' : 'cancelled'),
      ...(part.target ? { target: part.target } : {}), ...(work ? { workId: work.id } : {}),
      roundId: round.id, partition: definition, ...(part.reason ? { reason: part.reason } : {}), ...(replaces ? { replaces } : {}) });
  }
  round.status = 'delivered';
  c.deferredCoordination = false;
  if (!hasOrdinary(c)) {
    history.handoffs.push({ roundId: round.id, ownerWorkId: null });
    finish(c, e, 'partial', '执行请求额度已用尽，已保留已结算分片和缺口。');
    return;
  }
  const work = ownerWithEvidenceHandoff(c, e, { stageHandoff: { roundId: round.id, name: round.request, gaps: round.incomplete } });
  if (!work) throw new Error('Stage handoff must commit a continuation at the safe owner boundary');
  history.handoffs.push({ roundId: round.id, ownerWorkId: work.id });
  message(c, e, 'facilitator', `阶段成果与缺口已交回 ${c.owner}。`, 'notice');
}
