import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { DeferredToolAdmissionFixture } from '../deferred-tool-admission-fixture.js';
import type { SpecWorld } from './steps.js';

const fixtures = new WeakMap<SpecWorld, DeferredToolAdmissionFixture>();
const fixture = (world: SpecWorld) => { const current = fixtures.get(world); assert(current); return current; };
async function begin(world: SpecWorld, needsSecondApproval = false) {
  const current = new DeferredToolAdmissionFixture();
  fixtures.set(world, current);
  await current.startParallel(needsSecondApproval);
  return current;
}

After(async function (this: SpecWorld) { await fixtures.get(this)?.shutdown(); });
Given('两个分片已并发运行且一个分片有待批的宿主命令、另一个已有查读结果', async function (this: SpecWorld) { await begin(this); });
Given('已有查读结果的分片正在等待宿主审批才能执行下一次工具调用', async function (this: SpecWorld) {
  const current = await begin(this);
  await current.attemptTool();
  current.assertStillWaiting();
});
When('另一个分片请求新工具而遇到该审批门', async function (this: SpecWorld) { await fixture(this).attemptTool(); });
Then('原分片和执行尝试应保留且调用尚未执行', function (this: SpecWorld) { fixture(this).assertStillWaiting(); });
Then('等待应保留已有结果且不产生请求用量、重试用量或分片失败', function (this: SpecWorld) { fixture(this).assertNoWaitCosts(); });
When('人类发送普通回复并提交失效的审批决定', async function (this: SpecWorld) { await fixture(this).unrelatedDecisions(); });
Then('宿主命令和等待分片的工具调用仍不得执行', function (this: SpecWorld) { fixture(this).assertNoConsent(); });
Given('已有查读结果的分片正在等两个独立的宿主审批才能执行下一次工具调用', async function (this: SpecWorld) {
  const current = await begin(this, true);
  await current.attemptTool();
  current.assertStillWaiting();
});
When('人类批准第一个宿主命令', function (this: SpecWorld) { fixture(this).approve(); });
Then('分片应继续等剩余审批且不增加用量或执行调用', async function (this: SpecWorld) {
  await fixture(this).assertWaitingOnSecondApproval();
});
When('人类批准最后一个待处理的宿主命令', function (this: SpecWorld) { fixture(this).approve(1); });
Then('等待分片应以原工作、原尝试、原调用身份继续且只调用一次工具', async function (this: SpecWorld) { await fixture(this).assertResumed(); });
When('等待中发生{string}且人类提交原宿主审批', async function (this: SpecWorld, boundary: string) {
  await fixture(this).invalidateAndTryLateApproval(boundary);
});
Then('原待办调用不得执行且已取得结果应保留', function (this: SpecWorld) { fixture(this).assertNoLateEffects(); });
Then('等待不得自动延长原处理窗口', function (this: SpecWorld) { fixture(this).assertWindowUnchanged(); });

When('本次工具请求超时但原分片及处理窗口仍然有效', async function (this: SpecWorld) {
  await fixture(this).expireToolRequest();
});
Then('原分片应继续等待审批且不增加用量或产生分片失败', function (this: SpecWorld) {
  const current = fixture(this);
  current.assertStillWaiting();
  current.assertNoWaitCosts();
});
When('人类批准这条待处理的宿主命令', function (this: SpecWorld) { fixture(this).approve(); });
Then('已超时的工具调用不得执行且已取得结果应保留', async function (this: SpecWorld) {
  await fixture(this).assertExpiredToolDidNotResume();
});
