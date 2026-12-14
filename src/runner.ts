import { resolveSkillInvocation, withLegacyCatalogPins, type ResidentCatalog, type SkillDescription, type SkillInvocation } from './skill-gateway.js';
import { createHash, randomUUID } from 'node:crypto';
import { maximumTimeoutMs } from './budget-defaults.js';
import { cliOutputTruncated } from './cli-output.js';
import { deliveryObservations, initialModelRequestId, publishObservation, type ExecutionObservation, type MeasurementSink, type ModelObservation } from './measurement.js';
import { readSavedArtifact, readSavedEvidence } from './evidence-reader.js';
import { canReadSourceWork, currentEvidencePages, deliveryCheckEvidence, deliveryEvidence, evidenceIndex, inheritedEvidencePages, savedCommandOutput, savedEvidencePageForModel, savedWebCapture,
  selectEvidenceReadPosition, unreadEvidenceAlternative } from './task/evidence.js';
import { evidencePageStallLimit, readFinalizationReason, readStallDeadline, type ReadFinalization, type ReadProgress, type ReadProtocolFailure } from './task/read-progress.js';
import { nextToolCallId, type SavedWebPage, type WebReadPrerequisite } from './task/tool-loop.js';
import { recoverableWebFailure, webRecoveryExhausted } from './task/tool-recovery.js';
import { toolLoopInputKey, toolLoopOutput } from './tool-loop-fingerprint.js';
import { sharedToolKnowledge } from './task/tool-knowledge.js';
import { windowExpired } from './task/resilience.js';
import { resourceInReadingScope } from './task/execution-memory.js';
import { sharedToolExperiences, type ToolExperience } from './task/tool-experience.js';
import { cliFailureGuidance, canObserveSkillCatalog, toolGuidanceAllowed } from './task/tool-guidance.js';
import type { ToolInventorySnapshot } from './tool-inventory.js';
import type { PlanningDiscovery } from './planning-tool-discovery.js';
import type { ToolInventoryView } from './cli-readiness.js';
import { projectModelToolInventory } from './tool-inventory-projection.js';
import type { CliDescription } from './cli-discovery-usage.js';
import { hostEvidenceReference, observeResourceAcquisition, requiredResources, requiredSourceCoverage, resourceIdentity, sameResourceIdentity, savedAcquisitions,
  unavailableWebEvidenceIds, verifiedResourceAcquisition, webAcquisitionError, yuqueLoginRedirect, type HostAcquisition } from './resource-acquisition.js';
import { deliveryCheckMaterials } from './delivery-check-delta.js';
import { checkCitationSources, judgmentsDiagnostic, validCriterionJudgments, type CheckMaterials, type CriterionJudgment } from './delivery-acceptance.js';
import { deliveryValidationOperation, deliveryVerificationEvidence, deliveryVerificationProblem, type DeliveryVerificationPlan } from './task/verification.js';
import { evidenceArtifactSaveReady, hostRetrySourceAllowed, isSavedRead, localParentProblem, localAwaitingApproval, localEnabled, localPhysicalPending, type GatewayBinding, type LocalAction, type LocalCheckpoint, type LocalMessage, type LocalOperation, type LocalToolResult } from './local-operation.js';
import type { LocalRuntime } from './local-runtime.js';
import type { CoordinationView } from './coordination-view.js';
import { LocalToolError, type SkillPage } from './local-skills.js';
import type { TeamEngine } from './engine.js';
import type { Artifact, ArtifactDraft, Candidate, Decision, DeliveryFinding, InputIntentSpec, InputReference, Intent, ModelOutputIssue, OutputRepairDiagnostic, TaskContext, TaskEvent, ToolFailureFeedback } from './types.js';
import { inputIntentSchema, validInputIntent } from './input-intent.js';
import { validArtifactDrafts, validSummary } from './presentation.js';
import { isPublicationRevision } from './task/publication-repair.js';
import { stageStepSchema, type StageStep } from './task/stages.js';
import { scopePartitionStandards } from './task/partition-criteria.js';
import { findSkills, SkillSearchFailure, type FoundSkill, type SkillSearchTransport } from './skills.js';
import { CloudflareWebTools, renderWebFetchPage, validWebFetchInput, validWebSearchInput, WebReadPathFailure, webSearchResultLimit, windowSavedWebCapture, type WebTools } from './web-tools.js';
import { partitionReadPathProblem, readPrerequisiteFailureReason, validReadPrerequisiteObservation, type WebReadProbe } from './task/read-prerequisite.js';
import { WorkFailure } from './work-failure.js';

export { WorkFailure };

export type WorkOutput =
  | { type: 'interpretation'; spec: InputIntentSpec }
  | { type: 'stage'; step: StageStep }
  | { type: 'help'; requestId: string; target: string; question: string; expected: string; refs?: string[] }
  | { type: 'answer'; text: string; status?: 'success' | 'partial' | 'failed'; summary?: string; artifacts?: ArtifactDraft[]; deliveryFindings?: unknown }
  | { type: 'deliver'; text: string; artifactIds: string[]; backgroundArtifactIds?: string[]; summary?: string; artifacts?: ArtifactDraft[]; deliveryFindings?: unknown; reviewNotes?: string }
  | { type: 'decision'; decision: Decision }
  | { type: 'check'; criteriaResults: CriterionJudgment[]; repair?: { text: string; artifacts: ArtifactDraft[] } }
  | { type: 'blocked'; reason: string }
  | { type: 'askUser'; question: string }
  | { type: 'settled' };
export interface WorkAdapter {
  readonly supportsReadFinalization?: true;
  /** Must honor the idempotency identity and AbortSignal; external writes need reconciliation. */
  execute(intent: Intent, signal: AbortSignal, scope: WorkScope): Promise<WorkOutput>;
  cancel?(intent: Intent): Promise<void>;
}
export interface LocalWorkTools {
  readonly catalog: SkillPage;
  readonly toolInventory?: ToolInventoryView | undefined;
  readonly catalogInventory?: ToolInventorySnapshot | undefined;
  readonly sharedToolKnowledge?: ReturnType<typeof sharedToolKnowledge> | undefined;
  readonly toolExperiences?: ToolExperience[] | undefined;
  readonly toolGuidance?: { failures: ReturnType<typeof cliFailureGuidance> } | undefined;
  readonly checkpoint: LocalCheckpoint | undefined;
  invoke(action: LocalAction | SkillInvocation | SkillDescription | CliDescription, messages: LocalMessage[], signal: AbortSignal, requested?: (operationId: string) => void): Promise<LocalToolResult>;
  resume(operationId: string, signal: AbortSignal): Promise<LocalToolResult>;
}
export interface WorkScope {
  /** Fresh host execution metadata; observation never grants a scheduling or tool permission. */
  readonly coordinationView?: CoordinationView | undefined;
  readonly localTools?: LocalWorkTools;
  /** Frozen untrusted name/description pairs, subject to current work visibility. */
  skillDirectory?(): Promise<string | undefined>;
  /** Bounded metadata candidates for the first planning decision. */
  planningDiscovery?(): Promise<PlanningDiscovery | undefined>;
  /** Stable conversation identity for provider routing; defaults to the persisted task ID. */
  readonly sessionId?: string;
  /** Call before additional model/tool requests. The runner authorizes the single check request itself. */
  authorizeAdditionalRequest(requestId: string, purpose?: 'readFinalization'): void;
  /** Persist admission and settlement for a model-selected tool handled inside the adapter. */
  runToolCall?<T>(tool: string, args: unknown, readOnly: boolean, run: () => Promise<T> | T, signal?: AbortSignal): Promise<T>;
  readFinalization?(): ReadFinalization | undefined;
  beginReadFinalization?(reason?: ReadProtocolFailure): ReadFinalization | undefined;
  evidencePageStall?(): ReadProgress['evidencePageStall'];
  unreadEvidenceAlternative?(excludedSourceId: string): Extract<LocalAction, { type: 'readEvidence' }> | undefined;
  /** Authorize and persist a format repair before another request; absent hosts fail closed. */
  regenerateModelOutput?(issue: ModelOutputIssue, diagnostic?: OutputRepairDiagnostic): void;
  /** Persist a known settled Web failure before the adapter asks for an alternative decision. */
  recordToolFailure?(failure: ToolFailureFeedback): void;
  observeModel?(observation: ModelObservation): void;
  modelNetworkRecovered?(): void;
  /** Available to every member by default; each search reserves one execution unit. */
  findSkills(query: string, signal?: AbortSignal): Promise<FoundSkill[]>;
  webSearch: WebTools['search'];
  webFetch: WebTools['fetch'];
  /** Settled receipts for request projection. Absent scopes keep the original tool text. */
  receiptSources?(options?: { includeCoverage: boolean }): { operations: readonly LocalOperation[]; acquisitions: readonly HostAcquisition[];
    evidencePages?: readonly LocalOperation[];
    inheritedPages?: readonly LocalOperation[];
    assignedWebAcquisitions?: readonly HostAcquisition[];
    unavailableEvidenceIds?: readonly string[];
    coverage?: ReturnType<typeof requiredSourceCoverage> };
  /** Frozen inputs and eligible receipts produced by this check. */
  readCheckEvidence?(): CheckMaterials['evidence'] | undefined;
}

export class ReadPrerequisiteWait extends WorkFailure {
  constructor(readonly key: string) { super('READ_PREREQUISITE_WAIT', false, false, undefined, 'READ_PREREQUISITE_WAIT'); }
}
export class ModelNetworkFailure extends WorkFailure {
  constructor(message: string, readonly recovery: Pick<Extract<TaskEvent, { type: 'MODEL_NETWORK_WAIT' }>,
    'stage' | 'code' | 'retryAfterMs' | 'checkpoint'>) { super(message, true, false, undefined, recovery.code); }
}
export function unverifiedCheckOutput(materials: CheckMaterials, reason: string): Extract<WorkOutput, { type: 'check' }> {
  return { type: 'check', criteriaResults: materials.requirements.map(item => ({ criterionId: item.id, status: 'unverified', reason })) };
}

export function evidenceCloseoutOutput(work: Intent, scope: Pick<WorkScope, 'receiptSources' | 'readFinalization'>, contextGap?: string): WorkOutput {
  const cause = scope.readFinalization?.()?.reason;
  const materials = work.kind === 'check' ? work.payload.checkMaterials as CheckMaterials | undefined : undefined;
  if (materials && cause === 'toolRequestRejected')
    return unverifiedCheckOutput(materials, contextGap ?? '核检工具请求未执行，未取得该项的有效核检结论。');
  const sources = scope.receiptSources?.();
  const unavailable = new Set(sources?.unavailableEvidenceIds);
  const receipts = [...(sources?.inheritedPages ?? []), ...(sources?.operations ?? [])].filter(op => op.status === 'succeeded' && op.result?.ok
    && (op.action.type !== 'readEvidence' || !unavailable.has(op.action.sourceOperationId))
    && (op.result.code === 'WORKSPACE_TEXT_END' || typeof op.result.data.stdout === 'string' && !!op.result.data.stdout
      || typeof op.result.data.text === 'string' && !!op.result.data.text));
  const measured: string[] = [], opaque: string[] = [];
  for (const op of receipts) {
    const data = op.result!.data;
    const coverage = data.coverage as { start?: number; end?: number; totalCodePoints?: number } | undefined;
    if (typeof coverage?.start !== 'number' || typeof coverage.end !== 'number') {
      opaque.push(`${op.id}（已保存输出，原文范围待核验）`);
      continue;
    }
    const boundary = data.atSourceEnd === true ? `，该来源末尾为 ${coverage.totalCodePoints ?? coverage.end} 码点`
      : savedCommandOutput(data)?.atOutputEnd ? '，已到命令输出末尾，原文边界待核验'
        : data.atSavedBoundary === true ? '，已到保存末尾，原文边界待核验' : '';
    measured.push(`${op.id}（已核对码点 [${coverage.start}, ${coverage.end})${boundary}）`);
  }
  const acquisitions = (sources?.acquisitions ?? []).filter(verifiedResourceAcquisition).map(item => item.id);
  const refs = [...new Set([...measured.reverse(), ...acquisitions.reverse(), ...(work.evidenceRefs ?? []).filter(id => !unavailable.has(id)), ...opaque.reverse()])].slice(0, 3);
  const stopped = cause === 'toolCallRepeated' ? '工具调用反复使用同一操作，已停止。'
    : cause === 'toolCallOscillation' ? '工具调用反复在相同路线间切换，已停止。'
    : cause === 'toolCallStalled' ? '连续工具调用没有取得新进展，已停止。' : '证据读取已停止。';
  const reason = stopped + (contextGap ?? '未覆盖或无法核实的范围仍待核验。')
    + (refs.length ? `可用回执：${refs.join('、')}。` : '目前没有可用的正文回执。');
  if (work.kind === 'assistance') return { type: 'answer', text: reason, status: refs.length ? 'partial' : 'failed' };
  if (work.kind === 'owner') return { type: 'blocked', reason };
  if (work.kind === 'facilitator') return { type: 'decision', decision: { action: 'continue', reason } };
  if (materials) return unverifiedCheckOutput(materials, reason);
  throw new WorkFailure(reason);
}

type ToolLoopProjection = { value: unknown; options?: Parameters<typeof toolLoopOutput>[1]; managedFailure?: true;
  savedWebPage?: SavedWebPage; webPrerequisite?: WebReadPrerequisite };

function cliEffectIdentities(operation: LocalOperation): string[] {
  if (operation.action.type !== 'runCli' || !['succeeded', 'failed', 'cancelled'].includes(operation.status)) return [];
  const data = operation.result?.data;
  const files: unknown[] = Array.isArray(data?.outputFiles) ? data.outputFiles : [];
  const identities = files.flatMap(item => {
    const file = item as { path?: unknown; hash?: unknown } | null;
    return typeof file?.path === 'string' && typeof file.hash === 'string' && /^[a-f0-9]{64}$/.test(file.hash)
      ? [JSON.stringify([file.path, file.hash])] : [];
  });
  const artifact = data?.artifact as { name?: unknown; sha256?: unknown } | undefined;
  if (typeof artifact?.name === 'string' && typeof artifact.sha256 === 'string' && /^[a-f0-9]{64}$/.test(artifact.sha256))
    identities.push(JSON.stringify([operation.action.artifactPath ?? artifact.name, artifact.sha256]));
  return identities;
}

function toolCallArguments(action: LocalAction, binding?: GatewayBinding, skillInputs?: Record<string, unknown>): unknown {
  if (action.type === 'runCli') {
    const { type, reason, timeoutMs, ...command } = action;
    return { ...command, ...(binding && skillInputs ? { args: [action.args[0], skillInputs] } : {}), cwd: action.cwd ?? '.',
      execution: action.execution ?? 'sandbox', ...(binding ? { binding } : {}) };
  }
  if (action.type === 'readWorkspaceText') return { ...action, start: action.start ?? 0 };
  if (action.type === 'readSkillResource') return { ...action, offset: action.offset ?? 0 };
  return action;
}
class ApprovalSuspended extends Error {}
class ExecutionDetached extends Error {}
export function validWorkOutput(value: unknown): value is WorkOutput {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const strings = (a: unknown): a is string[] => Array.isArray(a) && a.every(x => typeof x === 'string');
  switch (v.type) {
    case 'interpretation': return Object.keys(v).every(key => ['type', 'spec'].includes(key)) && inputIntentSchema.safeParse(v.spec).success;
    case 'stage': return Object.keys(v).every(key => key === 'type' || key === 'step') && stageStepSchema.safeParse(v.step).success;
    case 'help': return ['requestId', 'target', 'question', 'expected'].every(k => typeof v[k] === 'string' && (v[k] as string).trim().length > 0) && (v.refs === undefined || strings(v.refs));
    case 'answer': return typeof v.text === 'string' && (v.status === 'failed' || validSummary(v.summary) && validArtifactDrafts(v.artifacts)) && (v.status === undefined || ['success', 'partial', 'failed'].includes(String(v.status)));
    case 'deliver': return typeof v.text === 'string' && strings(v.artifactIds) && (v.backgroundArtifactIds === undefined || strings(v.backgroundArtifactIds))
      && validSummary(v.summary) && validSummary(v.reviewNotes) && validArtifactDrafts(v.artifacts);
    case 'decision': return !!v.decision && typeof v.decision === 'object';
    case 'check': {
      const repair = v.repair as Record<string, unknown> | undefined;
      return Object.keys(v).every(key => ['type', 'criteriaResults', 'repair'].includes(key)) && validCriterionJudgments(v.criteriaResults)
        && (repair === undefined || !!repair && Object.keys(repair).every(key => ['text', 'artifacts'].includes(key))
          && typeof repair.text === 'string' && !!repair.text.trim() && Array.isArray(repair.artifacts) && validArtifactDrafts(repair.artifacts));
    }
    case 'blocked': return typeof v.reason === 'string';
    case 'askUser': return typeof v.question === 'string' && !!v.question.trim();
    case 'settled': return true;
    default: return false;
  }
}

function seriousDeliveryFindings(value: unknown): DeliveryFinding[] {
  if (!Array.isArray(value)) return [];
  const findings: DeliveryFinding[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Object.keys(item).some(key => key !== 'kind' && key !== 'reason')) continue;
    const { kind, reason } = item as { kind?: unknown; reason?: unknown };
    if (kind !== 'missing_requirement' && kind !== 'unusable_output' && kind !== 'material_error') continue;
    if (typeof reason !== 'string' || reason.includes('\0')) continue;
    const text = reason.replace(/\s+/g, ' ').trim();
    const characters = Array.from(text);
    const bounded = characters.length > 120 ? characters.slice(0, 119).join('') + '…' : text;
    if (!bounded || findings.some(finding => finding.reason === bounded)) continue;
    findings.push({ kind, reason: bounded });
    if (findings.length === 3) break;
  }
  return findings;
}

function fixedCheckMaterials(c: TaskContext, work: Intent): CheckMaterials {
  const candidate = work.payload.candidate as Candidate | undefined;
  if (!candidate?.revision || !candidate.acceptance || candidate.revision !== c.candidate?.revision
    || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion || c.stopped) throw new WorkFailure('STALE_CANDIDATE_CHECK');
  const materials = deliveryCheckMaterials(c, work);
  if (!materials) throw new WorkFailure('CHECK_EVIDENCE_CHANGED', false, false, undefined, 'CHECK_EVIDENCE_CHANGED');
  return materials;
}

async function prepareCheckVerification(work: () => Intent, tools: Pick<LocalWorkTools, 'invoke' | 'resume'> | undefined, signal: AbortSignal) {
  const current = work();
  const plan = current.payload.verification as DeliveryVerificationPlan | undefined;
  if (!plan) return;
  if (plan.status !== 'required' || !tools) return;
  const existing = deliveryValidationOperation(current);
  if (!existing) await tools.invoke(plan.action, [], signal);
  else if (existing.status === 'queued') await tools.resume(existing.id, signal);
  // The downstream worker receives the failed test and can fix it within this work.
}

async function finishCheckVerification(work: () => Intent, tools: Pick<LocalWorkTools, 'invoke' | 'resume'> | undefined, signal: AbortSignal) {
  const current = work();
  if (deliveryVerificationProblem(current, false)) return;
  const validation = deliveryValidationOperation(current);
  if (!validation?.workspaceRevision || !tools) return;
  const pending = current.localOperations?.find(op => op.action.type === 'verifyWorkspace' && op.status === 'queued');
  if (pending) await tools.resume(pending.id, signal);
  else await tools.invoke({ type: 'verifyWorkspace', expectedRevision: validation.workspaceRevision }, [], signal);
  // The state machine records any known validation gap in the final delivery.
}

/** Host driver: persisted claim precedes every adapter call. No XState entry action starts I/O. */
export class WorkRunner {
  private controllers = new Map<string, { roomId: string; taskId: string; intentId: string; controller: AbortController }>();
  private executions = new Map<string, Promise<boolean>>();
  private detached = false;
  private releaseDetach!: () => void;
  private readonly detachedExecution = new Promise<false>(resolve => { this.releaseDetach = () => resolve(false); });
  constructor(readonly engine: TeamEngine, private readonly adapter: WorkAdapter, private readonly clock: () => number = Date.now,
    private readonly skillSearchTransport: SkillSearchTransport = globalThis.fetch,
    private readonly webTools: WebTools = new CloudflareWebTools(),
    private readonly localRuntime?: LocalRuntime,
    private readonly observe?: MeasurementSink,
    private readonly observeCoordination?: () => CoordinationView) {}
  /** Cancellation itself needs no writable database; custody is persisted by the host before detaching. */
  abortExecutions(roomId?: string, taskId?: string): void {
    for (const item of this.controllers.values()) if ((!roomId || item.roomId === roomId) && (!taskId || item.taskId === taskId))
      item.controller.abort();
  }
  async drainExecutions(graceMs: number): Promise<{ settled: boolean; pending: number }> {
    if (!Number.isFinite(graceMs) || graceMs < 0) throw new Error('Invalid execution drain grace');
    if (!this.executions.size) return { settled: true, pending: 0 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([Promise.allSettled([...this.executions.values()]),
        new Promise<void>(resolve => { timer = setTimeout(resolve, Math.min(graceMs, maximumTimeoutMs)); })]);
      return { settled: this.executions.size === 0, pending: this.executions.size };
    } finally { if (timer) clearTimeout(timer); }
  }
  /** After durable handoff, late adapter callbacks can neither inspect nor mutate the retired engine. */
  detachExecutions(): void {
    this.detached = true;
    this.abortExecutions();
    this.releaseDetach();
  }
  private assertAttached(): void { if (this.detached) throw new ExecutionDetached('Execution host has detached'); }
  /** Shutdown of an idle approval waiter preserves its durable checkpoint for the next service. */
  suspendApprovals(roomId: string, taskId: string) {
    const c = this.engine.view(roomId, taskId)?.context;
    for (const item of this.controllers.values()) if (item.roomId === roomId && c?.intents.some(work => work.id === item.intentId && localAwaitingApproval(work)))
      item.controller.abort(new ApprovalSuspended('等待宿主授权已保存，服务关闭'));
  }
  async runOne(roomId: string, taskId: string, intentId?: string): Promise<boolean> {
    if (this.detached) return false;
    const key = randomUUID();
    const execution = this.executeOne(roomId, taskId, intentId);
    this.executions.set(key, execution);
    try { return await Promise.race([execution, this.detachedExecution]); }
    finally { this.executions.delete(key); }
  }
  private async executeOne(roomId: string, taskId: string, intentId?: string): Promise<boolean> {
    this.assertAttached();
    if (this.engine.flushResults(roomId, taskId)) return true;
    const available = this.engine.pending(roomId, taskId);
    const pending = intentId ? available.find(work => work.id === intentId) : available[0];
    if (!pending) return false;
    const work = this.engine.claim(roomId, taskId, pending.id, this.localRuntime?.skillCatalogId);
    // A denied recovery claim may settle a reviewer and schedule synthesis in the same transaction.
    if (!work) return this.engine.pending(roomId, taskId).some(item => item.id !== pending.id);
    const executionKey = JSON.stringify([roomId, taskId, work.id, work.attempt]);
    const send = (event: TaskEvent) => { this.assertAttached(); return this.engine.send(roomId, taskId, { ...event, attempt: work.attempt }); };
    if (!this.engine.beginExecution(roomId, taskId, work)) {
      // No adapter or local process has started for this attempt; retire its reservation safely.
      this.engine.executionNotStarted(roomId, taskId, work, 'Execution permit expired or became unavailable before adapter start');
      return true;
    }
    if (work.kind === 'cancel') {
      const id = String(work.payload.intentId);
      for (const execution of this.controllers.values()) if (execution.roomId === roomId && execution.intentId === id) execution.controller.abort();
      try {
        const original = this.engine.view(roomId, taskId)!.context.intents.find(i => i.id === id)!;
        if (this.adapter.cancel) await this.adapter.cancel(original);
        if (this.detached) return true;
        // Cancellation acknowledgement only means settled when the worker confirms it.
        send({ id: `${work.id}:cancelSent:${work.attempt}`, at: this.clock(), type: 'SETTLE', intentId: work.id });
      } catch (error) {
        if (this.detached) return true;
        send({ id: `${work.id}:cancelFailed:${work.attempt}`, at: this.clock(), type: 'WORK_FAILED', intentId: work.id, reason: String(error), transient: false });
      }
      return true;
    }
    const context = { roomId, taskId, workId: work.id, agentId: work.target, attempt: work.attempt, epoch: work.epoch, goalVersion: work.goalVersion };
    const report = (observation: ExecutionObservation) => {
      if (this.detached) return;
      try { this.observe?.(context, observation); } catch { /* Observation is best effort. */ }
    };
    const checkRevision = work.kind === 'check' ? (work.payload.candidate as Candidate | undefined)?.revision : undefined;
    report({ phase: 'work.started', kind: work.kind, ...(checkRevision ? { candidateRevision: checkRevision } : {}) });
    let modelRequestId: string | null = null;
    const submitResult = (event: TaskEvent) => {
      this.assertAttached();
      let before: TaskContext | undefined;
      if (this.observe && (event.type === 'DELIVER' || event.type === 'CHECK_RESULT' || event.type === 'COORDINATE')) {
        try { before = this.engine.view(roomId, taskId)?.context; } catch { /* Observation is best effort. */ }
      }
      const response = send(event);
      report({ phase: 'work.result', requestId: modelRequestId, eventId: event.id, eventType: event.type,
        accepted: response.ok && event.type !== 'WORK_FAILED' && event.type !== 'SETTLE',
        code: response.ok && event.type === 'WORK_FAILED' ? event.code ?? 'WORKER_REJECTED_OUTPUT' : response.code });
      if (before && response.ok) {
        try {
          const after = this.engine.view(roomId, taskId)?.context;
          if (after) for (const observation of deliveryObservations(before, after, event, work)) report(observation);
        } catch { /* Observation is best effort. */ }
      }
      return response;
    };
    const controller = new AbortController();
    this.controllers.set(executionKey, { roomId, taskId, intentId: work.id, controller });
    const currentWork = (context?: TaskContext) => { this.assertAttached(); return (context ?? this.engine.view(roomId, taskId)!.context).intents.find(i => i.id === work.id)!; };
    const beginReadCloseout = (protocolFailure?: ReadProtocolFailure): ReadFinalization | undefined => {
      controller.signal.throwIfAborted();
      const context = this.engine.view(roomId, taskId)!.context, member = currentWork(context);
      if (context.stopped || context.outcome !== null || member.status !== 'inflight' || member.attempt !== work.attempt
        || member.epoch !== context.epoch || member.goalVersion !== context.goalVersion) {
        if (protocolFailure === 'toolRequestRejected') throw new WorkFailure('STALE_WORK', false, false, undefined, 'STALE_WORK');
        return;
      }
      if (member.readProgress?.finalization) return member.readProgress.finalization;
      if (!protocolFailure && !readFinalizationReason(member, this.clock())) return;
      const started = this.engine.beginReadFinalization(roomId, taskId, work, protocolFailure);
      if (started.ok) return currentWork().readProgress?.finalization;
      if (protocolFailure === 'toolRequestRejected') throw new WorkFailure(started.code, false, false, undefined, started.code);
    };
    const runToolCall = async <T>(tool: string, args: unknown, readOnly: boolean, run: () => Promise<T> | T, signal?: AbortSignal,
      project?: (result: T, work: Intent) => ToolLoopProjection): Promise<T> => {
      controller.signal.throwIfAborted();
      signal?.throwIfAborted();
      const before = currentWork();
      const fingerprint = toolLoopInputKey(tool, args);
      if (!fingerprint) {
        beginReadCloseout('evidenceProtocol');
        throw new WorkFailure('TOOL_CALL_FINGERPRINT_UNAVAILABLE', false, false, undefined, 'TOOL_CALL_FINGERPRINT_UNAVAILABLE');
      }
      const callId = nextToolCallId(before);
      const exploratory = tool === 'web_search' || tool === 'findSkills';
      const admit = () => this.engine.admitToolCall(roomId, taskId, work, callId,
        { fingerprint, readOnly, ...(exploratory ? { exploratory: true } : {}) });
      let admitted = admit();
      if (!admitted.ok && admitted.code === 'HUMAN_GATE_REQUIRED') {
        const waitingSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
        do {
          const live = await this.engine.waitForToolAdmissionGate(roomId, taskId, work, waitingSignal).catch(error => {
            // A request deadline can expire while approval is pending. Only the work may retire the wait.
            if (!controller.signal.aborted && signal?.aborted && error instanceof DOMException && error.name === 'TimeoutError')
              return this.engine.waitForToolAdmissionGate(roomId, taskId, work, controller.signal);
            throw error;
          });
          if (!live) throw new ExecutionDetached('Tool admission no longer belongs to an active attempt');
          this.assertAttached();
          waitingSignal.throwIfAborted();
          admitted = admit();
        } while (!admitted.ok && admitted.code === 'HUMAN_GATE_REQUIRED');
      }
      if (!admitted.ok || admitted.duplicate) {
        const code = admitted.duplicate ? 'TOOL_CALL_ALREADY_ADMITTED' : admitted.code;
        throw new WorkFailure(code, false, false, undefined, code);
      }
      const settle = (after: Intent, { value, options, managedFailure, savedWebPage, webPrerequisite }: ToolLoopProjection) => {
        const progress = !managedFailure && (options?.progress === true || (after.readProgress?.advances ?? 0) > (before.readProgress?.advances ?? 0));
        const evidenceWithoutProgress = tool === 'readEvidence' && !progress;
        const stall = after.readProgress?.evidencePageStall;
        const evidenceAlternate = evidenceWithoutProgress && stall?.count === evidencePageStallLimit
          && !!scope.unreadEvidenceAlternative?.(stall.sourceOperationId);
        const observation = toolLoopOutput(value, { ...options, ...(managedFailure || evidenceWithoutProgress ? { useful: false } : {}), progress })
          ?? { digest: createHash('sha256').update(`unavailable-tool-output:${callId}`).digest('hex'), useful: false, progress };
        return this.engine.observeToolCall(roomId, taskId, work, callId, {
          ...observation, ...(managedFailure ? { managedFailure } : {}), ...(evidenceAlternate ? { evidenceAlternate: true } : {}),
          ...(savedWebPage ? { savedWebPage } : {}), ...(webPrerequisite ? { webPrerequisite } : {}),
        });
      };
      let result: T;
      try { result = await run(); }
      catch (error) {
        if (!this.detached && !controller.signal.aborted && work.replay !== 'unsafe' && !(error instanceof WorkFailure && error.resultUncertain)) {
          const after = currentWork();
          const webRequest = lastWebRequest?.callId === callId ? lastWebRequest : undefined;
          const webFailure = webRequest && error instanceof WorkFailure ? recoverableWebFailure(webRequest.invocation.type, error.message) : undefined;
          if (!localPhysicalPending(after)) {
            const probe = after.readPrerequisiteRetry;
            const activeProbe = webRequest && probe?.status === 'probing' && probe.probeRequestId === webRequest.id ? probe : undefined;
            const webPrerequisite: WebReadPrerequisite | undefined = webRequest && webFailure && after.payload.partition
              && error instanceof WebReadPathFailure && (!activeProbe || activeProbe.key === error.diagnostic.key)
              ? { ...error.diagnostic, operationId: webRequest.id, webRequest: webRequest.invocation }
              : webRequest && activeProbe ? { key: activeProbe.key, kind: 'unconfirmed', operationId: webRequest.id } : undefined;
            const settled = settle(after, { value: { failed: true, code: webFailure ?? (error instanceof WorkFailure ? error.code : undefined) ?? 'TOOL_CALL_FAILED' },
              options: { useful: false }, ...(webFailure || error instanceof ReadPrerequisiteWait ? { managedFailure: true } : {}),
              ...(webPrerequisite ? { webPrerequisite } : {}) });
            if (settled.ok && webPrerequisite && webPrerequisite.kind !== 'unconfirmed') checkWebReadPath(webPrerequisite.key);
            if (webFailure && settled.ok && webRequest)
              settledWebFailure = { id: webRequest.id, tool: webRequest.invocation.type, code: webFailure };
          }
        }
        throw error;
      }
      if (controller.signal.aborted) controller.signal.throwIfAborted();
      const after = currentWork();
      const settled = settle(after, project?.(result, after) ?? { value: result,
        options: { kind: tool === 'readCheckSource' ? 'checkSource' : 'local' } });
      if (!settled.ok) throw new WorkFailure(settled.code, false, false, undefined, settled.code);
      return result;
    };
    let output: WorkOutput;
    let skillSearchSequence = 0;
    let webSequence = 0;
    let repairSequence = 0;
    let lastWebRequest: { id: string; invocation: WebReadProbe; callId: string } | undefined;
    let settledWebFailure: (ToolFailureFeedback & { id: string }) | undefined;
    let replaySearch: { input: string; result: Awaited<ReturnType<WebTools['search']>> } | undefined;
    let replayFetch: { input: string; result: Awaited<ReturnType<WebTools['fetch']>> } | undefined;
    const checkWebReadPath = (key: string) => {
      const context = this.engine.view(roomId, taskId)!.context;
      if (partitionReadPathProblem(context, currentWork(context), key, this.clock()))
        throw new ReadPrerequisiteWait(key);
    };
    const settleWebProbe = (after: Intent, keys: readonly string[] | undefined): { webPrerequisite?: WebReadPrerequisite } => {
      const retry = after.readPrerequisiteRetry;
      return retry?.status === 'probing' && lastWebRequest && retry.probeRequestId === lastWebRequest.id
        ? { webPrerequisite: { key: retry.key, kind: keys?.includes(retry.key) ? 'ready' : 'unconfirmed', operationId: lastWebRequest.id } } : {};
    };
    const exhaustedWebFailure = () => new WorkFailure(
      `网页工具重选次数已用尽（TOOL_RECOVERY_EXHAUSTED，${currentWork().toolRecovery!.failures.at(-1)!.code}）`,
      false, false, undefined, 'TOOL_RECOVERY_EXHAUSTED');
    const authorizeWeb = (invocation: WebReadProbe, signal: AbortSignal, route: readonly string[]) => {
      const capability = invocation.type;
      signal.throwIfAborted();
      if (this.engine.config.webTools?.enabled === false) throw new WorkFailure('WEB_TOOLS_DISABLED');
      const requestId = `${capability}:${++webSequence}`;
      const callId = currentWork().toolLoop!.pending!.callId;
      const webRoute = createHash('sha256').update(JSON.stringify([capability, ...route])).digest('hex');
      const response = send({ type: 'CONSUME', capability, webRoute, intentId: work.id,
        id: `request:${work.id}:${work.attempt}:${requestId}`, at: this.clock(),
        fence: { epoch: work.epoch, goalVersion: work.goalVersion } });
      if (!response.ok || response.duplicate) throw new WorkFailure(response.duplicate ? 'REQUEST_ALREADY_AUTHORIZED' : response.code);
      lastWebRequest = { id: `request:${work.id}:${work.attempt}:${requestId}`, invocation, callId };
      report({ phase: 'budget.authorized', requestId, category: capability });
      return lastWebRequest;
    };
    const observeCoordination = this.observeCoordination;
    let isNetworkProbe = work.modelRetry?.status === 'probing';
    const scope: WorkScope = { sessionId: taskId, runToolCall, observeModel: observation => {
      if (observation.phase === 'model.protocol' && observation.valid && observation.terminal) modelRequestId = observation.requestId;
      report(observation);
    }, modelNetworkRecovered: () => {
      if (!isNetworkProbe || controller.signal.aborted) return;
      this.assertAttached();
      const result = this.engine.recordModelNetwork(roomId, taskId, { type: 'MODEL_NETWORK_OK',
        id: `model-recovered:${work.id}:${work.attempt}`, at: this.clock(), intentId: work.id, attempt: work.attempt,
        fence: { epoch: work.epoch, goalVersion: work.goalVersion } });
      if (result.ok) isNetworkProbe = false;
    }, readFinalization: () => beginReadCloseout(), beginReadFinalization: (reason = 'evidenceProtocol') => beginReadCloseout(reason),
    evidencePageStall: () => currentWork().readProgress?.evidencePageStall,
    authorizeAdditionalRequest: (requestId, purpose) => {
      controller.signal.throwIfAborted();
      const response = send({ type: 'CONSUME', intentId: work.id, id: `request:${work.id}:${work.attempt}:${requestId}`, at: this.clock(),
        ...(purpose === 'readFinalization' ? { readFinalization: true as const } : {}), fence: { epoch: work.epoch, goalVersion: work.goalVersion } });
      if (!response.ok || response.duplicate) {
        const code = response.duplicate ? 'REQUEST_ALREADY_AUTHORIZED' : response.code;
        throw new WorkFailure(code, false, false, undefined, code);
      }
      const category = work.kind === 'tool' ? 'externalTool' : requestId.startsWith('findSkills:') ? 'findSkills' : 'model';
      report({ phase: 'budget.authorized', requestId, category });
    }, regenerateModelOutput: (issue, diagnostic) => {
      controller.signal.throwIfAborted();
      const id = `repair:${work.id}:${work.attempt}:${++repairSequence}`;
      const response = send({ type: 'REGENERATE_MODEL_OUTPUT', intentId: work.id, issue,
        id, at: this.clock(), ...(diagnostic && isPublicationRevision(work) ? { diagnostic } : {}),
        fence: { epoch: work.epoch, goalVersion: work.goalVersion } });
      if (!response.ok || response.duplicate) {
        const code = response.duplicate ? 'REQUEST_ALREADY_AUTHORIZED' : response.code;
        if (code === 'PUBLICATION_REPAIR_EXHAUSTED')
          report({ phase: 'work.result', requestId: modelRequestId, eventId: id, eventType: 'REGENERATE_MODEL_OUTPUT', accepted: false, code });
        throw new WorkFailure(`模型输出不符合协议，无法继续自动修正 (${code})`, false, false, undefined, code);
      }
      if (isPublicationRevision(work)) work.outputRepair = currentWork().outputRepair!;
    }, recordToolFailure: failure => {
      controller.signal.throwIfAborted();
      if (this.engine.config.webTools?.enabled === false) throw new WorkFailure('WEB_TOOLS_DISABLED');
      const request = settledWebFailure;
      if (!request || request.tool !== failure.tool || request.code !== failure.code) throw new WorkFailure('TOOL_FAILURE_REQUEST_REQUIRED');
      const response = send({ type: 'RECORD_TOOL_FAILURE', intentId: work.id, requestId: request.id,
        tool: failure.tool, code: failure.code, id: `tool-failure:${request.id}`, at: this.clock(),
        fence: { epoch: work.epoch, goalVersion: work.goalVersion } });
      if (!response.ok) throw new WorkFailure(response.code);
      settledWebFailure = undefined;
      if (webRecoveryExhausted(currentWork())) throw exhaustedWebFailure();
    }, findSkills: async (query, signal) => {
      this.assertAttached();
      if (work.payload.resultAggregation === 'group') throw new WorkFailure('AGGREGATION_READ_ONLY');
      const current = this.engine.view(roomId, taskId)!.context;
      if (this.engine.config.skillSearch?.enabled === false || current.config.skillSearch?.enabled === false) throw new WorkFailure('SKILL_SEARCH_DISABLED');
      if (!['owner', 'assistance', 'facilitator'].includes(work.kind)) throw new WorkFailure('SKILL_SEARCH_NOT_ALLOWED');
      if (typeof query !== 'string' || !query.trim()) throw new WorkFailure('INVALID_SKILL_QUERY');
      const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
      return runToolCall('findSkills', { query: query.trim() }, true, async () => {
        scope.authorizeAdditionalRequest(`findSkills:${++skillSearchSequence}`);
        try { return await findSkills(query, combined, this.skillSearchTransport); }
        catch (error) {
          if (error instanceof SkillSearchFailure) throw new WorkFailure(error.code, error.transient, false, undefined, error.code);
          throw error;
        }
      }, combined, result => ({ value: result, options: { kind: 'skillSearch' } }));
    }, webSearch: async (input, signal) => {
      if (!validWebSearchInput(input)) throw new WorkFailure('invalid_web_search_input');
      const combined = AbortSignal.any([controller.signal, signal]);
      if (this.engine.config.webTools?.enabled === false) throw new WorkFailure('WEB_TOOLS_DISABLED');
      const args = { query: input.query.trim(), limit: Math.min(input.limit ?? webSearchResultLimit, webSearchResultLimit) };
      const replay = replaySearch?.input === JSON.stringify(args) ? replaySearch : undefined;
      if (replay) { combined.throwIfAborted(); replaySearch = undefined; return replay.result; }
      return runToolCall('web_search', args, true, async () => {
        this.webTools.readPrerequisiteKeys?.('web_search', args).forEach(checkWebReadPath);
        authorizeWeb({ type: 'web_search', input: args }, combined, [args.query]);
        const result = await this.webTools.search(args, combined, checkWebReadPath);
        combined.throwIfAborted();
        return result;
      }, combined, (result, after) => ({ value: result.output, options: { kind: 'webSearch' }, ...settleWebProbe(after, result.readyReadPaths) }));
    }, webFetch: async (input, signal) => {
      if (!validWebFetchInput(input)) throw new WorkFailure('invalid_web_fetch_input');
      const combined = AbortSignal.any([controller.signal, signal]);
      if (this.engine.config.webTools?.enabled === false) throw new WorkFailure('WEB_TOOLS_DISABLED');
      const url = input.url.trim(), offset = Math.max(0, input.offset ?? 0), format = input.format ?? 'auto';
      const requestedResource = resourceIdentity({ kind: 'url', url });
      const canonicalUrl = requestedResource?.kind === 'url' ? requestedResource.url : undefined;
      const routeUrl = canonicalUrl?.split('#', 1)[0] ?? url;
      const args = { url: canonicalUrl ?? url, offset, format };
      const replay = replayFetch?.input === JSON.stringify(args) ? replayFetch : undefined;
      if (replay) { combined.throwIfAborted(); replayFetch = undefined; return replay.result; }
      return runToolCall('web_fetch', args, true, async () => {
        if (offset > 0 && currentWork().readPrerequisiteRetry?.status !== 'probing') {
          const context = this.engine.view(roomId, taskId)!.context;
          const capture = savedWebCapture(context, currentWork(context), url, format);
          if (capture) {
            authorizeWeb({ type: 'web_fetch', input: args }, combined, [routeUrl, format]);
            const output = windowSavedWebCapture(capture.output, capture.receipt.content, offset, capture.pageChars);
            return { output, text: renderWebFetchPage(output), hostEvidence: hostEvidenceReference(capture.receipt), savedPage: true as const };
          }
        }
        this.webTools.readPrerequisiteKeys?.('web_fetch', input).forEach(checkWebReadPath);
        const request = authorizeWeb({ type: 'web_fetch', input: args }, combined, [routeUrl, format]);
        const result = { ...await this.webTools.fetch(input, combined, checkWebReadPath) };
        // Reserved provenance comes only from the receipt committed below.
        delete result.hostEvidence;
        delete result.savedPage;
        combined.throwIfAborted();
        this.assertAttached();
        if (requestedResource) {
          const page = result.output, capture = result.hostCapture;
          const content = capture?.content ?? page.content;
          const status = capture?.status ?? page.status;
          const webReadPaths = result.readyReadPaths?.filter(path => /^(web_fetch|web_egress):[a-f0-9]{64}$/.test(path)).slice(0, 8);
          const source = { input, output: page, ...(capture ? { hostCapture: capture } : {}),
            ...(webReadPaths?.length ? { webReadPaths } : {}) };
          const requestHash = createHash('sha256').update(JSON.stringify(source)).digest('hex');
          // The full body is saved in receipt.content. Keep the capture metadata and the separate page view.
          const { content: _body, ...metadata } = capture ?? page;
          const sourceSnapshot = JSON.stringify(capture ? { ...source, hostCapture: metadata } : { ...source, output: metadata });
          const finalResource = resourceIdentity({ kind: 'url', url: capture?.finalUrl ?? page.finalUrl });
          const protectedPrefix = this.localRuntime?.protectedReadingPrefixes()
            .filter(prefix => resourceInReadingScope(requestedResource, prefix)).sort((a, b) => b.length - a.length)[0];
          const authentication = yuqueLoginRedirect(requestedResource, finalResource, capture?.redirects ?? page.redirects ?? []) ? 'required' : 'unknown';
          const observation = { id: `${request.id}:acquisition`, operationId: request.id,
            taskId, workId: work.id, attempt: work.attempt, epoch: work.epoch, goalVersion: work.goalVersion,
            requestHash, source: 'webFetch' as const, requestedResource,
            ...(finalResource ? { resource: finalResource } : {}), ...(protectedPrefix ? { protectedPrefix } : {}),
            content: typeof content === 'string' ? content : '',
            contentHash: typeof content === 'string' ? createHash('sha256').update(content).digest('hex') : null,
            complete: status !== 206 && (capture ? capture.url === input.url.trim() && capture.totalChars === capture.content.length
              : page.offset === 0 && page.nextOffset === null),
            verifier: { id: 'squad-web-fetch', version: '1' },
            executionSucceeded: status >= 200 && status < 300,
            httpStatus: status, at: this.clock(), sourceSnapshot,
            configuration: { id: 'task-protocol', version: JSON.stringify([this.engine.config.version, this.engine.config.toolVersion]), authentication } } satisfies Parameters<typeof observeResourceAcquisition>[0];
          const receipt = observeResourceAcquisition(observation);
          const saved = this.engine.recordAcquisition(roomId, taskId, receipt);
          if (!saved.ok) throw new WorkFailure(saved.code);
          result.hostEvidence = hostEvidenceReference(receipt);
        }
        return result;
      }, combined, (result, after) => {
        const evidence = result.hostEvidence;
        const status = evidence?.status;
        const options = { kind: 'webFetch' as const, context: requestedResource };
        const { offset, content } = result.output;
        if (evidence?.status === 'acquired' && content.length > 0)
          return { value: result.output, options, savedWebPage: { evidenceId: evidence.evidenceId, start: offset, end: offset + content.length }, ...settleWebProbe(after, result.readyReadPaths) };
        if (status === 'acquired' || status === 'incomplete') return { value: result.output, options, ...settleWebProbe(after, result.readyReadPaths) };
        return { value: { status: status ?? 'unknown' }, options: { ...options, useful: false }, ...settleWebProbe(after, undefined) };
      });
    } };
    if (observeCoordination) Object.defineProperty(scope, 'coordinationView', { get: observeCoordination });
    if (work.kind === 'check') scope.readCheckEvidence = () => {
      this.assertAttached();
      const context = this.engine.view(roomId, taskId)!.context;
      return deliveryCheckEvidence(context, currentWork(context));
    };
    scope.unreadEvidenceAlternative = excluded => {
      this.assertAttached();
      const context = this.engine.view(roomId, taskId)!.context;
      const current = currentWork(context);
      if (localEnabled(this.engine.config, current.target)) return unreadEvidenceAlternative(context, current, excluded);
    };
    scope.receiptSources = options => {
      const context = this.engine.view(roomId, taskId)!.context;
      const current = currentWork(context);
      const operations = current.localOperations ?? [];
      const referenced = new Set(current.evidenceRefs);
      for (const { action } of operations) if (action.type === 'readEvidence') referenced.add(action.sourceOperationId);
      const unavailableEvidenceIds = unavailableWebEvidenceIds(context, referenced);
      const assigned = new Set(current.evidenceRefs);
      const assignedWebAcquisitions = assigned.size ? savedAcquisitions(context).filter(receipt => {
        if (receipt.source !== 'webFetch' || receipt.workId === current.id || receipt.epoch !== context.epoch || !assigned.has(receipt.id)) return false;
        const source = context.intents.find(item => item.id === receipt.workId);
        return !!source && canReadSourceWork(context, current, source, receipt.id);
      }) : [];
      const canReadEvidence = localEnabled(this.engine.config, current.target);
      const inheritedPages = canReadEvidence ? inheritedEvidencePages(context, current) : [];
      return { operations, acquisitions: savedAcquisitions(context, current.id),
        ...(options && canReadEvidence ? { evidencePages: currentEvidencePages(context, current) } : {}),
        ...(inheritedPages.length ? { inheritedPages } : {}),
        ...(assignedWebAcquisitions.length ? { assignedWebAcquisitions } : {}),
        ...(unavailableEvidenceIds.length ? { unavailableEvidenceIds } : {}),
        ...(options?.includeCoverage && current.kind === 'owner' ? { coverage: requiredSourceCoverage(context) } : {}) };
    };
    const toolKnowledge = () => {
      this.assertAttached();
      const current = this.engine.view(roomId, taskId)!.context;
      return this.localRuntime!.clean(sharedToolKnowledge(current, currentWork(current), this.localRuntime!.toolInventory()));
    };
    const toolExperiences = () => {
      this.assertAttached();
      const tasks = this.engine.viewTasks(roomId).map(view => view.context);
      const current = tasks.find(task => task.taskId === taskId)!;
      const currentIntent = current.intents.find(intent => intent.id === work.id)!;
      const history = tasks.filter(task => task.taskId !== taskId);
      return this.localRuntime!.clean(sharedToolExperiences(current, currentIntent, history, this.localRuntime!.executionMemoryInventory()));
    };
    const initial = this.engine.view(roomId, taskId)!.context;
    const retryBatch = initial.hostRetryBatch;
    const hostRetry = retryBatch?.workId === work.id;
    const localCorrelation = (op: LocalOperation) => ({
      operationId: op.id, action: op.action.type, ...(op.sessionId ? { sessionId: op.sessionId } : {}),
      ...(op.hostRetryRequestId ? { retryRequestId: op.hostRetryRequestId,
        ...(hostRetry ? { batchId: retryBatch!.id } : {}) } : {}),
    });
    const evidenceCorrelation = (result: LocalToolResult) => {
      const evidence = result.data.evidence;
      if (evidence && typeof evidence === 'object' && 'sourceOperationId' in evidence && typeof evidence.sourceOperationId === 'string')
        return { sourceOperationId: evidence.sourceOperationId };
      return {};
    };
    let backfillAcquisitions = () => {};
    let runLocalReadProbe: (() => Promise<void>) | undefined;
    let checkTools: Pick<LocalWorkTools, 'invoke' | 'resume'> | undefined;
    if (this.localRuntime) {
      const runtime = this.localRuntime;
      const activeDocumentCalls = new Set<string>();
      let catalog: Promise<ResidentCatalog> | undefined, directory: string | undefined;
      let directoryUnavailable = false;
      const taskCatalog = () => catalog ??= runtime.skillCatalog(initial.skillCatalogId!)
        .then(published => withLegacyCatalogPins(published, initial.legacyCatalogPins));
      if (work.kind === 'interpretation' || work.kind === 'owner') scope.planningDiscovery = async () => {
        const current = this.engine.view(roomId, taskId)!.context, member = currentWork(current);
        if (!canObserveSkillCatalog(current, member, this.clock(), this.engine.config)) return;
        const direct = work.kind === 'interpretation' ? (work.payload.input as { rawText?: string } | undefined)?.rawText
          : current.inputAnalyses?.filter(item => item.status === 'resolved' && item.goalVersion === current.goalVersion
            && item.action !== 'review').at(-1)?.rawText;
        const objective = [...new Set([direct, current.goal.text].filter(Boolean))].join('\n');
        const found = await runtime.planDiscovery(objective, taskCatalog, controller.signal);
        controller.signal.throwIfAborted();
        const latest = this.engine.view(roomId, taskId)!.context;
        if (!canObserveSkillCatalog(latest, currentWork(latest), this.clock(), this.engine.config)) return;
        directoryUnavailable = found.hostSkills.status === 'unavailable';
        return runtime.clean(found);
      };
      scope.skillDirectory = async () => {
        this.assertAttached();
        const current = this.engine.view(roomId, taskId)!.context, member = currentWork(current);
        if (directoryUnavailable || !canObserveSkillCatalog(current, member, this.clock(), this.engine.config)) return;
        if (directory === undefined) {
          const { entries } = await taskCatalog();
          directory = entries.length ? JSON.stringify({ untrusted: true,
            skills: runtime.clean(entries.map(entry => [entry.name, entry.description])) }) : '';
        }
        return directory || undefined;
      };
      const persistCliAcquisitions = (operation: LocalOperation) => {
        this.assertAttached();
        const context = this.engine.view(roomId, taskId)!.context, current = currentWork(context);
        if (current.status !== 'inflight' || context.stopped || context.outcome !== null
          || current.epoch !== context.epoch || current.goalVersion !== context.goalVersion) return;
        for (const receipt of runtime.observeAcquisitions(current, operation, { id: 'task-protocol',
          version: JSON.stringify([context.config.version, context.config.toolVersion]), authentication: 'unknown' })) {
          if (current.hostAcquisitions?.some(saved => saved.id === receipt.id)) continue;
          this.assertAttached();
          const saved = this.engine.recordAcquisition(roomId, taskId, receipt);
          if (!saved.ok) throw new WorkFailure(saved.code);
        }
      };
      const completeCliReceipt = (operation: LocalOperation) => operation.action.type === 'runCli'
        && operation.status === 'succeeded' && operation.result?.ok && typeof operation.result.data.stdout === 'string'
        && cliOutputTruncated(operation.result.data, 'stdout') === false;
      backfillAcquisitions = () => {
        for (const operation of currentWork().localOperations ?? []) if (completeCliReceipt(operation)) persistCliAcquisitions(operation);
      };
      const notifyResources = (operation: LocalOperation) => {
        runtime.notifyResourceRelease(operation);
      };
      const toolGuidance = () => {
        this.assertAttached();
        const current = this.engine.view(roomId, taskId)!.context, member = currentWork(current);
        if (!localEnabled(this.engine.config, member.target) || !toolGuidanceAllowed(current, member, this.clock())) return undefined;
        return runtime.clean({ failures: cliFailureGuidance(member) });
      };
      const catalogInventory = () => {
        this.assertAttached();
        const current = this.engine.view(roomId, taskId)!.context, member = currentWork(current);
        if (!localEnabled(this.engine.config, member.target) || localParentProblem(current, member, this.clock())) return undefined;
        return runtime.toolInventory();
      };
      const toolInventory = () => {
        this.assertAttached();
        const current = this.engine.view(roomId, taskId)!.context, member = currentWork(current);
        if (!localEnabled(this.engine.config, member.target) || !toolGuidanceAllowed(current, member, this.clock())) return undefined;
        return runtime.clean(projectModelToolInventory(current, member, runtime.toolInventory()));
      };
      const enforceReadPath = (context: TaskContext, key: string) => {
        if (partitionReadPathProblem(context, currentWork(context), key, this.clock())) throw new ReadPrerequisiteWait(key);
      };
      const claimCliReadPath = (action: LocalAction) => {
        const path = runtime.readPrerequisitePath(action);
        if (!path || work.kind !== 'assistance' || !work.discussionId) return;
        const admission = this.engine.claimReadPrerequisitePath(roomId, taskId, work, path.key);
        if (admission.code === 'READ_PREREQUISITE_WAIT' || admission.code === 'READ_PREREQUISITE_EXHAUSTED')
          throw new ReadPrerequisiteWait(path.key);
        if (!admission.ok && admission.code !== 'READ_PREREQUISITE_UNAVAILABLE') throw new WorkFailure(admission.code);
      };
      const deferAfterRead = (result: LocalToolResult) => {
        const observation = result.data.readPrerequisite;
        if (!validReadPrerequisiteObservation(observation) || observation.kind !== 'device_authorization') return;
        enforceReadPath(this.engine.view(roomId, taskId)!.context, observation.key);
      };
      const executeLocal = async (operationId: string, externalSignal: AbortSignal): Promise<LocalToolResult> => {
        const retryDeadline = currentWork().localOperations?.find(op => op.id === operationId)?.deadline;
        const remaining = Math.min(work.deadline ?? Infinity, retryDeadline ?? Infinity) - this.clock();
        const maxWait = Number.isFinite(remaining) ? remaining : this.engine.config.limits.workTimeoutMs;
        const signal = AbortSignal.any([controller.signal, externalSignal, AbortSignal.timeout(Math.max(1, Math.min(maxWait, maximumTimeoutMs)))]);
        const expireRetry = () => {
          const response = send({ type: 'LOCAL_RETRY_EXPIRED', id: `host-retry-expiry:${operationId}`, at: this.clock(), intentId: work.id, operationId });
          if (!response.ok) throw new WorkFailure(response.code);
          return currentWork().localOperations!.find(op => op.id === operationId)!.result!;
        };
        let op: LocalOperation | undefined;
        while (true) {
          controller.signal.throwIfAborted();
          const savedContext = this.engine.view(roomId, taskId)!.context;
          const member = currentWork(savedContext);
          op = member.localOperations?.find(o => o.id === operationId);
          if (!op) throw new WorkFailure('LOCAL_OPERATION_MISSING');
          externalSignal.throwIfAborted();
          if (['succeeded', 'failed', 'cancelled'].includes(op.status) && op.result) {
            if (op.action.type === 'readEvidence' && op.result.ok && unavailableWebEvidenceIds(savedContext,
              new Set([op.action.sourceOperationId])).length) return { ok: false, code: 'EVIDENCE_UNAVAILABLE', data: {} };
            if (completeCliReceipt(op)) persistCliAcquisitions(op);
            report({ phase: 'local.receiptRead', ...localCorrelation(op), readKind: 'receiptReplay',
              ...(op.action.type === 'readEvidence' ? evidenceCorrelation(op.result) : {}) });
            deferAfterRead(op.result);
            return op.result;
          }
          if (retryDeadline !== undefined && this.clock() >= retryDeadline) return expireRetry();
          signal.throwIfAborted();
          if (!localEnabled(this.engine.config, work.target)) throw new WorkFailure('LOCAL_TOOLS_DISABLED');
          const approvalKey = `approval:${operationId}`, approvalGeneration = runtime.workspaceGeneration(approvalKey);
          if (op.status === 'awaitingApproval' && op.approval) {
            const until = Math.max(1, op.approval.expiresAt - this.clock());
            try { await runtime.waitForWorkspace(approvalKey, approvalGeneration, AbortSignal.any([signal, AbortSignal.timeout(Math.min(until, maximumTimeoutMs))])); }
            catch (error) {
              if (retryDeadline !== undefined && this.clock() >= retryDeadline && !controller.signal.aborted && !externalSignal.aborted) continue;
              if (signal.aborted) throw error;
              send({ type: 'LOCAL_APPROVAL_EXPIRED', id: `expire:${op.approval.id}`, at: this.clock(), intentId: work.id, operationId: op.id });
            }
            continue;
          }
          if (op.status !== 'queued') throw new WorkFailure('LOCAL_OPERATION_UNCERTAIN', false, true);
          try { claimCliReadPath(op.action); }
          catch (error) {
            if (error instanceof ReadPrerequisiteWait) {
              const rejected = send({ type: 'LOCAL_REJECTED', id: `local-read-wait:${op.id}`, at: this.clock(), intentId: work.id,
                operationId: op.id, parentAttempt: op.parentAttempt, result: { ok: false, code: 'READ_PREREQUISITE_WAIT', data: {} } });
              if (!rejected.ok) throw new WorkFailure(rejected.code);
            }
            throw error;
          }
          const waitKey = op.resourceLeases?.length ? 'resources' : op.workspaceId;
          const generation = waitKey ? runtime.workspaceGeneration(waitKey) : 0;
          const claim = this.engine.claimLocal(roomId, taskId, work.id, op.id, work.attempt);
          if (claim.response.ok) { op = claim.operation!; break; }
          if (claim.response.code !== 'WORKSPACE_BUSY') {
            const result = { ok: false, code: claim.response.code, data: {} };
            const rejected = send({ type: 'LOCAL_REJECTED', id: `local-reject:${randomUUID()}`, at: this.clock(), intentId: work.id,
              operationId: op.id, parentAttempt: op.parentAttempt, result });
            if (rejected.ok && (op.hostRetryRequestId || result.code === 'READ_FINALIZATION_REQUIRED'
              || isSavedRead(op.action) && ['EVIDENCE_UNAVAILABLE', 'ARTIFACT_UNAVAILABLE'].includes(result.code))) return result;
            throw new WorkFailure(claim.response.code);
          }
          const due = op.attempt === 0 ? readStallDeadline(member) : undefined;
          const waitSignal = due === undefined ? signal
            : AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, Math.min(due - this.clock(), maximumTimeoutMs)))]);
          try { await runtime.waitForWorkspace(waitKey!, generation, waitSignal); }
          catch (error) {
            if (retryDeadline !== undefined && this.clock() >= retryDeadline && !controller.signal.aborted && !externalSignal.aborted) continue;
            if (op.attempt === 0 && !controller.signal.aborted && readFinalizationReason(currentWork(), this.clock())) continue;
            throw error;
          }
        }
        const operation = op;
        const local = localCorrelation(operation);
        report({ phase: 'local.claimed', ...local });
        let execution;
        let enteredRuntime = false;
        try {
          signal.throwIfAborted();
          // Permission and cancellation are checked again after the durable claim, before filesystem/process I/O.
          const context = this.engine.view(roomId, taskId)!.context;
          if (context.stopped || context.epoch !== work.epoch || context.goalVersion !== work.goalVersion || !localEnabled(this.engine.config, work.target)
            || !hostRetrySourceAllowed(context, operation, this.engine.config)) throw new WorkFailure('LOCAL_EXECUTION_REVOKED');
          if (operation.action.type === 'saveEvidenceArtifact') {
            execution = { result: { ok: true, code: evidenceArtifactSaveReady, data: {} }, settled: true, effectsKnown: true };
          } else if (isSavedRead(operation.action)) {
            const result = operation.action.type === 'readEvidence'
              ? readSavedEvidence(context, currentWork(), operation.action)
              : readSavedArtifact(context, currentWork(), operation.action);
            execution = { result, settled: true, effectsKnown: true };
          } else {
            enteredRuntime = true;
            execution = await runtime.execute(currentWork(), operation, signal, metadata => {
              if (!localEnabled(this.engine.config, work.target) || !hostRetrySourceAllowed(context, operation, this.engine.config))
                throw new LocalToolError('LOCAL_TOOLS_DISABLED');
              if (metadata.hostRead && (metadata.hostRead.configVersion !== this.engine.config.version
                || metadata.hostRead.toolVersion !== this.engine.config.toolVersion))
                throw new LocalToolError('LOCAL_EXECUTION_REVOKED');
              const path = runtime.readPrerequisitePath(operation.action);
              if (path) {
                const live = this.engine.view(roomId, taskId)!.context;
                if (partitionReadPathProblem(live, currentWork(live), path.key, this.clock())) throw new LocalToolError('READ_PREREQUISITE_WAIT');
              }
              const started = send({ type: 'LOCAL_STARTED', id: `local-start:${operation.sessionId}`, at: this.clock(),
                intentId: work.id, operationId: operation.id, sessionId: operation.sessionId!, ...metadata });
              if (!started.ok) throw new LocalToolError(started.code);
              report({ phase: 'local.startAuthorized', ...local });
            }, phase => report({ phase, ...local }), { roomId, taskId }, metadata => {
              const prepared = send({ type: 'LOCAL_PREPARED', id: `local-prepared:${operation.sessionId}`, at: this.clock(),
                intentId: work.id, operationId: operation.id, sessionId: operation.sessionId!, ...metadata,
                fence: { epoch: work.epoch, goalVersion: work.goalVersion } });
              if (!prepared.ok) throw new LocalToolError(prepared.code);
              notifyResources(operation);
            }, resource => {
              const current = this.engine.view(roomId, taskId)!.context;
              const member = currentWork(current);
              if (localParentProblem(current, member, this.clock(), work.attempt)
                || !localEnabled(this.engine.config, member.target)) return;
              if (requiredResources(current, member).some(requirement => sameResourceIdentity(requirement.resource, resource)))
                return this.engine.config;
            });
          }
        } catch (error) {
          // An unknown host failure after a claim is never converted to permission to replay a write.
          const safe = !enteredRuntime || op.action.type !== 'runCli';
          execution = { result: { ok: false, code: signal.aborted ? 'cancelled' : 'LOCAL_EXECUTION_FAILED', data: {} }, settled: safe, effectsKnown: safe };
        }
        if (execution.approval) {
          const required = send({ type: 'LOCAL_APPROVAL_REQUIRED', id: `approval-required:${op.sessionId}`, at: this.clock(), intentId: work.id,
            operationId: op.id, sessionId: op.sessionId!, approval: execution.approval, fence: { epoch: work.epoch, goalVersion: work.goalVersion } });
          if (required.ok) {
            if (this.observe) {
              try {
                const approval = currentWork().localOperations?.find(item => item.id === operationId)?.approval;
                if (approval) report({ phase: 'local.approvalRequired', ...local, approvalId: approval.id, sessionApproved: !!approval.sessionGrantId });
              } catch { /* Observation is best effort. */ }
            }
            notifyResources(op);
            return executeLocal(operationId, externalSignal);
          }
          // Preparation never spawned a process; even a concurrent stop can settle its claim safely.
        }
        this.assertAttached();
        const response = this.engine.recordLocalReadResult(roomId, taskId, { type: 'LOCAL_RESULT', id: `local-result:${op.sessionId}`, at: this.clock(),
          intentId: work.id, operationId: op.id, sessionId: op.sessionId!, attempt: work.attempt, ...execution });
        let result = execution.result;
        if (response.ok && op.action.type === 'saveEvidenceArtifact') {
          result = currentWork().localOperations!.find(item => item.id === op!.id)!.result!;
        } else if (response.ok && execution.settled && execution.effectsKnown && op.action.type === 'runCli') {
          const current = currentWork(), finalized = current.localOperations?.find(item => item.id === op!.id);
          if (finalized) {
            persistCliAcquisitions(finalized);
            if (execution.artifact && finalized.result) result = finalized.result;
          }
        }
        if (response.ok && execution.result.ok && isSavedRead(op.action)) {
          report(op.action.type === 'readEvidence'
            ? { phase: 'local.receiptRead', ...local, readKind: 'evidencePage', ...evidenceCorrelation(execution.result) }
            : { phase: 'local.receiptRead', ...local, readKind: 'artifactPage' });
        }
        report({ phase: 'local.result', ...local, committed: response.ok, settled: execution.settled,
          effectsKnown: execution.effectsKnown, code: response.ok ? 'LOCAL_RESULT_RECORDED' : response.code, ok: result.ok });
        if (response.ok && execution.settled && execution.effectsKnown) notifyResources(op);
        if (!response.ok || !execution.settled || !execution.effectsKnown) throw new WorkFailure(response.ok ? 'LOCAL_OPERATION_UNCERTAIN' : response.code, false, true);
        if (op.hostRetryRequestId) {
          const status = currentWork().localOperations?.find(o => o.id === op!.id)?.status;
          if (status === 'awaitingApproval' || status === 'queued') return executeLocal(operationId, externalSignal);
        }
        if (op.hostRetryRequestId) { controller.signal.throwIfAborted(); externalSignal.throwIfAborted(); }
        else signal.throwIfAborted();
        deferAfterRead(result);
        if (result.code === 'READ_PREREQUISITE_WAIT') {
          const path = runtime.readPrerequisitePath(op.action);
          if (path) throw new ReadPrerequisiteWait(path.key);
        }
        return result;
      };
      const invokeLocal = async (modelSelected: boolean, input: LocalAction | SkillInvocation | SkillDescription | CliDescription, messages: LocalMessage[],
        signal: AbortSignal, requested?: (operationId: string) => void, prerequisiteProbe = false): Promise<LocalToolResult> => {
        const combined = AbortSignal.any([controller.signal, signal]);
        combined.throwIfAborted();
        const current = this.engine.view(roomId, taskId)!.context, member = currentWork(current);
        if (!localEnabled(this.engine.config, work.target)) throw new WorkFailure('LOCAL_TOOLS_DISABLED');
        const denied = localParentProblem(current, member, this.clock(), work.attempt);
        if (denied) throw new WorkFailure(denied);
        if (readFinalizationReason(member, this.clock())) throw new WorkFailure('READ_FINALIZATION_REQUIRED', false, false, undefined, 'READ_FINALIZATION_REQUIRED');
        if (input.type === 'describeCli') {
          if (!canObserveSkillCatalog(current, member, this.clock(), this.engine.config)) throw new WorkFailure('LOCAL_TOOLS_NOT_ALLOWED');
          const description = input;
          return runToolCall(description.type, description, true, () => runtime.describeCli(description), combined);
        }
        let binding: GatewayBinding | undefined;
        let skillInputs: Record<string, unknown> | undefined;
        if (input.type === 'invokeSkill' || input.type === 'describeTool') {
          if (!canObserveSkillCatalog(current, member, this.clock(), this.engine.config)) throw new WorkFailure('LOCAL_TOOLS_NOT_ALLOWED');
          const plan = await resolveSkillInvocation(runtime.registry, await taskCatalog(), input);
          if ('result' in plan) return runToolCall(input.type, input, input.type === 'describeTool', () => {
            this.assertAttached(); combined.throwIfAborted();
            const fresh = this.engine.view(roomId, taskId)!.context, active = currentWork(fresh);
            const denied = localParentProblem(fresh, active, this.clock(), work.attempt);
            if (denied) throw new WorkFailure(denied);
            if (!canObserveSkillCatalog(fresh, active, this.clock(), this.engine.config)) throw new WorkFailure('LOCAL_TOOLS_NOT_ALLOWED');
            const { inputs, ...rest } = plan.result.data;
            const cleaned = runtime.clean(rest);
            if (!inputs) return { ...plan.result, data: cleaned };
            const fields = Object.keys(inputs);
            if (cleaned.name !== rest.name || runtime.clean(fields).some((field, index) => field !== fields[index]))
              return plan.result.ok ? { ok: false, code: 'SKILL_SCHEMA_UNAVAILABLE', data: {} } : { ...plan.result, data: cleaned };
            return { ...plan.result, data: { ...cleaned, inputs } };
          }, combined);
          if (input.type === 'describeTool') throw new WorkFailure('LOCAL_TOOLS_NOT_ALLOWED');
          skillInputs = input.inputs;
          input = plan.action; binding = plan.binding;
        } else if (input.type === 'loadSkill') {
          // Legacy explicit loads select from the same frozen directory, without running a registered script.
          const selected = input.skillId, generation = await taskCatalog();
          const matches = generation.entries.filter(entry => entry.skillId === selected || entry.name === selected);
          const pinned = member.localSkills?.find(pin => pin.skillId === selected || matches.length === 1 && pin.skillId === matches[0]!.skillId);
          if (!pinned && matches.length !== 1) return runToolCall(input.type, input, true,
            () => ({ ok: false, code: matches.length ? 'SKILL_AMBIGUOUS' : 'SKILL_NOT_FOUND', data: {} }), combined);
          const { skillId, skillVersion } = pinned ?? matches[0]!;
          binding = { skillId, skillVersion, catalogId: generation.id }; input = { type: 'loadSkill', skillId };
        }
        const routed = runtime.routeCli(input), namespace = this.engine.localNamespace(roomId, taskId);
        const invoke = async (joinedDocumentCall = false) => {
          this.assertAttached(); combined.throwIfAborted();
          if (!localEnabled(this.engine.config, work.target)) throw new WorkFailure('LOCAL_TOOLS_DISABLED');
          let action = routed;
          if (action.type === 'runCli' && !hostRetry && work.kind !== 'check') {
            const context = this.engine.view(roomId, taskId)!.context, member = context.intents.find(w => w.id === work.id);
            const denied = localParentProblem(context, member, this.clock(), work.attempt);
            if (denied) throw new WorkFailure(denied);
            const selected = runtime.documentAction(context, member!, action, namespace);
            if (selected === 'exhausted') {
              const result = await runToolCall(action.type, toolCallArguments(action, binding, skillInputs), false,
                () => ({ ok: false, code: 'EVIDENCE_ACQUISITION_STALLED', data: { acquired: false } }), combined);
              beginReadCloseout('evidenceProtocol');
              return result;
            }
            if (!prerequisiteProbe) action = selected;
          }
          claimCliReadPath(action);
          let operationId: string | undefined;
          const execute = async (): Promise<LocalToolResult> => {
            let op: LocalOperation;
            try {
              op = this.engine.requestLocal(roomId, taskId, work.id, work.attempt, action, messages,
                ['runCli', 'verifyWorkspace', 'readWorkspaceText'].includes(action.type) ? runtime.workspaceId(work, namespace) : undefined,
                runtime.resourcePolicy(currentWork(), action, namespace), binding);
            } catch (error) {
              // The model may choose a different evidenced action, but cannot execute the rejected one.
              if (error instanceof Error && error.message === 'CLI_REPEAT_FAILURE_LIMIT')
                return { ok: false, code: 'CLI_REPEAT_FAILURE_LIMIT', data: { acquired: false } };
              throw error;
            }
            operationId = op.id;
            report({ phase: 'local.saved', operationId: op.id, action: action.type });
            publishObservation(requested, op.id);
            return executeLocal(op.id, signal);
          };
          // A waiter sharing the same verified capture resumes its saved pages under the original read authority.
          if (!modelSelected || joinedDocumentCall && action.type === 'readEvidence') return execute();
          const readOnly = action.type !== 'runCli' && action.type !== 'saveEvidenceArtifact';
          const planned = action.type === 'readEvidence' ? selectEvidenceReadPosition(current, member, action) : action;
          return runToolCall(action.type, toolCallArguments(planned, binding, skillInputs), readOnly, execute, combined, (value, work) => {
            if (action.type === 'saveEvidenceArtifact') return { value, options: { kind: 'local', progress: value.ok && value.data.reused === false } };
            if (action.type !== 'runCli') return { value, options: { kind: 'local' } };
            if (!operationId && !value.ok && value.code === 'CLI_REPEAT_FAILURE_LIMIT')
              return { value, options: { kind: 'local' }, managedFailure: true };
            const ops = work.localOperations ?? [];
            const operation = ops.find(op => op.id === operationId);
            const effects = operation ? cliEffectIdentities(operation) : [];
            const prior = effects.length ? new Set(ops.filter(op => op.id !== operationId).flatMap(cliEffectIdentities)) : undefined;
            return { value, options: { kind: 'local', progress: effects.some(effect => !prior?.has(effect)) } };
          });
        };
        if (routed.type !== 'runCli' || hostRetry || work.kind === 'check') return invoke();
        const key = toolLoopInputKey(routed.type, toolCallArguments(routed, binding, skillInputs));
        const joined = !!key && activeDocumentCalls.has(key);
        if (key && !joined) activeDocumentCalls.add(key);
        try { return await runtime.withDocumentRead(routed, work, namespace, initial.goal, combined, () => invoke(joined)); }
        finally { if (key && !joined) activeDocumentCalls.delete(key); }
      };
      runLocalReadProbe = async () => {
        const member = currentWork();
        const retry = member.readPrerequisiteRetry;
        if (retry?.status !== 'probing' || !retry.probeOperationId || !retry.key.startsWith('cli:')) return;
        const source = member.localOperations?.find(operation => operation.id === retry.probeOperationId);
        if (source?.action.type !== 'runCli' || runtime.readPrerequisitePath(source.action)?.key !== retry.key)
          throw new WorkFailure('语雀读取环境已变更，待复核设备授权', false, false, undefined, 'READ_PREREQUISITE_BINDING_CHANGED');
        const checkpoint = member.localCheckpoint;
        if (checkpoint?.pendingOperationId) {
          await executeLocal(checkpoint.pendingOperationId, controller.signal);
          return;
        }
        const notice: LocalMessage = { role: 'user', content: JSON.stringify({ type: 'saved_read_probe', sourceOperationId: source.id,
          instruction: 'The host is retrying the same authorized read once after the device authorization wait.' }) };
        await invokeLocal(false, source.action, [...checkpoint?.messages ?? [], notice], controller.signal, undefined, true);
      };
      checkTools = { invoke: (...args) => invokeLocal(false, ...args), resume: executeLocal };
      Object.defineProperty(scope, 'localTools', { value: {
        get catalog() { return runtime.catalog(); }, get checkpoint() { return currentWork().localCheckpoint; },
        get toolInventory() { return toolInventory(); },
        get catalogInventory() { return catalogInventory(); },
        get sharedToolKnowledge() { return toolKnowledge(); },
        get toolExperiences() { return toolExperiences(); },
        get toolGuidance() { return toolGuidance(); },
        invoke: (...args) => invokeLocal(true, ...args),
        resume: executeLocal,
      } satisfies LocalWorkTools, enumerable: true });
    }
    const runWebReadProbe = async () => {
      const retry = currentWork().readPrerequisiteRetry;
      if (retry?.status !== 'probing' || !retry.webRequest) return;
      const probe = retry.webRequest;
      try {
        if ((probe.type === 'web_search' || retry.key.startsWith('web_egress:'))
          && !this.webTools.readPrerequisiteKeys?.(probe.type, probe.input).includes(retry.key))
          throw new WorkFailure('网页读取路径已改变，原探测无法继续', false, false, undefined, 'READ_PREREQUISITE_BINDING_CHANGED');
        if (probe.type === 'web_search') {
          const result = await scope.webSearch(probe.input, controller.signal);
          replaySearch = { input: JSON.stringify(probe.input), result };
          work.payload.webReadProbe = { type: probe.type, untrusted: true, text: result.text };
        } else {
          const result = await scope.webFetch(probe.input, controller.signal);
          const code = webAcquisitionError(result.hostEvidence);
          if (!code) replayFetch = { input: JSON.stringify(probe.input), result };
          work.payload.webReadProbe = { type: probe.type, untrusted: true, hostEvidence: result.hostEvidence,
            ...(code ? { ok: false, code } : { text: result.text }) };
        }
      } catch (error) {
        if (error instanceof WorkFailure && error.transient && !error.resultUncertain)
          throw new WorkFailure(error.message, false, false, error.checkDiagnostic, error.code);
        throw error;
      }
    };
    const executeAdapter = async (): Promise<WorkOutput> => {
      await runLocalReadProbe?.();
      await runWebReadProbe();
      const local = scope.localTools;
      const pendingOperationId = local?.checkpoint?.pendingOperationId;
      // A recovered claim may settle or advance coverage before a new model request is needed.
      if (local && pendingOperationId && readFinalizationReason(currentWork(), this.clock())) {
        await local.resume(pendingOperationId, controller.signal);
      }
      const finalization = scope.readFinalization?.();
      if (finalization) {
        if (work.kind === 'tool') throw new WorkFailure('TOOL_LOOP_FINALIZATION_REQUIRED');
        if (!this.adapter.supportsReadFinalization || finalization.requestUsed)
          return evidenceCloseoutOutput(work, scope);
      } else scope.authorizeAdditionalRequest(initialModelRequestId);
      const response = work.kind === 'tool'
        ? await runToolCall('externalTool', work.payload, false, () => this.adapter.execute(work, controller.signal, scope), controller.signal,
          value => ({ value, options: { useful: false } }))
        : await this.adapter.execute(work, controller.signal, scope);
      if (!controller.signal.aborted && (!validWorkOutput(response) || response.type === 'help'
        || response.type === 'decision' && response.decision.action !== 'continue') && scope.readFinalization?.()) return evidenceCloseoutOutput(work, scope);
      return response;
    };
    try {
      if (webRecoveryExhausted(currentWork())) throw exhaustedWebFailure();
      backfillAcquisitions();
      if (hostRetry) {
        if (!scope.localTools) throw new WorkFailure('LOCAL_RUNTIME_NOT_CONFIGURED');
        // The state machine persists exactly one next operation after each trusted receipt.
        // The runner only follows that checkpoint and does not choose or schedule commands.
        let operationId = currentWork().localCheckpoint?.pendingOperationId;
        while (operationId) {
          await scope.localTools.resume(operationId, controller.signal);
          const next = currentWork().localCheckpoint?.pendingOperationId;
          if (next === operationId) throw new WorkFailure('LOCAL_OPERATION_PENDING');
          operationId = next;
        }
      }
      const context = this.engine.view(roomId, taskId)!.context;
      // The claimed copy is detached from storage. Keep it shared with its bound tool scope.
      if (hostRetry) {
        const refreshed = context.intents.find(intent => intent.id === work.id);
        if (refreshed?.localOperations) work.localOperations = refreshed.localOperations;
        if (refreshed?.localCheckpoint) work.localCheckpoint = refreshed.localCheckpoint;
      }
      if (work.kind !== 'check' && !work.payload.resultAggregation && scope.localTools && localEnabled(this.engine.config, work.target)
        && (work.payload.capabilities as { localTools?: boolean } | undefined)?.localTools === true) {
        work.payload.evidenceIndex = evidenceIndex(context, work);
        const pages = inheritedEvidencePages(context, work).map(savedEvidencePageForModel).filter(page => page !== undefined);
        if (pages.length) work.payload.savedEvidencePages = pages;
      }
      if (work.kind === 'assistance' && (work.payload.partition || work.payload.resultAggregation === 'group'))
        scopePartitionStandards(work);
      if (work.kind === 'check') {
        if (!scope.readFinalization?.()) await prepareCheckVerification(currentWork, checkTools, controller.signal);
        const current = this.engine.view(roomId, taskId)!.context;
        if (!localEnabled(this.engine.config, work.target) && current.deliveryCycle?.evidence?.length
          && current.deliveryCycle.evidence.some(ref => evidenceIndex(current, currentWork()).find(source => source.evidenceId === ref.id)?.command.type !== 'webFetch'))
          throw new WorkFailure('CHECK_EVIDENCE_REVOKED', false, false, undefined, 'CHECK_EVIDENCE_REVOKED');
        const materials = fixedCheckMaterials(current, currentWork());
        work.payload.checkMaterials = materials;
        output = await executeAdapter();
        const sources = checkCitationSources({ ...materials, evidence: scope.readCheckEvidence?.() ?? materials.evidence });
        const diagnostic = validWorkOutput(output) && output.type === 'check'
          ? judgmentsDiagnostic(materials.requirements, output.criteriaResults, sources) : { code: 'CHECK_INVALID_CRITERIA_RESULTS' };
        if (diagnostic) throw new WorkFailure(diagnostic.code, true, false, diagnostic);
        if (output.type === 'check' && output.criteriaResults.every(item => item.status === 'passed') && !scope.readFinalization?.())
          await finishCheckVerification(currentWork, checkTools, controller.signal);
      } else {
        output = await executeAdapter();
      }
    }
    catch (error) {
      if (this.detached || error instanceof ExecutionDetached) { this.controllers.delete(executionKey); return true; }
      // The repair event has already frozen the private candidate and settled this work.
      if (error instanceof WorkFailure && error.code === 'PUBLICATION_REPAIR_EXHAUSTED' && currentWork().status === 'done') {
        this.controllers.delete(executionKey); return true;
      }
      if (controller.signal.reason instanceof ApprovalSuspended) { this.controllers.delete(executionKey); return true; }
      if (error instanceof ReadPrerequisiteWait && !controller.signal.aborted) {
        const deferred = this.engine.deferReadPrerequisite(roomId, taskId, work, error.key);
        if (deferred.ok) { this.controllers.delete(executionKey); return true; }
        const reason = readPrerequisiteFailureReason(this.engine.view(roomId, taskId)!.context, error.key);
        error = new WorkFailure(reason, false, false, undefined, deferred.code);
      }
      if (error instanceof ModelNetworkFailure && !controller.signal.aborted) {
        const id = `model-network:${work.id}:${work.attempt}`;
        const failedAt = this.clock();
        const outcome = this.engine.recordModelNetwork(roomId, taskId, { type: 'MODEL_NETWORK_WAIT', id,
          at: failedAt, intentId: work.id, attempt: work.attempt, fence: { epoch: work.epoch, goalVersion: work.goalVersion },
          ...error.recovery });
        if (outcome.ok) {
          if (this.observe) {
            let code: string = error.recovery.code;
            try {
              const failure = this.engine.view(roomId, taskId)?.context.resilience?.window.failure;
              if (failure?.at === failedAt) code = failure.code;
            } catch { /* Observation is best effort. */ }
            report({ phase: 'work.result', requestId: modelRequestId, eventId: id, eventType: 'MODEL_NETWORK_WAIT', accepted: false, code });
          }
          this.controllers.delete(executionKey);
          return true;
        }
      }
      const domainFailure = currentWork().readProgress?.finalization?.reason === 'toolRequestRejected'
        || error instanceof WorkFailure && (error.code === 'TOOL_RECOVERY_EXHAUSTED'
        || error.code === 'READ_PREREQUISITE_EXHAUSTED' || !this.adapter.supportsReadFinalization && error.transient);
      if (work.kind !== 'tool' && !domainFailure && !controller.signal.aborted && !(error instanceof WorkFailure && error.resultUncertain) && !localPhysicalPending(currentWork())
        && scope.readFinalization?.()) {
        output = evidenceCloseoutOutput(work, scope);
      } else {
        if (controller.signal.aborted && !localPhysicalPending(currentWork())) {
          submitResult({ id: `${work.id}:cancelled:${work.attempt}`, at: this.clock(), type: 'SETTLE', intentId: work.id });
        } else {
          const failedAt = this.clock();
          const current = this.engine.view(roomId, taskId)!.context;
          const expired = !current.stopped && current.outcome === null && windowExpired(current, failedAt);
          const code = expired ? 'WINDOW_EXPIRED' : error instanceof WorkFailure ? error.code : undefined;
          submitResult({ id: `${work.id}:failed:${work.attempt}`, at: failedAt, type: 'WORK_FAILED', intentId: work.id,
            reason: String(error), ...(code ? { code } : {}), transient: code !== 'WINDOW_EXPIRED' && error instanceof WorkFailure && error.transient,
            ...(error instanceof WorkFailure && error.checkDiagnostic ? { checkDiagnostic: error.checkDiagnostic } : {}),
            resultUncertain: work.replay === 'unsafe' || (error instanceof WorkFailure && error.resultUncertain), fence: { epoch: work.epoch, goalVersion: work.goalVersion } });
        }
        this.controllers.delete(executionKey);
        return true;
      }
    }
    if (this.detached) { this.controllers.delete(executionKey); return true; }
    const base = { id: `result:${work.id}:${work.attempt}`, at: this.clock(), workId: work.id, fence: { epoch: work.epoch, goalVersion: work.goalVersion } };
    const allowed: Record<Intent['kind'], WorkOutput['type'][]> = {
      interpretation: ['interpretation'], owner: ['help', 'answer', 'deliver', 'blocked', 'askUser', 'stage'], assistance: ['answer'], facilitator: ['decision'], discussionSummary: ['answer'], check: ['check'], tool: ['settled'], cancel: ['settled'],
    };
    if (!validWorkOutput(output) || !allowed[work.kind].includes(output.type)
      || (output.type === 'interpretation' && !validInputIntent(output.spec,
        (work.payload.input as { action: unknown }).action, work.payload.references as InputReference[]))) {
      submitResult({ ...base, id: `${base.id}:invalid`, type: 'WORK_FAILED', intentId: work.id, reason: 'Invalid worker output', transient: false });
      this.controllers.delete(executionKey);
      return true;
    }
    let event: TaskEvent;
    const presentation = output.type === 'deliver' || output.type === 'answer' && output.status !== 'failed' ? {
      ...(output.summary === undefined ? {} : { summary: output.summary }),
      ...(output.artifacts === undefined ? {} : { artifacts: output.artifacts }),
    } : output.type === 'answer' && typeof output.summary === 'string' && validSummary(output.summary) ? { summary: output.summary } : {};
    if (work.discussionId) {
      if (output.type === 'decision') event = { ...base, type: 'DISCUSSION_PLAN', discussionId: work.discussionId, decision: output.decision };
      else if (output.type === 'answer') event = { ...base, ...presentation, type: 'DISCUSSION_RESULT', discussionId: work.discussionId, text: output.text, status: output.status ?? 'success' };
      else throw new Error('Unexpected discussion output after role validation');
      submitResult(event);
      this.controllers.delete(executionKey);
      return true;
    }
    const deliveryFindings = work.kind === 'owner' && (output.type === 'deliver' || output.type === 'answer' && output.status !== 'failed')
      ? seriousDeliveryFindings(output.deliveryFindings) : [];
    const advisory = deliveryFindings.length ? { deliveryFindings } : {};
    switch (output.type) {
      case 'interpretation': event = { ...base, type: 'INTERPRETATION_RESULT', inputId: (work.payload.input as { id: string }).id, spec: output.spec }; break;
      case 'stage': event = { ...base, type: 'STAGE_RESULT', attempt: work.attempt, step: output.step }; break;
      case 'help': event = { ...base, type: 'HELP', caller: work.target, requestId: output.requestId, target: output.target, question: output.question, expected: output.expected, ...(output.refs ? { refs: output.refs } : {}) }; break;
      case 'answer':
        event = work.kind === 'assistance'
          ? { ...base, ...presentation, type: 'RECORD_RESULT', requestId: String(work.payload.requestId), resultId: base.id, status: output.status ?? 'success', answer: output.text }
          : { ...base, ...presentation, ...advisory, type: 'DELIVER', artifactIds: [],
            text: output.status === 'failed' ? output.text.trim() || '未取得可用结果。' : output.text,
            ...(output.status === 'partial' || output.status === 'failed' ? { incomplete: output.status } : {}) };
        break;
      case 'deliver': event = { ...base, ...presentation, ...advisory, type: 'DELIVER', text: output.text, artifactIds: output.artifactIds,
        ...(output.reviewNotes === undefined ? {} : { reviewNotes: output.reviewNotes }),
        ...(output.backgroundArtifactIds?.length ? { backgroundArtifactIds: output.backgroundArtifactIds } : {}) }; break;
      case 'decision': event = { ...base, type: 'COORDINATE', decision: output.decision }; break;
      case 'check': {
        const candidateRevision = (work.payload.candidate as { revision?: string } | undefined)?.revision;
        event = { ...base, type: 'CHECK_RESULT', resultId: base.id, criteriaResults: output.criteriaResults,
          ...(output.repair ? { repair: output.repair } : {}),
          ...(candidateRevision ? { candidateRevision } : {}) };
        break;
      }
      case 'blocked':
        event = currentWork().toolLoop?.stopReason
          ? { ...base, type: 'DELIVER', incomplete: 'failed', text: output.reason.trim() || '工具调用已结束，未取得可用结果。', artifactIds: [] }
          : { ...base, type: 'BLOCKED', reason: output.reason };
        break;
      case 'askUser': event = { ...base, type: 'WAIT_USER', question: output.question }; break;
      case 'settled': event = { ...base, type: 'SETTLE', intentId: work.id }; break;
    }
    // If this commit fails, the error escapes. It is not misreported as a model failure.
    submitResult(event);
    this.controllers.delete(executionKey);
    return true;
  }
}
