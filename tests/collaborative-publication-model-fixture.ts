import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { assistanceRetryProblem } from '../src/task/assistance.js';
import { publicationIds } from '../src/task/delivery.js';
import { persistTask, restoreTask } from '../src/task.machine.js';
import type { Intent } from '../src/types.js';
import { MapModel } from './map-model-gate-fixture.js';
import { finishPartition } from './owner-result-aggregation-model-fixture.js';

const internalText = '成员内部执行记录，抓取尝试失败。';
const cleanText = '合成稿说明已知事实和需读者确认的安排。';
const artifactName = 'guide.md';

export class CollaborativePublicationModel extends MapModel {
  constructor(validationRequired = false, checkLimit?: number) {
    super(input => {
      input.config.deliveryReport = 'summary';
      input.config.reviewCollaborativeDelivery = true;
      if (checkLimit !== undefined) input.config.limits.checks = checkLimit;
      if (validationRequired) input.goal.constraints.push('请运行测试');
    });
    this.interpret();
    for (const partition of this.pending('assistance')) {
      assert(finishPartition(this, this.claim(partition), internalText, 'success',
        [{ name: `${partition.target}-notes.md`, content: internalText }]).ok);
    }
    const summary = this.claim(this.pending('discussionSummary')[0]!);
    assert(finishPartition(this, summary, internalText, 'success').ok);
  }

  submit(text: string, includeIntermediate = false) {
    const work = this.claim(this.pending('owner')[0]!);
    const artifactIds = includeIntermediate ? this.context.discussion!.results.flatMap(result => result.artifactIds) : [];
    assert(this.send({ type: 'DELIVER', workId: work.id, fence: work, attempt: work.attempt, text,
      artifactIds, artifacts: [{ name: artifactName, content: text }] }).ok);
  }

  claimCheck() {
    const work = this.claim(this.pending('check')[0]!);
    assert(this.send({ type: 'CONSUME', intentId: work.id, fence: work, attempt: work.attempt }).ok);
    return work;
  }

  review(work: Intent, pass: boolean, reason = '删除后台执行记录，保留有效来源。') {
    const { candidate } = work.payload as { candidate: NonNullable<MapModel['context']['candidate']> };
    assert(candidate.revision);
    const criteria = candidate.acceptance!.criteria.map(item => pass || !item.id.endsWith(':publication')
      ? { criterionId: item.id, status: 'passed' as const }
      : { criterionId: item.id, status: 'failed' as const, reason });
    return this.send({ type: 'CHECK_RESULT', resultId: `review-${this.sequence}`, workId: work.id, fence: work,
      attempt: work.attempt, candidateRevision: candidate.revision, criteriaResults: criteria });
  }

  assertPrivate() {
    assert.deepEqual(publicationIds(this.context), []);
    assert(this.context.discussion!.results.every(result => result.answer === internalText));
    assert(!this.context.messages.some(message => (message.detailText ?? message.text).includes(internalText)));
    assert(this.context.artifacts.some(artifact => artifact.content === internalText));
  }

  assertRevisionHasMaterials() {
    const revision = this.pending('owner')[0];
    assert(revision?.payload.publicationRevision || revision?.payload.publicationReviewHandoff);
    const ids = new Set([...this.context.candidate!.artifactIds,
      ...this.context.discussion!.results.flatMap(result => result.artifactIds)]);
    const originals = this.context.artifacts.filter(item => ids.has(item.id));
    assert.equal(originals.length, ids.size);
    assert.deepEqual(revision.payload.artifacts, originals);
  }

  assertStoppedWithoutDraft() {
    assert.equal(this.context.outcome, 'stopped');
    assert.equal(this.context.candidate, null);
    assert.match(this.context.messages.at(-1)!.text, /尚未形成成稿/);
    assert(this.context.resilience?.frozen);
    this.assertPrivate();
  }

  failOrdinaryHelp() {
    const owner = this.claim(this.pending('owner')[0]!);
    assert(this.send({ type: 'HELP', workId: owner.id, fence: owner, caller: 'A', target: 'B', requestId: 'private-help',
      question: internalText, expected: '核对后的材料' }).ok);
    const work = this.claim(this.pending('assistance')[0]!);
    assert(this.send({ type: 'WORK_FAILED', intentId: work.id, reason: internalText, transient: false }).ok);
  }

  assertPrivateHelpFailure() {
    const help = this.context.assists.find(item => item.id === 'private-help');
    assert(help && help.status === 'failed');
    assert.equal(help.question, internalText);
    assert.equal(help.reason, internalText);
    assert.equal(assistanceRetryProblem(this.context, help.id), null);
    assert(this.context.messages.some(message => message.kind === 'help' && message.requestId === help.id && message.recipient === help.target));
    assert.match(this.context.messages.at(-1)!.text, /协作未完成/);
    this.assertPrivate();
  }

  assertFinal(text: string, priorFinalMessages = 0) {
    assert.equal(this.context.outcome, 'complete');
    const [id, ...other] = publicationIds(this.context)!;
    assert.equal(other.length, 0);
    const artifact = this.context.artifacts.find(item => item.id === id);
    assert.deepEqual([artifact?.name, artifact?.content], [artifactName, text]);
    assert.equal(this.context.publishedDelivery?.revision, this.context.candidate?.revision);
    assert.equal(this.context.messages.filter(message => message.kind === 'final').length, priorFinalMessages + 1);
    assert(this.context.discussion!.results.every(result => result.answer === internalText));
  }
}

const firstFinding = '补上甲来源的公开日期。';
const latestFinding = '乙来源中的金额单位与原文不一致。';
const revisionScope = '只修金额单位，保留已核实的公开日期。';

export function firstPublicationFinding() {
  const run = new CollaborativePublicationModel();
  run.submit(internalText);
  const check = run.claimCheck();
  assert(run.review(check, false, firstFinding).ok);
  return { run, check };
}

function manualPublicationRevision() {
  const { run } = firstPublicationFinding();
  run.submit('已经补上公开日期的第二版。');
  const latest = run.claimCheck();
  assert(run.review(latest, false, latestFinding).ok);
  assert.equal(run.context.outcome, 'partial');
  assert.equal(run.pending('owner').length, 0);
  const candidate = structuredClone(run.context.candidate!);
  const priorFinalMessages = run.context.messages.filter(message => message.kind === 'final').length;
  const results = run.context.intents.find(work => work.id === latest.id)!.criteriaResults;
  assert(results?.some(item => item.reason === latestFinding));
  run.snapshot = restoreTask(persistTask(run.snapshot));
  assert(run.send({ type: 'CONTINUE', text: revisionScope }).ok);
  const scopeMessage = run.context.messages.find(message => message.kind === 'user' && message.text === revisionScope)!;
  assert(scopeMessage);
  const owners = run.pending('owner');
  assert.equal(owners.length, 1);
  assert.deepEqual(owners[0]!.payload.publicationReviewHandoff,
    { candidateRevision: candidate.revision, criteriaResults: results, userInputs: [{ id: scopeMessage.id, text: revisionScope }] });
  assert.equal((owners[0]!.payload.candidate as typeof candidate).revision, candidate.revision);
  run.assertRevisionHasMaterials();
  run.submit(cleanText);
  assert.notEqual(run.context.candidate!.revision, candidate.revision);
  assert(!run.review(latest, true).ok);
  run.assertPrivate();
  const finalCheck = run.claimCheck();
  assert.equal(finalCheck.goalVersion, latest.goalVersion);
  assert.deepEqual((finalCheck.payload.candidate as typeof candidate).acceptance!.criteria, owners[0]!.payload.acceptanceCriteria);
  assert.deepEqual((finalCheck.payload.rawInputs as { id: string; text: string }[]).filter(item => item.text === revisionScope),
    [{ id: scopeMessage.id, text: revisionScope }]);
  assert(run.review(finalCheck, true).ok);
  run.assertFinal(cleanText, priorFinalMessages);
}

function summaryRevisionWithPrivateNotes() {
  const run = new CollaborativePublicationModel();
  const body = '本月按客户签约日期统计新增合同，详细金额见分项。\n'.repeat(32);
  const files = [{ name: '来源清单.md', content: '合同登记表，11 月归档。' }, { name: '统计口径.md', content: '按首次签约日归属。' }];
  const originalNotes = '首稿交接，请检查本月合同登记表。';
  const notes = '返工交接：请按上次摘要意见核对本月统计。';
  const owner = run.claim(run.pending('owner')[0]!);
  assert(run.send({ type: 'DELIVER', workId: owner.id, fence: owner, text: body, summary: '已按要求整理。',
    artifacts: files, artifactIds: [], reviewNotes: originalNotes }).ok);
  const candidate = run.context.candidate!;
  const first = run.claimCheck();
  assert.equal(first.payload.summaryChangedFrom, undefined);
  assert.deepEqual(first.payload.reviewHandoff, { candidateRevision: candidate.revision, notes: originalNotes });
  const issue = '摘要需要直接列出本月业务结论。';
  assert(run.review(first, false, issue).ok);
  const revision = run.claim(run.pending('owner')[0]!);
  const summary = '本月签约金额按首次签约日归属。';
  assert(run.send({ type: 'DELIVER', workId: revision.id, fence: revision, text: body, summary,
    artifactIds: candidate.artifactIds, reviewNotes: notes }).ok);
  run.snapshot = restoreTask(persistTask(run.snapshot));
  const current = run.context.candidate!;
  assert.notEqual(current.revision, candidate.revision);
  assert.deepEqual(current.artifactIds, candidate.artifactIds);
  assert.equal(current.text, body);
  assert(!JSON.stringify(current).includes(notes));
  const previousFindings = run.context.intents.find(work => work.id === first.id)!.criteriaResults!.filter(item => item.status !== 'passed');
  assert.deepEqual(previousFindings.map(item => item.reason), [issue]);
  const handoff = { candidateRevision: current.revision, notes, previousRevision: candidate.revision, previousFindings };
  const check = run.claimCheck();
  assert.equal(check.payload.summaryChangedFrom, candidate.revision);
  assert.deepEqual(check.payload.reviewHandoff, handoff);
  assert(!run.review(first, true).ok);
  assert(run.send({ type: 'WORK_FAILED', intentId: check.id, fence: check, code: 'INVALID_TOOL_REQUEST', transient: false,
    reason: '检查连接故障' }).ok);
  assert(run.send({ type: 'CONTINUE' }).ok);
  const retry = run.claimCheck();
  assert.equal(retry.payload.summaryChangedFrom, candidate.revision);
  assert.deepEqual(retry.payload.reviewHandoff, handoff);
  assert(run.review(retry, true).ok);
  assert.deepEqual(publicationIds(run.context), candidate.artifactIds);
  assert.deepEqual(run.context.artifacts.filter(file => candidate.artifactIds.includes(file.id)).map(({ name, content }) => ({ name, content })), files);
  const message = run.context.messages.filter(item => item.kind === 'final').at(-1)!;
  assert.deepEqual([message.text, message.detailText, message.artifactIds], [summary, body.trim(), candidate.artifactIds]);
  for (const privateNote of [originalNotes, notes]) assert(!JSON.stringify(run.context.messages).includes(privateNote));
}

function verifySummaryFocusBoundaries() {
  for (const change of ['summary', 'unchanged', 'body', 'file', 'scope'] as const) {
    const { run } = firstPublicationFinding();
    if (change === 'scope') {
      run.submit(internalText);
      assert(run.review(run.claimCheck(), false, latestFinding).ok);
      assert(run.send({ type: 'CONTINUE', text: revisionScope }).ok);
    }
    const prior = run.context.candidate!;
    const owner = run.claim(run.pending('owner')[0]!);
    assert(run.send({ type: 'DELIVER', workId: owner.id, fence: owner,
      text: change === 'body' ? cleanText : prior.text,
      ...(change === 'unchanged' ? {} : { summary: cleanText }),
      artifactIds: change === 'file' ? [] : prior.artifactIds,
      ...(change === 'file' ? { artifacts: [{ name: artifactName, content: cleanText, replacesArtifactId: prior.artifactIds[0]! }] } : {}),
    }).ok);
    const currentCheck = run.claimCheck();
    assert.equal(currentCheck.payload.summaryChangedFrom, change === 'summary' ? prior.revision : undefined, change);
    assert(run.review(currentCheck, true).ok);
  }
}

function consecutiveManualPublicationRevisions(secondRequest: string) {
  const { run } = firstPublicationFinding();
  const firstRequest = '把修订记录放在附录，并保留原始引文。';
  const changedRequest = secondRequest !== '继续执行当前任务';
  run.submit('补充了公开日期的第二版。');
  assert(run.review(run.claimCheck(), false, latestFinding).ok);
  assert.equal(run.pending('owner').length, 0);
  assert(run.send({ type: 'CONTINUE', text: firstRequest }).ok);
  run.submit('第三版：附录列明金额单位的修改。');
  const thirdCheck = run.claimCheck();
  const firstInput = run.context.messages.find(message => message.kind === 'user' && message.text === firstRequest)!;
  const required = [{ id: firstInput.id, text: firstInput.text }];
  assert((thirdCheck.payload.rawInputs as typeof required).some(item => item.id === firstInput.id && item.text === firstRequest));
  assert(run.review(thirdCheck, false, '乙资料的换算日期也需要注明。').ok);
  assert.equal(run.context.outcome, 'partial');
  assert.equal(run.pending('owner').length, 0);
  const saved = persistTask(run.snapshot) as { context: MapModel['context'] };
  if (!changedRequest) {
    // 67ae4f8 stored a single origin ID alongside the author's handoff.
    const author = saved.context.intents.find(work => work.id === saved.context.candidate?.workId)!;
    const handoff = author.payload.publicationReviewHandoff as { userInputs?: typeof required; userRequest?: string };
    assert.deepEqual(handoff.userInputs, required);
    delete handoff.userInputs;
    handoff.userRequest = firstInput.text;
    author.payload.publicationRevisionInputId = firstInput.id;
  }
  run.snapshot = restoreTask(saved);
  assert(run.send({ type: 'CONTINUE', text: secondRequest }).ok);
  if (changedRequest) {
    const second = run.context.messages.find(message => message.kind === 'user' && message.text === secondRequest)!;
    required.push({ id: second.id, text: second.text });
  }
  const owner = run.pending('owner')[0]!;
  const thirdRevision = run.context.candidate!.revision;
  run.submit('第四版：补齐换算日期，按要求提供修订记录。');
  const finalCheck = run.claimCheck();
  assert.equal(owner.goalVersion, thirdCheck.goalVersion);
  assert.equal(finalCheck.goalVersion, thirdCheck.goalVersion);
  const criteria = (finalCheck.payload.candidate as NonNullable<MapModel['context']['candidate']>).acceptance!.criteria;
  assert.deepEqual(criteria, owner.payload.acceptanceCriteria);
  assert(!criteria.some(item => item.text === '继续执行当前任务'));
  assert.notEqual(run.context.candidate?.revision, thirdRevision);
  const requiredIds = new Set(required.map(item => item.id));
  const explicit = (inputs: typeof required) => inputs.filter(item => requiredIds.has(item.id));
  assert.deepEqual(explicit(finalCheck.payload.rawInputs as typeof required), required);
  const handoff = owner.payload.publicationReviewHandoff as { candidateRevision: string; userInputs: typeof required };
  assert.equal(handoff.candidateRevision, thirdRevision);
  assert.deepEqual(explicit(handoff.userInputs), required);
  assert(run.review(finalCheck, true).ok);
  assert.equal(run.context.publishedDelivery?.revision, run.context.candidate?.revision);
  assert.equal(run.context.intents.filter(work => work.kind === 'owner' && work.payload.publicationRevision === true).length, 1);
}

export function advancePastPublicationFinding(run: CollaborativePublicationModel, check: Intent, changeGoal: boolean) {
  if (changeGoal) {
    const text = '只整理丙来源的术语表。';
    assert(run.send({ type: 'USER_INPUT', text, goal: { ...run.context.goal, text } }).ok);
  } else {
    run.submit(cleanText);
    assert.notEqual(run.context.candidate?.revision, (check.payload.candidate as { revision: string }).revision);
  }
  assert(!run.review(check, false, '迟到意见：重写旧稿。').ok);
}

export function assertPublicationFindingIsolated(run: CollaborativePublicationModel, check: Intent, changeGoal: boolean) {
  if (changeGoal) {
    assert.notEqual(run.context.goalVersion, check.goalVersion);
    assert.equal(run.context.candidate, null);
    const owner = run.pending('owner').find(work => work.goalVersion === run.context.goalVersion);
    assert(owner, '当前目标必须有自己的主笔工作');
    assert.equal(owner.payload.publicationReviewHandoff, undefined);
    assert.equal(owner.payload.publicationRevision, undefined);
    assert.equal(owner.payload.candidate, null);
    assert.equal(owner.payload.previousBlocker, undefined);
    assert(!JSON.stringify(owner.payload).includes(firstFinding));
    return;
  }
  run.assertPrivate();
  assert.equal(run.pending('check').length, 1);
  const current = run.claimCheck();
  assert.equal((current.payload.candidate as { revision: string }).revision, run.context.candidate?.revision);
  assert(run.review(current, true).ok);
  run.assertFinal(cleanText);
}

export function collaborativePublicationModelGate() {
  summaryRevisionWithPrivateNotes();
  verifySummaryFocusBoundaries();
  consecutiveManualPublicationRevisions('继续执行当前任务');
  consecutiveManualPublicationRevisions('将修订记录改放单独附件，继续保留原始引文。');
  manualPublicationRevision();
  for (const changeGoal of [false, true]) {
    const { run, check } = firstPublicationFinding();
    advancePastPublicationFinding(run, check, changeGoal);
    assertPublicationFindingIsolated(run, check, changeGoal);
  }
  const valid = new CollaborativePublicationModel();
  valid.submit(cleanText, true);
  valid.assertPrivate();
  const cleanReview = valid.claimCheck();
  assert.equal((cleanReview.payload.reviewRecords as unknown[]).length, 2);
  assert.equal(valid.context.candidate?.backgroundArtifactIds?.length, 2);
  assert(valid.review(cleanReview, true).ok);
  valid.assertFinal(cleanText);

  const revised = new CollaborativePublicationModel();
  revised.submit(internalText);
  const dirtyReview = revised.claimCheck();
  assert(revised.review(dirtyReview, false).ok);
  revised.assertPrivate();
  revised.assertRevisionHasMaterials();
  assert.match(String(revised.pending('owner')[0]!.payload.previousBlocker), /删除后台执行记录/);
  revised.submit(cleanText);
  assert(!revised.review(dirtyReview, true).ok);
  revised.assertPrivate();
  assert(revised.review(revised.claimCheck(), true).ok);
  revised.assertFinal(cleanText);

  for (const end of ['lost', 'stop', 'reject'] as const) {
    const blocked = new CollaborativePublicationModel();
    blocked.submit(internalText);
    const work = blocked.claimCheck();
    if (end === 'lost') assert(blocked.send({ type: 'SETTLE', intentId: work.id, attempt: work.attempt }).ok);
    if (end === 'stop') assert(blocked.send({ type: 'STOP' }).ok);
    if (end === 'reject') {
      assert(blocked.review(work, false).ok);
      blocked.submit(internalText);
      assert(blocked.review(blocked.claimCheck(), false).ok);
    }
    assert.notEqual(blocked.context.outcome, 'complete');
    blocked.assertPrivate();
    assert.match(blocked.context.messages.at(-1)!.text, /尚未通过发布核检/);
  }
  const unverified = new CollaborativePublicationModel(true);
  unverified.submit(internalText);
  assert(unverified.review(unverified.claimCheck(), true).ok);
  unverified.assertPrivate();
  assert.equal(unverified.context.candidate?.deliveryIssue?.code, 'CHECK_VERIFICATION_UNCONFIRMED');

  const missingEvidence = new CollaborativePublicationModel();
  missingEvidence.submit(cleanText);
  const check = missingEvidence.claimCheck();
  const { revision, artifactIds } = missingEvidence.context.candidate!;
  assert(revision);
  assert(missingEvidence.send({ type: 'BEGIN_READ_FINALIZATION', intentId: check.id, attempt: check.attempt, fence: check, reason: 'toolRequestRejected' }).ok);
  assert(missingEvidence.send({ type: 'CONSUME', intentId: check.id, attempt: check.attempt, fence: check, readFinalization: true }).ok);
  const judgments = missingEvidence.context.candidate!.acceptance!.criteria.map(item => item.id.endsWith(':publication')
    ? { criterionId: item.id, status: 'passed' as const }
    : { criterionId: item.id, status: 'unverified' as const, reason: '已有材料缺少运行记录。' });
  assert(missingEvidence.send({ type: 'CHECK_RESULT', workId: check.id, resultId: 'evidence-gap', attempt: check.attempt, fence: check,
    candidateRevision: revision, criteriaResults: judgments }).ok);
  assert.equal(missingEvidence.context.outcome, 'partial');
  assert.equal(missingEvidence.pending('owner').length, 0);
  assert.equal(missingEvidence.context.candidate?.revision, revision);
  assert.equal(missingEvidence.context.candidate?.text, cleanText);
  assert.deepEqual(missingEvidence.context.candidate?.artifactIds, artifactIds);
  assert.deepEqual(missingEvidence.context.intents.find(work => work.id === check.id)?.criteriaResults, judgments);
  assert.match(missingEvidence.context.candidate?.deliveryIssue?.detail ?? '', /缺少运行记录/);
  missingEvidence.assertPrivate();
  assert(missingEvidence.send({ type: 'CONTINUE' }).ok);
  assert.equal(missingEvidence.snapshot.value, 'checking');
  assert.equal(missingEvidence.pending('check').length, 1);
  assert.equal(missingEvidence.pending('owner').length, 0);
  assert.equal(missingEvidence.context.candidate?.revision, revision);

  const beforeDraft = new CollaborativePublicationModel();
  assert(beforeDraft.send({ type: 'STOP' }).ok);
  beforeDraft.assertStoppedWithoutDraft();

  const helpFailed = new CollaborativePublicationModel();
  helpFailed.failOrdinaryHelp();
  helpFailed.assertPrivateHelpFailure();
  return { approvals: 6, staleRejected: 4, privateNotesOnRetry: true, summaryRevisionReusedFiles: 2,
    manualRevisionAfterRestore: true, consecutiveManualRevisionCases: 2,
    privateOnIncomplete: 5, helpRetryVisible: 1 };
}

export function verifyPublicationTechnicalContinuation(available: boolean, settledWithoutResult = false) {
  const run = new CollaborativePublicationModel(false, available ? 2 : 1);
  run.submit(cleanText);
  const previous = run.claimCheck();
  const finish = settledWithoutResult ? run.send({ type: 'SETTLE', intentId: previous.id })
    : run.send({ type: 'WORK_FAILED', intentId: previous.id, fence: previous, code: 'INVALID_TOOL_REQUEST',
      transient: false, reason: '无法修正核检工具参数。' });
  assert(finish.ok);
  assert.equal(run.context.outcome, 'partial');
  const candidate = structuredClone(run.context.candidate);
  const checksUsed = run.context.usage.checks;
  const reply = run.send({ type: 'CONTINUE' });
  assert.deepEqual(run.context.candidate, candidate);
  assert.equal(run.context.usage.checks, checksUsed);
  assert.equal(run.pending('owner').length, 0);
  if (available) {
    assert(reply.ok);
    assert.equal(run.snapshot.value, 'checking');
    assert.equal(run.pending('check').length, 1);
    const next = run.claimCheck();
    assert.notEqual(next.id, previous.id);
    assert.equal(next.payload.publicationReview, true);
    assert.deepEqual(next.payload.artifacts, previous.payload.artifacts);
    assert(!run.review(previous, true).ok);
    assert(run.review(next, true).ok);
    assert.equal(run.context.publishedDelivery?.revision, candidate?.revision);
  } else {
    assert.equal(reply.code, 'CHECK_BUDGET_EXHAUSTED');
    assert.equal(run.context.outcome, 'partial');
    assert.equal(run.pending('check').length, 0);
    run.assertPrivate();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifyPublicationTechnicalContinuation(true);
  verifyPublicationTechnicalContinuation(false);
  verifyPublicationTechnicalContinuation(true, true);
  console.log(JSON.stringify(collaborativePublicationModelGate()));
}
