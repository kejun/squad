import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { AcceptanceCriterion } from '../../src/delivery-acceptance.js';
import { publicationIds } from '../../src/task/delivery.js';
import { InputIntentFixture, intentConfig } from '../input-intent-fixture.js';
import { mapIntent } from '../map-reduce-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import { publicationRepairModel, resumePublicationRepair, beginRevisionHandoff, transferRevision, assertRevisionHandoff, rejectAfterHandoff } from '../publication-repair-limit-model-fixture.js';
import type { SpecWorld } from './steps.js';

const draft = '执行 CLI 命令，退出码 0。';
const runs = new WeakMap<SpecWorld, InputIntentFixture>();
const models = new WeakMap<SpecWorld, ReturnType<typeof publicationRepairModel>>();

Given('月报主笔已收到删除内部取证过程的返工要求', async function (this: SpecWorld) {
  const run = new InputIntentFixture({ ...intentConfig({ ordinary: 40, checks: 6, retries: 30 }),
    deliveryReport: 'summary', reviewCollaborativeDelivery: true }, true);
  runs.set(this, run);
  const goal = '请汇总两份周报，给负责人一份业务进展月报。';
  assert(run.submit(goal).ok);
  run.response = ({ kind, context }) => {
    if (kind === 'interpretation') return modelResponse({ type: 'interpretation', spec: { ...mapIntent(), objective: goal } });
    if (kind === 'owner') return modelResponse({ type: 'deliver', text: draft, summary: '月报', artifactIds: [] });
    if (kind === 'check') return modelResponse({ type: 'check', criteriaResults: (context.requirements as AcceptanceCriterion[])
      .map(({ id }) => id.endsWith(':publication') ? { criterionId: id, status: 'failed', reason: '删除 CLI 命令和退出码。' }
        : { criterionId: id, status: 'passed' }) });
    return modelResponse({ type: 'answer', status: 'success', text: '本月已上线两项功能。' });
  };
  for (const kind of ['interpretation', 'assistance', 'assistance', 'discussionSummary', 'owner', 'check']) {
    assert(await run.run());
    assert.equal(run.requests.at(-1)?.kind, kind);
  }
  assert(run.context().intents.some(item => item.status === 'pending' && item.payload.publicationRevision));
  run.requests.length = 0;
});

When('模型准备在连续十八次修订中写入核检处理过程', async function (this: SpecWorld) {
  const run = runs.get(this)!;
  run.response = undefined;
  run.replies = Array.from({ length: 18 }, (_, i) =>
    ({ type: 'deliver', text: `已按核检意见修订，第${i + 1}版。`, summary: '月报', artifactIds: [] }));
  assert(await run.run());
});

When('修订中两个不同字段交替校验失败', async function (this: SpecWorld) {
  const run = runs.get(this)!;
  run.response = () => modelResponse({ type: 'deliver',
    text: run.requests.length % 2 ? '本月已上线两项功能。' : null, artifactIds: run.requests.length % 2 ? null : [] });
  assert(await run.run());
});

function assertStopped(run: InputIntentFixture, count: number) {
  assert.equal(run.requests.length, count);
  assert.equal(run.view().phase, 'ended');
  const context = run.context();
  const revision = context.intents.find(item => item.payload.publicationRevision)!;
  assert.equal(revision.status, 'done');
  assert.equal(revision.requestCount, count);
  assert.equal(revision.outputRepair!.count, count - 1);
  assert.equal(revision.outputRepair!.publication!.totalFailures, count);
  assert.equal(context.candidate!.text, draft);
  assert.equal(context.candidate!.deliveryIssue?.code, 'PUBLICATION_REPAIR_EXHAUSTED');
  assert.deepEqual(publicationIds(context), []);
  assert(!context.publishedDelivery);
  const finals = context.messages.filter(message => message.kind === 'final');
  assert.equal(finals.length, 1);
  assert(!finals[0]!.artifactIds?.length);
  assert(!JSON.stringify(finals).includes('退出码'));
  assert.deepEqual(run.engine.pending(run.room, run.task), []);
  return revision.outputRepair!.publication!;
}

Then('系统只请求三次修订并保留未通过的月报', function (this: SpecWorld) {
  const run = runs.get(this)!;
  assert.equal(run.replies.length, 15);
  const repair = assertStopped(run, 3);
  assert.equal(repair.consecutiveFailures, 3);
  assert.equal(repair.rule, 'publication_review_reply');
  assert.deepEqual(repair.invalidFields, ['text']);
});

Then('用户应看到停止自动纠错的原因而不收到未通过的稿件', function (this: SpecWorld) {
  const run = runs.get(this)!;
  run.reopen();
  assertStopped(run, 3);
  assert.match(run.context().messages.at(-1)!.text, /校验失败.*已停止自动纠错/);
});

Then('第五次校验失败后不再请求生成且未通过的月报不发布', function (this: SpecWorld) {
  const repair = assertStopped(runs.get(this)!, 5);
  assert.equal(repair.consecutiveFailures, 1);
  assert.deepEqual(repair.invalidFields, ['artifactIds']);
});

Given('发布修订已经连续两次在相同字段校验失败', function (this: SpecWorld) {
  const model = publicationRepairModel();
  models.set(this, model);
  for (let i = 0; i < 2; i++) {
    model.consume();
    assert(model.fail('text').ok);
  }
});

When(/^修订经历「([^」]+)」后再次在相同字段校验失败$/, function (this: SpecWorld, interruption: string) {
  resumePublicationRepair(models.get(this)!, interruption);
});

Then('错误记录应累计三次且停止自动纠错', function (this: SpecWorld) {
  const { current, run } = models.get(this)!;
  const repair = current().outputRepair!.publication!;
  assert.equal(repair.consecutiveFailures, 3);
  assert.equal(repair.totalFailures, 3);
  assert.equal(run.snapshot.value, 'ended');
  run.assertPrivate();
});

Given('发布修订仅余一次重试额度', function (this: SpecWorld) {
  models.set(this, publicationRepairModel(1));
});

When('修订中不同字段先后校验失败', function (this: SpecWorld) {
  const { fail, consume } = models.get(this)!;
  consume(); assert(fail('text').ok);
  consume(); assert.equal(fail('summary').code, 'OUTPUT_REPAIR_EXHAUSTED');
});

Then('仅第一次错误能获得重试许可且不能绕过核检', function (this: SpecWorld) {
  const { current, run } = models.get(this)!;
  assert.equal(current().outputRepair!.count, 1);
  assert.equal(run.context.usage.retries, run.context.config.limits.retries);
  run.assertPrivate();
});

After({ tags: '@BT_F121 or @BT_F122' }, function (this: SpecWorld) { runs.get(this)?.close(); });

const handoffs = new WeakMap<SpecWorld, ReturnType<typeof beginRevisionHandoff>>();

Given(/^主笔在「(自动返工|用户继续)」中已连续两次提交同类错误$/, function (this: SpecWorld, mode: string) {
  handoffs.set(this, beginRevisionHandoff(mode === '用户继续'));
});

When(/^主笔「(求助成员|保存阶段成果)」后继续处理原候选$/, function (this: SpecWorld, activity: string) {
  transferRevision(handoffs.get(this)!, activity === '求助成员');
});

Then('主笔应保留同一核检要求和修订范围且不再收到原汇总建议', function (this: SpecWorld) {
  assertRevisionHandoff(handoffs.get(this)!);
});

Then('第三次同类错误应停止纠错并保留原候选', function (this: SpecWorld) {
  rejectAfterHandoff(handoffs.get(this)!);
});
