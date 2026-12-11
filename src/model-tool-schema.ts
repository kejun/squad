import type { z } from 'zod';
import { maximumTimeoutMs } from './budget-defaults.js';
import { checkSourceConstraints } from './check-model-input.js';
import { excludedWorkspacePath, localActionConstraints } from './local-operation.js';
import type { localGatewayActions, ownerLocalGatewayActions } from './model-tool-inventory.js';
import { webToolConstraints } from './web-tools.js';
import { toolPurposeMaxLength } from './tool-call-purpose.js';

export type JsonSchemaObject = z.core.JSONSchema.JSONSchema;

export const describeToolName = 'system.describeTool';
export const toolNameMaxLength = 128;
export const evidenceCursorInstructions = 'Prefer position: next and omit cursor. The host picks the first unread page for the selected source and stream. For a legacy cursor, copy an exact saved nextCursor from the latest page or the current nextUnreadCursor. Send cursor: null only to query progress.';
export const cliStdinInstructions = 'Omit stdin or provide an object with only path, the relative path of an existing file in the task workspace. Absolute paths, backslashes and parent components are invalid.';
export const cliArtifactPathInstructions = 'Declare the ordinary workspace-relative path of a UTF-8 text file this command creates or modifies. Use no empty, dot or parent components. The manifest skips .tmp, .home, .git, .squad-local, .env, .env.* and names ending in .sqlite or containing .sqlite- at any depth. Omit artifactPath for temporary or stdout-only output. If this command writes the requested deliverable to scratch, keep its arguments, omit artifactPath, then use a separate authorized command to copy the deliverable to an ordinary path and declare that destination.';
const savedCursorInstructions = 'Omit cursor on the first read. Copy a non-null nextCursor exactly, and stop when it is null.';

function object(properties: Record<string, JsonSchemaObject>, required: string[]): JsonSchemaObject {
  return { type: 'object', properties, required, additionalProperties: false };
}

function localText(maxLength: number = localActionConstraints.textMaxLength): JsonSchemaObject {
  return { type: 'string', maxLength, pattern: /^(?=[\s\S]*\S)[^\u0000]+$/.source };
}

function trimmedText(maxLength: number): JsonSchemaObject {
  return { type: 'string', pattern: '^\\s*\\S(?:[\\s\\S]{0,' + (maxLength - 2) + '}\\S)?\\s*$',
    description: 'Use a nonempty string with at most ' + maxLength + ' characters after trimming.' };
}

function savedCursor(pattern: RegExp): JsonSchemaObject {
  return { type: 'string', pattern: pattern.source, description: savedCursorInstructions };
}

const selector: JsonSchemaObject = { type: 'string', maxLength: toolNameMaxLength, pattern: /\S/.source };
const offset: JsonSchemaObject = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const stdinPathPattern = /^(?!\/)(?!\.\.(?:\/|$))(?![\s\S]*\/\.\.(?:\/|$))(?=[\s\S]*\S)[^\\\u0000]+$/.source;
const artifactSegment = /(?!\.{1,2}(?:\/|$))(?=[^/]*[^\s/])[^/\\:\u0000-\u001f\u007f]+/.source;
const limits = localActionConstraints;

type ModelTool = typeof localGatewayActions[number] | typeof ownerLocalGatewayActions[number]
  | 'web_search' | 'web_fetch' | 'findSkills' | 'readCheckSource' | 'describeTool' | 'invokeSkill';
const inputsByAction = {
  discoverHost: object({
    commands: { type: 'array', items: { type: 'string', pattern: limits.cliName.source } },
    query: localText(),
    terms: { type: 'array', maxItems: limits.termsMaxItems, items: localText(limits.termMaxLength) },
    cursor: localText(),
  }, []),
  listSkills: object({ query: localText(), cursor: localText() }, []),
  loadSkill: object({ skillId: localText() }, ['skillId']),
  readSkillResource: object({ skillId: localText(), path: localText(), offset }, ['skillId', 'path']),
  readArtifact: object({
    artifactId: localText(limits.receiptIdMaxLength),
    cursor: savedCursor(limits.artifactCursor),
  }, ['artifactId']),
  readEvidence: { ...object({
    sourceOperationId: localText(limits.receiptIdMaxLength),
    stream: { enum: ['stdout', 'stderr'] },
    cursor: { type: ['string', 'null'], pattern: limits.evidenceCursor.source, description: evidenceCursorInstructions },
    position: { const: 'next', description: 'Read the first unread page. Omit cursor when using position.' },
  }, ['sourceOperationId', 'stream']), not: { required: ['cursor', 'position'] } },
  readWorkspaceText: object({
    path: { type: 'string', maxLength: limits.pathMaxLength, pattern: '^' + artifactSegment + '(?:/' + artifactSegment + ')*$' },
    start: { ...offset, description: 'Optional inclusive starting Unicode code point, default 0.' },
    end: { ...offset, description: 'Optional exclusive ending Unicode code point, at least start. Defaults to the observed file end.' },
  }, ['path']),
  saveEvidenceArtifact: object({
    sourceEvidenceId: localText(limits.receiptIdMaxLength),
    expectedContentHash: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'Copy the complete verified acquisition content hash.' },
    name: { type: 'string', maxLength: limits.evidenceArtifactNameMaxLength,
      pattern: /^(?!\.{1,2}$)(?!\s)(?![\s\S]*\s$)[^/\\:\u0000-\u001f\u007f]+$/.source, description: 'Display filename only.' },
  }, ['sourceEvidenceId', 'expectedContentHash', 'name']),
  runCli: {
    ...object({
      executable: localText(),
      args: { type: 'array', maxItems: limits.argsMaxItems,
        items: { type: 'string', maxLength: limits.argMaxLength, pattern: /^[^\u0000]*$/.source } },
      cwd: localText(),
      timeoutMs: { type: 'integer', minimum: 1, maximum: maximumTimeoutMs },
      skillId: localText(),
      execution: { enum: ['sandbox', 'host'] },
      reason: { ...localText(), description: 'Required when execution is host. Give a concrete reason.' },
      stdin: { ...object({ path: { type: 'string', maxLength: limits.pathMaxLength, pattern: stdinPathPattern } }, ['path']),
        description: cliStdinInstructions },
      artifactPath: { type: 'string', maxLength: limits.pathMaxLength,
        pattern: '^' + artifactSegment + '(?:/' + artifactSegment + ')*$',
        not: { pattern: excludedWorkspacePath.source }, description: cliArtifactPathInstructions },
    }, ['executable', 'args']),
    if: { properties: { execution: { const: 'host' } }, required: ['execution'] },
    then: { required: ['reason'], properties: { reason: { maxLength: limits.hostReasonMaxLength } } },
  },
  cliHelp: object({ command: { type: 'string', description: 'Use the exact registered command name.' } }, ['command']),
  describeCli: object({ command: { type: 'string', pattern: limits.cliName.source }, execution: { enum: ['host', 'sandbox'] } }, ['command', 'execution']),
  web_search: object({
    query: trimmedText(webToolConstraints.queryMaxLength),
    limit: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  }, ['query']),
  web_fetch: object({
    url: trimmedText(webToolConstraints.urlMaxLength),
    offset: { ...offset, description: 'Omit offset on the first read. Use the next offset returned by the reader.' },
    format: { enum: [...webToolConstraints.fetchFormats] },
  }, ['url']),
  findSkills: object({ query: { type: 'string', pattern: /\S/.source } }, ['query']),
  readCheckSource: object({
    sourceId: localText(checkSourceConstraints.sourceIdMaxLength),
    stream: { enum: [...checkSourceConstraints.streams], description: 'Omit to read stdout for evidence receipts and verification, or content for references, reviews and background artifacts.' },
    cursor: savedCursor(checkSourceConstraints.cursor),
  }, ['sourceId']),
  describeTool: object({ name: selector }, ['name']),
  invokeSkill: object({ name: selector, inputs: { type: 'object' } }, ['name', 'inputs']),
} satisfies Record<ModelTool, JsonSchemaObject>;

export function isToolDescriptionInput(value: unknown): value is { name: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'name')) return false;
  const { name } = value as { name: unknown };
  return typeof name === 'string' && name.trim().length > 0 && name.length <= toolNameMaxLength;
}

export function cliDescriptionInputProblems(value: Record<string, unknown>): Record<string, string> {
  const fields: Record<string, string> = {};
  if (typeof value.command !== 'string' || !limits.cliName.test(value.command)) fields.command = 'Use the exact installed command as a bare command name.';
  if (value.execution !== 'host' && value.execution !== 'sandbox') fields.execution = 'Use host or sandbox for the selected command.';
  if (Object.keys(value).some(key => key !== 'command' && key !== 'execution')) fields.additionalProperties = 'Use only command and execution.';
  return fields;
}

export function toolInputsSchema(action: string): JsonSchemaObject | undefined {
  return Object.hasOwn(inputsByAction, action) ? inputsByAction[action as ModelTool] : undefined;
}

/** The direct action shape is still accepted and is used after built-in dispatch during repair. */
export function toolOutputSchema(action: string): JsonSchemaObject | undefined {
  const inputs = toolInputsSchema(action);
  if (!inputs) return undefined;
  return { ...inputs, properties: { type: { const: action }, purpose: toolPurpose, ...inputs.properties },
    required: ['type', ...(inputs.required ?? []), ...(action === 'invokeSkill' ? ['purpose'] : [])] };
}

const toolPurpose = { ...localText(toolPurposeMaxLength), description: 'State what this individual call should establish for the current goal.' };

export function toolInvocationSchema(name: string, inputs: JsonSchemaObject): JsonSchemaObject {
  return object({ type: { const: 'invokeSkill' }, name: { const: name }, inputs, purpose: toolPurpose }, ['type', 'name', 'inputs', 'purpose']);
}
