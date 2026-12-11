import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { persistTask, restoreTask } from '../src/task.machine.js';
import type { Candidate, TaskContext } from '../src/types.js';
import { LocalModel } from './local-model-fixture.js';

export function* sharedCriteriaAfterGoalChange() {
  const model = new LocalModel(input => { input.config.reviewCollaborativeDelivery = true; });
  const oldOwner = model.work;
  const original = oldOwner.payload.acceptanceCriteria;
  assert(original);
  assert(original.some(item => item.text === '测试通过'));
  assert(original.every(item => item.goalVersion === oldOwner.goalVersion));
  assert(!original.some(item => item.sources.some(source => source.kind === 'publication')));
  yield 'prepared';

  const goal = { text: '整理本月回款', constraints: ['仅统计已到账合同'], criteria: ['列出实际到账数'], requiredArtifacts: 0 };
  assert(model.send({ type: 'USER_INPUT', id: 'receipts-goal', text: goal.text, goal }).ok);
  const stale = model.send({ type: 'DELIVER', workId: oldOwner.id, fence: oldOwner, attempt: oldOwner.attempt,
    text: '旧目标的测试结果', artifactIds: [] });
  assert(!stale.ok);
  assert.equal(model.c.candidate?.revision, undefined);
  assert(model.send({ type: 'SETTLE', intentId: oldOwner.id }).ok);
  const pending = model.c.intents.find(work => work.kind === 'owner' && work.status === 'pending' && work.goalVersion === model.c.goalVersion)!;
  assert(pending);
  assert(model.send({ type: 'CLAIM', intentId: pending.id }).ok);
  const owner = model.c.intents.find(work => work.id === pending.id)!;
  const criteria = owner.payload.acceptanceCriteria;
  assert(criteria);
  assert(criteria.some(item => item.text === goal.criteria[0] && item.sources.some(source => source.id === 'receipts-goal')));
  assert(criteria.every(item => item.goalVersion === owner.goalVersion && !original.some(old => old.id === item.id)));
  assert(model.send({ type: 'DELIVER', workId: owner.id, fence: owner, attempt: owner.attempt, text: '实际到账三笔。', artifactIds: [] }).ok);
  yield 'submitted';

  assert.deepEqual(model.c.candidate?.acceptance?.criteria, criteria);
  const check = model.c.intents.find(work => work.kind === 'check' && work.status === 'pending')!;
  assert.deepEqual((check.payload.candidate as Candidate).acceptance?.criteria, criteria);
  assert((check.payload.rawInputs as { id: string; text: string }[]).some(input => input.id === 'receipts-goal' && input.text === goal.text));
  yield 'verified';
}

function oldOwnerAndFrozenCandidateAfterRestore() {
  const model = new LocalModel();
  const old = structuredClone(persistTask(model.snapshot)) as { context: TaskContext };
  const author = old.context.intents.find(work => work.id === model.work.id)!;
  const original = author.payload.acceptanceCriteria;
  delete author.payload.acceptanceCriteria;
  model.snapshot = restoreTask(old);
  assert.deepEqual(model.c, old.context);
  assert(model.send({ type: 'RECOVER', config: model.c.config }).ok);
  assert(model.send({ type: 'CLAIM', intentId: author.id }).ok);
  const restored = model.c.intents.find(work => work.id === author.id)!;
  assert.deepEqual(restored.payload.acceptanceCriteria, original);
  assert(model.send({ type: 'DELIVER', workId: restored.id, fence: restored, attempt: restored.attempt, text: '收到并执行。', artifactIds: [] }).ok);
  const submitted = structuredClone(persistTask(model.snapshot)) as { context: TaskContext };
  delete submitted.context.intents.find(work => work.id === author.id)!.payload.acceptanceCriteria;
  model.snapshot = restoreTask(submitted);
  assert.deepEqual(model.c.candidate?.acceptance?.criteria, original);
  assert.equal(model.c.intents.find(work => work.id === author.id)!.payload.acceptanceCriteria, undefined);
}

function supplementWhileOwnerIsWriting() {
  const model = new LocalModel();
  const original = model.work;
  const text = '另列 30 天以内的款项。';
  assert(model.send({ type: 'USER_INPUT', id: 'payment-window', text }).ok);
  assert(model.send({ type: 'DELIVER', workId: original.id, fence: original, attempt: original.attempt,
    text: '原范围的草稿。', artifactIds: [] }).ok);
  assert.deepEqual(model.c.candidate?.acceptance?.criteria, original.payload.acceptanceCriteria);
  assert(!model.c.intents.some(work => work.kind === 'check'));
  const updated = model.c.intents.find(work => work.kind === 'owner' && work.status === 'pending')!;
  assert(updated.payload.acceptanceCriteria?.some(item => item.text === text && item.sources.some(source => source.id === 'payment-window')));
  assert(model.send({ type: 'CLAIM', intentId: updated.id }).ok);
  const active = model.c.intents.find(work => work.id === updated.id)!;
  assert(model.send({ type: 'DELIVER', workId: active.id, fence: active, attempt: active.attempt, text: '含 30 天内款项。', artifactIds: [] }).ok);
  const check = model.c.intents.find(work => work.kind === 'check' && work.status === 'pending')!;
  assert.deepEqual((check.payload.candidate as Candidate).acceptance?.criteria, updated.payload.acceptanceCriteria);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.deepEqual([...sharedCriteriaAfterGoalChange()], ['prepared', 'submitted', 'verified']);
  supplementWhileOwnerIsWriting();
  oldOwnerAndFrozenCandidateAfterRestore();
  console.log('Shared acceptance criteria verified across goal changes, late deliveries and legacy restoration.');
}
