import { z } from 'zod';
import { maximumMapPartitions } from './budget-defaults.js';
import type { Goal, InputAction, InputAnalysis, TaskContext } from './types.js';

const text = z.string().trim().min(1).max(32_000);
const list = z.array(text).max(64);
export const criterionRefsSchema = list.optional();
export const mapReduceSchema = z.strictObject({
  kind: z.literal('mapReduce'),
  partitions: z.array(z.strictObject({ id: text, objective: text, expectedOutput: text, criterionRefs: criterionRefsSchema,
    sourceIndices: z.array(z.number().int().min(1)).min(1).max(64).optional() })).min(2).max(maximumMapPartitions),
  synthesis: text,
  sharedInputs: list.optional(),
}).refine(plan => new Set(plan.partitions.map(part => part.id)).size === plan.partitions.length);
export type MapReducePlan = z.infer<typeof mapReduceSchema>;
export const inputReferenceSchema = z.strictObject({ kind: z.enum(['message', 'artifact', 'board', 'task']), id: text, taskId: text });
const okrSchema = z.strictObject({
  keyResults: z.array(z.strictObject({
    text: z.string().trim().min(1).max(500),
    status: z.enum(['pending', 'inProgress', 'achieved']),
  })).min(1).max(8),
});
/** One contract is used at the HTTP protocol, worker and state-machine boundaries. */
export const inputIntentSchema = z.strictObject({
  action: z.enum(['request', 'supplement', 'decision', 'review']), objective: text,
  constraints: list, expectedOutputs: list, acceptanceCriteria: list,
  references: z.array(inputReferenceSchema).max(64), confidence: z.number().min(0).max(1),
  clarification: text.nullable(),
  decomposition: mapReduceSchema.nullable().optional(),
  collaboration: z.strictObject({ mode: z.enum(['clarify', 'singleOwner', 'parallel']), reason: z.string().trim().min(1).max(1_000) }).optional(),
  intentDetails: z.strictObject({ participants: list, actions: z.array(z.strictObject({ action: text, target: text })).max(64), confirmedConditions: list }).optional(),
  okr: okrSchema.optional(),
}).refine(spec => spec.confidence >= 0.65 || spec.clarification !== null, { path: ['clarification'] })
  .refine(({ collaboration, clarification, decomposition }) => {
    if (!collaboration) return true; // Existing interpretation protocol and persisted inputs.
    if (clarification) return collaboration.mode === 'clarify' && !decomposition;
    if (decomposition) return collaboration.mode === 'parallel' && decomposition.sharedInputs !== undefined;
    return collaboration.mode === 'singleOwner';
  }, { path: ['collaboration'] });
export const inputIntentJsonSchema = z.toJSONSchema(inputIntentSchema);
export type InputReference = z.infer<typeof inputReferenceSchema>;
export type InputIntentSpec = z.infer<typeof inputIntentSchema>;

/** Anchoring the whole direct message prevents quoted or incidental words becoming commands. */
export function inputControl(text: string): 'stop' | 'continue' | 'retryCheck' | undefined {
  const direct = text.trim();
  if (/^(?:请\s*)?(?:停止|停下|暂停|stop|pause)[。.!！]?$/i.test(direct)) return 'stop';
  if (/^(?:请\s*)?(?:继续|继续执行|继续任务|continue|resume)[。.!！]?$/i.test(direct)) return 'continue';
  if (/^(?:请\s*)?(?:重试检查|重试核检)[。.!！]?$/i.test(direct)) return 'retryCheck';
  return undefined;
}

/** The host may supply selected mentions; only a leading, unquoted @id is inferred from text. */
export function leadingInputMention(text: string): string | undefined {
  return /^\s*@([\w-]+)(?=\s|$)/.exec(text)?.[1];
}

export function needsInputAnalysis(text: string): boolean {
  return text.length >= 120 || (text.match(/[;；\n]/g)?.length ?? 0) >= 2
    || /(?:map[ -]?reduce|并行|汇总|逐个|逐一|上面|上次|之前|刚才|这个|那个|它|改为|改成|沿用|不要|必须|至少|最多|只能|同时|分别|如果|否则|再试一次|关键结果|\b(?:OKR|KR\d*)\b|\b(?:above|previous|that|it|must|unless|instead|at least|at most)\b)/i.test(text);
}

export function fixedSourceReference(c: Pick<TaskContext, 'sourceArtifact'>): InputReference[] {
  return c.sourceArtifact ? [{ kind: 'artifact', id: c.sourceArtifact.artifactId, taskId: c.sourceArtifact.sourceTaskId }] : [];
}

export function preserveSourceReference(c: Pick<TaskContext, 'sourceArtifact'>, spec: InputIntentSpec): InputIntentSpec {
  const references = [...spec.references];
  for (const source of fixedSourceReference(c)) {
    if (!references.some(ref => ref.kind === source.kind && ref.id === source.id && ref.taskId === source.taskId)) references.push(source);
  }
  return { ...spec, references };
}

export function createInputAnalysis(c: Pick<TaskContext, 'config' | 'epoch' | 'goalVersion' | 'sourceArtifact'>,
  id: string, rawText: string, action: InputAction, goal: Goal, force = false): InputAnalysis {
  const deep = c.config.inputAnalysis?.enabled !== false && !!c.config.models && (force || needsInputAnalysis(rawText));
  return { id, rawText, action, epoch: c.epoch, goalVersion: c.goalVersion,
    source: deep ? 'model' : 'rule', status: deep ? 'pending' : 'resolved',
    ...(deep ? {} : { spec: { action, objective: rawText, constraints: [...goal.constraints], expectedOutputs: [],
      acceptanceCriteria: [...goal.criteria], references: fixedSourceReference(c), confidence: 1, clarification: null } }) };
}

export function inputReferences(c: TaskContext): InputReference[] {
  const refs: InputReference[] = [
    { kind: 'task', id: c.taskId, taskId: c.taskId },
    ...(c.history?.tasks ?? []).map(task => ({ kind: 'task' as const, id: task.taskId, taskId: task.taskId })),
    ...[...(c.history?.messages ?? []), ...c.messages].map(message => ({ kind: 'message' as const, id: message.id, taskId: message.taskId })),
    ...c.artifacts.map(artifact => ({ kind: 'artifact' as const, id: artifact.id, taskId: c.taskId })),
    ...(c.history?.artifacts ?? []).map(artifact => ({ kind: 'artifact' as const, id: artifact.id, taskId: artifact.taskId })),
    ...c.board.map(entry => ({ kind: 'board' as const, id: entry.id, taskId: c.taskId })),
    ...(c.history?.board ?? []).map(entry => ({ kind: 'board' as const, id: entry.id, taskId: entry.taskId })),
  ];
  return [...refs, ...fixedSourceReference(c)].filter((ref, index, all) => all.findIndex(item =>
    item.kind === ref.kind && item.id === ref.id && item.taskId === ref.taskId) === index);
}

/** Schema validity alone grants no scheduling authority or reference identity. */
export function validInputIntent(value: unknown, action: unknown, references: readonly InputReference[], maxPartitions?: number): value is InputIntentSpec {
  return inputIntentProblems(value, action, references, maxPartitions).length === 0;
}

/** Return only field names defined by the schema, including for nested failures. */
export function inputIntentProblems(value: unknown, action: unknown, references: readonly InputReference[], maxPartitions?: number): string[] {
  const parsed = inputIntentSchema.safeParse(value);
  if (!parsed.success) return [...new Set(parsed.error.issues.map(issue => {
    const field = issue.path[0];
    if (typeof field === 'string' && Object.hasOwn(inputIntentSchema.shape, field)) return field;
    return issue.code === 'unrecognized_keys' ? 'additionalProperties' : 'spec';
  }))];
  const fields: string[] = [];
  if (parsed.data.action !== action) fields.push('action');
  if (maxPartitions !== undefined && parsed.data.decomposition && parsed.data.decomposition.partitions.length > maxPartitions) fields.push('decomposition');
  if (parsed.data.references.some(ref => !references.some(allowed =>
    allowed.kind === ref.kind && allowed.id === ref.id && allowed.taskId === ref.taskId))) fields.push('references');
  return fields;
}
