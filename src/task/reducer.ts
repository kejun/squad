import { beginHierarchicalSummary } from './hierarchical-summary.js';
import { applyStageResult, stageHandoff } from './stages.js';
import { executionSummary } from './execution-summary.js';
import { startMapReduce } from './map-reduce.js';
import { bindDeliveryCheck, deliveryCandidate, resetDeliveryMaterials, settleDeliveryCycle } from './delivery-cycle.js';
import { mapReduceCapacity, mapReduceConcurrency } from './map-reduce-capacity.js';
import { mapClaimDeadline } from './map-queue.js';
import { claimModelNetwork, completeModelNetworkProbe, deferModelNetwork, modelNetworkPartialMaterial, recoverModelNetworkProbe, resumeModelNetwork } from './model-network.js';
import { applyReadPrerequisiteEvent, canReuseReadPrerequisiteClaim, claimReadPrerequisiteWork, consumeReadPrerequisiteClaim,
  observeLocalReadPrerequisite, recoverReadPrerequisiteWork, releaseRefusedReadPrerequisite,
  replaceReadPrerequisitePaths } from './read-prerequisite.js';
import { hostSessionActive, revokeHostSession } from '../host-session.js';
import { maximumCount } from '../budget-defaults.js';
import { artifactSourceMetadata, type BoardEntry, type Decision, type Intent, type ReviewHandoff, type TaskContext, type TaskEvent } from '../types.js';
import { permissionProblem } from './policy.js';
import { canRetireDiscussionWork, capabilities, completeProblem, discussionActive, fence, fresh, hasOrdinary, inflight, ok, recoveryIssue, reject } from './facts.js';
import { cancelWork, coordinate, continueOwner, finish, finishDeliveryCheck, finishIncompleteDelivery, intent, message, owner, ownerAfterPublicationReview, ownerWithEvidenceHandoff, publicationRevisionInputs, publishDelivery, release, saveReports } from './operations.js';
import { applyLocalEvent, cancelLocalOperations, cliArtifactIds, localEnabled, localParentProblem, localPhysicalPending, localAwaitingApproval, localRecoveryBlocked, recoverLocalOperations, type LocalEvent } from '../local-operation.js';
import { acceptDiscussion, discussionFailed, planDiscussion, startDiscussion } from './discussion.js';
import { acceptHelpResult, advanceReview, cancelUnclaimedReplacedReview, helpTools, refreshReviewFailures, requestReview, resetReviewAtBoundary, savedHelpResult, settleReplacedReviewHelp, startHelp } from './assistance.js';
import { recordInput } from './input.js';
import { canCoordinateIncompleteDelivery, checkDisposition, checkReferenceSources, currentDeliveryCheck, deliveryInterruptionPending, deliverySubmissionProblem, deliveryVersionProblem, hasDeliveryRetryPermit, isBoundedCheck, needsCheckRecoveryRetry, newDeliveryCycle, normalizeDeliveryArtifacts, publicationCheckForTechnicalRetry, recoveryCheckExhausted, retainLegacyPublication, saveCheckDiagnostic, settlingDeliveryCheck } from './delivery.js';
import { canRetryDeliveryCheck, canRetryWork, reserveDeliveryRetry } from './budget.js';
import { acceptanceCriteria, checkReviewSources, deliveryJudgments, deliveryPreflight, deliveryGapMessage } from '../delivery-acceptance.js';
import { adoptLegacyTerminalConfig } from './protocol.js';
import { applyHostRetry, cancelHostRetries, claimHostRetryOwner, expireHostRetry, pendingHostRetry, settleHostRetryOperation } from '../host-retry.js';
import { deliveryEvidence } from './evidence.js';
import { deliveryVerificationPlan } from './verification.js';
import { preserveSourceReference } from '../input-intent.js';
import { ownerWebRecoveryExhausted, recordToolFailure, webRecoveryExhausted } from './tool-recovery.js';
import { ensureResilience, openHumanGate, decideHumanGate, executionNotStarted, freezeIncomplete, taskHumanGate, directTaskGate, answerTaskGate, syncLocalApprovalGate, recordApprovalExplanation, requiredHumanFailure, modelServiceFailureCode, authorizationFailure,
  windowExpired, requestNewWindow, archiveFrozen, beginManualContinuation, replaceProcessingWindow, adoptCleanup, settleCleanup, resiliencePolicy, processingWindow, safeFailureRetry, requeueSafeWork, settleRepairCoordination } from './resilience.js';
import { recordAcquisition, resourceAcquisitionProblem } from '../resource-acquisition.js';
import { activateReadProgress, beginReadFinalization, observeReadAcquisition, observeSavedWebPage, observeSettledRead } from './read-progress.js';
import { applyToolLoopEvent, retireToolLoopAdmission } from './tool-loop.js';
import { savedEvidenceArtifactSource } from './evidence-artifact.js';
import { awaitsPublicationReview, reviewsCollaborativePublication, submittedPublicationReview, summaryChangedFrom } from './publication-review.js';
import { nextPublicationRepair, publicationRepairExhausted } from './publication-repair.js';

function saveCliArtifact(c: TaskContext, event: TaskEvent & LocalEvent, work: Intent): TaskEvent & LocalEvent {
  if (event.type !== 'LOCAL_RESULT' && event.type !== 'LOCAL_RECONCILE' || !event.artifact || !event.result) return event;
  if (c.stopped || c.outcome !== null || localRecoveryBlocked(c) || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion
    || !['inflight', 'uncertain'].includes(work.status)
    || !localEnabled(c.config, work.target) || !work.localOperations?.some(op => op.id === event.operationId && ['running', 'uncertain'].includes(op.status))) return event;
  const { path, content, sha256 } = event.artifact;
  const name = path.split('/').at(-1)!;
  const [id] = saveReports(c, { ...event, id: event.operationId, workId: work.id }, '', work.target, [{ name, content }]);
  return { ...event, result: { ...event.result, data: { ...event.result.data, artifact: { id, name, sha256 } } } };
}

function saveEvidenceArtifact(c: TaskContext, event: TaskEvent & LocalEvent, work: Intent): TaskEvent & LocalEvent {
  if (event.type !== 'LOCAL_RESULT' || !event.result.ok) return event;
  const op = work.localOperations?.find(item => item.id === event.operationId);
  if (op?.action.type !== 'saveEvidenceArtifact') return event;
  if (c.outcome !== null || windowExpired(c, event.at) || work.kind !== 'owner' || work.target !== c.owner
    || localParentProblem(c, work, event.at, op.parentAttempt))
    return { ...event, result: { ok: false, code: 'cancelled', data: {} } };
  const source = savedEvidenceArtifactSource(c, work, op.action);
  if (!source) return { ...event, result: { ok: false, code: 'EVIDENCE_ARTIFACT_SOURCE_UNAVAILABLE', data: {} } };
  const { name } = op.action;
  let id = source.existing?.id;
  if (!id) {
    [id] = saveReports(c, { ...event, id: op.id, workId: work.id }, '', work.target, [{ name, content: source.content }]);
    c.artifacts.at(-1)!.sourceEvidence = source.sourceEvidence;
  }
  return { ...event, result: { ok: true, code: 'EVIDENCE_ARTIFACT_SAVED', data: {
    artifact: { id, name, sha256: source.sourceEvidence.contentHash }, sourceEvidence: source.sourceEvidence, reused: !!source.existing,
  } } };
}

function settleIncompleteDelivery(c: TaskContext, e: Extract<TaskEvent, { type: 'DELIVER' }>): void {
  if (deliveryInterruptionPending(c)) return;
  if (canCoordinateIncompleteDelivery(c, e)) {
    c.intents.find(work => work.id === e.workId)!.incompleteDeliveryRecovery = true;
    c.reason = e.text;
    c.deferredCoordination = true;
  } else finishIncompleteDelivery(c, e, e.text, 'OWNER_DELIVERY_INCOMPLETE');
}

/** Upgrade once, using the version and description that the old task actually activated. */
function freezeLegacyCatalog(c: TaskContext, id: string) {
  c.skillCatalogId = id;
  const pins = c.localSkillVersions;
  if (!pins?.length) return;
  const receipts = c.intents.flatMap(work => work.localOperations ?? []).filter(op => op.action.type === 'loadSkill'
    && op.status === 'succeeded' && op.result?.ok).map(op => op.result!.data);
  c.legacyCatalogPins = pins.map(pin => {
    const data = receipts.find(item => item.skillId === pin.skillId && item.skillVersion === pin.skillVersion);
    return { ...pin, ...(typeof data?.name === 'string' ? { name: data.name } : {}),
      ...(typeof data?.description === 'string' ? { description: data.description } : {}) };
  });
}

export function reduce(original: TaskContext, e: TaskEvent): TaskContext {
  const c = structuredClone(original);
  const received = e;
  const resultEvent = e.type === 'RECORD_RESULT' || e.type === 'HELP_RESULT' ? e : undefined;
  if (resultEvent?.status === 'success' && !c.results.some(r => r.resultId === resultEvent.resultId)) {
    const work = c.intents.find(w => w.payload.requestId === resultEvent.requestId && w.epoch === c.epoch && w.goalVersion === c.goalVersion);
    if (work?.deadline !== null && work?.deadline !== undefined && e.at >= work.deadline)
      e = resultEvent.type === 'HELP_RESULT'
        ? { ...resultEvent, status: 'timeout', answer: '', artifactIds: [], summary: '协助已超时；迟到原始结果保留在历史' }
        : { ...resultEvent, status: 'timeout', answer: '', artifacts: [], summary: '协助已超时；迟到原始结果保留在历史' };
  }
  const problem = permissionProblem(c, e);
  if (problem) { reject(c, problem); return c; }
  if (['INTERPRETATION_RESULT', 'HELP', 'HELP_RESULT', 'RECORD_RESULT', 'COORDINATE', 'BLOCKED', 'WAIT_USER', 'DELIVER', 'TOOL'].includes(e.type)) release(c, e.workId);
  ok(c); c.lastActivityAt = e.at;
  ensureResilience(c);
  if (e !== received) c.lateResults.push(received);
  c.trace.push({ event: e.type, detail: e.id, at: e.at, ...(e.type === 'CONSUME' && e.webRoute ? { webRoute: e.webRoute } : {}) });
  if (e.type.startsWith('LOCAL_')) {
    const local = e as TaskEvent & LocalEvent;
    const work = c.intents.find(item => item.id === local.intentId);
    const resumeCheck = isBoundedCheck(work) && work.status === 'uncertain';
    applyLocalEvent(c, saveEvidenceArtifact(c, saveCliArtifact(c, local, work!), work!));
    if (work && (local.type === 'LOCAL_RESULT' && local.settled && local.effectsKnown || local.type === 'LOCAL_RECONCILE' && local.resolution === 'receipt')) {
      const operation = work.localOperations?.find(item => item.id === local.operationId);
      if (operation) observeLocalReadPrerequisite(c, work, operation, e.at);
    }
    if (work && (local.type === 'LOCAL_APPROVAL_DECISION' && local.decision === 'deny' || local.type === 'LOCAL_APPROVAL_EXPIRED'
      || local.type === 'LOCAL_REJECTED' || local.type === 'LOCAL_RESULT' && local.settled && local.effectsKnown)) {
      const operation = work.localOperations?.find(item => item.id === local.operationId);
      if (operation) releaseRefusedReadPrerequisite(c, work, operation, e.at);
    }
    if (work && work.epoch === c.epoch && work.goalVersion === c.goalVersion && !c.stopped && c.outcome === null) {
      if (local.type === 'LOCAL_REQUEST') activateReadProgress(work, e.at, local.action);
      if (local.type === 'LOCAL_REJECTED' || local.type === 'LOCAL_RESULT' && local.settled && local.effectsKnown)
        observeSettledRead(c, work, local.operationId, e.at);
    }
    if (c.resilience?.frozen && work) {
      cancelLocalOperations(work);
      if (!localPhysicalPending(work)) work.status = 'done';
    }
    settleCleanup(c, e.at);
    settleHostRetryOperation(c, local.intentId, local.operationId, e.at);
    syncLocalApprovalGate(c, local);
    if ((e.type === 'LOCAL_RESULT' || e.type === 'LOCAL_RECONCILE') && work && canRetireDiscussionWork(c, work)) release(c, work.id);
    if (resumeCheck && taskHumanGate(c)) return c;
    if (resumeCheck && work.status === 'pending' && needsCheckRecoveryRetry(c, work)) {
      if (deliveryInterruptionPending(c)) release(c, work.id);
      else if (canRetryDeliveryCheck(c, work, e.at)) reserveDeliveryRetry(c, work);
      else finishDeliveryCheck(c, e, '检查未完成，无法重新授权中断的检查请求', 'CHECK_RECOVERY_EXHAUSTED', work);
    }
    return c;
  }
  switch (e.type) {
    case 'MODEL_NETWORK_WAIT':
      if (windowExpired(c, e.at)) {
        release(c, e.intentId);
        requestNewWindow(c, e);
      } else deferModelNetwork(c, c.intents.find(work => work.id === e.intentId)!, e);
      break;
    case 'MODEL_NETWORK_OK':
      completeModelNetworkProbe(c, c.intents.find(work => work.id === e.intentId)!, e.at);
      break;
    case 'MODEL_NETWORK_DECISION':
      if (e.decision === 'retry') resumeModelNetwork(c, e.at);
      else freezeIncomplete(c, e, '用户选择交付已有成果，模型网络中断留下部分工作未完成', undefined, modelNetworkPartialMaterial(c));
      break;
    case 'HUMAN_GATE_DECISION': decideHumanGate(c, e); break;
    case 'EXECUTION_NOT_STARTED': executionNotStarted(c, e); break;
    case 'RECORD_ACQUISITION': {
      observeReadAcquisition(c.intents.find(item => item.id === e.intentId)!, e.receipt, e.at);
      recordAcquisition(c, e);
      break;
    }
    case 'BEGIN_READ_FINALIZATION': beginReadFinalization(c.intents.find(item => item.id === e.intentId)!, e.at, e.reason); break;
    case 'READ_PREREQUISITE_CLAIM': case 'READ_PREREQUISITE_DEFER': applyReadPrerequisiteEvent(c, e); break;
    case 'ADMIT_TOOL_CALL': case 'OBSERVE_TOOL_CALL': {
      const work = c.intents.find(item => item.id === e.intentId)!;
      const verifiedProgress = e.type === 'OBSERVE_TOOL_CALL' && !!e.observation.savedWebPage
        && observeSavedWebPage(c, work, e.observation.savedWebPage, e.at, e.observation.progress === true);
      applyToolLoopEvent(work, e, verifiedProgress, c);
      break;
    }
    case 'REVOKE_HOST_SESSION': revokeHostSession(c, e.id); break;
    case 'REQUEST_HOST_RETRY':
      adoptLegacyTerminalConfig(c, e.currentConfig);
      retainLegacyPublication(c, e.at);
      applyHostRetry(c, e);
      if (!c.deliveryCycle && c.outcome === null) c.deliveryCycle = newDeliveryCycle();
      break;
    case 'HOST_RETRY_EXPIRE': expireHostRetry(c, e.at); break;
    case 'HOST_RETRY_RECONCILE': break; // The automatic batch transition reads the saved work and operation states.
    case 'DISCUSSION_PLAN': planDiscussion(c, e); break;
    case 'DISCUSSION_RESULT': acceptDiscussion(c, e); break;
    case 'STAGE_RESULT': applyStageResult(c, e); break;
    case 'DISCUSSION_HANDOFF':
      if (c.discussion?.stage) { stageHandoff(c, e, c.discussion); break; }
      c.discussion!.status = 'delivered';
      c.deferredCoordination = false;
      cancelWork(c, e);
      if (c.discussion?.mapReduce?.summaryLayer?.topId) {
        owner(c, e, { summaryHandoff: true });
        message(c, e, 'facilitator', `顶层摘要已交给 ${c.owner}。`, 'notice', { recipient: c.owner });
      } else if (c.discussion?.mapReduce?.resultAggregation) {
        owner(c, e);
        message(c, e, 'facilitator', `组内成果、原始引用及缺口已交给 ${c.owner}。`, 'notice', { recipient: c.owner });
      } else {
        owner(c, e, { reason: '吸收协调员汇总和全部成员原始意见，在已有草稿上继续完善；区分共识、分歧、依据和未完成项。', previousBlocker: c.reason });
        message(c, e, 'facilitator', `讨论汇总及成员原始意见已交给 ${c.owner}，已安排继续完善方案。`, 'notice', { recipient: c.owner });
      }
      break;
    case 'INTERPRETATION_RESULT': {
      const input = c.inputAnalyses!.find(input => input.id === e.inputId)!;
      input.spec = preserveSourceReference(c, structuredClone(e.spec)); input.status = e.spec.clarification ? 'clarification' : 'resolved';
      c.trace.push({ event: 'INPUT_INTERPRETED', at: e.at, detail: JSON.stringify({ inputId: input.id, workId: input.workId, status: input.status }) });
      if (e.spec.clarification) {
        c.reason = e.spec.clarification; message(c, e, 'facilitator', e.spec.clarification, 'notice');
        openHumanGate(c, e, { kind: 'clarification', question: e.spec.clarification, ...(e.workId ? { workId: e.workId } : {}) });
      } else if (beginHierarchicalSummary(c, e)) {
        // The host batches current articles. The interpretation does not enumerate them.
      } else if (!c.inputs.some(note => !note.applied) && c.review?.status !== 'pending' && !startMapReduce(c, e)) {
        owner(c, e, { reason: 'Plan from the validated user intent and preserve the original goal' });
      }
      break;
    }
    case 'HELP': startHelp(c, e, e.requestId, e.target, e.question, e.expected, e.refs ?? [], false, e.requiredTools); break;
    case 'RECORD_RESULT': {
      const h = c.assists.find(h => h.id === e.requestId)!;
      const failed = e.status === 'failed' || e.status === 'timeout';
      const work = c.intents.find(item => item.id === e.workId && item.kind === 'assistance' && item.payload.requestId === h.id);
      const artifactIds = failed ? [] : [...cliArtifactIds(work), ...saveReports(c, e, e.answer, h.target, e.artifacts)];
      h.status = 'answered';
      if (failed) h.reason = e.answer;
      c.results.push({ requestId: e.requestId, resultId: e.resultId, status: e.status, answer: failed ? '' : e.answer, consumed: false, artifactIds,
        ...(e.summary === undefined ? {} : { summary: e.summary }), ...(e.workId ? { workId: e.workId } : {}), ...fence(c) });
      break;
    }
    case 'HELP_RESULT': acceptHelpResult(c, e); break;
    case 'RETRY_ASSISTANCE': {
      const gate = answerTaskGate(c, e);
      if (gate && windowExpired(c, e.at) && !taskHumanGate(c)) { message(c, e, 'user', e.text, 'user', { requestId: e.requestId }); requestNewWindow(c, e); break; }
      const h = c.assists.find(h => h.id === e.requestId)!;
      if (e.config) c.config.bots = structuredClone(e.config.bots);
      message(c, e, 'user', e.text, 'user', { requestId: h.id });
      const saved = savedHelpResult(c, h.id);
      if (saved) {
        c.stopped = false; c.outcome = null; c.reason = ''; archiveFrozen(c);
        c.deliveryCycle = newDeliveryCycle();
        acceptHelpResult(c, { ...e, ...saved, type: 'HELP_RESULT' }); break;
      }
      if (c.stopped || c.outcome !== null) c.epoch++;
      archiveFrozen(c);
      c.stopped = false; c.outcome = null; c.candidate = null; c.reason = ''; c.usage.retries++;
      resetDeliveryMaterials(c);
      c.deferredCoordination = false;
      for (const note of c.inputs) note.applied = true;
      if (h.reviewId && c.review) {
        Object.assign(c.review, fence(c)); c.review.status = 'reviewing';
        c.review.completed = c.review.completed.filter(target => target !== h.target);
        refreshReviewFailures(c);
      }
      startHelp(c, e, `${c.taskId}:help:${c.nextSeq++}`, h.target, h.question, h.expected, h.refs, true, helpTools(c, h), h.reviewId, h.id);
      break;
    }
    case 'BLOCKED':
      if (inflight(c).length || discussionActive(c)) { c.deferredCoordination = true; c.reason = e.reason; }
      else coordinate(c, e, e.reason);
      break;
    case 'COORDINATE': {
      const d: Decision = e.decision;
      if (d.action === 'assist' || d.action === 'replan' || d.action === 'askUser') settleRepairCoordination(c, e);
      c.trace.push({ event: 'COORDINATION_DECISION', at: e.at, detail: JSON.stringify({ decision: d,
        basis: { reason: c.reason, ...fence(c), boardRefs: c.board.map(entry => entry.id), artifactRefs: c.artifacts.map(artifact => artifact.id), repeat: c.repeat } }) });
      if (d.action === 'review') {
        c.review!.status = 'reviewing'; c.review!.question = d.question; c.review!.expected = d.expected;
        advanceReview(c, e);
      }
      if (d.action === 'continue') continueOwner(c, e, d.reason);
      if (d.action === 'assist') startHelp(c, e, `${c.taskId}:help:${c.nextSeq++}`, d.target, d.question, d.expected, d.refs ?? [], true);
      if (d.action === 'replan') {
        c.usage.replans++; c.localSkillVersions = [];
        c.board.push({ id: `${c.taskId}:plan:${c.usage.replans}`, kind: 'opinion', author: 'facilitator', text: d.plan, sources: [], verified: false, revision: 1, goalVersion: c.goalVersion });
        owner(c, e, { plan: d.plan, retainedEvidence: c.board.map(b => b.id), reason: d.reason });
      }
      if (d.action === 'askUser') { cancelWork(c, e); c.reason = d.question; openHumanGate(c, e, { question: d.question }); message(c, e, 'facilitator', d.question, 'notice'); }
      if (d.action === 'finish' && !pendingHostRetry(c)) finish(c, e, c.artifacts.length || c.candidate ? 'partial' : 'failed', d.reason);
      break;
    }
    case 'WAIT_USER': cancelWork(c, e); c.reason = e.question; openHumanGate(c, e, { question: e.question, ...(e.workId ? { workId: e.workId } : {}) }); message(c, e, c.owner, e.question, 'answer'); break;
    case 'USER_INPUT': {
      if (recordApprovalExplanation(c, e)) break;
      const approvalGate = taskHumanGate(c);
      if (e.goal && approvalGate?.approvalId) { approvalGate.status = 'cancelled'; approvalGate.resolvedAt = e.at; }
      const gate = answerTaskGate(c, e);
      if (e.history) c.history = e.history;
      message(c, e, 'user', e.text, 'user');
      if (!e.goal && e.reviewTargets?.length && (discussionActive(c) || ((!c.review || ['complete', 'cancelled'].includes(c.review.status)) && inflight(c).some(work => ['owner', 'tool', 'assistance'].includes(work.kind))))) {
        startDiscussion(c, e); break;
      }
      if (e.decision) c.board.push({ id: e.id, kind: 'decision', text: e.text, author: 'user', sources: [], verified: false, revision: 1, goalVersion: c.goalVersion });
      else {
        c.inputs.push({ id: e.id, text: e.text, applied: false });
        if (e.goal) {
          c.goal = e.goal; c.goalInputId = e.id; c.goalVersion++; c.localSkillVersions = []; c.candidate = null; delete c.deliveryGaps;
          resetDeliveryMaterials(c);
          cancelWork(c, e, true); cancelHostRetries(c, 'STALE_WORK');
          for (const input of c.inputAnalyses ?? []) if (['pending', 'inflight', 'clarification', 'failed'].includes(input.status)) input.status = 'cancelled';
          for (const h of c.assists.filter(h => ['pending', 'running', 'answered'].includes(h.status))) h.status = 'cancelled';
        }
      }
      recordInput(c, e.id, e.text, e.reviewTargets?.length ? 'review' : e.decision ? 'decision' : 'supplement');
      if (e.reviewTargets) requestReview(c, e.id, e.text, e.reviewTargets, e.reviewParallel);
      if (gate && windowExpired(c, e.at) && !taskHumanGate(c)) requestNewWindow(c, e);
      break;
    }
    case 'HUMAN_DECISION': {
      if (recordApprovalExplanation(c, e)) break;
      if (e.history) c.history = e.history;
      const clarification = directTaskGate(c, e);
      if (clarification?.kind === 'clarification' && !e.reviewTargets?.length) {
        decideHumanGate(c, { type: 'HUMAN_GATE_DECISION', id: e.id, at: e.at, gateId: clarification.id, decision: 'reply', text: e.text });
        break;
      }
      const gate = answerTaskGate(c, e);
      message(c, e, 'user', e.text, 'user');
      c.board.push({ id: e.id, kind: 'decision', text: e.text, author: 'user', sources: [e.id], verified: false, revision: 1, goalVersion: c.goalVersion });
      if (c.outcome === null) {
        c.goal.constraints.push(`用户决定：${e.text}`); c.goalVersion++; c.localSkillVersions = []; c.candidate = null; delete c.deliveryGaps;
        resetDeliveryMaterials(c);
        for (const input of c.inputAnalyses ?? []) if (['pending', 'inflight'].includes(input.status)) input.status = 'cancelled';
        c.inputs.push({ id: e.id, text: e.text, applied: false }); cancelWork(c, e, true); cancelHostRetries(c, 'STALE_WORK');
        for (const h of c.assists.filter(h => ['pending', 'running', 'answered'].includes(h.status))) h.status = 'cancelled';
        if (e.reviewTargets) requestReview(c, e.id, e.text, e.reviewTargets, e.reviewParallel);
        recordInput(c, e.id, e.text, e.reviewTargets?.length ? 'review' : 'decision');
      }
      if (gate && windowExpired(c, e.at) && !taskHumanGate(c)) requestNewWindow(c, e);
      break;
    }
    case 'BOUNDARY':
      if (c.inputs.some(note => !note.applied)) resetDeliveryMaterials(c);
      for (const note of c.inputs) note.applied = true;
      if (c.review && !['cancelled', 'complete'].includes(c.review.status)) resetReviewAtBoundary(c, e);
      else if (!beginHierarchicalSummary(c, e) && !startMapReduce(c, e)) owner(c, e, { reason: 'Apply latest user input' });
      c.deferredCoordination = false; break;
    case 'HANDOFF': {
      const from = c.owner;
      cancelWork(c, e); c.owner = e.owner;
      c.trace.push({ event: 'OWNERSHIP_HANDOFF', at: e.at, detail: JSON.stringify({ from, to: e.owner, ...fence(c),
        boardRefs: c.board.map(entry => entry.id), artifactRefs: c.artifacts.map(artifact => artifact.id) }) });
      message(c, e, 'facilitator', `任务从 ${from} 交接给 ${e.owner}`, 'notice');
      ownerWithEvidenceHandoff(c, e, { handoff: true, boardRefs: c.board.map(b => b.id) }); break;
    }
    case 'DELIVER': {
      if (e.incomplete === 'failed') {
        settleIncompleteDelivery(c, e);
        break;
      }
      const previousArtifacts = e.incomplete === 'partial' && c.candidate?.goalVersion === c.goalVersion
        ? c.candidate.artifactIds : [];
      const delivery = normalizeDeliveryArtifacts(c, previousArtifacts.length ? {
        ...e,
        artifactIds: [...new Set([...e.artifactIds, ...previousArtifacts.filter(id => !e.artifacts?.some(draft => draft.replacesArtifactId === id))])],
      } : e);
      const versionProblem = deliveryVersionProblem(c, delivery);
      if (versionProblem) {
        if (!deliveryInterruptionPending(c)) {
          finishIncompleteDelivery(c, e, versionProblem, versionProblem);
        }
        reject(c, versionProblem.split(':')[0]!);
        break;
      }
      const publicationReview = reviewsCollaborativePublication(c);
      const summaryOnly = c.config.deliveryReport === 'summary' && !publicationReview;
      const problem = summaryOnly ? null : deliverySubmissionProblem(c, e);
      const previousReview = publicationReview ? submittedPublicationReview(c, e.workId) : undefined;
      const previous = c.candidate;
      const reuseCandidateFiles = !!previousReview && !!previous
        && (previous.text === e.text || previousReview.criteriaResults.some(item => item.status !== 'passed' && item.affectedFields?.includes('text')))
        && previous.artifactIds.length === delivery.artifactIds.length
        && previous.artifactIds.every(id => delivery.artifactIds.includes(id));
      const { acceptance, drafts, gaps: submissionGaps, missingRequestedFiles } = deliveryPreflight(c, delivery, reuseCandidateFiles);
      const artifactIds = saveReports(c, e, '', c.owner, drafts);
      const priorFindings = summaryOnly ? [] : deliveryJudgments(c, c.candidate?.revision).filter(item => item.status !== 'passed');
      const previousCheck = summaryOnly ? undefined : [...c.intents].reverse().find(work => work.kind === 'check' && work.criteriaResults?.length
        && work.goalVersion === c.goalVersion && (work.payload.candidate as TaskContext['candidate'])?.revision === previous?.revision);
      const baselineCheckId = previousCheck?.epoch === c.epoch ? previousCheck.id : undefined;
      const references = summaryOnly ? [] : checkReferenceSources(c);
      cancelWork(c, e);
      const existingIds = delivery.artifactIds.filter(id => c.artifacts.some(a => a.id === id && a.goalVersion === c.goalVersion));
      let textArtifactId: string | undefined;
      if (publicationReview && !submissionGaps.length) {
        if (!delivery.artifacts?.length && drafts.length) textArtifactId = artifactIds[0];
        else if (previousReview && previous?.textArtifactId) {
          const copy = previous.textArtifactId;
          if (existingIds.includes(copy) && previous.text === e.text) textArtifactId = copy;
          else textArtifactId = artifactIds[drafts.findIndex(draft => draft.replacesArtifactId === copy && draft.content === e.text
            && draft.name === 'result.md' && !draft.sourceItems)];
        }
      }
      const submissionNote = !summaryOnly && submissionGaps.length
        ? '\n\n交付时尚缺少：\n' + submissionGaps.map(gap => `- ${deliveryGapMessage(gap.reason)}`).join('\n') : '';
      const deliveryFindings = summaryOnly ? [
        ...submissionGaps.flatMap(gap => gap.kind === 'missing_requirement' ? [{ kind: gap.kind, reason: deliveryGapMessage(gap.reason) }] : []),
        ...(e.deliveryFindings ?? []),
      ] : [];
      c.candidate = { text: e.text + submissionNote, artifactIds: [...new Set([...existingIds, ...artifactIds])], goalVersion: c.goalVersion,
        ...(textArtifactId ? { textArtifactId } : {}),
        revision: acceptance.revision, ...(delivery.backgroundArtifactIds?.length ? { backgroundArtifactIds: [...new Set(delivery.backgroundArtifactIds)] } : {}),
        ...(deliveryFindings.length ? { deliveryFindings } : {}),
        ...(e.summary === undefined ? {} : { summary: e.summary }), ...(e.workId ? { workId: e.workId } : {}), acceptance };
      deliveryCandidate(c);
      if (deliveryInterruptionPending(c)) break;
      if (e.incomplete === 'partial') {
        settleIncompleteDelivery(c, e);
        break;
      }
      if (summaryOnly) {
        const mechanical = completeProblem(c);
        if (mechanical) finishIncompleteDelivery(c, e, mechanical, mechanical);
        else {
          const missingResource = resourceAcquisitionProblem(c);
          if (missingResource) c.candidate.deliveryIssue = { code: missingResource, detail: '缺少必需资源的获取凭证，相关内容尚未核实。' };
          publishDelivery(c, e, missingRequestedFiles ? 'partial' : 'complete', '');
        }
        if (c.outcome !== null) message(c, e, 'facilitator', executionSummary(c), 'notice');
        break;
      }
      if (problem) {
        const detail = problem.code === 'CHECK_BUDGET_EXHAUSTED' ? '检查额度已用尽，当前交付未完成核检。' : problem.code;
        finishDeliveryCheck(c, e, detail, problem.code);
        break;
      }
      const selected = new Set([...c.candidate.artifactIds, ...(c.candidate.backgroundArtifactIds ?? [])]);
      for (const artifact of c.artifacts) {
        if (c.candidate.artifactIds.includes(artifact.id) && artifact.replacesArtifactId) selected.add(artifact.replacesArtifactId);
      }
      const artifacts = c.artifacts.filter(artifact => selected.has(artifact.id) && artifact.goalVersion === c.goalVersion);
      const inputIds = new Set(acceptance.criteria.flatMap(criterion => criterion.sources.map(source => source.id)));
      const rawInputs = new Map((c.inputAnalyses ?? []).filter(input => inputIds.has(input.id)).map(input => [input.id, input.rawText]));
      for (const item of c.messages) if (item.author === 'user' && inputIds.has(item.id) && !rawInputs.has(item.id)) rawInputs.set(item.id, item.text);
      if (publicationReview) for (const input of publicationRevisionInputs(c, e.workId)) rawInputs.set(input.id, input.text);
      const directInputs = [...rawInputs].map(([id, text]) => ({ id, text }));
      const summaryBaseline = previousReview ? summaryChangedFrom(previousCheck, c.candidate, directInputs, artifacts) : undefined;
      const verification = deliveryVerificationPlan(c);
      const reviewHandoff: ReviewHandoff | undefined = publicationReview && typeof e.reviewNotes === 'string' && e.reviewNotes.trim()
        ? { candidateRevision: acceptance.revision, notes: e.reviewNotes, ...(previousReview ? {
          previousRevision: previousReview.candidateRevision, previousFindings: previousReview.criteriaResults.filter(item => item.status !== 'passed'),
        } : {}) } : undefined;
      const work = intent(c, e.at, 'check', 'facilitator', { deliveryProtocol: 'bounded', candidate: c.candidate, artifacts,
        ...(publicationReview ? { publicationReview: true } : {}),
        ...(reviewHandoff ? { reviewHandoff } : {}),
        ...(summaryBaseline ? { summaryChangedFrom: summaryBaseline } : {}),
        ...(baselineCheckId ? { baselineCheckId } : {}),
        ...(c.sourceArtifact ? { sourceArtifact: artifactSourceMetadata(c.sourceArtifact) } : {}),
        rawInputs: directInputs, priorFindings, reviewRecords: checkReviewSources(c),
        capabilities: capabilities(c, 'facilitator'), executionNotes: [c.review?.incomplete, c.discussion?.incomplete, ...submissionGaps.map(gap => gap.reason),
          ...references.filter(ref => ref.unavailable).map(ref => `历史材料当前不可读取：${ref.id}`),
          ...(c.resilience?.skips.filter(skip => skip.goalVersion === c.goalVersion).map(skip => `已跳过 ${skip.targetId}：${skip.reason}`) ?? [])].filter(Boolean),
        ...(references?.length ? { references } : {}),
        ...(verification ? { verification } : {}) });
      c.deliveryCycle!.evidence ??= deliveryEvidence(c, work)?.refs ?? [];
      bindDeliveryCheck(c, work);
      break;
    }
    case 'CHECK_RESULT': {
      const work = c.intents.find(item => item.id === e.workId)!;
      const outcome = checkDisposition(c, e, work);
      saveCheckDiagnostic(c, work, outcome.diagnostic);
      c.consumedResults.push(e.resultId);
      if (outcome.kind === 'retry') {
        reserveDeliveryRetry(c, work);
        work.status = 'pending';
        break;
      }
      release(c, work.id);
      if (outcome.kind === 'handoff') { deliveryCandidate(c); break; }
      if (outcome.checked) work.criteriaResults = e.criteriaResults!;
      if (work.payload.publicationReview === true && outcome.kind === 'complete' && !outcome.code) work.payload.publicationApproved = true;
      if (outcome.kind === 'revise') {
        resetDeliveryMaterials(c);
        ownerAfterPublicationReview(c, e, { publicationRevision: true, previousBlocker: outcome.detail,
          reason: '根据发布核检意见修订当前稿件并重新提交。' });
        break;
      }
      const missingResources = outcome.code === 'RESOURCE_ACQUISITION_UNVERIFIED';
      if (e.repair && (outcome.kind === 'complete' || missingResources)) {
        const delivery = { ...e, type: 'DELIVER' as const, text: e.repair.text, artifactIds: [], artifacts: e.repair.artifacts };
        const issue = deliveryVersionProblem(c, delivery);
        if (issue) {
          delete work.criteriaResults;
          if (missingResources) finishIncompleteDelivery(c, e, `${outcome.detail}；检查修正未保存（${issue}）`, outcome.code);
          else finishDeliveryCheck(c, e, issue, issue, work);
          break;
        }
        const artifactIds = saveReports(c, delivery, c.sourceArtifact && !e.repair.artifacts.length ? '' : e.repair.text, work.target, e.repair.artifacts);
        const revision = `${c.candidate!.revision}:checked:${e.id}`;
        const gaps = deliveryPreflight(c, delivery).gaps;
        c.candidate = { ...c.candidate!, workId: work.id, text: e.repair.text + (gaps.length ? '\n\n交付时尚缺少：\n' + gaps.map(g => `- ${deliveryGapMessage(g.reason)}`).join('\n') : ''), artifactIds, revision,
          acceptance: { ...c.candidate!.acceptance!, revision } };
        work.payload.candidate = structuredClone(c.candidate);
        work.payload.artifacts = c.artifacts.filter(artifact => artifactIds.includes(artifact.id));
      }
      if ((outcome.kind === 'complete' || missingResources) && work.payload.manualCheck !== true) {
        const findings = e.criteriaResults!.filter(result => result.status !== 'passed');
        if (findings.length) c.candidate!.text += '\n\n未完成或未核实事项：\n' + findings.map(item => `- ${item.reason}`).join('\n');
        else if (outcome.kind === 'complete' && outcome.detail) c.candidate!.text += '\n\n未完成或未核实事项：\n- ' + outcome.detail;
      }
      const detail = outcome.kind === 'finish' ? outcome.detail ?? `检查未完成（${outcome.code}）` : outcome.detail;
      if (missingResources || outcome.code === 'CHECK_EVIDENCE_CHANGED') finishIncompleteDelivery(c, e, detail ?? outcome.code!, outcome.code);
      else finishDeliveryCheck(c, e, detail, outcome.code, work);
      break;
    }
    case 'STOP':
      if (e.text) message(c, e, 'user', e.text, 'user');
      delete c.queuedStartup;
      for (const gate of ensureResilience(c).gates.filter(g => g.scope === 'task' && g.status === 'open')) { gate.status = 'cancelled'; gate.resolvedAt = e.at; }
      c.stopped = true; c.reason = 'User requested stop'; cancelWork(c, e, true); cancelHostRetries(c, 'STOPPED');
      settleDeliveryCycle(c, 'stopped', c.reason);
      for (const input of c.inputAnalyses ?? []) if (['pending', 'inflight', 'clarification', 'failed'].includes(input.status)) input.status = 'cancelled';
      if (c.review) c.review.status = 'cancelled';
      for (const h of c.assists) if (['pending', 'running', 'answered'].includes(h.status)) h.status = 'cancelled';
      adoptCleanup(c, e.at);
      if (c.resilience?.cleanup.some(item => item.state === 'pending')) freezeIncomplete(c, e, '用户停止；未决效果由独立清理接管', 'stopped');
      else if (awaitsPublicationReview(c)) freezeIncomplete(c, e, c.reason, 'stopped');
      break;
    case 'SETTLE': {
      const work = c.intents.find(i => i.id === e.intentId);
      const unfinishedCheck = settlingDeliveryCheck(c, work) && !deliveryInterruptionPending(c);
      release(c, e.intentId);
      if (unfinishedCheck) finishDeliveryCheck(c, e, '检查工作已结算，未收到有效的检查结果', 'CHECK_NOT_COMPLETED', work);
      if (work?.kind === 'tool' && !c.stopped && fresh(c, { ...e, fence: { epoch: work.epoch, goalVersion: work.goalVersion } })) owner(c, e, { toolResult: work.id });
      break;
    }
    case 'CONTINUE':
      if (!e.retryCheck && e.extraOrdinary) c.config.limits.ordinary = Math.min(maximumCount, c.config.limits.ordinary + e.extraOrdinary);
      if (e.retryCheck || publicationCheckForTechnicalRetry(c)) {
        const previous = currentDeliveryCheck(c)!;
        const { deliveryIssue: _issue, ...candidate } = c.candidate!;
        const evidence = c.deliveryCycle!.evidence;
        if (!e.retryCheck) adoptLegacyTerminalConfig(c, e.currentConfig);
        if (e.newWindowMs !== undefined) replaceProcessingWindow(c, e, e.newWindowMs);
        else beginManualContinuation(c, e.at);
        c.epoch++; c.outcome = null; c.reason = '';
        c.deliveryCycle = { ...newDeliveryCycle(), ...(evidence ? { evidence } : {}) };
        message(c, e, 'user', e.text ?? '重试检查', 'user');
        const work = intent(c, e.at, 'check', previous.target, { ...previous.payload, candidate, ...(e.retryCheck ? { manualCheck: true } : {}) });
        bindDeliveryCheck(c, work);
        break;
      }
      if (e.currentConfig?.deliveryReport === 'summary') c.config.deliveryReport = 'summary';
      if (e.newWindowMs !== undefined && c.outcome === null && !c.stopped && windowExpired(c, e.at)) {
        requestNewWindow(c, e);
        const gate = taskHumanGate(c)!;
        decideHumanGate(c, { id: e.id, at: e.at, type: 'HUMAN_GATE_DECISION', gateId: gate.id,
          decision: 'newWindow', newWindowMs: e.newWindowMs, ...(e.text ? { text: e.text } : {}) });
        break;
      }
      if (e.newWindowMs !== undefined) replaceProcessingWindow(c, e, e.newWindowMs);
      else beginManualContinuation(c, e.at);
      if (c.discussion && !['cancelled', 'delivered'].includes(c.discussion.status)) {
        c.discussion.status = 'cancelled';
        for (const work of c.intents) if (work.discussionId && work.status === 'pending') work.status = 'cancelled';
      }
      for (const gate of ensureResilience(c).gates.filter(g => g.scope === 'task' && g.status === 'open')) { gate.status = 'answered'; gate.responseId = e.id; gate.resolvedAt = e.at; }
      ensureResilience(c).nextSupervisionAt = Math.min(ensureResilience(c).window.hardDeadline, e.at + resiliencePolicy(c).repairTimeoutMs);
      adoptLegacyTerminalConfig(c, e.currentConfig);
      const continuationMessageId = e.text ? message(c, e, 'user', e.text, 'user') : undefined;
      retainLegacyPublication(c, e.at);
      c.epoch++; c.stopped = false; c.outcome = null; c.reason = '';
      c.deliveryCycle = newDeliveryCycle();
      for (const input of c.inputAnalyses ?? []) if (input.source === 'model' && input.goalVersion === c.goalVersion
        && ['failed', 'clarification', 'cancelled'].includes(input.status) && input.error !== 'SUPERSEDED_INPUT') {
        input.epoch = c.epoch; input.status = 'pending'; delete input.workId; delete input.error;
      }
      for (const h of c.assists) if (['pending', 'running', 'answered'].includes(h.status)) h.status = 'cancelled';
      if (c.review && ['pending', 'reviewing', 'cancelled'].includes(c.review.status)) {
        requestReview(c, e.id, c.review.request, c.review.targets, c.review.parallel === true); c.candidate = null;
      } else ownerAfterPublicationReview(c, e, { continued: true }, continuationMessageId);
      break;
    case 'TICK': c.processedSignals.push(e.id); coordinate(c, e, 'No evidenced progress by deadline'); break;
    case 'ACTIVITY': break;
    case 'PROGRESS': c.progressRefs.push(...e.refs); c.lastProgressAt = e.at; c.nextCheckAt = e.at + c.config.limits.progressIntervalMs; c.repeat.count = 0; break;
    case 'FAILURE_SIGNAL': {
      const fingerprint = JSON.stringify([e.operation, e.parameters, e.resource, e.error, e.result]).normalize('NFKC');
      c.repeat = { fingerprint, count: c.repeat.fingerprint === fingerprint ? c.repeat.count + 1 : 1 };
      if (c.repeat.count >= c.config.limits.repeatThreshold) {
        if (inflight(c).length || discussionActive(c)) { c.deferredCoordination = true; c.reason = 'Repeated failure without progress'; }
        else coordinate(c, e, 'Repeated failure without progress');
      }
      break;
    }
    case 'BOARD_WRITE': {
      const old = c.board.find(b => b.id === e.entryId);
      const item: BoardEntry = { id: e.entryId, revision: (old?.revision ?? 0) + 1, author: e.author, text: e.text, kind: e.kind, sources: e.sources, verified: false, goalVersion: c.goalVersion };
      if (old) { c.boardHistory.push(old); c.board[c.board.indexOf(old)] = item; } else c.board.push(item);
      break;
    }
    case 'ARTIFACT': {
      const { id, name, content, author, workId } = e.artifact;
      c.artifacts.push({ id, name, content, goalVersion: c.goalVersion, documentId: id, revision: 1,
        ...(author ? { author } : {}), ...(workId ? { workId } : {}) });
      c.progressRefs.push(id);
      c.repeat.count = 0; c.lastProgressAt = e.at; c.nextCheckAt = e.at + c.config.limits.progressIntervalMs;
      break;
    }
    case 'CLAIM': {
      if (!c.skillCatalogId && e.skillCatalogId) freezeLegacyCatalog(c, e.skillCatalogId);
      const work = c.intents.find(i => i.id === e.intentId)!;
      claimModelNetwork(c, work, e.at);
      const reusedReadClaim = canReuseReadPrerequisiteClaim(work);
      claimReadPrerequisiteWork(c, work, e.at);
      const mapDeadline = mapClaimDeadline(c, work);
      if (mapDeadline !== undefined) work.deadline = work.attempt
        ? mapDeadline : Math.min(mapDeadline, e.at + c.config.limits.workTimeoutMs);
      // Legacy work receives trusted identity in the same pure transition as its claim.
      if (work.kind === 'facilitator' && work.payload.owner === undefined) work.payload.owner = c.owner;
      if (work.kind === 'owner' || work.kind === 'discussionSummary' && reviewsCollaborativePublication(c)) work.payload.acceptanceCriteria ??= acceptanceCriteria(c);
      work.localSkills = [...(work.localSkills ?? []).filter(s => !c.localSkillVersions?.some(p => p.skillId === s.skillId)), ...(c.localSkillVersions ?? [])];
      const previousRequests = work.requestCount;
      work.status = 'inflight'; work.attempt++;
      retireToolLoopAdmission(work);
      if (!isBoundedCheck(work)) work.requestCount = 0;
      activateReadProgress(work, e.at);
      if (!claimHostRetryOwner(c, work, previousRequests) && !reusedReadClaim && work.bucket !== 'none' && !isBoundedCheck(work) && !work.readProgress?.finalization && !webRecoveryExhausted(work)) c.usage[work.bucket]++;
      if (work.kind === 'interpretation') {
        c.inputAnalyses!.find(input => input.workId === work.id)!.status = 'inflight';
        if (typeof work.payload.maxPartitions === 'number') {
          work.payload.maxPartitions = mapReduceCapacity(c); work.payload.maxConcurrentPartitions = mapReduceConcurrency(c);
        }
      }
      if (work.kind === 'assistance' && !work.discussionId) c.assists.find(h => h.id === work.payload.requestId)!.status = 'running';
      break;
    }
    case 'CONSUME': {
      const work = c.intents.find(i => i.id === e.intentId)!;
      if (isBoundedCheck(work)) {
        c.deliveryCycle!.requests++;
        c.usage.checks++;
        if (hasDeliveryRetryPermit(c, work)) c.deliveryCycle!.retry!.status = 'used';
      } else if ((work.requestCount > 0 || e.readFinalization) && work.bucket !== 'none') c.usage[work.bucket]++;
      if (e.readFinalization) work.readProgress!.finalization!.requestUsed = true;
      work.requestCount++;
      consumeReadPrerequisiteClaim(work, e);
      syncLocalApprovalGate(c, e);
      break;
    }
    case 'REGENERATE_MODEL_OUTPUT': {
      const work = c.intents.find(i => i.id === e.intentId)!;
      const publication = nextPublicationRepair(work, e);
      const exhausted = publicationRepairExhausted(publication);
      work.outputRepair = { count: (work.outputRepair?.count ?? 0) + (exhausted ? 0 : 1), issue: e.issue,
        ...(publication ? { publication } : {}),
        ...(e.issue === 'invalid_tool_request' || work.outputRepair?.toolActionUsed ? { toolActionUsed: true } : {}) };
      if (exhausted) {
        release(c, work.id);
        finishIncompleteDelivery(c, e, '修订稿多次校验失败，已停止自动纠错。', 'PUBLICATION_REPAIR_EXHAUSTED');
        reject(c, 'PUBLICATION_REPAIR_EXHAUSTED');
        break;
      }
      c.usage.retries++;
      c.trace.push({ event: 'MODEL_OUTPUT_REPAIR', at: e.at, detail: JSON.stringify({ intentId: work.id, issue: e.issue, count: work.outputRepair.count }) });
      break;
    }
    case 'RECORD_TOOL_FAILURE': recordToolFailure(c, e); break;
    case 'WORK_FAILED': {
      const work = c.intents.find(i => i.id === e.intentId);
      if (!work) { reject(c, 'UNKNOWN_WORK'); break; }
      const artifactIds = cliArtifactIds(work);
      const help = work.kind === 'assistance' && !work.discussionId ? c.assists.find(h => h.id === work.payload.requestId) : undefined;
      const backgroundHelp = help && c.config.reviewCollaborativeDelivery && !help.reviewId;
      saveCheckDiagnostic(c, work, e.checkDiagnostic);
      if (!c.stopped && c.outcome === null && windowExpired(c, e.at)) {
        if (work.replay === 'unsafe') adoptCleanup(c, e.at, work.id);
        release(c, work.id);
        requestNewWindow(c, e);
        if (artifactIds.length && !backgroundHelp) message(c, e, work.target, e.reason, 'notice', { artifactIds, workId: work.id });
        break;
      }
      if (ownerWebRecoveryExhausted(c, e)) {
        release(c, work.id);
        if (!hasOrdinary(c)) freezeIncomplete(c, e, e.reason);
        else {
          c.reason = e.reason;
          c.deferredCoordination = true;
          message(c, e, work.target, e.reason, 'notice', artifactIds.length ? { artifactIds, workId: work.id } : {});
        }
        break;
      }
      const modelFailure = modelServiceFailureCode(e);
      if (modelFailure && requiredHumanFailure(c, e)) {
        release(c, work.id); c.reason = e.reason;
        if (work.kind === 'interpretation') {
          const input = c.inputAnalyses!.find(input => input.workId === work.id)!;
          input.status = 'failed'; input.error = e.reason;
        }
        if (work.kind === 'assistance' && !work.discussionId) {
          const help = c.assists.find(help => help.id === work.payload.requestId)!;
          help.status = 'failed'; help.answer = ''; help.artifactIds = []; help.reason = e.reason; help.consumed = true;
        }
        openHumanGate(c, e, { kind: 'authorization', cause: 'modelServiceError', code: modelFailure,
          decisions: ['skip', 'stop'], workId: work.id, question: `模型服务调用失败（${work.target}）：${e.reason}` });
        message(c, e, work.target, c.reason, 'notice', artifactIds.length ? { artifactIds, workId: work.id } : {});
        break;
      }
      if (work.discussionId) {
        if (discussionActive(c) && work.discussionId === c.discussion!.id) discussionFailed(c, e, work, e.reason);
        else release(c, work.id);
        break;
      }
      if (work.kind === 'cancel') { work.status = 'done'; c.reason = `Cancellation not confirmed: ${e.reason}`; break; }
      const approvalGate = c.resilience?.gates.find(g => g.scope === 'task' && g.status === 'open' && g.approvalId && g.workId === work.id && g.epoch === c.epoch && g.goalVersion === c.goalVersion);
      if (approvalGate) {
        work.status = 'pending'; c.reason = approvalGate.question; break;
      }
      if (e.resultUncertain || work.replay === 'unsafe') {
        work.status = 'uncertain'; c.reason = `Result uncertain; reconcile before retry: ${e.reason}`;
      } else if (!authorizationFailure(e.reason) && canRetryWork(c, e) && !(isBoundedCheck(work) && deliveryInterruptionPending(c))) {
        if (isBoundedCheck(work)) reserveDeliveryRetry(c, work);
        else { c.usage.retries++; work.deadline = Math.min(e.at + c.config.limits.workTimeoutMs, processingWindow(c).hardDeadline, processingWindow(c).repairDeadline ?? Number.MAX_SAFE_INTEGER); }
        work.status = 'pending';
        if (work.kind === 'interpretation') c.inputAnalyses!.find(input => input.workId === work.id)!.status = 'pending';
      } else if (safeFailureRetry(c, e)) {
        requeueSafeWork(c, work, e.at);
      } else {
        const failureReason = e.transient && c.usage.retries >= c.config.limits.retries ? `${e.reason}（重试额度已用尽）` : e.reason;
        release(c, work.id); c.reason = backgroundHelp ? '协作未完成。' : failureReason;
        if (requiredHumanFailure(c, e))
          openHumanGate(c, e, { kind: 'authorization', workId: work.id, question: `需要处理权限或配置：${failureReason}` });
        if (!c.stopped && !deliveryInterruptionPending(c)) {
          if (isBoundedCheck(work)) {
            const code = e.checkDiagnostic?.code ?? e.code ?? 'DELIVERY_CHECK_FAILED';
            const detail = `检查未完成（${failureReason}）`;
            if (code === 'CHECK_EVIDENCE_CHANGED' || code === 'CHECK_EVIDENCE_REVOKED') finishIncompleteDelivery(c, e, detail, code);
            else finishDeliveryCheck(c, e, detail, code, work);
          }
        }
        if (work.kind === 'facilitator') {
          c.reason = `协调工作未能完成：${failureReason}。请重试或补充处理方式。`;
          message(c, e, 'facilitator', c.reason, 'notice');
        }
        if (artifactIds.length && !backgroundHelp) message(c, e, work.target, failureReason, 'notice', { artifactIds, workId: work.id });
        if (work.kind === 'interpretation') {
          const input = c.inputAnalyses!.find(input => input.workId === work.id)!;
          input.status = 'failed'; input.error = failureReason;
          message(c, e, 'facilitator', `输入意图解析失败：${failureReason}`, 'notice');
        }
        if (help) {
          const h = help;
          h.status = 'failed'; h.answer = ''; h.artifactIds = []; h.reason = failureReason; h.consumed = true;
          message(c, e, h.target, c.reason, 'notice', { requestId: h.id });
          if (h.reviewId && h.reviewId === c.review?.id) advanceReview(c, e, h);
          else if (!settleReplacedReviewHelp(c, e, h)) {
            for (const note of c.inputs) note.applied = true;
            ownerWithEvidenceHandoff(c, e, { requestId: h.id, status: 'failed', answer: '', artifactIds: [], reason: failureReason }, work);
          }
        }
      }
      break;
    }
    case 'RECOVER': {
      c.hostSession = undefined;
      cancelUnclaimedReplacedReview(c);
      for (const work of c.intents) recoverLocalOperations(work, e.id);
      if (e.readingPaths) replaceReadPrerequisitePaths(c, e.readingPaths);
      syncLocalApprovalGate(c, e);
      for (const work of c.intents.filter(work => canRetireDiscussionWork(c, work))) release(c, work.id);
      if (c.resilience?.frozen || c.stopped) for (const work of c.intents.filter(work => work.kind !== 'cancel' && work.replay === 'safe'
        && ['pending', 'inflight'].includes(work.status) && !localPhysicalPending(work))) release(c, work.id);
      if (c.resilience?.frozen) { adoptCleanup(c, e.at); settleCleanup(c, e.at); break; }
      if (c.stopped) { freezeIncomplete(c, e, '恢复已保存的停止请求；物理核对由独立清理继续', 'stopped'); break; }
      const issue = recoveryIssue(c, e.config);
      c.config.bots = e.config.bots; // Current permissions always win.
      c.config.localTools = { enabled: e.config.localTools?.enabled !== false };
      c.config.skillSearch = { enabled: e.config.skillSearch?.enabled !== false };
      c.config.webTools = { enabled: e.config.webTools?.enabled !== false };
      for (const work of c.intents.filter(i => ['pending', 'inflight'].includes(i.status) && ['owner', 'assistance', 'facilitator', 'check'].includes(i.kind))) {
        const legacy = (work.payload.capabilities as { localTools?: boolean } | undefined)?.localTools === undefined;
        work.payload.capabilities = { ...capabilities(c, work.target), localTools: !legacy && localEnabled(e.config, work.target) };
      }
      if (issue) {
        for (const work of c.intents.filter(item => item.status === 'inflight' && item.kind !== 'cancel')) {
          if (work.replay === 'unsafe') work.status = 'uncertain';
          else release(c, work.id);
        }
        cancelWork(c, e, true); cancelHostRetries(c, 'INCOMPATIBLE_EXECUTION');
        const gate = taskHumanGate(c);
        if (gate?.code === 'QUEUED_MEMBER_UNAVAILABLE') c.reason = gate.question;
        else {
          c.reason = issue;
          openHumanGate(c, e, { kind: 'recovery', cause: 'incompatibleExecution', decisions: ['skip', 'stop'], question: '当前宿主不支持原执行协议。请跳过剩余业务并交付缺口，或停止；需要继续请建立当前配置的新任务。' });
        }
        reject(c, 'INCOMPATIBLE_EXECUTION'); break;
      }
      if (windowExpired(c, e.at)) requestNewWindow(c, e);
      if (taskHumanGate(c)) {
        for (const work of c.intents.filter(w => w.status === 'inflight' && w.replay === 'safe' && localAwaitingApproval(w) && !localPhysicalPending(w))) work.status = 'pending';
        c.reason = taskHumanGate(c)!.question; break;
      }
      if (recoveryCheckExhausted(c, e.at)) {
        finishDeliveryCheck(c, e, '检查未完成，无法重新授权中断的检查请求', 'CHECK_RECOVERY_EXHAUSTED');
        break;
      }
      for (const work of c.intents.filter(i => i.status === 'inflight' && i.kind !== 'cancel')) {
        if (localPhysicalPending(work) || work.replay === 'unsafe') { work.status = 'uncertain'; c.reason = 'Reconcile uncertain external result'; }
        else if (isBoundedCheck(work) && deliveryInterruptionPending(c)) release(c, work.id);
        else {
          if (needsCheckRecoveryRetry(c, work) && !webRecoveryExhausted(work)) reserveDeliveryRetry(c, work);
          work.status = 'pending';
          recoverModelNetworkProbe(work);
          recoverReadPrerequisiteWork(c, work, e.at);
          if (work.kind === 'interpretation') c.inputAnalyses!.find(input => input.workId === work.id)!.status = 'pending';
        }
      }
      break;
    }
    case 'TOOL':
      cancelWork(c, e); intent(c, e.at, 'tool', c.owner, { tool: e.tool, ...e.payload }, e.replay); break;
    case 'EXHAUSTED': if (windowExpired(c, e.at) && !c.stopped && c.outcome === null) requestNewWindow(c, e); else if (!taskHumanGate(c)) freezeIncomplete(c, e, e.reason); else c.reason = e.reason; break;
    case 'RECONCILE': {
      const work = c.intents.find(i => i.id === e.intentId)!;
      work.status = 'done';
      settleCleanup(c, e.at, work.id);
      c.trace.push({ event: 'RECONCILED', detail: `${work.id}:${e.resolution}:${e.detail}`, at: e.at });
      if (c.outcome === null) c.reason = 'External result reconciled; waiting for explicit continuation';
      break;
    }
  }
  if (c.hostSession && !hostSessionActive(c)) revokeHostSession(c, e.id);
  return c;
}
