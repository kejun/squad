import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import { piFixture } from '../pi-fixture.js';
import { PiHandoff } from '../pi-handoff-fixture.js';
import type { SpecWorld } from './steps.js';

const cases = new WeakMap<SpecWorld, PiHandoff>();
function start(world: SpecWorld) {
  const test = new PiHandoff(piFixture(world));
  cases.set(world, test);
  return test;
}
function current(world: SpecWorld) {
  const test = cases.get(world);
  assert(test);
  return test;
}
const crash = { timeout: 30_000 };

Given('消息"M1"已经成功提交并关联任务"T1"', async function (this: SpecWorld) { await start(this).admitOwner(); });
When('客户端使用相同提交身份再次发送"M1"', async function (this: SpecWorld) { await current(this).repeatSubmission(); });
Then('应返回已有提交的状态', function (this: SpecWorld) { current(this).assertOriginal(); });
Then('不应创建第二个逻辑主任务或重复群消息', function (this: SpecWorld) {
  const f = piFixture(this);
  assert.deepEqual(Object.keys(f.store.read(f.room).tasks), [f.task]);
  assert.deepEqual(f.engine.timeline(f.room).map(m => m.id), ['M1']);
});

Given('"H1"的公开消息、派发意图和等待关系已经保存', async function (this: SpecWorld) { await start(this).ask(); });
Given('尚未向"B"提交执行', async function (this: SpecWorld) {
  const f = piFixture(this);
  const [work] = f.engine.pending(f.room, f.task);
  assert(work && work.target === 'B' && work.attempt === 0);
  assert.equal(await f.host.activeTaskId(f.room, f.task, work.id), undefined);
  assert.equal(current(this).calls.length, 1);
});
When('后端在此检查点重启并完成一次恢复调度', async function (this: SpecWorld) { await current(this).dispatch(true); });
Then('应按原请求身份派发"H1"', function (this: SpecWorld) { current(this).assertDispatchedOnce(); });
Then('群中仍只有一条对应求助', function (this: SpecWorld) { current(this).assertRequest(); });
Then('"A"应继续等待同一请求而不丢失关系', function (this: SpecWorld) { current(this).assertWaiting(); });

Given('"B"已接受执行身份为"H1"的协助', crash, async function (this: SpecWorld) {
  const test = start(this);
  await test.ask();
  await test.loseAcknowledgement();
});
Given('派发方尚未保存接受回执', function (this: SpecWorld) { current(this).assertNoAcknowledgement(); });
When('后端重启后使用相同身份补发', async function (this: SpecWorld) { await current(this).resend(); });
Then('应关联已有的逻辑协助执行', function (this: SpecWorld) { current(this).assertSameTask(); });
Then('不应创建第二项逻辑协助', function (this: SpecWorld) { current(this).assertDispatchedOnce(); });

Given('"B"的结果"R1"及待回传意图已经保存', async function (this: SpecWorld) { await start(this).stage(); });
Given('"A"尚未消费结果', function (this: SpecWorld) { current(this).assertUnconsumed(); });
When('后端重启并完成一次恢复调度', async function (this: SpecWorld) {
  const f = piFixture(this);
  await f.reopen();
  await f.recover();
});
Then('"R1"应回传给原任务的"A"', function (this: SpecWorld) { current(this).assertReturned(); });
Then('原任务应获得一次恢复推进', function (this: SpecWorld) { current(this).assertOnce(); });

Given('"A"已消费结果"R1"并恢复原任务', async function (this: SpecWorld) { await start(this).consume(); });
When('同一结果身份"R1"再次送达', function (this: SpecWorld) { current(this).duplicate(); });
Then('应返回已处理状态', function (this: SpecWorld) { assert.equal(current(this).reply.code, 'DUPLICATE_RESULT'); });
Then('不应重复恢复任务、重复公开答复或重复应用黑板变更', function (this: SpecWorld) { current(this).assertUnchanged(); });

Given('"R1"正在推进父任务', async function (this: SpecWorld) { await start(this).stage(); });
When('后端在{string}终止并重新打开存储', crash, async function (this: SpecWorld, point: string) {
  await current(this).interrupt(point);
});
Then('"R1"应显示为{string}且父任务应为{string}', function (this: SpecWorld, result: string, parent: string) {
  current(this).assertBoundary(result, parent);
});
Then('重新投递"R1"应产生且只产生一次有效推进', async function (this: SpecWorld) { await current(this).replay(); });
