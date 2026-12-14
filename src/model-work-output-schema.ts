import { z } from 'zod';
import { judgmentsSchema } from './delivery-acceptance.js';
import { inputIntentJsonSchema } from './input-intent.js';
import type { WorkOutput } from './runner.js';
import { sourceItemLabel, sourceItemsSchema } from './source-items.js';
import { groupResultBytes } from './task/result-aggregation.js';
import { stageStepSchema } from './task/stages.js';

type Schema = z.core.JSONSchema.JSONSchema;
type Properties = NonNullable<Schema['properties']>;

function closedObject(properties: Properties, required: string[]): Schema {
  return { type: 'object', properties, required, additionalProperties: false };
}

function response(type: WorkOutput['type'], properties: Properties = {}, required: string[] = []): Schema {
  return closedObject({ type: { const: type }, ...properties }, ['type', ...required]);
}

function embedded({ $schema: _dialect, ...schema }: Schema): Schema {
  return schema;
}

const string: Schema = { type: 'string' };
const nonempty: Schema = { ...string, pattern: '\\S' };
const stringList: Schema = { type: 'array', items: string };
const artifacts: Schema = { type: 'array', items: { $ref: '#/$defs/artifactDraft' } };
const artifactDraft: Schema = {
  ...closedObject({ name: { ...nonempty, allOf: [{ pattern: '^[^\\r\\n\\u0000]+$' }] }, content: nonempty,
    replacesArtifactId: nonempty, sourceItems: embedded(z.toJSONSchema(sourceItemsSchema)) }, ['name', 'content']),
  if: { required: ['sourceItems'] },
  then: { properties: { content: { not: { pattern: sourceItemLabel.source } } } },
};
const deliveryFindings: Schema = {
  type: 'array', maxItems: 3,
  items: closedObject({ kind: { enum: ['missing_requirement', 'unusable_output', 'material_error'] }, reason: nonempty }, ['kind', 'reason']),
};
const answerStatus: Schema = { enum: ['success', 'partial', 'failed'] };
const answerTextWhenUsable: Schema = {
  if: { not: { required: ['status'], properties: { status: { const: 'failed' } } } },
  then: { properties: { text: nonempty } },
};
const groupAnswer: Schema = {
  ...response('answer', { text: { ...string, maxLength: groupResultBytes, description: `At most ${groupResultBytes} UTF-8 bytes after JSON escaping.` },
    status: answerStatus }, ['text']),
  ...answerTextWhenUsable,
};
const presentationFields = { summary: nonempty, artifacts, deliveryFindings };
const colleague: Schema = { ...nonempty, description: 'Use the exact ID of a configured member other than the current owner.' };
const assistanceRefs: Schema = { ...stringList,
  description: 'For an assistance assignment, list the IDs from context.evidenceIndex for saved receipts the member must read. Include them even if the question mentions them.' };
const decision: Schema = {
  ...closedObject({ action: { enum: ['continue', 'assist', 'review', 'replan', 'askUser', 'finish'] }, reason: nonempty,
    target: colleague, question: nonempty, expected: nonempty, plan: nonempty, refs: assistanceRefs }, ['action', 'reason']),
  allOf: [
    { if: { properties: { action: { const: 'assist' } } }, then: { required: ['target'] } },
    { if: { properties: { action: { enum: ['assist', 'review', 'askUser'] } } }, then: { required: ['question'] } },
    { if: { properties: { action: { enum: ['assist', 'review'] } } }, then: { required: ['expected'] } },
    { if: { properties: { action: { const: 'replan' } } }, then: { required: ['plan'] } },
  ],
};
const criteriaResults = embedded(z.toJSONSchema(judgmentsSchema));
const manualCheckOutput = response('check', { criteriaResults }, ['criteriaResults']);
const evidenceCloseoutDecision = response('decision', {
  decision: closedObject({ action: { const: 'continue' }, reason: nonempty }, ['action', 'reason']),
}, ['decision']);
const schemas: Record<WorkOutput['type'], Schema> = {
  interpretation: response('interpretation', { spec: {
    ...embedded(inputIntentJsonSchema),
    if: { properties: { confidence: { exclusiveMaximum: 0.65 } } },
    then: { properties: { clarification: string } },
  } }, ['spec']),
  stage: response('stage', { step: { type: 'object', ...embedded(z.toJSONSchema(stageStepSchema)) } }, ['step']),
  answer: { ...response('answer', { text: string, status: answerStatus, ...presentationFields }, ['text']), ...answerTextWhenUsable },
  help: response('help', { target: colleague, question: nonempty, expected: nonempty, refs: assistanceRefs }, ['target', 'question', 'expected']),
  deliver: response('deliver', { text: nonempty, artifactIds: stringList, backgroundArtifactIds: stringList, ...presentationFields,
    reviewNotes: { ...nonempty, description: 'Optional private note to the publication checker about this submission.' } }, ['text', 'artifactIds']),
  blocked: response('blocked', { reason: nonempty }, ['reason']),
  askUser: response('askUser', { question: nonempty }, ['question']),
  decision: response('decision', { decision }, ['decision']),
  check: response('check', { criteriaResults, repair: closedObject({ text: nonempty, artifacts }, ['text', 'artifacts']) }, ['criteriaResults']),
  settled: response('settled'),
};

/** Schema for final model results. The host still checks identifiers against the current work. */
export function workOutputSchema(allowed: readonly WorkOutput['type'][], options: { manualCheck?: boolean; aggregationGroup?: boolean; evidenceCloseout?: boolean; edit?: Schema } = {}): Schema {
  const variants = allowed.map(type => type === 'deliver' && options.edit ? embedded(options.edit)
    : type === 'check' && options.manualCheck ? manualCheckOutput
    : type === 'answer' && options.aggregationGroup ? groupAnswer
    : type === 'decision' && options.evidenceCloseout ? evidenceCloseoutDecision : schemas[type]);
  const schema = variants.length === 1 ? variants[0]! : { oneOf: variants };
  return allowed.some(type => type === 'deliver' || type === 'answer' && !options.aggregationGroup || type === 'check' && !options.manualCheck)
    ? { ...schema, $defs: { artifactDraft } } : schema;
}
