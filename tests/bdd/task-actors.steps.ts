import assert from 'node:assert/strict';
import { After, Given, When, Then } from '@cucumber/cucumber';
import { ActorModel, prepareConcurrentActors, prepareStopActor, prepareActorRecovery, prepareDeniedActor, prepareStaleAttemptMessage, oldExecutionCleanup } from '../task-actor-model-fixture.js';
import { ActorIntegration, LateAttemptRace } from '../task-actor-integration-fixture.js';
import { ActorInspector } from '../task-actor-inspector-fixture.js';
import { observeActorCalls } from '../inspector-fixture.js';
import type { SpecWorld } from './steps.js';
interface Case {
  model?: ActorModel; test?: ActorIntegration; inspector?: ActorInspector;
  inspectorResult?: ReturnType<ActorInspector['verify']>; observerCalls?: { starts: number; sends: number };
  concurrentAction?: ReturnType<typeof prepareConcurrentActors>; concurrentResult?: ReturnType<ReturnType<typeof prepareConcurrentActors>>;
  stopAction?: ReturnType<typeof prepareStopActor>; stopResult?: ReturnType<ReturnType<typeof prepareStopActor>>;
  recoveryAction?: ReturnType<typeof prepareActorRecovery>; recoveryResult?: ReturnType<ReturnType<typeof prepareActorRecovery>>;
  deniedAction?: ReturnType<typeof prepareDeniedActor>; deniedResult?: ReturnType<ReturnType<typeof prepareDeniedActor>>;
  late?: ReturnType<typeof prepareStaleAttemptMessage>; lateResult?: ReturnType<ReturnType<typeof prepareStaleAttemptMessage>>;
  race?: LateAttemptRace; modelCleanup?: ReturnType<typeof oldExecutionCleanup>;
}
const cases = new WeakMap<SpecWorld, Case>();
const state = (world: SpecWorld) => { const s = cases.get(world); assert(s); return s; };
After(function (this: SpecWorld) { cases.get(this)?.test?.close(); cases.get(this)?.race?.close(); });
Given('任务有一个待领取的{string}请求', function (this: SpecWorld, name: string) { cases.set(this, { model: new ActorModel(name) }); });
When('任务模型批准领取该请求', function (this: SpecWorld) { state(this).model!.claim(); });
Then('应创建绑定任务版本和本次尝试的执行 actor', function (this: SpecWorld) { assert.equal(state(this).model!.stage(), 'authorized'); });
Then('actor 只在启动许可提交后允许执行且不重复扣额度', function (this: SpecWorld) { state(this).model!.assertCreated(); });
Given('负责人正在执行且后台讨论已派发给两个成员', function (this: SpecWorld) { cases.set(this, { concurrentAction: prepareConcurrentActors() }); });
When('各成员领取和完成自己的讨论请求', function (this: SpecWorld) { state(this).concurrentResult = state(this).concurrentAction!(); });
Then('各执行 actor 应分别推进且负责人执行不被讨论覆盖', function (this: SpecWorld) { const result = state(this).concurrentResult!; assert.equal(result.ownerStageDuringDiscussion, 'running'); assert.equal(result.runningActorCount, 3); });
Then('所有请求共享任务预算和版本校验且讨论只交接一次', function (this: SpecWorld) { const result = state(this).concurrentResult!; assert.equal(result.model.c.discussion!.status, 'delivered'); assert.notEqual(result.duplicateCode, 'OK'); assert.equal(result.ownerCountAfterDuplicate, result.ownerCountBeforeDuplicate); });
Given('一个执行 actor 处于{string}', function (this: SpecWorld, input: string) { cases.set(this, { stopAction: prepareStopActor(input) }); });
When('用户停止任务并处理适用的结算事件', function (this: SpecWorld) { state(this).stopResult = state(this).stopAction!(); });
Then('未启动的请求不得调用适配器且已启动请求应等待可信结算', function (this: SpecWorld) { const result = state(this).stopResult!; assert.equal(result.startAllowed, false); assert.equal(result.beforeSettle, result.timing === '外部效果未知' ? 'uncertain' : result.timing === '领取后尚未启动' ? 'cancelled' : 'cancelling'); });
Then('迟到结果不得创建续办或释放尚未确认的本地操作', function (this: SpecWorld) { const result = state(this).stopResult!; assert.equal(result.ownersAfter, result.ownersBefore); if (result.timing === '外部效果未知') { assert.equal(result.settlementCode, 'LOCAL_OPERATION_PENDING'); assert.equal(result.afterSettle, 'uncertain'); } else { assert.notEqual(result.lateCode, 'OK'); assert.equal(result.outcome, 'stopped'); assert.equal(result.afterSettle, result.timing === '领取后尚未启动' ? 'cancelled' : 'settled'); } });
Given('保存了{string}任务及适用的子 actor', function (this: SpecWorld, input: string) { cases.set(this, { recoveryAction: prepareActorRecovery(input) }); });
When('恢复快照并执行既有恢复规则', function (this: SpecWorld) { state(this).recoveryResult = state(this).recoveryAction!(); });
Then('应保留身份预算历史与结果且恢复本身不执行外部请求', function (this: SpecWorld) { const result = state(this).recoveryResult!; assert.deepEqual(result.restoredUsage, result.beforeUsage); assert.deepEqual(result.restoredGoal, result.beforeGoal); });
Then('旧尝试不得重新启动且安全重试应创建新尝试的 actor', function (this: SpecWorld) { const result = state(this).recoveryResult!; assert.equal(result.oldRestartAllowed, false); assert.notEqual(result.oldStage, 'running'); assert.equal(result.model.stage(), 'running'); assert.equal(result.model.work.status, 'inflight'); });
Given('执行启动请求存在{string}', function (this: SpecWorld, input: string) { cases.set(this, { deniedAction: prepareDeniedActor(input) }); });
When('请求启动该次执行', function (this: SpecWorld) { state(this).deniedResult = state(this).deniedAction!(); });
Then('应拒绝许可且不调用适配器或额外扣额度', function (this: SpecWorld) { const result = state(this).deniedResult!; assert.equal(result.allowed, false); assert.deepEqual(result.afterUsage, result.beforeUsage); });
Given('{string}中已有领取成功但尚未启动的执行 actor', function (this: SpecWorld, backend: string) { const test = new ActorIntegration(backend); cases.set(this, { test }); test.reserve(); });
When('启动许可在提交时发生存储故障', function (this: SpecWorld) { state(this).test!.failPermit(); });
Then('任务与子 actor 的保存状态应全部回滚且不调用适配器', function (this: SpecWorld) { assert.equal(state(this).test!.calls.length, 0); });
Then('重建引擎后只能按恢复规则领取新尝试再执行', async function (this: SpecWorld) { await state(this).test!.recoverPermit(); });
Given('{string}中的任务需要负责人协助和检查', function (this: SpecWorld, backend: string) { cases.set(this, { test: new ActorIntegration(backend) }); });
When('真实执行器处理协助交接并在适用时重试', async function (this: SpecWorld) { await state(this).test!.complete(); });
Then('每次适配器调用都应对应已保存且正在执行的唯一 actor', function (this: SpecWorld) { const test = state(this).test!; assert.equal(test.calls.length, 5); assert.equal(new Set(test.calls.map(work => `${work.id}:${work.attempt}`)).size, 5); for (const work of test.calls) assert(['settled', 'interrupted'].includes(test.engine.executionPhase(test.room, test.task, work)!)); });
Then('任务应完成且原有结果去重预算停止和版本边界保持有效', function (this: SpecWorld) { assert.equal(state(this).test!.context().outcome, 'complete'); });
Given('一个任务已经创建多个执行 actor', function (this: SpecWorld) { cases.set(this, { inspector: new ActorInspector() }); });
When('读取诊断快照并连接 Inspector 观察器', function (this: SpecWorld) {
  const observed = observeActorCalls();
  try { state(this).inspectorResult = state(this).inspector!.verify(); state(this).observerCalls = observed.counts(); }
  finally { observed.restore(); }
});
Then('应提供真实父子关系以及各 actor 的模型身份和当前状态', function (this: SpecWorld) {
  const registrations = state(this).inspectorResult!.registrations;
  const parent = registrations.find(message => JSON.parse(message.definition!).id === 'botTeamTask'); assert(parent);
  const children = registrations.filter(message => JSON.parse(message.definition!).id === 'taskExecution'); assert(children.length >= 4);
  for (const child of children) assert.equal(child.parentId, parent.sessionId);
  assert(children.some(child => child.snapshot?.value === 'settled' && child.snapshot.status === 'done'));
});
Then('观察与快照恢复不得启动执行或向业务存储写入', function (this: SpecWorld) {
  const s = state(this); assert.deepEqual(s.observerCalls, { starts: 0, sends: 0 });
  assert.equal(s.inspectorResult!.after, s.inspectorResult!.before); assert.deepEqual(s.inspectorResult!.errors, []);
});

Given('同一个{string}请求已经在新尝试中执行', function (this: SpecWorld, kind: string) { cases.set(this, { late: prepareStaleAttemptMessage(kind) }); });
When('旧尝试迟到一个{string}消息', function (this: SpecWorld, type: string) { state(this).lateResult = state(this).late!(type); });
Then('应拒绝消息并保留新尝试的执行状态和预算', function (this: SpecWorld) { const result = state(this).lateResult!; assert.equal(result.afterReject.code, 'STALE_ATTEMPT'); assert.equal(result.afterReject.stage, 'running'); assert.equal(result.afterReject.phase, result.beforePhase); assert.deepEqual(result.afterReject.usage, result.beforeUsage); assert.deepEqual(result.afterReject.analyses, result.beforeAnalyses); });
Then('新尝试的有效结果仍能正常结算', function (this: SpecWorld) { const result = state(this).lateResult!; assert.equal(result.completionCode, 'OK'); assert.equal(result.finalStage, 'settled'); });
Given('旧尝试未返回而安全恢复已经启动同一工作的下一次尝试', async function (this: SpecWorld) {
  const race = new LateAttemptRace();
  cases.set(this, { race });
  await race.ready;
});
When('旧尝试迟到结束后用户停止当前任务', async function (this: SpecWorld) { state(this).modelCleanup = oldExecutionCleanup(); await state(this).race!.finish(); });
Then('应只归档旧结果并中止当前尝试的真实外部调用', function (this: SpecWorld) { const s = state(this), result = s.modelCleanup!, race = s.race!; assert.equal(result.oldStage, 'interrupted'); assert.equal(result.staleCode, 'STALE_ATTEMPT'); assert.equal(result.afterStop, 'cancelling'); assert.equal(race.test.engine.executionPhase(race.test.room, race.test.task, race.calls[0]!), 'interrupted'); assert.equal(race.test.engine.executionPhase(race.test.room, race.test.task, race.calls[1]!), 'settled'); });
Then('两次尝试应分别结算且不发布旧结果或创建额外续办', function (this: SpecWorld) { const s = state(this), result = s.modelCleanup!, race = s.race!; assert.equal(result.finalStage, 'settled'); assert.equal(result.outcome, 'stopped'); assert.equal(result.candidate, null); assert.equal(race.calls.length, 2); assert.equal(race.test.context().outcome, 'stopped'); assert.equal(race.test.context().candidate, null); assert(!race.test.context().messages.some(message => message.text.includes('不得发布'))); });
