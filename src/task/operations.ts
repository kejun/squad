import { processingWindow, workInCleanup, freezeIncomplete, adoptCleanup, taskHumanGate, settleRepairCoordination } from './resilience.js';
import { cancelHostRetries } from '../host-retry.js';
import { settleDeliveryCycle } from './delivery-cycle.js';
import { acceptanceCriteria } from '../delivery-acceptance.js';
import { type ArtifactDraft, type Candidate, type DiscussionRound, type Intent, type TaskContext, type TaskEvent } from '../types.js';
import { compactMessage, isLongResult } from '../presentation.js';
import { renderSourceItems } from '../source-items.js';
import { capabilities, completeProblem, discussionActive, fence, unresolvedInput } from './facts.js';
import { currentDeliveryCheck, documentIdentity, onlyUnverifiedAfterToolFailure } from './delivery.js';
import { resolveModel } from '../model-config.js';
import { assignedEvidenceRefs, inheritEvidencePages, previousEvidenceOwner } from './evidence.js';
import { artifactIndex, corpusBodiesExceedPage, hierarchicalSummaryPending, summaryHandoffPayload, summaryTop } from './hierarchical-summary.js';
import { cancelLocalOperations, localEnabled, localPhysicalPending } from '../local-operation.js';
import { resultAggregationHandoff, submittedResultAggregation } from './result-aggregation.js';
import { stageOwnerContext } from './stages.js';
import { resourceAcquisitionProblem } from '../resource-acquisition.js';
import { inheritClosedReadScope } from './read-progress.js';
import { isPublicationRevision } from './publication-repair.js';
import { awaitsPublicationReview, collaborationArtifacts, unpublishedCollaborationNotice } from './publication-review.js';

export function message(c: TaskContext, e: TaskEvent, author: string, text: string, kind: TaskContext['messages'][number]['kind'], extra: Partial<TaskContext['messages'][number]> = {}, summary?: string) {
  const shown = kind === 'user' ? text : compactMessage(text, summary);
  const record = { id: `${c.taskId}:message:${c.nextSeq++}`, taskId: c.taskId, at: e.at, author, text: shown, kind,
    ...(shown === text ? {} : { detailText: text }), ...(e.workId ? { workId: e.workId } : {}), ...extra };
  c.messages.push(record);
  return record.id;
}

export function saveReports(c: TaskContext, e: TaskEvent, text: string, author: string, drafts: ArtifactDraft[] = []): string[] {
  const reports = drafts.length ? drafts : isLongResult(text) ? [{ name: author === c.owner ? 'result.md' : 'review.md', content: text }] : [];
  if (reports.length) {
    c.lastProgressAt = e.at; c.nextCheckAt = e.at + c.config.limits.progressIntervalMs; c.repeat.count = 0;
  }
  return reports.map((draft, index) => {
    const id = `${c.taskId}:artifact:${e.id}:${index + 1}`;
    const previous = e.type === 'DELIVER' && draft.replacesArtifactId ? c.artifacts.find(artifact => artifact.id === draft.replacesArtifactId) : undefined;
    c.artifacts.push({ id, name: draft.name, content: renderSourceItems(draft.content, draft.sourceItems), author, goalVersion: c.goalVersion,
      ...(draft.sourceItems ? { sourceItems: structuredClone(draft.sourceItems) } : {}),
      documentId: previous ? documentIdentity(previous) : id, revision: (previous?.revision ?? (previous ? 1 : 0)) + 1,
      ...(previous ? { replacesArtifactId: previous.id } : {}), ...(e.workId ? { workId: e.workId } : {}) });
    c.progressRefs.push(id);
    return id;
  });
}

export function intent(c: TaskContext, at: number, kind: Intent['kind'], target: string, payload: Record<string, unknown> = {}, replay: Intent['replay'] = 'safe'): Intent {
  const item: Intent = { id: `${c.taskId}:E${c.epoch}:${kind}:${c.nextSeq++}`, kind, target,
    payload: kind === 'facilitator' ? { ...payload, owner: c.owner } : payload,
    ...(c.localSkillVersions?.length ? { localSkills: structuredClone(c.localSkillVersions) } : {}),
    ...fence(c), status: 'pending', replay, attempt: 0, deadline: kind === 'cancel' ? at + c.config.limits.workTimeoutMs : Math.min(at + c.config.limits.workTimeoutMs, processingWindow(c).hardDeadline, processingWindow(c).repairDeadline ?? Number.MAX_SAFE_INTEGER),
    bucket: kind === 'check' ? 'checks' : kind === 'cancel' ? 'none' : 'ordinary', requestCount: 0 };
  const model = resolveModel(c.config, kind, target);
  if (model) item.model = model;
  if (['owner', 'assistance', 'facilitator', 'check'].includes(kind)) item.payload.capabilities = { ...capabilities(c, target), ...(payload.capabilities as object ?? {}), localTools: localEnabled(c.config, target) };
  if (kind === 'assistance' && Array.isArray(payload.refs) && localEnabled(c.config, target)) {
    const refs = assignedEvidenceRefs(c, payload.refs);
    if (refs.length) item.evidenceRefs = refs;
  }
  inheritClosedReadScope(c, item);
  c.intents.push(item);
  return item;
}

export function cancelWork(c: TaskContext, e: TaskEvent, all = false) {
  for (const item of [...c.intents]) {
    if (item.kind === 'cancel') continue;
    if (item.discussionId && !all) continue;
    cancelLocalOperations(item);
    if (item.status === 'pending') item.status = 'cancelled';
    if (item.status === 'inflight' && !c.intents.some(i => i.kind === 'cancel' && i.payload.intentId === item.id && i.status !== 'cancelled')) {
      intent(c, e.at, 'cancel', item.target, { intentId: item.id });
    }
  }
  if (all && discussionActive(c)) c.discussion!.status = 'cancelled';
}

export function release(c: TaskContext, id: string | undefined) {
  if (!id) return;
  const work = c.intents.find(i => i.id === id);
  if (work && (localPhysicalPending(work) || c.resilience?.cleanup.some(item => item.kind === 'legacyWork' && item.workId === work.id && item.state === 'pending'))) return;
  if (work) { cancelLocalOperations(work); work.status = 'done'; }
  for (const cancel of c.intents.filter(i => i.kind === 'cancel' && i.payload.intentId === id)) cancel.status = 'done';
}

export function deliveryArtifacts(c: TaskContext, additional: string[] = []) {
  const selection = c.candidate?.artifactIds ?? (c.publishedDelivery?.goalVersion === c.goalVersion ? c.publishedDelivery.artifactIds : undefined);
  if (!selection) return { artifacts: c.artifacts };
  const current = new Set([...selection, ...additional]);
  const artifacts = c.artifacts.filter(artifact => current.has(artifact.id));
  const artifactHistory = c.artifacts.filter(artifact => !current.has(artifact.id)).map(({ content, ...metadata }) => ({
    ...metadata, summary: compactMessage(content),
  }));
  return { artifacts, ...(artifactHistory.length ? { artifactHistory } : {}) };
}

export function conversationInput(c: TaskContext) {
  const current = new Set(c.candidate?.artifactIds ?? c.publishedDelivery?.artifactIds ?? []);
  const messages = c.messages.map(message => {
    if (message.kind !== 'final' || message.artifactIds?.some(id => current.has(id))) return message;
    const { detailText: _history, ...summary } = message;
    return summary;
  });
  return { messages: [...(c.history?.messages ?? []), ...messages], candidate: c.candidate,
    ...(c.sourceArtifact ? { sourceArtifact: structuredClone(c.sourceArtifact) } : {}),
    inputIntents: (c.inputAnalyses ?? []).filter(input => input.status === 'resolved'),
    conversation: { artifacts: (c.history?.artifacts ?? []).filter(artifact =>
      artifact.taskId !== c.sourceArtifact?.sourceTaskId || artifact.id !== c.sourceArtifact.artifactId),
      board: c.history?.board ?? [], tasks: c.history?.tasks ?? [], truncated: c.history?.truncated ?? false },
    ...(c.review ? { review: { ...c.review, results: c.assists.filter(h => h.reviewId === c.review!.id).map(h => ({ target: h.target, requestId: h.id, status: h.status, answer: h.answer, artifactIds: h.artifactIds, ...(h.reason ? { reason: h.reason } : {}) })) } } : {}),
    ...(c.discussion && !c.discussion.stage ? { discussion: structuredClone(c.discussion) } : {}) };
}

/** Keep member evidence, but don't replay the coordinator's editorial brief after review. */
function omitSummaryAdvice(c: TaskContext, payload: Intent['payload']) {
  const summaries = new Set(c.intents.filter(work => work.kind === 'discussionSummary' && work.goalVersion === c.goalVersion)
    .map(work => work.id));
  if (!summaries.size) return;
  if (payload.discussion) {
    const { summary, ...materials } = payload.discussion as DiscussionRound;
    payload.discussion = materials;
  }
  const files = new Set(c.artifacts.filter(file => file.workId && summaries.has(file.workId)).map(file => file.id));
  for (const key of ['artifacts', 'artifactHistory', 'artifactIds'] as const) {
    const entries = payload[key];
    if (Array.isArray(entries)) payload[key] = entries.filter(entry => !files.has(typeof entry === 'string' ? entry : entry.id));
  }
  if (Array.isArray(payload.messages)) payload.messages = payload.messages.filter(message => !summaries.has(message.workId));
}

export function owner(c: TaskContext, e: TaskEvent, payload: Record<string, unknown> = {}) {
  if (c.stopped || taskHumanGate(c) || unresolvedInput(c) || discussionActive(c) || c.intents.some(work => localPhysicalPending(work) && !workInCleanup(c, work))) return;
  const top = summaryTop(c);
  const onSummaryPath = !!c.discussion?.mapReduce?.summaryLayer;
  const summaryPayload = top && (payload.summaryHandoff || onSummaryPath) ? summaryHandoffPayload(c, top) : undefined;
  if (!summaryPayload && onSummaryPath && corpusBodiesExceedPage(c)) return;
  const aggregatePayload = summaryPayload ?? (!c.discussion?.stage || payload.stageHandoff ? resultAggregationHandoff(c) : undefined)
    ?? (payload.publicationReviewHandoff ? submittedResultAggregation(c) : undefined);
  const priorAssistance = c.config.reviewCollaborativeDelivery ? c.assists.filter(help => !help.reviewId && help.consumed
    && help.goalVersion === c.goalVersion && (summaryPayload || help.id !== payload.requestId)
    && (help.status === 'success' || help.status === 'partial'))
    .map(help => ({ requestId: help.id, target: help.target, status: help.status, answer: help.answer, artifactIds: help.artifactIds ?? [] })) : [];
  const assistanceInput = priorAssistance.length ? { priorAssistance } : {};
  const stage = stageOwnerContext(c);
  const artifacts = deliveryArtifacts(c, Array.isArray(payload.artifactIds) ? payload.artifactIds as string[] : []);
  const revision = payload.publicationReviewHandoff ? {
    ...payload, candidate: structuredClone(c.candidate),
    ...(aggregatePayload ? { artifacts: artifacts.artifacts.filter(artifact => artifact.goalVersion === c.goalVersion)
      .map(artifact => ({ ...artifactIndex(artifact), name: artifact.name })) } : {}),
  } : undefined;
  if (stage.stageProgress) {
    const stagedIds = new Set(stage.stageProgress.results.flatMap(result => result.artifactIds));
    artifacts.artifacts = artifacts.artifacts.filter(artifact => !stagedIds.has(artifact.id));
  }
  // Pending instructions are superseded, not executed in parallel.
  for (const i of c.intents) if (i.kind === 'owner' && i.status === 'pending') i.status = 'cancelled';
  const assignment = aggregatePayload
    ? { ...(summaryPayload ? {} : payload), ...aggregatePayload, ...stage, ...assistanceInput, inputs: c.inputs.filter(note => note.applied) }
    : { ...payload, goal: c.goal, inputs: c.inputs.filter(n => n.applied),
      board: c.board, ...artifacts, ...stage, ...assistanceInput, repeat: c.repeat, ...conversationInput(c),
      capabilities: capabilities(c), roster: c.config.bots.map(b => ({ id: b.id, name: b.name, instructions: b.instructions, tools: b.tools })) };
  const work = intent(c, e.at, 'owner', c.owner, { ...assignment, ...revision, acceptanceCriteria: acceptanceCriteria(c) });
  if (revision) omitSummaryAdvice(c, work.payload);
  c.nextCheckAt = e.at + c.config.limits.progressIntervalMs;
  return work;
}

export function ownerWithEvidenceHandoff(c: TaskContext, e: TaskEvent, payload: Record<string, unknown>, predecessor?: Intent) {
  const previousOwner = previousEvidenceOwner(c);
  const prior = previousOwner?.payload;
  const handoff = prior?.publicationReviewHandoff as { candidateRevision?: string } | undefined;
  const inputs = prior?.inputs as TaskContext['inputs'] | undefined;
  const sameRevision = previousOwner && previousOwner.epoch === c.epoch && isPublicationRevision(previousOwner)
    && !payload.publicationReviewHandoff && !payload.publicationRevision && !payload.continued
    && c.candidate?.goalVersion === c.goalVersion && !!c.candidate.revision && handoff?.candidateRevision === c.candidate.revision
    && inputs?.length === c.inputs.length && c.inputs.every((note, i) => note.applied && inputs[i]?.id === note.id);
  const work = owner(c, e, sameRevision ? {
    ...payload, publicationReviewHandoff: structuredClone(handoff), artifactIds: [...collaborationArtifacts(c)],
    ...(prior?.publicationRevision === true ? { publicationRevision: true } : {}),
  } : payload);
  // A handoff continues the same revision, but grants no model or tool authorizations to the new work.
  const publication = sameRevision && previousOwner.outputRepair?.publication;
  if (work && publication) work.outputRepair = { count: 0, issue: publication.issue, publication: structuredClone(publication) };
  if (work && !work.payload.resultAggregation) inheritEvidencePages(c, work, previousOwner, predecessor);
  return work;
}

/** Follow the submitted draft's author across epochs, resolving only original user messages on this task. */
export function publicationRevisionInputs(c: TaskContext, authorId?: string, newMessageId?: string) {
  const author = c.intents.find(work => work.id === authorId && work.kind === 'owner' && work.goalVersion === c.goalVersion);
  const handoff = author?.payload.publicationReviewHandoff as { userInputs?: { id: string }[] } | undefined;
  const ids = new Set(handoff?.userInputs?.map(input => input.id));
  // Earlier checkpoints stored a single message ID alongside the handoff.
  const previousId = author?.payload.publicationRevisionInputId;
  if (typeof previousId === 'string') ids.add(previousId);
  if (newMessageId) ids.add(newMessageId);
  return ids.size ? c.messages.filter(message => message.kind === 'user' && message.author === 'user' && ids.has(message.id))
    .map(({ id, text }) => ({ id, text })) : [];
}

export function ownerAfterPublicationReview(c: TaskContext, e: TaskEvent, payload: Record<string, unknown>, userMessageId?: string) {
  const candidate = c.candidate;
  const check = candidate?.revision && candidate.goalVersion === c.goalVersion ? [...c.intents].reverse().find(work =>
    work.kind === 'check' && work.payload.publicationReview === true && work.goalVersion === c.goalVersion
    && (work.payload.candidate as Candidate | undefined)?.revision === candidate.revision
    && work.criteriaResults?.length && !onlyUnverifiedAfterToolFailure(work, work.criteriaResults)) : undefined;
  if (!check?.criteriaResults?.some(item => item.status !== 'passed') || !candidate) {
    return ownerWithEvidenceHandoff(c, e, payload);
  }
  const userInputs = publicationRevisionInputs(c, candidate.workId, userMessageId);
  return ownerWithEvidenceHandoff(c, e, { ...payload, artifactIds: [...collaborationArtifacts(c)],
    publicationReviewHandoff: { candidateRevision: candidate.revision, criteriaResults: structuredClone(check.criteriaResults),
      ...(userInputs.length ? { userInputs } : {}) },
  });
}

/** A coordinator may resume the original, settled local-tool conversation. Its
 * receipt belongs to that work and execution attempt, so replacing the work
 * would lose the evidence needed to continue without replaying the effect. */
export function continueOwner(c: TaskContext, e: TaskEvent, reason: string) {
  if (c.stopped || taskHumanGate(c) || unresolvedInput(c) || discussionActive(c)
    || c.intents.some(work => localPhysicalPending(work) && !workInCleanup(c, work))) return;
  const window = processingWindow(c);
  const resumable = c.intents.find(work => work.kind === 'owner' && work.target === c.owner && !work.discussionId
    && work.status === 'pending' && work.replay === 'safe' && work.epoch === c.epoch && work.goalVersion === c.goalVersion
    && work.localCheckpoint && !work.localCheckpoint.pendingOperationId
    && work.localOperations?.some(op => op.result && op.finishedAt !== undefined)
    && work.localOperations.every(op => ['succeeded', 'failed', 'cancelled'].includes(op.status))
    && work.deadline !== null && e.at < Math.min(work.deadline, window.hardDeadline, window.repairDeadline ?? Number.MAX_SAFE_INTEGER));
  if (!resumable) {
    settleRepairCoordination(c, e);
    ownerWithEvidenceHandoff(c, e, { reason }, c.intents.find(work => work.id === e.workId));
    return;
  }
  for (const work of c.intents) if (work !== resumable && work.kind === 'owner' && work.status === 'pending') work.status = 'cancelled';
  resumable.deadline = Math.min(resumable.deadline!, window.hardDeadline, window.repairDeadline ?? Number.MAX_SAFE_INTEGER);
  c.trace.push({ event: 'OWNER_CHECKPOINT_RESUMED', at: e.at, detail: JSON.stringify({ workId: resumable.id,
    originalOperationIds: resumable.localOperations!.map(op => op.id) }) });
  c.nextCheckAt = e.at + c.config.limits.progressIntervalMs;
}

export function coordinate(c: TaskContext, e: TaskEvent, reason: string) {
  cancelWork(c, e);
  c.reason = reason;
  if (unresolvedInput(c)) { c.deferredCoordination = true; return; }
  c.deferredCoordination = false;
  const work = intent(c, e.at, 'facilitator', 'facilitator', { reason, goal: c.goal, board: c.board, ...deliveryArtifacts(c),
    ...conversationInput(c), repeat: c.repeat, roster: c.config.bots, usage: c.usage, limits: c.config.limits, capabilities: capabilities(c) });
  c.nextCheckAt = e.at + c.config.limits.progressIntervalMs;
  return work;
}

export function finish(c: TaskContext, e: TaskEvent, outcome: TaskContext['outcome'], reason: string, retainPublication = false) {
  if (taskHumanGate(c) && outcome !== 'stopped') return;
  if (outcome !== 'complete') { freezeIncomplete(c, e, reason, outcome === 'stopped' ? 'stopped' : undefined); return; }
  publishDelivery(c, e, 'complete', reason, retainPublication);
}

export function publishDelivery(c: TaskContext, e: TaskEvent, outcome: 'complete' | 'partial', reason: string, retainPublication = false) {
  if (taskHumanGate(c)) return;
  if (awaitsPublicationReview(c)) { freezeIncomplete(c, e, unpublishedCollaborationNotice(c)); return; }
  adoptCleanup(c, e.at);
  if (c.resilience?.cleanup.some(item => item.state === 'pending')) { freezeIncomplete(c, e, '存在未决物理效果，不能完整完成'); return; }
  c.hostSession = undefined;
  cancelWork(c, e, true); cancelHostRetries(c, reason || 'TASK_ENDED'); c.outcome = outcome; c.reason = reason;
  settleDeliveryCycle(c, outcome, reason, true);
  for (const input of c.inputAnalyses ?? []) if (['pending', 'inflight'].includes(input.status)) {
    input.status = 'failed'; input.error = reason;
  }
  if (c.review) c.review.status = 'complete';
  if (retainPublication) return;
  if (c.candidate) {
    c.publishedDelivery = { ...(c.candidate.revision ? { revision: c.candidate.revision } : {}), goalVersion: c.goalVersion, artifactIds: [...c.candidate.artifactIds], at: e.at };
  }
  const full = `${c.candidate?.text ?? ''}${reason ? `\n${reason}` : ''}`.trim();
  const summary = reason ? `${reason}\n${c.candidate?.summary ?? compactMessage(c.candidate?.text ?? '')}`.trim() : c.candidate?.summary;
  message(c, e, c.owner, full, 'final', {
    artifactIds: c.candidate?.artifactIds.filter(id => c.artifacts.some(artifact => artifact.id === id && artifact.goalVersion === c.goalVersion)) ?? [],
    ...(c.candidate?.workId ? { workId: c.candidate.workId } : {}),
  }, summary);
}

export function finishIncompleteDelivery(c: TaskContext, e: TaskEvent, detail: string, code?: string) {
  if (c.candidate && code) c.candidate.deliveryIssue = { code, detail };
  finish(c, e, 'failed', detail);
}

export function finishDeliveryCheck(c: TaskContext, e: TaskEvent, detail?: string, code?: string, work: Intent | undefined = currentDeliveryCheck(c)) {
  const problem = completeProblem(c) ?? resourceAcquisitionProblem(c);
  if (problem) {
    finishIncompleteDelivery(c, e, problem, problem);
    return;
  }
  const candidate = c.candidate!;
  if (work?.payload.publicationReview === true && (code || awaitsPublicationReview(c))) {
    finishIncompleteDelivery(c, e, detail ?? unpublishedCollaborationNotice(c), code ?? 'PUBLICATION_REVIEW_NOT_PASSED');
    return;
  }
  if (code) candidate.deliveryIssue = { code, ...(detail ? { detail } : {}) };
  else delete candidate.deliveryIssue;
  const retained = work?.payload.manualCheck === true && c.publishedDelivery?.revision === candidate.revision;
  finish(c, e, 'complete', '', retained);
  if (c.outcome !== 'complete') return;
  const details = (code ? work?.checkDiagnostics : undefined)?.map(({ attempt, diagnostic }) => {
    const missing = new Set(diagnostic.missingCriterionIds ?? (diagnostic.criterionId ? [diagnostic.criterionId] : []));
    const omitted = diagnostic.code === 'CHECK_MISSING_CRITERION' ? (candidate.acceptance?.criteria ?? [])
      .filter(item => missing.has(item.id)).map(item => item.text) : [];
    const summary = omitted.length ? `漏核判据：${omitted.join('；')}`
      : diagnostic.outputIssue === 'invalid_type' ? '回复类型错误，预期为 check' : diagnostic.code;
    return `第 ${attempt} 次：${summary}`;
  }) ?? [];
  if (detail || code) {
    message(c, e, work?.target ?? 'facilitator', ['核检员：交付已完成。是否重试检查？请回复「重试检查」。', detail ?? code, ...details]
      .filter(Boolean).join('\n'), 'notice', work ? { workId: work.id } : {});
  } else if (retained && work) {
    message(c, e, work.target, '核检员：重试检查已通过。', 'notice', { workId: work.id });
  }
}
