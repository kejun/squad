import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import type { SpecWorld } from './steps.js';
import { assertBeforeRetry, assertInvocationFailure, assertPersistentFailure, assertRecovery, dueProbe,
  initialPending, localInvocationFailure, persistentFailure, recoverThenSucceed, waitForAuthorization,
  type PrerequisiteFixture } from '../read-prerequisite-model-fixture.js';
import type { Intent } from '../../src/types.js';

interface State {
  fixture?: PrerequisiteFixture;
  recovery?: ReturnType<typeof recoverThenSucceed>;
  probe?: Intent;
  failure?: ReturnType<typeof localInvocationFailure>;
}
const states = new WeakMap<SpecWorld, State>();
function state(world: SpecWorld): State {
  const current = states.get(world) ?? {};
  states.set(world, current);
  return current;
}

Given('四片依赖同一未验证语雀读取路径并同时安排了其他读取路径', function (this: SpecWorld) {
  state(this).fixture = initialPending();
});
When('首片的可信宿主结果报告设备授权待定', function (this: SpecWorld) {
  waitForAuthorization(state(this).fixture!);
});
Then('同路径只应发出一个初始读取', function (this: SpecWorld) {
  const { model, first } = state(this).fixture!;
  assert.equal(model.samePathAssignments.length, 1);
  assert.equal(model.phaseOf(first).localOperations!.length, 1);
});
Then('到期前不得重试同路径且其他路径继续执行', function (this: SpecWorld) {
  assertBeforeRetry(state(this).fixture!);
});
When('补试时间到达', function (this: SpecWorld) {
  state(this).probe = dueProbe(state(this).fixture!);
});
Then('调度器只应放行一个同路径补试', function (this: SpecWorld) {
  const { fixture, probe } = state(this);
  assert.deepEqual(fixture!.model.samePathAssignments.map(item => item.workId), [probe!.id]);
  assert.equal(fixture!.model.ready.filter(work => work.kind === 'assistance').length, 0);
});

Given('同一语雀读取路径正在延迟补试且已有分片结果', function (this: SpecWorld) {
  const fixture = initialPending();
  waitForAuthorization(fixture);
  fixture.model.complete(fixture.separate, '已完成的其他账号结果');
  state(this).fixture = fixture;
});
When('任务从持久化等待状态恢复并在原时间确认授权就绪', function (this: SpecWorld) {
  state(this).recovery = recoverThenSucceed(state(this).fixture!);
});
Then('系统只应继续未完成分片', function (this: SpecWorld) {
  const { model } = state(this).fixture!;
  assert.deepEqual(model.ready.map(work => (work.payload.partition as { id: string }).id).sort(), ['part-2', 'part-3', 'part-4']);
});
Then('应保留已保存结果、原截止时间和已计额度', function (this: SpecWorld) {
  const { fixture, recovery } = state(this);
  assertRecovery(fixture!, recovery!);
});

Given('一个分片的语雀读取出现{string}', function (this: SpecWorld, outcome: string) {
  state(this).failure = localInvocationFailure(outcome);
});
When('调度器核对该分片的已结算结果', function (this: SpecWorld) {
  assert(state(this).failure!.model.send({ type: 'ACTIVITY', text: '核对已结算结果' }).ok);
});
Then('系统应按原调用反馈用法或权限且其余分片可继续', function (this: SpecWorld) {
  assertInvocationFailure(state(this).failure!);
});

Given('同一语雀读取路径已经安排了到期后的唯一补试', function (this: SpecWorld) {
  const fixture = initialPending();
  waitForAuthorization(fixture);
  state(this).fixture = fixture;
});
When('该补试的可信结果仍报告设备授权待定', function (this: SpecWorld) {
  persistentFailure(state(this).fixture!);
});
Then('同路径未完成分片应报告设备授权缺口', function (this: SpecWorld) {
  assertPersistentFailure(state(this).fixture!);
});
Then('系统不得发起第二次自动补试', function (this: SpecWorld) {
  const { model } = state(this).fixture!;
  model.sequence += 20_000;
  assert.equal(model.ready.filter(work => work.kind === 'assistance').length, 0);
});
