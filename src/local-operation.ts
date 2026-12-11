import { maximumTimeoutMs } from './budget-defaults.js';
import { localPhysicalPending, localUnsettled } from './local-operation-state.js';
import { artifactForWork } from './task/delivery.js';
import { hostSessionMatches } from './host-session.js';
import { evidencePageFeedback, evidenceSource, selectEvidenceReadPosition, type EvidenceStream } from './task/evidence.js';
import { bindHostValidationOperation, verificationActionProblem } from './task/verification.js';
import { countReadOperation, readFinalizationReason } from './task/read-progress.js';
import { knownCliFailureLimit, repeatedCliFailures } from './cli-failure.js';
import { unconfinedEffectsKey, type ResourceLease } from './local-resource-policy.js';
import { savedToolCallPurpose } from './tool-call-purpose.js';
import { savedPageCursor } from './saved-page.js';
import { cliTruncationFlags } from './cli-output.js';
/** Persisted child-operation contract. This module has no filesystem, process or network I/O. */
import { localEnabled, type Intent, type TaskContext, type TaskEvent, type TeamConfig } from './types.js';
export { localAwaitingApproval, localPhysicalPending, localUnsettled } from './local-operation-state.js';
export { localEnabled } from './types.js';

export type LocalAction =
  | { type: 'verifyWorkspace'; expectedRevision: string }
  | { type: 'readArtifact'; artifactId: string; cursor?: string }
  | ({ type: 'readEvidence'; sourceOperationId: string; stream: EvidenceStream }
    & ({ cursor?: string | null; position?: never } | { position: 'next'; cursor?: never }))
  | { type: 'readWorkspaceText'; path: string; start?: number; end?: number }
  | { type: 'saveEvidenceArtifact'; sourceEvidenceId: string; expectedContentHash: string; name: string }
  | { type: 'discoverHost'; commands?: string[]; query?: string; terms?: string[]; cursor?: string }
  | { type: 'listSkills'; query?: string; cursor?: string }
  | { type: 'loadSkill'; skillId: string }
  | { type: 'readSkillResource'; skillId: string; path: string; offset?: number }
  | { type: 'runCli'; executable: string; args: string[]; cwd?: string; timeoutMs?: number; skillId?: string; execution?: 'sandbox' | 'host'; reason?: string; stdin?: { path: string }; artifactPath?: string };
export interface LocalMessage { role: 'user' | 'assistant'; content: string }
export interface LocalToolResult { ok: boolean; code: string; data: Record<string, unknown> }
export interface CapturedCliArtifact { path: string; content: string; sha256: string }
export const cliArtifactMaxBytes = 1024 * 1024;
/** These components are omitted from the workspace manifest, including at nested paths. */
export const excludedWorkspacePath = /(?:^|\/)(?:\.git|\.home|\.tmp|\.squad-local|\.env(?:\.[^/]*)?|[^/]*\.sqlite(?:-[^/]*)?)(?:\/|$)/;
export const evidenceArtifactSaveReady = 'EVIDENCE_ARTIFACT_SAVE_READY';
type CliArtifactResult = { artifact?: CapturedCliArtifact };
export interface LocalCheckpoint { messages: LocalMessage[]; nextOperation: number; pendingOperationId?: string }
export interface SkillBinding { skillId: string; skillVersion: string }
export interface GatewayBinding extends SkillBinding { catalogId: string }
export interface HostCommandPlan {
  executable: string; args: string[]; cwd: string; workspaceRevision: string;
  executableHash: string; environmentHash: string; host: string; account: string; reason: string;
  stdin?: { path: string; sha256: string; bytes: number };
}
export interface HostApproval {
  id: string; digest: string; plan: HostCommandPlan; expiresAt: number; sessionGrantId?: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
}
export const hostApprovalLifetimeMs = 10 * 60_000;
interface HostReadVerification { verifier: string; binding: string }
export interface HostReadAuthorization extends HostReadVerification {
  kind: 'registered_read';
  claim: readonly [operationId: string, namespace: string, requestHash: string, sessionId: string | undefined,
    workId: string, epoch: number, goalVersion: number, parentAttempt: number, attempt: number];
  configVersion: string;
  toolVersion: string;
  plan: HostCommandPlan;
}
export interface LocalStartedMetadata { workspaceRevision?: string; isolated?: boolean; hostRead?: HostReadAuthorization }
export interface LocalOperation {
  id: string; namespace: string; requestHash: string; action: LocalAction;
  status: 'queued' | 'claimed' | 'awaitingApproval' | 'running' | 'succeeded' | 'failed' | 'cancelling' | 'cancelled' | 'uncertain';
  parentAttempt: number; attempt: number; sessionId?: string;
  workspaceId?: string; workspaceRevision?: string; isolated?: boolean;
  workspaceWait?: { since: number };
  conflictKey?: string; resourceLeases?: ResourceLease[]; preparedAt?: number;
  createdAt: number; startedAt?: number; finishedAt?: number;
  result?: LocalToolResult;
  approval?: HostApproval;
  hostRead?: HostReadVerification;
  hostRetryIntentId?: string;
  hostRetryOf?: string;
  hostRetryRequestId?: string;
  deadline?: number;
  skillBindings?: SkillBinding[];
  executionCharged?: boolean;
  forceManualApproval?: boolean;
}
export type LocalEvent =
  | { type: 'LOCAL_REQUEST'; gatewayBinding?: GatewayBinding; intentId: string; operationId: string; namespace: string; requestHash: string; action: LocalAction; parentAttempt: number; messages: LocalMessage[]; workspaceId?: string; conflictKey?: string; resourceLeases?: ResourceLease[] }
  | { type: 'LOCAL_REJECTED'; intentId: string; operationId: string; parentAttempt: number; result: LocalToolResult }
  | { type: 'LOCAL_CLAIM'; intentId: string; operationId: string; parentAttempt: number; sessionId: string; leaseAvailable: boolean }
  | { type: 'LOCAL_APPROVAL_REQUIRED'; intentId: string; operationId: string; sessionId: string; approval: HostApproval }
  | { type: 'LOCAL_APPROVAL_DECISION'; intentId: string; operationId: string; approvalId: string; decision: 'approve' | 'approveSession' | 'deny' }
  | { type: 'LOCAL_RETRY_EXPIRED'; intentId: string; operationId: string }
  | { type: 'LOCAL_APPROVAL_EXPIRED'; intentId: string; operationId: string }
  | ({ type: 'LOCAL_STARTED'; intentId: string; operationId: string; sessionId: string } & LocalStartedMetadata)
  | { type: 'LOCAL_PREPARED'; intentId: string; operationId: string; sessionId: string; workspaceRevision?: string; isolated?: boolean }
  | ({ type: 'LOCAL_RESULT'; intentId: string; operationId: string; sessionId: string; result: LocalToolResult; settled: boolean; effectsKnown: boolean } & CliArtifactResult)
  | ({ type: 'LOCAL_RECONCILE'; intentId: string; operationId: string; sessionId: string; resolution: 'notStarted' | 'receipt'; result?: LocalToolResult; detail: string } & CliArtifactResult);

export const localActionFields = {
  discoverHost: ['commands', 'query', 'terms', 'cursor'], verifyWorkspace: ['expectedRevision'], listSkills: ['query', 'cursor'],
  loadSkill: ['skillId'], readSkillResource: ['skillId', 'path', 'offset'], readEvidence: ['sourceOperationId', 'stream', 'cursor', 'position'],
  readWorkspaceText: ['path', 'start', 'end'],
  saveEvidenceArtifact: ['sourceEvidenceId', 'expectedContentHash', 'name'],
  readArtifact: ['artifactId', 'cursor'], runCli: ['executable', 'args', 'cwd', 'timeoutMs', 'skillId', 'execution', 'reason', 'stdin', 'artifactPath'],
} as const satisfies Record<LocalAction['type'], readonly string[]>;

export const localActionConstraints = {
  textMaxLength: 4096,
  receiptIdMaxLength: 1024,
  evidenceCursor: savedPageCursor,
  artifactCursor: savedPageCursor,
  cliName: /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/,
  termsMaxItems: 64,
  termMaxLength: 256,
  argsMaxItems: 128,
  argMaxLength: 8192,
  hostReasonMaxLength: 1000,
  pathMaxLength: 4096,
  evidenceArtifactNameMaxLength: 128,
} as const;

export function validLocalAction(value: unknown): value is LocalAction {
  return localActionProblem(value) === undefined;
}

export function localActionProblem(value: unknown): string | undefined {
  return localActionProblems(value)[0];
}

export function localActionProblems(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['type'];
  const a = value as Record<string, unknown>;
  const limits = localActionConstraints;
  const text = (v: unknown, max: number = limits.textMaxLength) => typeof v === 'string' && !!v.trim() && v.length <= max && !v.includes('\0');
  const optional = (key: string) => a[key] === undefined || text(a[key]);
  const invalidFields = (checks: Record<string, boolean>) => Object.keys(checks).filter(key => !checks[key]);
  if (typeof a.type !== 'string' || !Object.hasOwn(localActionFields, a.type)) return ['type'];
  const fields: readonly string[] = localActionFields[a.type as LocalAction['type']];
  const unknownFields = Object.keys(a).some(key => key !== 'type' && !fields.includes(key));
  let invalid: string[];
  switch (a.type) {
    case 'verifyWorkspace': invalid = invalidFields({ expectedRevision: typeof a.expectedRevision === 'string' && /^[a-f0-9]{64}$/.test(a.expectedRevision) }); break;
    case 'discoverHost': invalid = invalidFields({ query: optional('query'), cursor: optional('cursor'),
      terms: a.terms === undefined || Array.isArray(a.terms) && a.terms.length <= limits.termsMaxItems
        && a.terms.every(term => text(term, limits.termMaxLength)),
      commands: a.commands === undefined || Array.isArray(a.commands)
        && a.commands.every(command => typeof command === 'string' && limits.cliName.test(command)) }); break;
    case 'listSkills': invalid = invalidFields({ query: optional('query'), cursor: optional('cursor') }); break;
    case 'loadSkill': invalid = invalidFields({ skillId: text(a.skillId) }); break;
    case 'readArtifact': invalid = invalidFields({ artifactId: text(a.artifactId, limits.receiptIdMaxLength),
      cursor: a.cursor === undefined || typeof a.cursor === 'string' && limits.artifactCursor.test(a.cursor) }); break;
    case 'readEvidence': invalid = invalidFields({ sourceOperationId: text(a.sourceOperationId, limits.receiptIdMaxLength), stream: a.stream === 'stdout' || a.stream === 'stderr',
      cursor: a.cursor === undefined || a.cursor === null || typeof a.cursor === 'string' && limits.evidenceCursor.test(a.cursor),
      position: a.position === undefined || a.position === 'next' && a.cursor === undefined }); break;
    case 'readWorkspaceText': invalid = invalidFields({ path: validWorkspaceRelativePath(a.path),
      start: a.start === undefined || Number.isSafeInteger(a.start) && Number(a.start) >= 0,
      end: a.end === undefined || Number.isSafeInteger(a.end) && Number(a.end) >= Number(a.start ?? 0) }); break;
    case 'saveEvidenceArtifact': invalid = invalidFields({ sourceEvidenceId: text(a.sourceEvidenceId, limits.receiptIdMaxLength),
      expectedContentHash: typeof a.expectedContentHash === 'string' && /^[a-f0-9]{64}$/.test(a.expectedContentHash),
      name: typeof a.name === 'string' && text(a.name, limits.evidenceArtifactNameMaxLength) && a.name === a.name.trim()
        && a.name !== '.' && a.name !== '..' && !/[\\/:\x00-\x1f\x7f]/.test(a.name) }); break;
    case 'readSkillResource': invalid = invalidFields({ skillId: text(a.skillId), path: text(a.path),
      offset: a.offset === undefined || Number.isSafeInteger(a.offset) && Number(a.offset) >= 0 }); break;
    case 'runCli': invalid = invalidFields({ executable: text(a.executable),
      args: Array.isArray(a.args) && a.args.length <= limits.argsMaxItems
        && a.args.every(v => typeof v === 'string' && v.length <= limits.argMaxLength && !v.includes('\0')),
      cwd: optional('cwd'), skillId: optional('skillId'), reason: a.execution === 'host' ? text(a.reason, limits.hostReasonMaxLength) : optional('reason'),
      stdin: a.stdin === undefined || validCliStdin(a.stdin), execution: a.execution === undefined || a.execution === 'sandbox' || a.execution === 'host',
      artifactPath: a.artifactPath === undefined || validWorkspaceRelativePath(a.artifactPath) && !excludedWorkspacePath.test(a.artifactPath),
      timeoutMs: a.timeoutMs === undefined || Number.isSafeInteger(a.timeoutMs) && Number(a.timeoutMs) > 0 && Number(a.timeoutMs) <= maximumTimeoutMs }); break;
    default: return ['type'];
  }
  if (unknownFields) invalid.push('additionalProperties');
  return invalid;
}
function validWorkspaceRelativePath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= localActionConstraints.pathMaxLength && !/[\\:\x00-\x1f\x7f]/.test(path)
    && path.split('/').every(part => part.trim() && part !== '.' && part !== '..');
}

function cliArtifactResultProblem(op: LocalOperation, event: Extract<LocalEvent, { type: 'LOCAL_RESULT' | 'LOCAL_RECONCILE' }>): string | null {
  const artifact = event.artifact;
  if (artifact === undefined) return null;
  return op.action.type === 'runCli' && op.action.artifactPath !== undefined && op.startedAt !== undefined
    && event.result?.ok && (event.type === 'LOCAL_RESULT' ? event.settled && event.effectsKnown : event.resolution === 'receipt')
    && artifact && artifact.path === op.action.artifactPath && !excludedWorkspacePath.test(artifact.path) && /^[a-f0-9]{64}$/.test(artifact.sha256)
    && typeof artifact.content === 'string' && artifact.content.trim().length > 0
    && new TextEncoder().encode(artifact.content).length <= cliArtifactMaxBytes ? null : 'INVALID_CLI_ARTIFACT';
}

export function cliArtifactIds(...works: (Intent | undefined)[]): string[] {
  const byPath = new Map<string, string>();
  for (const work of works) for (const op of work?.localOperations ?? []) {
    if (op.status !== 'succeeded' || op.action.type !== 'runCli' || !op.action.artifactPath) continue;
    const artifact = op.result?.data.artifact as { id?: string } | undefined;
    if (artifact?.id) byPath.set(op.action.artifactPath, artifact.id);
  }
  return [...byPath.values()];
}
export function validCliStdin(value: unknown): value is { path: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'path')) return false;
  const path = (value as { path?: unknown }).path;
  return typeof path === 'string' && !!path.trim() && path.length <= localActionConstraints.pathMaxLength && !path.includes('\0')
    && !path.startsWith('/') && !path.includes('\\') && !path.split('/').includes('..');
}
function checkpointReceipt(operation: LocalOperation | undefined): boolean {
  return !!operation && operation.status === 'succeeded' && operation.result?.ok === true && (
    ['discoverHost', 'listSkills'].includes(operation.action.type) && operation.result.code === operation.action.type
    || operation.action.type === 'readWorkspaceText' && ['WORKSPACE_TEXT_PAGE', 'WORKSPACE_TEXT_END'].includes(operation.result.code));
}

/** The full frozen capture or catalog stays on the operation. */
function projectCheckpointMessage(work: Intent, message: LocalMessage): LocalMessage {
  if (message.role !== 'user') return message;
  try {
    const receipt = JSON.parse(message.content) as Record<string, unknown>;
    if (receipt.type !== 'local_tool_result' || receipt.untrusted !== true
      || Object.keys(receipt).some(key => !['type', 'operationId', 'untrusted', 'ok', 'code', 'data', 'purpose'].includes(key))) return message;
    const source = work.localOperations?.find(operation => operation.id === receipt.operationId && checkpointReceipt(operation));
    if (!source?.result || receipt.ok !== source.result.ok || receipt.code !== source.result.code
      || JSON.stringify(receipt.data) !== JSON.stringify(source.result.data)) return message;
    return { ...message, content: JSON.stringify({ ...receipt, data: { persistedMetadataOperationId: source.id } }) };
  } catch { return message; }
}

/** Full host-generated metadata receipts do not consume the conversational payload limit. */
function checkpointWithinLimit(work: Intent, messages: LocalMessage[]): boolean {
  return JSON.stringify(messages.map(message => projectCheckpointMessage(work, message))).length <= 1_900_000;
}
export const localWorkspaceWaiting = (work: Intent) => work.localOperations?.some(op => op.status === 'queued' && op.workspaceWait !== undefined) ?? false;
export const taskResourceWaiting = (c: TaskContext) => !c.stopped && c.outcome === null && c.intents.some(work => work.kind !== 'cancel'
  && work.epoch === c.epoch && work.goalVersion === c.goalVersion && ['pending', 'inflight'].includes(work.status) && localWorkspaceWaiting(work));
export function heldLocalResourceLeases(op: LocalOperation): ResourceLease[] {
  // A requeued attempt may still carry the preceding attempt's preparation receipt.
  return op.resourceLeases?.filter(lease => op.status === 'queued' || op.preparedAt === undefined || lease.phase === 'execute')
    ?? (op.workspaceId ? [{ key: op.workspaceId, mode: 'write', phase: 'execute' }] : []);
}
function resourcePlanProblem(event: Extract<LocalEvent, { type: 'LOCAL_REQUEST' }>, work: Intent): string | null {
  const workspaceRead = event.action.type === 'readWorkspaceText';
  if (!workspaceRead && event.resourceLeases === undefined && event.conflictKey === undefined) return null;
  if (!['runCli', 'verifyWorkspace', 'readWorkspaceText'].includes(event.action.type) || !event.workspaceId || !event.conflictKey?.trim()
    || !Array.isArray(event.resourceLeases) || !event.resourceLeases.length) return 'INVALID_LOCAL_RESOURCES';
  if (!event.resourceLeases.every(lease => lease && typeof lease.key === 'string' && !!lease.key.trim() && lease.key.length <= 4096
    && !lease.key.includes('\0') && ['read', 'write'].includes(lease.mode) && ['prepare', 'execute'].includes(lease.phase))
    || new Set(event.resourceLeases.map(lease => `${lease.key}:${lease.phase}`)).size !== event.resourceLeases.length
    || !event.resourceLeases.some(lease => lease.key === event.conflictKey && lease.phase === 'execute')) return 'INVALID_LOCAL_RESOURCES';
  const preparation = event.resourceLeases.filter(lease => lease.phase === 'prepare');
  if (workspaceRead) {
    const reads = event.resourceLeases.filter(lease => lease.phase === 'execute');
    if (event.conflictKey !== event.workspaceId || reads.some(lease => lease.mode !== 'read')
      || !reads.some(lease => lease.key === unconfinedEffectsKey)) return 'INVALID_LOCAL_RESOURCES';
    const copy = preparation[0];
    if (copy && (preparation.length !== 1 || (work.kind !== 'check' && !work.discussionId)
      || copy.mode !== 'write' || copy.key === event.workspaceId || copy.key === unconfinedEffectsKey
      || !reads.some(lease => lease.key === copy.key))) return 'INVALID_LOCAL_RESOURCES';
  } else if (preparation.length && (event.action.type !== 'runCli' || event.action.execution === 'host')) return 'INVALID_LOCAL_RESOURCES';
  return null;
}
export function hostRetryMemberAllowed(config: TeamConfig, source: Intent): boolean {
  return (source.kind === 'facilitator' || source.kind === 'check' || config.bots.some(bot => bot.id === source.target))
    && localEnabled(config, source.target);
}
export function hostRetrySourceAllowed(c: TaskContext, op: LocalOperation, config = c.config): boolean {
  if (!op.hostRetryRequestId) return true;
  const request = c.hostRetryRequests?.find(r => r.id === op.hostRetryRequestId);
  const source = c.intents.find(w => w.id === request?.sourceWorkId);
  return !!source && hostRetryMemberAllowed(config, source);
}
export function localRecoveryBlocked(c: TaskContext): boolean {
  return ['Execution version incompatible', 'Tool permission revoked', 'Execution member unavailable',
    'Model configuration changed', 'Input analysis configuration changed'].includes(c.reason);
}
export function localParentProblem(c: TaskContext, work: Intent | undefined, at: number, attempt?: number): string | null {
  if (c.stopped) return 'STOPPED';
  if (localRecoveryBlocked(c)) return 'INCOMPATIBLE_EXECUTION';
  if (!work || work.status !== 'inflight' || attempt !== undefined && attempt !== work.attempt) return 'WORK_NOT_INFLIGHT';
  if (work.epoch !== c.epoch || work.goalVersion !== c.goalVersion) return 'STALE_WORK';
  if (work.deadline !== null && at >= work.deadline) return 'WORK_EXPIRED';
  if (!['owner', 'assistance', 'facilitator', 'check'].includes(work.kind)) return 'LOCAL_TOOLS_NOT_ALLOWED';
  if (!localEnabled(c.config, work.target)) return 'LOCAL_TOOLS_DISABLED';
  if ((work.payload.capabilities as { localTools?: boolean } | undefined)?.localTools !== true) return 'LOCAL_TOOLS_NOT_AUTHORIZED';
  return null;
}

function hostReadClaim(op: LocalOperation, work: Intent): HostReadAuthorization['claim'] {
  return [op.id, op.namespace, op.requestHash, op.sessionId, work.id, work.epoch, work.goalVersion, work.attempt, op.attempt];
}

/** Internal start evidence from a verified host reader. A model action cannot provide this. */
export function hostReadAuthorization(op: LocalOperation, work: Intent, config: Pick<TeamConfig, 'version' | 'toolVersion'>,
  plan: HostCommandPlan, { verifier, binding }: HostReadVerification): HostReadAuthorization {
  return { kind: 'registered_read', claim: hostReadClaim(op, work), configVersion: config.version,
    toolVersion: config.toolVersion, verifier, binding, plan };
}

function validHostReadAuthorization(c: TaskContext, work: Intent, op: LocalOperation, started: LocalStartedMetadata): boolean {
  const verified = started.hostRead;
  if (!verified || verified.kind !== 'registered_read' || verified.configVersion !== c.config.version || verified.toolVersion !== c.config.toolVersion
    || op.status !== 'claimed' || op.startedAt !== undefined || op.approval || op.hostRetryRequestId || op.forceManualApproval) return false;
  const action = op.action;
  if (action.type !== 'runCli' || action.execution !== 'host' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(action.executable)
    || (action.cwd ?? '.') !== '.' || action.skillId || action.stdin || action.artifactPath) return false;
  const claim = hostReadClaim(op, work);
  if (!Array.isArray(verified.claim) || verified.claim.length !== claim.length || !claim.every((part, index) => part === verified.claim[index])
    || typeof verified.verifier !== 'string' || !verified.verifier.trim() || verified.verifier.length > 128
    || typeof verified.binding !== 'string' || !/^[a-f0-9]{64}$/.test(verified.binding)) return false;
  const { plan } = verified;
  return !!plan && validLocalAction({ type: 'runCli', executable: plan.executable, args: plan.args, cwd: plan.cwd })
    && plan.executable.startsWith('/') && plan.cwd.startsWith('/') && plan.stdin === undefined && plan.reason === action.reason
    && plan.args.length === action.args.length && action.args.every((arg, index) => arg === plan.args[index])
    && plan.workspaceRevision === started.workspaceRevision && (op.preparedAt === undefined || op.workspaceRevision === plan.workspaceRevision)
    && [plan.workspaceRevision, plan.executableHash, plan.environmentHash].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
    && [plan.host, plan.account].every(value => typeof value === 'string' && !!value && value.length <= 256);
}

export function localEventProblem(c: TaskContext, e: TaskEvent, budget: (work: Intent) => string | null): string | null {
  if (!e.type.startsWith('LOCAL_')) return 'INVALID_LOCAL_EVENT';
  const event = e as TaskEvent & LocalEvent;
  const work = c.intents.find(i => i.id === event.intentId);
  if (!work) return 'UNKNOWN_WORK';
  const op = work.localOperations?.find(o => o.id === event.operationId);
  if (op && ['LOCAL_CLAIM', 'LOCAL_APPROVAL_REQUIRED', 'LOCAL_APPROVAL_DECISION', 'LOCAL_STARTED'].includes(event.type) && !hostRetrySourceAllowed(c, op))
    return 'LOCAL_TOOLS_DISABLED';
  if (event.type === 'LOCAL_REQUEST' || event.type === 'LOCAL_CLAIM') {
    const problem = localParentProblem(c, work, e.at, event.parentAttempt);
    if (problem) return problem;
    if (!e.fence || e.fence.epoch !== work.epoch || e.fence.goalVersion !== work.goalVersion) return 'STALE_FENCE';
    if ((event.type === 'LOCAL_REQUEST' || !op?.attempt) && readFinalizationReason(work, e.at)) return 'READ_FINALIZATION_REQUIRED';
  }
  switch (event.type) {
    case 'LOCAL_REQUEST':
      if (!validLocalAction(event.action) || !/^[a-f0-9]{64}$/.test(event.namespace) || !event.operationId || !/^[a-f0-9]{64}$/.test(event.requestHash)
        || !Array.isArray(event.messages) || !event.messages.every(m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string')
        || !checkpointWithinLimit(work, event.messages)) return 'INVALID_LOCAL_REQUEST';
      if (event.gatewayBinding && (event.gatewayBinding.catalogId !== c.skillCatalogId
        || !/^[a-f0-9]{64}$/.test(event.gatewayBinding.skillVersion) || !/^local:[a-f0-9]{20}$/.test(event.gatewayBinding.skillId)
        || (event.action.type !== 'loadSkill' && event.action.type !== 'runCli')
        || event.action.skillId !== event.gatewayBinding.skillId
        || c.legacyCatalogPins?.some(pin => pin.skillId === event.gatewayBinding!.skillId && pin.skillVersion !== event.gatewayBinding!.skillVersion))) return 'SKILL_BINDING_MISMATCH';
      if (op) return op.requestHash === event.requestHash ? 'LOCAL_ALREADY_REQUESTED' : 'LOCAL_REQUEST_CONFLICT';
      if (event.action.type === 'saveEvidenceArtifact' && (work.kind !== 'owner' || work.target !== c.owner || event.workspaceId !== undefined))
        return 'EVIDENCE_ARTIFACT_NOT_ALLOWED';
      if (work.payload.resultAggregation === 'group' && event.action.type !== 'readArtifact') return 'AGGREGATION_READ_ONLY';
      if (localUnsettled(work)) return 'LOCAL_OPERATION_PENDING';
      if (event.action.type === 'runCli' && repeatedCliFailures(work, event.action) >= knownCliFailureLimit) return 'CLI_REPEAT_FAILURE_LIMIT';
      if (isSavedRead(event.action) && event.workspaceId !== undefined) return 'INVALID_LOCAL_REQUEST';
      if (event.action.type === 'verifyWorkspace' && work.kind !== 'check') return 'WORKSPACE_VALIDATION_NOT_ALLOWED';
      if (['runCli', 'verifyWorkspace', 'readWorkspaceText'].includes(event.action.type) && !event.workspaceId) return 'WORKSPACE_REQUIRED';
      return resourcePlanProblem(event, work) ?? verificationActionProblem(work, event.action, event.workspaceId);
    case 'LOCAL_REJECTED':
      return op?.status === 'queued' && op.parentAttempt === event.parentAttempt && event.result?.ok === false ? null : 'LOCAL_NOT_QUEUED';
    case 'LOCAL_CLAIM': {
      if (!op || op.status !== 'queued') return 'LOCAL_NOT_QUEUED';
      const problem = verificationActionProblem(work, op.action, op.workspaceId, op.id);
      if (problem) return problem;
      if (op.deadline !== undefined && e.at >= op.deadline) return 'WORK_EXPIRED';
      if (!event.sessionId) return 'LOCAL_SESSION_REQUIRED';
      if (['runCli', 'verifyWorkspace', 'readWorkspaceText'].includes(op.action.type) && !event.leaseAvailable) return 'WORKSPACE_BUSY';
      if (op.action.type === 'runCli' && op.action.execution === 'host' && op.approval) {
        if (op.approval.status !== 'approved') return 'HOST_APPROVAL_REQUIRED';
        if (event.at >= op.approval.expiresAt) return 'HOST_APPROVAL_EXPIRED';
        if (op.approval.sessionGrantId && (op.approval.sessionGrantId !== c.hostSession?.id || !hostSessionMatches(c, work, op, op.approval))) return 'HOST_APPROVAL_REQUIRED';
      }
      if (op.action.type === 'readEvidence' && !evidenceSource(c, work, op.action.sourceOperationId)) return 'EVIDENCE_UNAVAILABLE';
      if (op.action.type === 'readArtifact' && !artifactForWork(c, work, op.action.artifactId)) return 'ARTIFACT_UNAVAILABLE';
      return freeLocalClaim(c, work, op) ? null : budget({ ...work, bucket: 'ordinary' });
    }
    case 'LOCAL_APPROVAL_REQUIRED': {
      const problem = localParentProblem(c, work, e.at);
      if (problem) return problem;
      if (!op || op.status !== 'claimed' || op.sessionId !== event.sessionId || op.startedAt !== undefined || op.approval
        || op.action.type !== 'runCli' || op.action.execution !== 'host') return 'HOST_APPROVAL_NOT_PREPARABLE';
      const a = event.approval, p = a?.plan;
      if (!a || a.sessionGrantId !== undefined || a.status !== 'pending' || typeof a.id !== 'string' || !a.id || a.id.length > 512 || !/^[a-f0-9]{64}$/.test(a.digest)
        || !Number.isSafeInteger(a.expiresAt) || a.expiresAt <= e.at || a.expiresAt > e.at + hostApprovalLifetimeMs
        || work.deadline !== null && a.expiresAt > work.deadline || op.deadline !== undefined && a.expiresAt > op.deadline
        || !p || !validLocalAction({ type: 'runCli', executable: p.executable, args: p.args, cwd: p.cwd })
        || (op.action.stdin === undefined ? p.stdin !== undefined : !p.stdin || p.stdin.path !== op.action.stdin.path
          || Object.keys(p.stdin).some(key => !['path', 'sha256', 'bytes'].includes(key))
          || !/^[a-f0-9]{64}$/.test(p.stdin.sha256) || !Number.isSafeInteger(p.stdin.bytes) || p.stdin.bytes < 0)
        || p.reason !== op.action.reason || ![p.workspaceRevision, p.executableHash, p.environmentHash].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
        || ![p.host, p.account].every(v => typeof v === 'string' && !!v && v.length <= 256)) return 'INVALID_HOST_APPROVAL';
      return null;
    }
    case 'LOCAL_APPROVAL_DECISION': {
      // An expired execution token cannot approve execution. A precise refusal may still
      // answer its durable, unresolved permission question when no process ever started.
      const pendingGate = c.resilience?.gates.find(gate => gate.scope === 'task' && gate.kind === 'authorization'
        && gate.status === 'open' && gate.epoch === c.epoch && gate.goalVersion === c.goalVersion
        && gate.workId === work.id && gate.operationId === op?.id
        && (gate as typeof gate & { approvalId?: string }).approvalId === event.approvalId);
      if (event.decision === 'deny' && pendingGate && !c.stopped && c.outcome === null
        && work.epoch === c.epoch && work.goalVersion === c.goalVersion && e.fence?.epoch === work.epoch && e.fence.goalVersion === work.goalVersion
        && op?.startedAt === undefined && ['awaitingApproval', 'failed', 'cancelled'].includes(op?.status ?? '')
        && op?.approval?.id === event.approvalId && ['pending', 'expired'].includes(op.approval.status)) return null;
      const problem = localParentProblem(c, work.status === 'pending' ? { ...work, status: 'inflight' } : work, e.at);
      if (problem) return problem;
      if (c.outcome !== null || !e.fence || e.fence.epoch !== work.epoch || e.fence.goalVersion !== work.goalVersion) return 'STALE_FENCE';
      if (!op || op.status !== 'awaitingApproval' || op.approval?.status !== 'pending') return 'HOST_APPROVAL_NOT_PENDING';
      if (op.approval.id !== event.approvalId) return 'HOST_APPROVAL_MISMATCH';
      if (e.at >= op.approval.expiresAt || op.deadline !== undefined && e.at >= op.deadline) return 'HOST_APPROVAL_EXPIRED';
      return ['approve', 'approveSession', 'deny'].includes(event.decision) ? null : 'INVALID_HOST_DECISION';
    }
    case 'LOCAL_APPROVAL_EXPIRED':
      return op?.approval && ['awaitingApproval', 'queued'].includes(op.status) && e.at >= op.approval.expiresAt ? null : 'HOST_APPROVAL_NOT_EXPIRED';
    case 'LOCAL_RETRY_EXPIRED':
      return op?.deadline !== undefined && e.at >= op.deadline && ['queued', 'awaitingApproval'].includes(op.status) && op.startedAt === undefined ? null : 'HOST_RETRY_NOT_EXPIRED';
    case 'LOCAL_PREPARED': {
      const problem = localParentProblem(c, work, e.at);
      if (problem) return problem;
      if (!op || op.status !== 'claimed' || op.sessionId !== event.sessionId || op.startedAt !== undefined) return 'LOCAL_SESSION_MISMATCH';
      if (!op.resourceLeases?.some(lease => lease.phase === 'prepare') || op.preparedAt !== undefined) return 'LOCAL_PREPARATION_NOT_EXPECTED';
      if (event.workspaceRevision !== undefined && !/^[a-f0-9]{64}$/.test(event.workspaceRevision)) return 'INVALID_WORKSPACE_REVISION';
      return null;
    }
    case 'LOCAL_STARTED': {
      if (!op || op.sessionId !== event.sessionId || !['claimed', 'cancelling'].includes(op.status)) return 'LOCAL_SESSION_MISMATCH';
      if (op.action.type === 'saveEvidenceArtifact') return 'EVIDENCE_ARTIFACT_NO_PROCESS';
      if (op.resourceLeases?.some(lease => lease.phase === 'prepare') && op.preparedAt === undefined) return 'LOCAL_PREPARATION_REQUIRED';
      const host = op.action.type === 'runCli' && op.action.execution === 'host';
      if (event.hostRead !== undefined && !validHostReadAuthorization(c, work, op, event)) return 'INVALID_HOST_READ_AUTHORIZATION';
      if (host && op.approval?.status !== 'approved' && !event.hostRead) return 'HOST_APPROVAL_REQUIRED';
      if (op.approval?.sessionGrantId && (op.approval.sessionGrantId !== c.hostSession?.id || !hostSessionMatches(c, work, op, op.approval))) return 'HOST_APPROVAL_REQUIRED';
      if (op.deadline !== undefined || host) {
        const problem = localParentProblem(c, work, e.at, op.parentAttempt);
        if (problem || op.deadline !== undefined && e.at >= op.deadline) return problem ?? 'WORK_EXPIRED';
        if (op.approval && e.at >= op.approval.expiresAt) return 'HOST_APPROVAL_EXPIRED';
      }
      return event.hostRead && !freeLocalClaim(c, work, op) ? budget({ ...work, bucket: 'ordinary' }) : null;
    }
    case 'LOCAL_RESULT':
      if (!op || op.sessionId !== event.sessionId || !['claimed', 'running', 'cancelling', 'uncertain'].includes(op.status)) return 'LOCAL_SESSION_MISMATCH';
      if (!event.result || typeof event.result.ok !== 'boolean' || typeof event.result.code !== 'string' || !event.result.data || JSON.stringify(event.result).length > 96_000 && !(event.result.ok && event.result.code === op.action.type && ['discoverHost', 'listSkills'].includes(op.action.type))) return 'INVALID_LOCAL_RESULT';
      if (op.action.type === 'saveEvidenceArtifact' && (event.artifact || !event.settled || !event.effectsKnown || Object.keys(event.result.data).length
        || event.result.ok && event.result.code !== evidenceArtifactSaveReady)) return 'INVALID_EVIDENCE_ARTIFACT_RESULT';
      return cliArtifactResultProblem(op, event);
    case 'LOCAL_RECONCILE':
      if (!op || op.status !== 'uncertain' || op.sessionId !== event.sessionId || !event.detail.trim()) return 'LOCAL_NOT_UNCERTAIN';
      if (op.action.type === 'saveEvidenceArtifact' && event.resolution === 'receipt') return 'INVALID_EVIDENCE_ARTIFACT_RESULT';
      if (event.resolution === 'receipt' && (!event.result || typeof event.result.ok !== 'boolean' || JSON.stringify(event.result).length > 96_000 && !(event.result.ok && event.result.code === op.action.type && ['discoverHost', 'listSkills'].includes(op.action.type)))) return 'INVALID_LOCAL_RESULT';
      return ['receipt', 'notStarted'].includes(event.resolution) ? cliArtifactResultProblem(op, event) : 'INVALID_LOCAL_RESOLUTION';
  }
}
export function isSavedRead(action: LocalAction): action is Extract<LocalAction, { type: 'readEvidence' | 'readArtifact' }> {
  return action.type === 'readEvidence' || action.type === 'readArtifact';
}

function freeLocalClaim(c: TaskContext, work: Intent, op: LocalOperation): boolean {
  return !!op.executionCharged || ['listSkills', 'discoverHost'].includes(op.action.type) || isSavedRead(op.action) && op.attempt > 0
    || op.action.type === 'readEvidence' && !!evidencePageFeedback(c, work, op.action);
}

function finishOperation(work: Intent, op: LocalOperation, result: LocalToolResult, at: number) {
  op.result = result; op.finishedAt = at;
  op.status = result.code === 'cancelled' ? 'cancelled' : result.ok ? 'succeeded' : 'failed';
  if (result.ok && op.action.type === 'loadSkill' && typeof result.data.skillVersion === 'string') {
    const skillId = String(result.data.skillId);
    work.localSkills = [...(work.localSkills ?? []).filter(s => s.skillId !== skillId), { skillId, skillVersion: result.data.skillVersion }];
  }
  if (work.localCheckpoint?.pendingOperationId === op.id) {
    const checkpointResult: LocalToolResult = op.hostRetryRequestId ? { ok: result.ok, code: result.code, data: {
      execution: 'host', ...(typeof result.data.exitCode === 'number' ? { exitCode: result.data.exitCode } : {}),
      ...cliTruncationFlags(result.data),
      ...(result.data.artifact ? { artifact: result.data.artifact } : {}),
    } } : checkpointReceipt(op) ? { ok: result.ok, code: result.code, data: { persistedMetadataOperationId: op.id } } : result;
    const request = work.localCheckpoint.messages.at(-1);
    const purpose = savedToolCallPurpose(request?.role === 'assistant' ? request.content : undefined, op.action);
    work.localCheckpoint.messages.push({ role: 'user', content: JSON.stringify({ type: 'local_tool_result', operationId: op.id, untrusted: true, ...checkpointResult, purpose }) });
    delete work.localCheckpoint.pendingOperationId;
  }
}
export function applyLocalEvent(c: TaskContext, e: TaskEvent & LocalEvent): void {
  const work = c.intents.find(i => i.id === e.intentId)!;
  let op = work.localOperations?.find(o => o.id === e.operationId);
  switch (e.type) {
    case 'LOCAL_REQUEST':
      work.localSkills = [...(work.localSkills ?? []).filter(s => !c.localSkillVersions?.some(p => p.skillId === s.skillId)), ...(c.localSkillVersions ?? [])];
      op = { id: e.operationId, namespace: e.namespace, requestHash: e.requestHash,
        action: e.action.type === 'readEvidence' ? selectEvidenceReadPosition(c, work, e.action) : e.action,
        status: 'queued', parentAttempt: work.attempt, attempt: 0, createdAt: e.at,
        ...(e.gatewayBinding ? { skillBindings: [{ skillId: e.gatewayBinding.skillId, skillVersion: e.gatewayBinding.skillVersion }] } : {}),
        ...(e.workspaceId ? { workspaceId: e.workspaceId } : {}), ...(e.conflictKey ? { conflictKey: e.conflictKey } : {}),
        ...(e.resourceLeases ? { resourceLeases: structuredClone(e.resourceLeases) } : {}) };
      bindHostValidationOperation(work, op, e.messages.length > 0);
      (work.localOperations ??= []).push(op);
      work.localCheckpoint = { messages: e.messages.map(message => projectCheckpointMessage(work, message)), nextOperation: (work.localCheckpoint?.nextOperation ?? 0) + 1, pendingOperationId: op.id };
      break;
    case 'LOCAL_REJECTED':
      finishOperation(work, op!, e.result, e.at);
      break;
    case 'LOCAL_CLAIM':
      if (!freeLocalClaim(c, work, op!) && !(op!.action.type === 'runCli' && op!.action.execution === 'host' && !op!.approval)) {
        c.usage.ordinary++;
        if (op!.hostRetryRequestId) op!.executionCharged = true;
      }
      if (op!.attempt === 0 && c.outcome === null) countReadOperation(work);
      op!.status = 'claimed'; op!.sessionId = e.sessionId; op!.parentAttempt = work.attempt; op!.attempt++;
      delete op!.preparedAt;
      delete op!.workspaceWait;
      break;
    case 'LOCAL_APPROVAL_REQUIRED':
      op!.approval = structuredClone(e.approval); op!.status = 'awaitingApproval';
      if (!op!.forceManualApproval && hostSessionMatches(c, work, op!, op!.approval)) { op!.approval.status = 'approved'; op!.approval.sessionGrantId = c.hostSession!.id; op!.status = 'queued'; }
      break;
    case 'LOCAL_APPROVAL_DECISION':
      op!.approval!.status = e.decision !== 'deny' ? 'approved' : 'denied';
      if (e.decision === 'approveSession') {
        const p = op!.approval!.plan;
        c.hostSession = { id: e.id, epoch: c.epoch, goalVersion: c.goalVersion, namespace: op!.namespace, workspaceId: op!.workspaceId!, host: p.host, account: p.account, environmentHash: p.environmentHash };
        for (const candidate of c.intents) for (const pending of candidate.localOperations ?? [])
          if (pending.approval && !pending.forceManualApproval && ['awaitingApproval', 'queued'].includes(pending.status) && hostSessionMatches(c, candidate, pending, pending.approval) && pending.approval.expiresAt > e.at) {
            pending.approval.status = 'approved'; pending.approval.sessionGrantId = c.hostSession.id; pending.status = 'queued';
          }
      }
      if (e.decision !== 'deny') op!.status = 'queued';
      else finishOperation(work, op!, { ok: false, code: 'HOST_APPROVAL_DENIED', data: {} }, e.at);
      break;
    case 'LOCAL_APPROVAL_EXPIRED':
      op!.approval!.status = 'expired';
      finishOperation(work, op!, { ok: false, code: 'HOST_APPROVAL_EXPIRED', data: {} }, e.at);
      break;
    case 'LOCAL_RETRY_EXPIRED':
      if (op!.approval) op!.approval.status = 'expired';
      finishOperation(work, op!, { ok: false, code: 'WORK_EXPIRED', data: {} }, e.at);
      break;
    case 'LOCAL_PREPARED':
      op!.preparedAt = e.at;
      if (e.workspaceRevision !== undefined) op!.workspaceRevision = e.workspaceRevision;
      if (e.isolated !== undefined) op!.isolated = e.isolated;
      break;
    case 'LOCAL_STARTED':
      if (e.hostRead) {
        if (!freeLocalClaim(c, work, op!)) c.usage.ordinary++;
        op!.executionCharged = true;
        const { verifier, binding } = e.hostRead;
        op!.hostRead = { verifier, binding };
      }
      if (op!.status !== 'cancelling') op!.status = 'running';
      op!.startedAt = e.at;
      if (e.workspaceRevision !== undefined) op!.workspaceRevision = e.workspaceRevision;
      if (e.isolated !== undefined) op!.isolated = e.isolated;
      break;
    case 'LOCAL_RESULT':
      if (op!.hostRetryRequestId && op!.startedAt === undefined && op!.approval && e.settled && e.effectsKnown
        && e.result.code === 'HOST_APPROVAL_STALE' && !c.stopped && work.epoch === c.epoch && work.goalVersion === c.goalVersion
        && (op!.deadline === undefined || e.at < op!.deadline)) {
        op!.status = 'queued'; op!.forceManualApproval = true; delete op!.approval;
        break;
      }
      if (op!.hostRetryRequestId && op!.startedAt === undefined && op!.approval?.sessionGrantId
        && e.settled && e.effectsKnown && e.result.code === 'HOST_APPROVAL_REQUIRED' && !c.stopped
        && work.epoch === c.epoch && work.goalVersion === c.goalVersion && e.at < op!.approval.expiresAt) {
        op!.status = 'awaitingApproval'; op!.approval.status = 'pending'; op!.approval.id = `${e.id}:${op!.id}`;
        delete op!.approval.sessionGrantId;
        break;
      }
      if (!e.settled || !e.effectsKnown) { op!.status = 'uncertain'; op!.result = e.result; work.status = 'uncertain'; if (!localRecoveryBlocked(c)) c.reason = '本地操作效果不确定，需核对后继续'; }
      else {
        finishOperation(work, op!, e.result, e.at);
        if (work.status === 'uncertain' && !localPhysicalPending(work)) work.status = c.stopped || localRecoveryBlocked(c) || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion ? 'done' : 'pending';
      }
      break;
    case 'LOCAL_RECONCILE':
      if (e.resolution === 'receipt') finishOperation(work, op!, e.result!, e.at);
      else {
        op!.status = c.stopped || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion ? 'cancelled' : 'queued';
        delete op!.sessionId;
        if (op!.hostRead) { delete op!.hostRead; delete op!.startedAt; }
        if (op!.status === 'queued' && op!.approval) {
          op!.status = 'awaitingApproval'; op!.approval!.status = 'pending'; delete op!.approval!.sessionGrantId; op!.approval!.id = `${e.id}:${op!.id}`;
        }
      }
      if (!localPhysicalPending(work) && work.status === 'uncertain') {
        work.status = c.stopped || localRecoveryBlocked(c) || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion ? 'done' : 'pending';
      }
      if (!localRecoveryBlocked(c)) c.reason = '本地操作已核对';
      break;
  }
  if (op?.status === 'succeeded' && op.action.type === 'loadSkill' && work.epoch === c.epoch && work.goalVersion === c.goalVersion && !c.stopped) c.localSkillVersions = [...(c.localSkillVersions ?? []).filter(s => !work.localSkills?.some(p => p.skillId === s.skillId)), ...(work.localSkills ?? [])];
  c.trace.push({ event: e.type, at: e.at, detail: JSON.stringify({ workId: work.id, operationId: e.operationId, status: op!.status }) });
}
export function cancelLocalOperations(work: Intent): void {
  for (const op of work.localOperations ?? []) {
    if (['queued', 'awaitingApproval'].includes(op.status)) {
      op.status = 'cancelled'; if (op.approval) op.approval.status = 'expired';
    }
    else if (['claimed', 'running'].includes(op.status)) op.status = 'cancelling';
  }
}
export function recoverLocalOperations(work: Intent, recoveryId = 'recovery'): void {
  for (const op of work.localOperations ?? []) if (op.approval && ['awaitingApproval', 'queued'].includes(op.status)) {
    op.status = 'awaitingApproval'; op.approval.status = 'pending'; op.approval.id = `${recoveryId}:${op.id}`; delete op.approval.sessionGrantId;
  }
  for (const op of work.localOperations ?? []) if (['claimed', 'running', 'cancelling'].includes(op.status)) op.status = 'uncertain';
  if (localPhysicalPending(work)) work.status = 'uncertain';
}
