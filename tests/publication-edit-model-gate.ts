import assert from 'node:assert/strict';
import { persistTask, restoreTask } from '../src/task.machine.js';
import { CollaborativePublicationModel, collaborativePublicationModelGate } from './collaborative-publication-model-fixture.js';
import { handoffModel, verifyHandoff } from './publication-handoff-model-fixture.js';

for (const path of ['普通汇总', '分组归并', '分层归并']) verifyHandoff(handoffModel(path));
collaborativePublicationModelGate();
for (const target of ['text', 'summary', 'file']) {
  const run = new CollaborativePublicationModel();
  run.submit('原稿');
  const candidate = run.context.candidate!;
  const file = candidate.artifactIds[0]!;
  const check = run.claimCheck();
  const affectedFields = [target === 'file' ? file : target];
  const criteriaResults = candidate.acceptance!.criteria.map(({ id }) => id.endsWith(':publication')
    ? { criterionId: id, status: 'failed' as const, reason: '删除执行过程', affectedFields }
    : { criterionId: id, status: 'passed' as const });
  assert(run.send({ type: 'CHECK_RESULT', workId: check.id, attempt: check.attempt, fence: check,
    candidateRevision: candidate.revision!, resultId: 'first', criteriaResults }).ok);
  run.snapshot = restoreTask(structuredClone(persistTask(run.snapshot)));
  const work = run.claim(run.pending('owner')[0]!);
  assert.partialDeepStrictEqual(work.payload.publicationReviewHandoff, { candidateRevision: candidate.revision, criteriaResults });
  assert(run.send({ type: 'DELIVER', workId: work.id, attempt: work.attempt, fence: work,
    text: target === 'text' ? '正文' : candidate.text, ...(target === 'summary' ? { summary: '摘要' } : {}),
    ...(target === 'file' ? { artifactIds: [], artifacts: [{ name: 'guide.md', content: '成稿', replacesArtifactId: file }] }
      : { artifactIds: [file] }) }).ok);
  const current = run.context.candidate!;
  assert.notEqual(current.revision, candidate.revision);
  assert.equal(current.artifactIds[0] === file, target !== 'file');
  assert(!run.context.publishedDelivery);
  assert(run.review(run.claimCheck(), true).ok);
  assert.equal(run.context.outcome, 'complete');
}
console.log('BT_F118–120, BT_F125–127: shared criteria, versioned review handoff and independent check passed');
