import { approvalGateSuperseded, directTaskGate, humanGateProblem, processingWindow, taskHumanGates, windowExpired, workInCleanup, taskHumanGate } from './resilience.js';
import { acquisitionEventProblem } from '../resource-acquisition.js';
import { modelOutputIssues, type InputReference, type TaskContext, type TaskEvent } from '../types.js';
import { localAwaitingApproval, localEventProblem, localPhysicalPending, localUnsettled } from '../local-operation.js';
import { boundCheckProblem, currentDeliveryCheck, deliveryCheckBudgetProblem, hasDeliveryRetryPermit, isBoundedCheck, publicationCheckForTechnicalRetry } from './delivery.js';
import { requestBudgetProblem } from './budget.js';
import { allInflight, discussionActive, fresh, hasOrdinary, incompatibleExecution, isBot, workLaneAvailable } from './facts.js';
import { validArtifactDrafts, validSummary } from '../presentation.js';
import { validInputIntent } from '../input-intent.js';
import { assistanceRetryProblem, helpProblem, reviewWasReplaced } from './assistance.js';
import { hostRetryProblem } from '../host-retry.js';
import { legacyTerminalConfig, taskProtocolChanged } from './protocol.js';
import { toolFailureProblem, webRecoveryExhausted } from './tool-recovery.js';
import { mapClaimDeadline } from './map-queue.js';
import { modelNetworkClaimProblem, modelNetworkEventProblem } from './model-network.js';
import { canReuseReadPrerequisiteClaim, readPrerequisiteEventProblem } from './read-prerequisite.js';
import { readPrerequisiteClaimProblem } from './read-prerequisite-scheduling.js';
import { readFinalizationReason } from './read-progress.js';
import { toolLoopEventProblem } from './tool-loop.js';
import { isPublicationRevision } from './publication-repair.js';
import { stageEventProblem } from './stages.js';

export function permissionProblem(c: TaskContext, e: TaskEvent): string | null {
  if (e.type === 'SUPERVISE') return null;
  if (e.type === 'MODEL_NETWORK_WAIT' || e.type === 'MODEL_NETWORK_OK' || e.type === 'MODEL_NETWORK_DECISION')
    return fresh(c, e) ? modelNetworkEventProblem(c, e) : 'STALE_FENCE';
  if (e.type === 'HUMAN_GATE_DECISION') return humanGateProblem(c, e);
  if (e.type === 'RECORD_ACQUISITION') return acquisitionEventProblem(c, e);
  if (e.type === 'READ_PREREQUISITE_CLAIM' || e.type === 'READ_PREREQUISITE_DEFER')
    return readPrerequisiteEventProblem(c, e, processingWindow(c).hardDeadline);
  if (e.type === 'EXECUTION_NOT_STARTED') {
    const work = c.intents.find(w => w.id === e.intentId);
    if (!work || work.status !== 'inflight') return 'WORK_NOT_INFLIGHT';
    if (e.attempt !== undefined && work.attempt !== e.attempt) return 'STALE_ATTEMPT';
    if (!fresh(c, e) || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion) return 'STALE_WORK';
    return localPhysicalPending(work) ? 'LOCAL_OPERATION_PENDING' : null;
  }
  if (c.resilience?.frozen && ['DELIVER', 'CHECK_RESULT', 'DISCUSSION_RESULT', 'DISCUSSION_PLAN', 'STAGE_RESULT', 'COORDINATE', 'HELP_RESULT', 'RECORD_RESULT', 'HUMAN_DECISION', 'USER_INPUT', 'ARTIFACT'].includes(e.type)) return 'FROZEN_DELIVERY';
  if (e.type.startsWith('LOCAL_')) return localEventProblem(c, e, work => requestBudgetProblem(c, work));
  if (e.type === 'REVOKE_HOST_SESSION') return c.hostSession && e.fence && fresh(c, e) && c.hostSession.id === e.grantId ? null : 'HOST_SESSION_MISMATCH';
  if (e.type === 'REQUEST_HOST_RETRY') {
    if (!e.fence || !fresh(c, e)) return 'STALE_FENCE';
    if (!/^[a-f0-9]{64}$/.test(e.requestHash)) return 'INVALID_LOCAL_REQUEST';
    const upgraded = legacyTerminalConfig(c, e.currentConfig);
    if (e.currentConfig && taskProtocolChanged(c.config, e.currentConfig) && !upgraded) return 'INCOMPATIBLE_EXECUTION';
    return hostRetryProblem(upgraded ? { ...c, config: upgraded } : c, e.sourceWorkId, e.sourceOperationId, e.sourceRequestHash, e.at);
  }
  const attemptWorkId = e.workId ?? ('intentId' in e ? e.intentId : undefined);
  if (e.attempt !== undefined && c.intents.find(work => work.id === attemptWorkId)?.attempt !== e.attempt) return 'STALE_ATTEMPT';
  if (['DELIVER', 'CHECK_RESULT', 'RECORD_RESULT', 'DISCUSSION_PLAN', 'DISCUSSION_RESULT', 'STAGE_RESULT', 'COORDINATE', 'HELP', 'WAIT_USER', 'BLOCKED'].includes(e.type)
    && c.intents.some(work => (e.workId ? work.id === e.workId : !work.discussionId) && localUnsettled(work))) return 'LOCAL_OPERATION_PENDING';
  if (e.type === 'WORK_FAILED' && c.intents.some(work => work.id === e.intentId && localPhysicalPending(work))) return 'LOCAL_OPERATION_PENDING';
  if (e.type === 'SETTLE' && c.intents.some(work => work.id === e.intentId && localPhysicalPending(work))) return 'LOCAL_OPERATION_PENDING';
  if (e.type === 'SETTLE' && c.resilience?.cleanup.some(item => item.kind === 'legacyWork' && item.workId === e.intentId && item.state === 'pending')) return 'LEGACY_EFFECT_REQUIRES_RECONCILIATION';
  if (e.type === 'RECONCILE' && c.intents.some(work => work.id === e.intentId && localPhysicalPending(work))) return 'LOCAL_OPERATION_PENDING';
  if (!fresh(c, e)) return 'STALE_FENCE';
  if (['DELIVER', 'COORDINATE', 'HELP', 'WAIT_USER', 'BLOCKED', 'INTERPRETATION_RESULT', 'DISCUSSION_RESULT', 'DISCUSSION_PLAN', 'CHECK_RESULT', 'STAGE_RESULT'].includes(e.type)
    && windowExpired(c, e.at)) return 'WINDOW_EXPIRED';
  if (e.workId) {
    const op = c.intents.find(i => i.id === e.workId);
    if (!op || op.status !== 'inflight') return 'UNKNOWN_OR_SETTLED_WORK';
    if (op.epoch !== c.epoch || op.goalVersion !== c.goalVersion) return 'STALE_WORK';
    if (op.discussionId && !['DISCUSSION_PLAN', 'DISCUSSION_RESULT', 'WORK_FAILED'].includes(e.type)) return 'DISCUSSION_EVENT_REQUIRED';
    if (['DELIVER', 'COORDINATE', 'HELP', 'WAIT_USER', 'BLOCKED', 'INTERPRETATION_RESULT', 'DISCUSSION_RESULT', 'DISCUSSION_PLAN', 'CHECK_RESULT', 'STAGE_RESULT'].includes(e.type)
      && op.deadline !== null && e.at >= op.deadline) return 'WORK_EXPIRED';
  }
  if (c.stopped && !['STOP', 'SETTLE', 'HELP_RESULT', 'CONTINUE', 'RETRY_ASSISTANCE', 'RECOVER', 'CLAIM', 'WORK_FAILED', 'HUMAN_DECISION', 'RECONCILE'].includes(e.type)) return 'STOPPED';
  if ((e.type === 'DELIVER' || e.type === 'RECORD_RESULT') && (!validSummary(e.summary)
    || !(e.type === 'RECORD_RESULT' && ['failed', 'timeout'].includes(e.status)) && !validArtifactDrafts(e.artifacts))) return 'INVALID_REPORT';
  if (e.type === 'CHECK_RESULT' && e.repair !== undefined && (!e.repair || typeof e.repair.text !== 'string'
    || !e.repair.text.trim() || !Array.isArray(e.repair.artifacts) || !validArtifactDrafts(e.repair.artifacts))) return 'INVALID_REPORT';
  switch (e.type) {
    case 'STAGE_RESULT': return stageEventProblem(c, e);
    case 'RECORD_TOOL_FAILURE': return toolFailureProblem(c, e);
    case 'DISCUSSION_PLAN': case 'DISCUSSION_RESULT': {
      const work = c.intents.find(item => item.id === e.workId);
      if (!e.workId || !e.fence || !work?.discussionId) return 'DISCUSSION_WORK_REQUIRED';
      if (!discussionActive(c) || work.discussionId !== c.discussion!.id || e.discussionId !== work.discussionId) return 'STALE_DISCUSSION';
      if (c.discussion!.stage && e.attempt === undefined) return 'STALE_ATTEMPT';
      if (e.type === 'DISCUSSION_PLAN') return work.kind === 'facilitator' && c.discussion!.status === 'planning'
        && e.decision?.action === 'review' && [e.decision.question, e.decision.expected, e.decision.reason].every(value => typeof value === 'string' && value.trim()) ? null : 'INVALID_DISCUSSION_PLAN';
      return ((work.kind === 'assistance' && c.discussion!.status === 'collecting') || (work.kind === 'discussionSummary' && c.discussion!.status === 'summarizing'))
        && typeof e.text === 'string' && (e.status === 'failed' || !!e.text.trim()) && ['success', 'partial', 'failed'].includes(e.status)
        && validSummary(e.summary) && (e.status === 'failed' || validArtifactDrafts(e.artifacts)) ? null : 'INVALID_DISCUSSION_RESULT';
    }
    case 'INTERPRETATION_RESULT': {
      const input = c.inputAnalyses?.find(input => input.id === e.inputId);
      const work = c.intents.find(work => work.id === e.workId);
      if (!input || input.status !== 'inflight' || input.workId !== e.workId || work?.kind !== 'interpretation') return 'UNKNOWN_INPUT_ANALYSIS';
      if (!validInputIntent(e.spec, input.action, work.payload.references as InputReference[])) return 'INVALID_INPUT_INTENT';
      return null;
    }
    case 'RETRY_ASSISTANCE': return assistanceRetryProblem(c, e.requestId, e.config);
    case 'HELP':
      if (c.assists.some(h => h.id === e.requestId)) return 'DUPLICATE_HELP';
      return helpProblem(c, e.caller, e.target, e.question, e.expected, e.requiredTools);
    case 'RECORD_RESULT':
    case 'HELP_RESULT': {
      if (e.type === 'HELP_RESULT' && (!validSummary(e.summary) || e.artifactIds?.some(id => !c.artifacts.some(a => a.id === id && a.goalVersion === c.goalVersion)))) return 'INVALID_REPORT';
      if (c.consumedResults.includes(e.resultId)) return 'DUPLICATE_RESULT';
      const h = c.assists.find(i => i.id === e.requestId);
      if (!h || !['pending', 'running', 'answered'].includes(h.status)) return 'UNKNOWN_OR_SETTLED_HELP';
      if (e.type === 'RECORD_RESULT' && c.results.some(r => r.resultId === e.resultId)) return 'DUPLICATE_RESULT';
      if (h.epoch !== c.epoch || h.goalVersion !== c.goalVersion) return 'STALE_HELP';
      if (e.type === 'HELP_RESULT' && taskHumanGate(c)
        && (c.review?.parallel && h.reviewId === c.review.id || reviewWasReplaced(c, h))) return 'HUMAN_GATE_REQUIRED';
      return null;
    }
    case 'COORDINATE': {
      const d = e.decision;
      if (!d || !['continue', 'assist', 'review', 'replan', 'askUser', 'finish'].includes(d.action) || typeof d.reason !== 'string' || !d.reason.trim()) return 'INVALID_DECISION';
      if (c.review?.status === 'pending' && !['review', 'askUser'].includes(d.action)) return 'REVIEW_PLAN_REQUIRED';
      if (d.action === 'review') {
        if (c.review?.status !== 'pending') return 'REVIEW_NOT_REQUESTED';
        if ([d.question, d.expected].some(value => typeof value !== 'string' || !value.trim())) return 'INVALID_DECISION';
        if (c.review.targets.some(target => target === c.owner || !isBot(c, target))) return 'INVALID_REVIEW_TARGET';
      }
      if (d.action === 'assist' && ([d.target, d.question, d.expected].some(v => typeof v !== 'string')
        || d.refs !== undefined && !Array.isArray(d.refs))) return 'INVALID_DECISION';
      if (d.action === 'replan' && typeof d.plan !== 'string') return 'INVALID_DECISION';
      if (d.action === 'askUser' && typeof d.question !== 'string') return 'INVALID_DECISION';
      if (d.action === 'assist') return helpProblem(c, c.owner, d.target, d.question, d.expected);
      if (d.action === 'replan' && (c.usage.replans >= c.config.limits.replans || !d.plan?.trim())) return 'REPLAN_LIMIT_OR_INVALID_PLAN';
      if (d.action === 'askUser' && !d.question?.trim()) return 'MISSING_QUESTION';
      return null;
    }
    case 'CLAIM': {
      const i = c.intents.find(i => i.id === e.intentId);
      if (!i || i.status !== 'pending') return 'WORK_NOT_PENDING';
      if (i.kind === 'cancel') return null;
      if (localAwaitingApproval(i)) return 'HOST_APPROVAL_REQUIRED';
      if (!i.discussionId && taskHumanGate(c)) return 'HUMAN_GATE_REQUIRED';
      if (c.stopped) return 'STOPPED';
      if (i.epoch !== c.epoch || i.goalVersion !== c.goalVersion) return 'STALE_WORK';
      if (['owner', 'assistance', 'tool'].includes(i.kind) && !isBot(c, i.target)) return 'UNKNOWN_BOT';
      if (i.kind === 'assistance' && ((i.payload.requiredTools as string[] | undefined) ?? []).some(t => !c.config.bots.find(b => b.id === i.target)?.tools.includes(t))) return 'TOOL_PERMISSION';
      if (!workLaneAvailable(c, i)) return 'WORK_BUSY';
      if (windowExpired(c, e.at)) return 'WINDOW_EXPIRED';
      const networkProblem = modelNetworkClaimProblem(c, i, e.at) ?? readPrerequisiteClaimProblem(c, i, e.at);
      if (networkProblem) return networkProblem;
      const deadline = mapClaimDeadline(c, i) ?? i.deadline;
      if (deadline !== null && e.at >= deadline) return 'WORK_EXPIRED';
      if (i.kind === 'tool' && !c.config.bots.find(b => b.id === i.target)?.tools.includes(String(i.payload.tool))) return 'TOOL_PERMISSION';
      if (i.kind === 'check' && !isBoundedCheck(i)) return 'CHECK_PROTOCOL_CHANGED';
      if (i.modelRetry?.status === 'waiting' && isBoundedCheck(i)) return null;
      if (canReuseReadPrerequisiteClaim(i)) return null;
      if (i.readProgress?.finalization || webRecoveryExhausted(i)) return null;
      // Recovery can reuse the claim only until the batch has authorized its first model request.
      if (c.hostRetryBatch?.workId === i.id && c.hostRetryBatch.ownerClaimed && i.requestCount === 0) return null;
      return requestBudgetProblem(c, i);
    }
    case 'REGENERATE_MODEL_OUTPUT': {
      const i = c.intents.find(i => i.id === e.intentId);
      if (!i || i.status !== 'inflight') return 'WORK_NOT_INFLIGHT';
      if (!['interpretation', 'owner', 'assistance', 'facilitator', 'discussionSummary', 'check'].includes(i.kind) || i.replay === 'unsafe') return 'OUTPUT_REPAIR_NOT_ALLOWED';
      if (i.epoch !== c.epoch || i.goalVersion !== c.goalVersion) return 'STALE_WORK';
      if (!modelOutputIssues.includes(e.issue)) return 'INVALID_OUTPUT_ISSUE';
      if (isPublicationRevision(i)) {
        if (localUnsettled(i)) return 'LOCAL_OPERATION_PENDING';
        if (taskHumanGate(c)) return 'HUMAN_GATE_REQUIRED';
      }
      if (windowExpired(c, e.at)) return 'WINDOW_EXPIRED';
      if (i.deadline !== null && e.at >= i.deadline) return 'WORK_EXPIRED';
      if (readFinalizationReason(i, e.at)) return 'READ_FINALIZATION_REQUIRED';
      if (c.usage.retries >= c.config.limits.retries) return 'OUTPUT_REPAIR_EXHAUSTED';
      if (e.issue === 'invalid_tool_request') {
        if (i.requestCount === 0) return 'OUTPUT_REPAIR_NOT_ALLOWED';
      } else if (isBoundedCheck(i)) return 'OUTPUT_REPAIR_NOT_ALLOWED';
      return requestBudgetProblem(c, i);
    }
    case 'BEGIN_READ_FINALIZATION': {
      if (c.outcome !== null) return 'TASK_ENDED';
      const work = c.intents.find(item => item.id === e.intentId);
      if (!work || work.status !== 'inflight') return 'WORK_NOT_INFLIGHT';
      if (!e.fence || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion) return 'STALE_WORK';
      if (windowExpired(c, e.at)) return 'WINDOW_EXPIRED';
      if (work.deadline !== null && e.at >= work.deadline) return 'WORK_EXPIRED';
      if (localUnsettled(work)) return 'LOCAL_OPERATION_PENDING';
      if (work.toolLoop?.pending) return 'TOOL_CALL_PENDING';
      if (taskHumanGate(c)) return 'HUMAN_GATE_REQUIRED';
      if (e.reason === 'toolRequestRejected') return isBoundedCheck(work) && work.requestCount > 0 ? null : 'READ_FINALIZATION_NOT_REQUIRED';
      return readFinalizationReason(work, e.at) || e.reason === 'evidenceProtocol' && ['owner', 'assistance', 'facilitator', 'check'].includes(work.kind)
        ? null : 'READ_FINALIZATION_NOT_REQUIRED';
    }
    case 'OBSERVE_TOOL_CALL': return toolLoopEventProblem(c, e);
    case 'ADMIT_TOOL_CALL': {
      const problem = toolLoopEventProblem(c, e);
      if (problem) return problem;
      const work = c.intents.find(item => item.id === e.intentId)!;
      if (windowExpired(c, e.at)) return 'WINDOW_EXPIRED';
      if (work.deadline !== null && e.at >= work.deadline) return 'WORK_EXPIRED';
      if (taskHumanGate(c)) return 'HUMAN_GATE_REQUIRED';
      if (readFinalizationReason(work, e.at)) return 'READ_FINALIZATION_REQUIRED';
      return null;
    }
    case 'CONSUME': {
      if (windowExpired(c, e.at)) return 'WINDOW_EXPIRED';
      const i = c.intents.find(i => i.id === e.intentId);
      if (!i || i.status !== 'inflight' || i.bucket === 'none') return 'WORK_NOT_INFLIGHT';
      if (i.epoch !== c.epoch || i.goalVersion !== c.goalVersion) return 'STALE_WORK';
      if (i.deadline !== null && e.at >= i.deadline) return 'WORK_EXPIRED';
      if (webRecoveryExhausted(i)) return 'TOOL_RECOVERY_EXHAUSTED';
      if (e.webRoute !== undefined && (!['web_search', 'web_fetch'].includes(e.capability ?? '')
        || typeof e.webRoute !== 'string' || !/^[a-f0-9]{64}$/.test(e.webRoute))) return 'INVALID_WEB_TOOL_ROUTE';
      if (e.readFinalization) {
        const finalization = i.readProgress?.finalization;
        if (!e.fence || e.attempt !== i.attempt || c.outcome !== null || e.capability || !finalization
          || finalization.requestUsed) return 'READ_FINALIZATION_UNAVAILABLE';
        if (localUnsettled(i)) return 'LOCAL_OPERATION_PENDING';
        if (taskHumanGate(c)) return 'HUMAN_GATE_REQUIRED';
        return requestBudgetProblem(c, i);
      }
      if (readFinalizationReason(i, e.at)) return 'READ_FINALIZATION_REQUIRED';
      if (c.hostRetryBatch?.workId === i.id && localUnsettled(i)) return 'LOCAL_OPERATION_PENDING';
      if (e.capability) {
        if (i.payload.resultAggregation === 'group') return 'AGGREGATION_READ_ONLY';
        if (!['owner', 'assistance', 'facilitator', 'check'].includes(i.kind)) return 'WEB_TOOLS_NOT_ALLOWED';
        if (c.config.webTools?.enabled === false) return 'WEB_TOOLS_DISABLED';
        const capability = e.capability === 'web_fetch' ? 'webFetch' : 'webSearch';
        if ((i.payload.capabilities as Record<string, unknown> | undefined)?.[capability] === false) return 'WEB_TOOLS_NOT_ALLOWED';
      }
      if (i.kind === 'check') {
        if (!isBoundedCheck(i)) return 'CHECK_PROTOCOL_CHANGED';
        if (c.trace.some(entry => entry.event === 'CONSUME' && entry.detail === e.id)) return 'DUPLICATE_RESULT';
        return requestBudgetProblem(c, i);
      }
      return i.requestCount > 0 ? requestBudgetProblem(c, i) : null;
    }
    case 'BOARD_WRITE': {
      if (e.author !== 'user' && !isBot(c, e.author)) return 'UNKNOWN_AUTHOR';
      const old = c.board.find(b => b.id === e.entryId);
      if (old && old.revision !== e.baseRevision) return 'REVISION_CONFLICT';
      if (old?.author === 'user' && e.author !== 'user') return 'HUMAN_AUTHORITY';
      if (e.kind === 'decision' && e.author !== 'user') return 'HUMAN_AUTHORITY';
      if (e.kind === 'evidence' && e.sources.length === 0) return 'MISSING_SOURCE';
      return null;
    }
    case 'HUMAN_DECISION':
      if (e.clarificationGateId !== undefined) {
        const gate = directTaskGate(c, e);
        if (gate?.kind !== 'clarification' || gate.id !== e.clarificationGateId) return 'STALE_HUMAN_GATE';
      }
      return e.reviewTargets?.some(target => target === c.owner || !isBot(c, target)) ? 'INVALID_REVIEW_TARGET' : null;
    case 'USER_INPUT':
      return e.reviewTargets?.some(target => target === c.owner || !isBot(c, target)) ? 'INVALID_REVIEW_TARGET' : null;
    case 'HANDOFF': return !isBot(c, e.owner) ? 'UNKNOWN_BOT' : allInflight(c).length || discussionActive(c) ? 'WAIT_FOR_BOUNDARY' : null;
    case 'CONTINUE': {
      if (e.retryCheck && (c.config.deliveryReport === 'summary' || e.currentConfig?.deliveryReport === 'summary')) return 'CHECK_RETRY_NOT_AVAILABLE';
      if (e.newWindowMs !== undefined && (!Number.isSafeInteger(e.newWindowMs) || e.newWindowMs <= 0 || !Number.isSafeInteger(e.at + e.newWindowMs))) return 'INVALID_PROCESSING_WINDOW';
      if (windowExpired(c, e.at) && e.newWindowMs === undefined) return 'WINDOW_EXPIRED';
      const gate = taskHumanGate(c);
      if (e.newWindowMs !== undefined && c.outcome === null && gate && gate.cause !== 'windowExpired')
        return gate.approvalId ? 'HOST_APPROVAL_DECISION_REQUIRED' : 'HUMAN_GATE_REQUIRED';
      const upgraded = legacyTerminalConfig(c, e.currentConfig);
      if (!upgraded && (incompatibleExecution(c) || e.currentConfig && taskProtocolChanged(c.config, e.currentConfig))) return 'INCOMPATIBLE_EXECUTION';
      if (allInflight(c).length || c.intents.some(i => i.status === 'uncertain' && !workInCleanup(c, i))) return 'UNRESOLVED_WORK';
      if (e.retryCheck) {
        const check = currentDeliveryCheck(c);
        if (c.outcome !== 'complete' || !check || !c.candidate?.revision || c.publishedDelivery?.revision !== c.candidate.revision
          || !c.candidate.deliveryIssue && !check.criteriaResults?.some(result => result.status !== 'passed')) return 'CHECK_RETRY_NOT_AVAILABLE';
        return deliveryCheckBudgetProblem(c);
      }
      if (!(upgraded ?? c.config).bots.some(bot => bot.id === c.owner)) return 'OWNER_UNAVAILABLE';
      if (e.extraOrdinary !== undefined && (!Number.isSafeInteger(e.extraOrdinary) || e.extraOrdinary <= 0)) return 'INVALID_BUDGET';
      if (publicationCheckForTechnicalRetry(c)) {
        if (gate || c.resilience?.cleanup.some(item => item.state === 'pending')) return 'UNRESOLVED_WORK';
        return deliveryCheckBudgetProblem(c);
      }
      return hasOrdinary(c) || e.extraOrdinary ? null : 'BUDGET_EXHAUSTED';
    }
    case 'TOOL': return c.config.bots.find(b => b.id === c.owner)?.tools.includes(e.tool) ? null : 'TOOL_PERMISSION';
    case 'PROGRESS': return e.refs.length && e.refs.some(ref => !c.progressRefs.includes(ref) && (c.artifacts.some(a => a.id === ref) || c.board.some(b => b.id === ref) || c.messages.some(m => m.id === ref))) ? null : 'MISSING_NEW_PROGRESS_EVIDENCE';
    case 'ARTIFACT': return c.sourceArtifact?.artifactId === e.artifact.id ? 'SOURCE_ARTIFACT_IS_INPUT'
      : c.artifacts.some(a => a.id === e.artifact.id) ? 'ARTIFACT_ID_CONFLICT' : null;
    case 'DELIVER':
      if (c.trace.some(entry => entry.event === 'DELIVER' && entry.detail === e.id)) return 'DUPLICATE_RESULT';
      if (e.incomplete !== undefined && (!['partial', 'failed'].includes(e.incomplete)
        || !c.intents.some(work => work.id === e.workId && work.kind === 'owner' && work.target === c.owner
          && work.replay === 'safe'))) return 'INVALID_INCOMPLETE_DELIVERY';
      return !c.deliveryCycle ? 'CHECK_PROTOCOL_CHANGED' : e.text.trim() ? null : 'NO_DELIVERY';
    case 'CHECK_RESULT':
      if (c.consumedResults.includes(e.resultId)) return 'DUPLICATE_RESULT';
      return boundCheckProblem(c, e);
    case 'WORK_FAILED': {
      const work = c.intents.find(i => i.id === e.intentId);
      if (!work || !['pending', 'inflight'].includes(work.status)) return 'UNKNOWN_OR_SETTLED_WORK';
      if (work.kind !== 'cancel' && (work.epoch !== c.epoch || work.goalVersion !== c.goalVersion)) return 'STALE_WORK';
      if (isBoundedCheck(work) && c.trace.some(entry => entry.event === 'WORK_FAILED' && entry.detail === e.id)) return 'DUPLICATE_RESULT';
      if (isBoundedCheck(work) && work.status === 'pending' && hasDeliveryRetryPermit(c, work) && e.attempt !== undefined) return 'STALE_ATTEMPT';
      return null;
    }
    case 'RECONCILE': return c.intents.find(i => i.id === e.intentId)?.status === 'uncertain' ? null : 'NOT_UNCERTAIN';
    default: return null;
  }
}

export const valid = ({ context, event }: { context: TaskContext; event: TaskEvent }) => !permissionProblem(context, event);

export function localResumeKind(c: TaskContext, e: TaskEvent): string | null {
  if (!valid({ context: c, event: e }) || c.stopped || incompatibleExecution(c) || c.outcome !== null) return null;
  if (e.type === 'CONSUME' || e.type === 'LOCAL_REQUEST') {
    const gates = taskHumanGates(c);
    if (!gates.length || !gates.every(gate => approvalGateSuperseded(c, gate, e.intentId))) return null;
    const work = c.intents.find(item => item.id === e.intentId)!;
    return work.discussionId ? null : work.kind;
  }
  if (e.type !== 'LOCAL_RECONCILE' && e.type !== 'LOCAL_RESULT' && e.type !== 'LOCAL_APPROVAL_DECISION') return null;
  const work = c.intents.find(i => i.id === e.intentId);
  if (e.type === 'LOCAL_RESULT' && (work?.status !== 'uncertain' || !e.settled || !e.effectsKnown)) return null;
  if (!work || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion) return null;
  if (c.intents.some(i => i.localOperations?.some(op => op.id !== e.operationId && ['claimed', 'running', 'cancelling', 'uncertain'].includes(op.status)))) return null;
  const primary = [...c.intents].reverse().find(i => !i.discussionId && i.kind !== 'cancel' && ['pending', 'inflight', 'uncertain'].includes(i.status));
  return primary?.kind ?? (discussionActive(c) ? 'owner' : null);
}
