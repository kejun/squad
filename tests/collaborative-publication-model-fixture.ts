import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { assistanceRetryProblem } from '../src/task/assistance.js';
import { publicationIds } from '../src/task/delivery.js';
import type { Intent } from '../src/types.js';
import { MapModel } from './map-model-gate-fixture.js';
import { finishPartition } from './owner-result-aggregation-model-fixture.js';

const internalText = '成员内部执行记录，抓取尝试失败。';
const cleanText = '合成稿说明已知事实和需读者确认的安排。';
const artifactName = 'guide.md';

export class CollaborativePublicationModel extends MapModel {
  constructor(validationRequired = false) {
    super(input => {
      input.config.deliveryReport = 'summary';
      input.config.reviewCollaborativeDelivery = true;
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

  review(work: Intent, pass: boolean) {
    const { candidate } = work.payload as { candidate: NonNullable<MapModel['context']['candidate']> };
    assert(candidate.revision);
    const criteria = candidate.acceptance!.criteria.map(item => pass || !item.id.endsWith(':publication')
      ? { criterionId: item.id, status: 'passed' as const }
      : { criterionId: item.id, status: 'failed' as const, reason: '删除后台执行记录，保留有效来源。' });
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
    assert(revision?.payload.publicationRevision);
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

  assertFinal(text: string) {
    assert.equal(this.context.outcome, 'complete');
    const [id, ...other] = publicationIds(this.context)!;
    assert.equal(other.length, 0);
    const artifact = this.context.artifacts.find(item => item.id === id);
    assert.deepEqual([artifact?.name, artifact?.content], [artifactName, text]);
    assert.equal(this.context.publishedDelivery?.revision, this.context.candidate?.revision);
    assert.equal(this.context.messages.filter(message => message.kind === 'final').length, 1);
    assert(this.context.discussion!.results.every(result => result.answer === internalText));
  }
}

export function collaborativePublicationModelGate() {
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

  const beforeDraft = new CollaborativePublicationModel();
  assert(beforeDraft.send({ type: 'STOP' }).ok);
  beforeDraft.assertStoppedWithoutDraft();

  const helpFailed = new CollaborativePublicationModel();
  helpFailed.failOrdinaryHelp();
  helpFailed.assertPrivateHelpFailure();
  return { approvals: 2, staleRejected: 1, privateOnIncomplete: 5, helpRetryVisible: 1 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(collaborativePublicationModelGate()));
