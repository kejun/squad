import assert from 'node:assert/strict';
import { acceptanceCriteria } from '../src/delivery-acceptance.js';
import { CollaborativePublicationModel } from './collaborative-publication-model-fixture.js';
import { SummaryModel } from './hierarchical-summary-model-fixture.js';
import { MapModel, modelMapIntent } from './map-model-gate-fixture.js';
import { finishPartition } from './owner-result-aggregation-model-fixture.js';

export function handoffModel(path: string) {
  if (path === '普通汇总') return new CollaborativePublicationModel();
  if (path === '分层归并') {
    const run = new SummaryModel(input => { input.config.reviewCollaborativeDelivery = true; });
    run.saveArticles(100);
    run.requestSummary();
    return run;
  }
  assert.equal(path, '分组归并');
  const run = new MapModel(input => {
    input.config.reviewCollaborativeDelivery = true;
    input.config.limits.assists = 20;
  });
  const spec = modelMapIntent();
  spec.decomposition!.partitions[0]!.criterionRefs = ['仅使用公开资料'];
  run.interpret(spec);
  for (const part of run.pending('assistance')) {
    assert(finishPartition(run, run.claim(part), 'x'.repeat(9200)).ok);
  }
  return run;
}

export function verifyHandoff(run: ReturnType<typeof handoffModel>) {
  const criteria = acceptanceCriteria(run.context);
  const publication = criteria.find(item => item.id === 'G1:publication');
  assert(publication);
  if (run instanceof CollaborativePublicationModel) {
    const summary = run.context.intents.find(work => work.kind === 'discussionSummary')!;
    assert.deepEqual(summary.payload.acceptanceCriteria, criteria);
    assert.deepEqual(run.pending('owner')[0]!.payload.acceptanceCriteria, criteria);
    run.submit('本月报含内部执行记录。');
    const check = run.claimCheck();
    assert.deepEqual(run.context.candidate!.acceptance!.criteria, criteria);
    assert(run.review(check, false).ok);
    run.assertRevisionHasMaterials();
    const revision = run.pending('owner')[0]!.payload;
    assert.deepEqual(revision.acceptanceCriteria, criteria);
    assert(run.context.discussion!.summary);
    assert(!Object.hasOwn(revision.discussion as object, 'summary'));
    return;
  }
  const batches = run.pending('assistance');
  assert(batches.length > 1);
  for (const { payload } of batches) {
    if (run instanceof SummaryModel) {
      assert(payload.hierarchicalSummary);
      assert.deepEqual(payload.acceptanceCriteria, [publication]);
    } else {
      assert.equal(payload.resultAggregation, 'group');
      const source = (payload.sources as { partitionId: string }[])[0]!;
      const scoped = criteria.find(item => item.text === '仅使用公开资料');
      assert.deepEqual(payload.acceptanceCriteria, source.partitionId === 'alpha' ? [scoped, publication] : [publication]);
    }
  }
}
