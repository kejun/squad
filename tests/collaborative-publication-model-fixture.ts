import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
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
  return { approvals: 2, staleRejected: 1, privateOnIncomplete: 4 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(collaborativePublicationModelGate()));
