import { completeDocumentArguments, readerForAction, readerTargets, type CliAcquisitionReader } from '../acquisition-readers.js';
import { cliInvocationKey } from '../cli-failure.js';
import { acquisitionsForOperation, resourceIdentity, sameResourceIdentity, verifiedResourceAcquisition, type ResourceIdentity, type ResourceRequirement } from '../resource-acquisition.js';
import type { LocalAction, LocalOperation } from '../local-operation.js';
import type { Goal, Intent, TaskContext } from '../types.js';
import { canReadSourceWork } from './evidence.js';
import { yuqueDocumentCommand, yuqueDocumentPath } from '../yuque-cli.js';

type CliAction = Extract<LocalAction, { type: 'runCli' }>;

/** Only a dedicated reader's declared, complete argument list is eligible for saved-evidence reuse. */
export function exactDocumentReader(readers: readonly CliAcquisitionReader[], action: CliAction) {
  const reader = readerForAction(readers, action);
  if (!reader || reader.format !== 'json-document' || action.stdin || action.artifactPath || action.skillId || action.cwd && action.cwd !== '.') return;
  const prefix = reader.argsPrefix?.length;
  if (!prefix || !('index' in reader.resource) || reader.resource.index !== prefix) return;
  if (reader.documentIdArgument !== undefined && reader.documentIdArgument !== prefix + 1) return;
  if (!completeDocumentArguments(reader, action.args)) return;
  return reader;
}

function hasOutputEffects(op: LocalOperation) {
  const data = op.result?.data;
  return !!data?.outputFilesTruncated || Array.isArray(data?.outputFiles) && data.outputFiles.length > 0;
}

export function savedDocumentRead(c: TaskContext, work: Intent, action: CliAction, reader: CliAcquisitionReader,
  workspaceId: string, bindingMatches: (op: LocalOperation) => boolean = () => true): LocalOperation | undefined {
  const key = cliInvocationKey(action);
  const requirements = [...(c.goal.resourceRequirements ?? []), ...((work.payload.resourceRequirements as ResourceRequirement[] | undefined) ?? [])];
  for (let i = c.intents.length - 1; i >= 0; i--) {
    const source = c.intents[i]!;
    if (source.epoch !== work.epoch || source.goalVersion !== work.goalVersion) continue;
    const operations = source.localOperations ?? [];
    for (let j = operations.length - 1; j >= 0; j--) {
      const op = operations[j]!;
      if (op.status !== 'succeeded' || op.workspaceId !== workspaceId || op.action.type !== 'runCli' || op.action.artifactPath || hasOutputEffects(op) ||
        cliInvocationKey(op.action) !== key || !canReadSourceWork(c, work, source, op.id) || !bindingMatches(op)) continue;
      const match = acquisitionsForOperation(c, source, op).find(receipt => receipt.verifier?.id === reader.id &&
        receipt.verifier.version === reader.version && verifiedResourceAcquisition(receipt));
      if (!match || requirements.some(r => sameResourceIdentity(r.resource, match.resource) &&
        (r.contentHash && r.contentHash !== match.contentHash || r.freshness === 'current' && (source.id !== work.id || op.parentAttempt !== work.attempt)))) continue;
      return op;
    }
  }
  return undefined;
}

export const unverifiedReadLimit = 4;
const scriptHosts = new Set(['node', 'python', 'python3', 'sh', 'bash']);
const yuqueInvocation = /\byuque['",\s\[]+show['",\s]+doc['",\s]+([\w:/%.?=#&~-]+)/;

function yuqueResource(goal: Goal, id: string | undefined) {
  if (!id || id.startsWith('-')) return;
  const url = resourceIdentity({ kind: 'url', url: id });
  if (url) return url;
  const path = yuqueDocumentPath(id);
  if (path) {
    const declared = goal.resourceRequirements?.map(item => item.resource).filter(resource => {
      if (resource.kind !== 'url') return false;
      const parsed = URL.parse(resource.url);
      return !!parsed && /(?:^|\.)yuque\.com$/.test(parsed.hostname) && parsed.pathname.slice(1) === id;
    });
    if (declared?.length === 1) return declared[0];
    return { kind: 'document' as const, service: 'yuque', namespace: path.slice(0, 2).join('/'), id: path[2]! };
  }
  // Resolve a slug to its declared URL only if it is unambiguous.
  const declared = goal.resourceRequirements?.filter(({ resource }) => resource.kind === 'url' && !!resourceIdentity(resource) && new URL(resource.url).pathname.split('/').at(-1) === id);
  return declared?.length === 1 ? declared[0]!.resource : resourceIdentity({ kind: 'document', service: 'yuque', namespace: 'show-doc', id });
}

/** Recognizable document reads share one acquisition budget across changes to local output windows.
 * An arbitrary command mentioning a URL is allowed to follow its ordinary execution protocol. */
export function documentReadTarget(goal: Goal, action: CliAction, readers: readonly CliAcquisitionReader[]): ResourceIdentity | undefined {
  if (action.stdin || action.artifactPath || action.args.some(arg => /^(?:--(?:out|output|output-file|write|save)(?:=|$)|-o$)/.test(arg))) return;
  const reader = readerForAction(readers, action);
  if (reader && 'index' in reader.resource) return readerTargets(reader, action.args)[0]?.resource;
  if (yuqueDocumentCommand(action)) return yuqueResource(goal, action.args[2]);
  if (!scriptHosts.has(action.executable)) return;
  const script = action.args.join(' '), invoke = yuqueInvocation.exec(script);
  if (!invoke) return;
  if (invoke[1] && (/^https?:/.test(invoke[1]) || !goal.resourceRequirements?.length)) return yuqueResource(goal, invoke[1]);
  const tokens = new Set(script.split(/[\s'",()[\]{};]+/));
  const declared = (goal.resourceRequirements ?? []).filter(({ resource }) => resource.kind !== 'file' && tokens.has(resource.kind === 'url' ? resource.url : resource.id));
  return declared.length === 1 ? declared[0]!.resource : yuqueResource(goal, invoke[1]);
}

export function documentReadExhausted(c: TaskContext, action: CliAction, readers: readonly CliAcquisitionReader[], member?: Intent): boolean {
  const target = documentReadTarget(c.goal, action, readers);
  if (!target) return false;
  const exact = exactDocumentReader(readers, action);
  const pins = [...(c.goal.resourceRequirements ?? []), ...((member?.payload.resourceRequirements as ResourceRequirement[] | undefined) ?? [])]
    .filter(r => r.contentHash && sameResourceIdentity(r.resource, target));
  let attempts = 0;
  for (const work of c.intents) {
    if (work.epoch !== c.epoch || work.goalVersion !== c.goalVersion) continue;
    for (const op of work.localOperations ?? []) {
      const completed = op.status === 'succeeded' && op.result?.ok ||
        op.status === 'failed' && op.startedAt !== undefined && typeof op.result?.data.exitCode === 'number';
      if (!completed || op.action.type !== 'runCli' || hasOutputEffects(op)) continue;
      const previous = documentReadTarget(c.goal, op.action, readers);
      if (!previous || !sameResourceIdentity(target, previous)) continue;
      const priorReader = exactDocumentReader(readers, op.action);
      // A real full reader can still recover after partial or opaque attempts.
      if (exact && (priorReader !== exact || cliInvocationKey(op.action) !== cliInvocationKey(action))) continue;
      if (priorReader && acquisitionsForOperation(c, work, op).some(receipt => receipt.verifier?.id === priorReader.id &&
        receipt.verifier.version === priorReader.version && verifiedResourceAcquisition(receipt) && pins.every(r => r.contentHash === receipt.contentHash))) continue;
      if (++attempts >= unverifiedReadLimit) return true;
    }
  }
  return false;
}
