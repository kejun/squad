import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { publicationIds } from '../../src/task/delivery.js';
import { CollaborativePublicationModel } from '../collaborative-publication-model-fixture.js';
import { InputIntentFixture, intentConfig } from '../input-intent-fixture.js';
import { mapIntent } from '../map-reduce-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

const privateNotes = '后台分工与内部执行日志。';
const combined = '用甲乙来源的实际发现整理的成稿。';
const guide = { name: 'guide.md', content: combined };
const fixtures = new WeakMap<SpecWorld, InputIntentFixture>();
const models = new WeakMap<SpecWorld, CollaborativePublicationModel>();
const fixture = (world: SpecWorld) => fixtures.get(world)!;
const model = (world: SpecWorld) => models.get(world)!;

Given('启用协作成稿核检且主笔尚未提交候选稿', function (this: SpecWorld) {
  models.set(this, new CollaborativePublicationModel());
});

When('该协作任务停止', function (this: SpecWorld) {
  assert(model(this).send({ type: 'STOP' }).ok);
});

Then('群聊应提示尚无成稿且后台仍保留执行记录', function (this: SpecWorld) {
  model(this).assertStoppedWithoutDraft();
});

When('普通协助已提交但执行失败', function (this: SpecWorld) {
  model(this).failOrdinaryHelp();
});

Then('群聊应显示请求状态和原重试入口，后台应保留实际分工与失败原因', function (this: SpecWorld) {
  model(this).assertPrivateHelpFailure();
});

After(function (this: SpecWorld) { fixtures.get(this)?.close(); });

Given('启用协作成稿核检且两个成员已交回实际材料', async function (this: SpecWorld) {
  const run = new InputIntentFixture({ ...intentConfig(), deliveryReport: 'summary', reviewCollaborativeDelivery: true }, true);
  fixtures.set(this, run);
  run.response = ({ kind }) => kind === 'interpretation' ? modelResponse({ type: 'interpretation', spec: mapIntent() })
    : modelResponse({ type: 'answer', text: privateNotes, status: 'success', artifacts: [{ name: 'notes.md', content: privateNotes }] });
  assert(run.submit('分别核对甲乙两份公开资料并汇总成稿').ok);
  for (const kind of ['interpretation', 'assistance', 'assistance', 'discussionSummary']) {
    assert(await run.run());
    assert.equal(run.requests.at(-1)?.kind, kind);
  }
});

When('主笔提交带有中间材料引用的合成稿', async function (this: SpecWorld) {
  const run = fixture(this);
  const artifactIds = run.context().discussion!.results.flatMap(result => result.artifactIds);
  run.response = () => modelResponse({ type: 'deliver', text: combined, summary: '已整理甲乙发现。', artifactIds, artifacts: [guide] });
  assert(await run.run());
});

Then('群聊应等待独立核检，核检可查读后台成员材料', function (this: SpecWorld) {
  const run = fixture(this);
  const work = run.engine.pending(run.room, run.task).find(item => item.kind === 'check')!;
  assert.equal(run.view().phase, 'checking');
  assert.deepEqual(publicationIds(run.context()), []);
  assert.equal((work.payload.reviewRecords as unknown[]).length, 2);
});

When('独立核检确认当前成稿通过', async function (this: SpecWorld) {
  const run = fixture(this);
  run.response = request => {
    assert.equal(request.kind, 'check');
    assert.equal((request.context.candidate as { summary: string }).summary, '已整理甲乙发现。');
    assert.deepEqual((request.context.artifacts as { name: string }[]).map(item => item.name), [guide.name]);
    assert.match(request.messages[0]!.content, /checking the exact candidate before publication/);
    return modelResponse({ type: 'check', criteriaResults: (request.context.requirements as { id: string }[])
      .map(({ id }) => ({ criterionId: id, status: 'passed' })) });
  };
  assert(await run.run());
});

Then('群聊只发布该版本的合成稿，原始成员材料与执行过程仍可追溯', function (this: SpecWorld) {
  const run = fixture(this);
  const context = run.context();
  assert.equal(context.outcome, 'complete');
  const selected = new Set(publicationIds(context));
  assert.deepEqual(context.artifacts.filter(item => selected.has(item.id)).map(({ name, content }) => ({ name, content })), [guide]);
  assert(context.discussion!.results.every(result => result.answer === privateNotes));
  assert(!context.messages.some(message => (message.detailText ?? message.text).includes(privateNotes)));
});

Given('启用协作成稿核检且当前候选正文含成员分工和执行记录', function (this: SpecWorld) {
  const run = new CollaborativePublicationModel();
  models.set(this, run);
  run.submit(privateNotes);
});

When('核检指出当前稿件包含内部执行过程', function (this: SpecWorld) {
  const run = model(this);
  assert(run.review(run.claimCheck(), false).ok);
});

Then('原稿和核检意见应保留在后台并安排主笔修订', function (this: SpecWorld) {
  const run = model(this);
  run.assertPrivate();
  assert.match(String(run.pending('owner')[0]!.payload.previousBlocker), /删除后台执行记录/);
});

When('主笔交回修订稿且旧核检结果迟到', function (this: SpecWorld) {
  const run = model(this);
  const old = run.context.intents.find(item => item.kind === 'check')!;
  run.submit(combined);
  assert(!run.review(old, true).ok);
  run.assertPrivate();
});

Then('只有针对新版本的通过结果能够发布修订稿', function (this: SpecWorld) {
  const run = model(this);
  assert(run.review(run.claimCheck(), true).ok);
  run.assertFinal(combined);
});

When('核检在「{word}」下结束', function (this: SpecWorld, result: string) {
  const run = model(this);
  const work = run.claimCheck();
  if (result === '核检工作丢失') assert(run.send({ type: 'SETTLE', intentId: work.id, attempt: work.attempt }).ok);
  else if (result === '用户停止') assert(run.send({ type: 'STOP' }).ok);
  else {
    assert.equal(result, '修订后仍未通过');
    assert(run.review(work, false).ok);
    run.submit(privateNotes);
    assert(run.review(run.claimCheck(), false).ok);
  }
});

Then('前台应说明核检尚未通过，后台应保留候选和记录', function (this: SpecWorld) {
  const run = model(this);
  run.assertPrivate();
  assert.notEqual(run.context.outcome, 'complete');
  assert.match(run.context.messages.at(-1)!.text, /尚未通过发布核检/);
  assert(run.context.candidate && run.context.resilience?.frozen);
});

Given('协作成稿需要核检且用户所要求的实际验证还未完成', function (this: SpecWorld) {
  const run = new CollaborativePublicationModel(true);
  models.set(this, run);
  run.submit(combined);
});

When('核检员称所有判据通过', function (this: SpecWorld) {
  const run = model(this);
  assert(run.review(run.claimCheck(), true).ok);
});

Then('群聊应提示尚未通过发布核检，保留后台候选和记录', function (this: SpecWorld) {
  const run = model(this);
  run.assertPrivate();
  assert.equal(run.context.candidate?.deliveryIssue?.code, 'CHECK_VERIFICATION_UNCONFIRMED');
  assert.match(run.context.messages.at(-1)!.text, /尚未通过发布核检/);
});
