import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { digest, LocalToolError, type SkillMetadata, type SkillRegistry } from './local-skills.js';
import type { ToolInventorySnapshot } from './tool-inventory.js';
import type { TaskContext } from './types.js';
import type { GatewayBinding, LocalAction, LocalToolResult } from './local-operation.js';

type CatalogEntry = Pick<SkillMetadata, 'name' | 'description' | 'skillId' | 'skillVersion'>;
export interface ResidentCatalog { id: string; entries: CatalogEntry[] }
export interface SkillInvocation { type: 'invokeSkill'; name: string; inputs: Record<string, unknown> }
export interface SkillDescription { type: 'describeTool'; name: string }
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

const byName = (a: CatalogEntry, b: CatalogEntry) => compare(a.name, b.name) || compare(a.description, b.description) || compare(a.skillId, b.skillId);

export function withLegacyCatalogPins(catalog: ResidentCatalog, pins: TaskContext['legacyCatalogPins']): ResidentCatalog {
  if (!pins?.length) return catalog;
  const entries = new Map(catalog.entries.map(entry => [entry.skillId, entry]));
  for (const pin of pins) {
    const current = entries.get(pin.skillId), name = pin.name ?? current?.name;
    if (!name || current?.skillVersion === pin.skillVersion) continue;
    entries.set(pin.skillId, { skillId: pin.skillId, skillVersion: pin.skillVersion, name,
      description: pin.description ?? '此任务固定的旧版技能缺少用途说明。' });
  }
  return { id: catalog.id, entries: [...entries.values()].sort(byName) };
}

export async function publishSkillCatalog(root: string, skills: readonly SkillMetadata[]): Promise<ResidentCatalog> {
  const entries = skills.map(({ name, description, skillId, skillVersion }) => ({ name, description, skillId, skillVersion }))
    .sort(byName);
  const bytes = JSON.stringify(entries), id = digest(bytes);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const file = join(root, id), pending = file + '.' + randomUUID();
  try { await writeFile(pending, bytes, { mode: 0o600 }); await rename(pending, file); }
  finally { await rm(pending, { force: true }); }
  return { id, entries };
}

export async function restoreSkillCatalog(root: string, id: string): Promise<ResidentCatalog> {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new LocalToolError('SKILL_CATALOG_UNAVAILABLE');
  try {
    const bytes = await readFile(join(root, id), 'utf8');
    if (digest(bytes) === id) return { id, entries: JSON.parse(bytes) as CatalogEntry[] };
  } catch { /* Missing or unreadable archive must never select a newer version. */ }
  throw new LocalToolError('SKILL_CATALOG_UNAVAILABLE');
}

const fieldRules = {
  string: { type: 'string', required: true }, number: { type: 'number', required: true }, boolean: { type: 'boolean', required: true },
  'string?': { type: 'string', required: false }, 'number?': { type: 'number', required: false },
  'boolean?': { type: 'boolean', required: false },
} as const;
const manifestInputRules = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/), z.enum(Object.keys(fieldRules) as (keyof typeof fieldRules)[]));
const manifestSchema = z.strictObject({
  script: z.string().regex(/^scripts\/(?:[\w-]+\/)*[\w-]+\.(?:mjs|cjs|js|py)$/),
  execution: z.enum(['host', 'sandbox']),
  inputs: manifestInputRules,
});
type SkillPlan = { action: LocalAction; binding: GatewayBinding } | { result: LocalToolResult };
const rejected = (code: string, data: Record<string, unknown> = {}): SkillPlan => ({ result: { ok: false, code, data } });

export function skillInputJsonSchema(inputs: unknown) {
  const parsed = manifestInputRules.safeParse(inputs);
  if (!parsed.success) return;
  const fields = Object.entries(parsed.data).map(([field, rule]) => ({ field, ...fieldRules[rule] }));
  return { type: 'object', properties: Object.fromEntries(fields.map(({ field, type }) => [field, { type }])),
    required: fields.filter(field => field.required).map(field => field.field), additionalProperties: false } as const;
}

const described = (name: string, inputs: z.infer<typeof manifestInputRules>): SkillPlan =>
  ({ result: { ok: true, code: 'SKILL_INPUT_SCHEMA', data: { name, inputs } } });

function skillInputProblems(values: Record<string, unknown>, inputs: z.infer<typeof manifestInputRules>): SkillPlan | undefined {
  const unknownFields = Object.keys(values).filter(field => !Object.hasOwn(inputs, field));
  const invalidFields = Object.entries(inputs).filter(([field, rule]) => {
    const { type, required } = fieldRules[rule];
    if (!Object.hasOwn(values, field)) return required;
    return typeof values[field] !== type || type === 'number' && !Number.isFinite(values[field]);
  }).map(([field]) => field);
  const field = unknownFields[0] ?? invalidFields[0];
  if (field === undefined) return;
  return rejected('SKILL_INPUT_INVALID', { field, ...(unknownFields.length ? {} : { expected: inputs[field] }),
    inputs, invalidFields, unknownFields });
}

/** The caller chooses a command. Its registered argv and environment never come from the model. */
export function registeredCliHelp(snapshot: ToolInventorySnapshot | undefined, inputs: Record<string, unknown>):
  { action: Extract<LocalAction, { type: 'runCli' }> } | { result: LocalToolResult } {
  if (typeof inputs.command !== 'string' || Object.keys(inputs).length !== 1)
    return { result: { ok: false, code: 'CLI_HELP_INPUT_INVALID', data: { field: 'command' } } };
  const entry = snapshot?.cli.entries.find(item => item.command === inputs.command);
  if (!entry?.helpArgs) return { result: { ok: false, code: 'CLI_HELP_UNAVAILABLE', data: {} } };
  return { action: { type: 'runCli', executable: entry.command, args: [...entry.helpArgs], execution: entry.execution ?? 'sandbox',
    ...(entry.execution === 'host' ? { reason: `读取 ${entry.command} 的已登记宿主帮助` } : {}) } };
}

/** Selection has no execution authority. Only the runner can save and claim the returned operation. */
export async function resolveSkillInvocation(registry: SkillRegistry, catalog: ResidentCatalog, call: SkillInvocation | SkillDescription): Promise<SkillPlan> {
  const matches = catalog.entries.filter(entry => entry.name === call.name || entry.skillId === call.name);
  if (!matches.length) return rejected('SKILL_NOT_FOUND');
  if (matches.length > 1) return rejected('SKILL_AMBIGUOUS', {
    choices: matches.map(entry => ({ selector: entry.skillId, description: entry.description })),
  });
  const { name, skillId, skillVersion } = matches[0]!;
  const binding = { catalogId: catalog.id, skillId, skillVersion };
  try {
    const manifest = await (call.type === 'describeTool' ? registry.inspectGatewayManifest(skillId, skillVersion) : registry.gatewayManifest(skillId, skillVersion));
    if (manifest === undefined) {
      if (call.type === 'describeTool') return described(call.name, {});
      return skillInputProblems(call.inputs, {}) ?? { action: { type: 'loadSkill', skillId }, binding };
    }
    const parsed = manifestSchema.safeParse(manifest);
    if (!parsed.success || !registry.hasResource(skillId, skillVersion, parsed.data.script)) return rejected('SKILL_GATEWAY_INVALID');
    const { script, execution, inputs } = parsed.data;
    if (call.type === 'describeTool') return described(call.name, inputs);
    const invalid = skillInputProblems(call.inputs, inputs);
    if (invalid) return invalid;
    // JSON is one data argument. Neither option parsing nor @workspace/@skill expansion can interpret user fields.
    const data = JSON.stringify(call.inputs);
    if (Buffer.byteLength(data) > 8192) return rejected('SKILL_INPUT_TOO_LARGE');
    return { binding, action: { type: 'runCli', skillId, executable: script.endsWith('.py') ? 'python3' : 'node',
      args: [`@skill/${script}`, data], execution, ...(execution === 'host' ? { reason: `运行所选宿主技能 ${name}` } : {}) } };
  } catch (error) {
    return rejected(error instanceof LocalToolError ? error.code : 'SKILL_GATEWAY_UNAVAILABLE');
  }
}
