import assert from 'node:assert/strict';
import { Given, When, Then } from '@cucumber/cucumber';
import { webRecoveryAcceptance, webRecoveryResumeAcceptance, type RecoveryCase } from '../tool-recovery-acceptance.js';
import { modelRecoveryBound, modelRecoveryExhaustedCheckRestart, modelRecoveryExhaustedRestart, modelRecoveryFailureWithNoBudget, modelRecoveryIndependentRoutes, modelRecoveryRestart, modelRecoveryBoundary, modelRecoveryReservation, preparedRecoveryFeedback, preparedRecoveryReservation } from '../tool-recovery-model-fixture.js';
import { prepareWebExhaustedRestart, webExhaustedRestartAcceptance, webFailureAtBudgetAcceptance } from '../web-read-acceptance.js';
import type { SpecWorld } from './steps.js';
const states = new WeakMap<SpecWorld, { role?: string; boundary?: string; scenario?: RecoveryCase; feedback?: ReturnType<typeof preparedRecoveryFeedback>; reserved?: ReturnType<typeof preparedRecoveryReservation>; result?: Awaited<ReturnType<typeof webRecoveryAcceptance>>; model?: ReturnType<typeof modelRecoveryRestart>; reservation?: ReturnType<typeof modelRecoveryReservation>;
  noBudget?: Awaited<ReturnType<typeof webFailureAtBudgetAcceptance>>;
  checkLimit?: number;
  recovering?: ReturnType<typeof prepareWebExhaustedRestart>;
  recovered?: Awaited<ReturnType<typeof webExhaustedRestartAcceptance>> }>();
const state = (world: SpecWorld) => { let value = states.get(world); if (!value) { value = {}; states.set(world, value); } return value; };
Given('{string}首先选择不适用的网页读取工具且仍有执行额度', function (this: SpecWorld, role: string) { state(this).role = role; state(this).scenario = 'fallback'; });
When('网页读取返回确定失败后成员改用CLI取得目标正文', async function (this: SpecWorld) { state(this).result = await webRecoveryAcceptance(state(this).scenario!, state(this).role); });
Then('应在原工作中交回成功结果且不重派整个工作', function (this: SpecWorld) { assert.equal(state(this).result!.status, 'done'); assert.equal(state(this).result!.failures.length, 1); });
Then('网页调用和后续模型及CLI调用仍按原额度计费', function (this: SpecWorld) { assert.equal(state(this).result!.ordinaryUsed, 5); assert.equal(state(this).result!.retries, 0); });
Given('网页提供方错误含有私有正文和认证信息', function (this: SpecWorld) { state(this).scenario = 'private'; });
When('系统把该已知失败交回成员', async function (this: SpecWorld) { state(this).result = await webRecoveryAcceptance(state(this).scenario!); });
Then('反馈及持久化记录只应包含稳定错误码而没有私有正文', function (this: SpecWorld) { assert.equal(state(this).result!.failures[0]!.code, 'WEB_TOOL_CONVERSION_FAILED'); });
Given('当前工作已记录同一网页路线的两次确定失败', function (this: SpecWorld) { state(this).scenario = 'limit'; });
When('同一网页路线第三次调用仍然失败', async function (this: SpecWorld) { state(this).result = await webRecoveryAcceptance(state(this).scenario!); });
Then('应明确结束当前工作且不发出第四次恢复模型请求', function (this: SpecWorld) { assert.equal(state(this).result!.modelRequests, 3); assert.equal(state(this).result!.cliCalls, 0); });
Then('改变分页位置或重送失败通知不能补回次数', function (this: SpecWorld) {
  assert.equal(new Set(state(this).result!.failures.map(failure => failure.webRoute)).size, 1);
  assert.equal(state(this).result!.failures.length, 3);
});
Given('当前工作已记录一条网页路线的两次确定失败', function (this: SpecWorld) { state(this).scenario = 'independent'; });
When('成员在原工作选择另一条获准的网页路线并遇到确定失败', async function (this: SpecWorld) {
  state(this).model = modelRecoveryIndependentRoutes();
  state(this).result = await webRecoveryAcceptance(state(this).scenario!, '负责人');
});
Then('应分别保留各条路线的失败且允许模型在原额度内继续', function (this: SpecWorld) {
  const { failures, modelRequests, status } = state(this).result!;
  assert.equal(new Set(failures.map(failure => failure.webRoute)).size, 2);
  assert.equal(modelRequests, 5);
  assert.equal(status, 'done');
});
Then('不应增加普通额度或重派整个工作', function (this: SpecWorld) {
  assert.equal(state(this).result!.ordinaryUsed, 9);
  assert.equal(state(this).result!.retries, 0);
});
Given('当前工作已保存一次网页失败恢复反馈', function (this: SpecWorld) { state(this).feedback = preparedRecoveryFeedback(); });
When('服务重启并重复交回相同失败通知', async function (this: SpecWorld) { state(this).model = modelRecoveryRestart(state(this).feedback!); await webRecoveryResumeAcceptance(); });
Then('应保留原记录且恢复次数不重复增加或清零', function (this: SpecWorld) { assert.equal(state(this).model!.c.intents[0]!.toolRecovery?.failures.length, 2); });
Given('网页失败后的工作遇到{string}', function (this: SpecWorld, boundary: string) { state(this).boundary = boundary; });
When('尝试保存网页失败恢复反馈', function (this: SpecWorld) { state(this).model = modelRecoveryBoundary(state(this).boundary!); });
Then('应拒绝恢复且不授权新的模型或工具请求', async function (this: SpecWorld) {
  assert.equal(state(this).model!.c.intents[0]!.toolRecovery, undefined);
  if (state(this).boundary === '网页权限撤销') await webRecoveryAcceptance('fatal-policy');
  if (state(this).boundary === '本地物理效果不明') await webRecoveryAcceptance('uncertain', '负责人');
});
Given('并行分片的网页请求已获准且只剩已承诺后继工作的普通额度', function (this: SpecWorld) { state(this).reserved = preparedRecoveryReservation(); });
When('该请求确定失败且分片尝试继续重选', function (this: SpecWorld) { state(this).reservation = modelRecoveryReservation(state(this).reserved!); });
Then('应保存确定失败并保留后继分片和归并额度', function (this: SpecWorld) {
  assert.equal(state(this).reservation!.context.intents.filter(item => item.toolRecovery).length, 1);
});
Then('应拒绝额外模型请求', function (this: SpecWorld) { assert.equal(state(this).reservation!.context.reply.code, 'DISCUSSION_BUDGET_RESERVED'); });
Given('最后一次普通额度已用于获准的网页请求', function (this: SpecWorld) { state(this).model = modelRecoveryFailureWithNoBudget(); });
When('该请求确定失败且工作尝试继续重选', async function (this: SpecWorld) { state(this).noBudget = await webFailureAtBudgetAcceptance(); });
Then('应保存确定失败且拒绝额外模型请求', function (this: SpecWorld) {
  assert.equal(state(this).model!.c.reply.code, 'BUDGET_EXHAUSTED');
  const { modelRequests, physical, context } = state(this).noBudget!;
  assert.equal(modelRequests, 1);
  assert.equal(physical, 1);
  assert.equal(context.intents[0]!.toolRecovery?.failures[0]?.code, 'WEB_TOOL_UNSUPPORTED_RESOURCE');
  assert.equal(context.usage.ordinary, 2);
});
Given('当前CLI调用已确定失败且成员还有额度', function (this: SpecWorld) { state(this).scenario = 'cli'; });
When('成员依据失败回执选择另一合法CLI调用', async function (this: SpecWorld) { state(this).result = await webRecoveryAcceptance(state(this).scenario!); });
Then('应保留两次独立回执并以实际成功结果继续交付', function (this: SpecWorld) { assert.equal(state(this).result!.cliCalls, 2); assert.equal(state(this).result!.failures.length, 0); });
Given('成员收到网页失败反馈后确认没有合法替代方法', function (this: SpecWorld) { state(this).scenario = 'no-alternative'; });
When('成员明确返回未能取得资料', async function (this: SpecWorld) { state(this).result = await webRecoveryAcceptance(state(this).scenario!); });
Then('应保留失败及缺口且不自动猜测其他工具或执行宿主命令', function (this: SpecWorld) { assert.equal(state(this).result!.modelRequests, 2); assert.equal(state(this).result!.cliCalls, 0); });

Given('负责人已保存阶段成果且同一网页路线连续三次确定失败', function (this: SpecWorld) {
  const model = modelRecoveryBound();
  assert(model.send({ type: 'ARTIFACT', artifact: { id: 'saved-work', name: '背景.md', content: '已经核实的阶段成果' } }).ok);
  state(this).model = model;
});
Given('可执行的普通额度已经用尽', function (this: SpecWorld) {
  const model = state(this).model!;
  model.c.config.limits.ordinary = model.c.usage.ordinary;
});
When('系统结算网页重选用尽的负责人工作', async function (this: SpecWorld) {
  const model = state(this).model!, work = model.work;
  assert(model.send({ type: 'WORK_FAILED', intentId: work.id, attempt: work.attempt, fence: work,
    code: 'TOOL_RECOVERY_EXHAUSTED', reason: '网页重选次数用尽：WEB_TOOL_UNSUPPORTED_RESOURCE', transient: false }).ok);
  if (model.c.usage.ordinary < model.c.config.limits.ordinary) state(this).result = await webRecoveryAcceptance('limit', '负责人');
});
Then('应把失败原因和已有成果立即交给协调员并保留本轮额度边界', function (this: SpecWorld) {
  const model = state(this).model!;
  assert.equal(model.snapshot.value, 'coordinating');
  const coordinator = model.c.intents.find(work => work.kind === 'facilitator' && work.status === 'pending');
  assert(coordinator);
  assert.match(String(coordinator.payload.reason), /WEB_TOOL_UNSUPPORTED_RESOURCE/);
  assert(JSON.stringify(coordinator.payload.artifacts).includes('已经核实的阶段成果'));
  assert.equal(model.c.intents.find(work => work.id === model.work.id)?.toolRecovery?.failures.length, 3);
  assert.equal(model.c.usage.retries, 0);
  assert.equal(state(this).result?.modelRequests, 3);
});
Then('应冻结包含阶段成果和工具失败原因的部分交付', function (this: SpecWorld) {
  const model = state(this).model!;
  assert.equal(model.snapshot.value, 'ended');
  assert.equal(model.c.outcome, 'partial');
  assert(model.c.resilience?.frozen?.artifactIds.includes('saved-work'));
  assert.match(model.c.reason, /WEB_TOOL_UNSUPPORTED_RESOURCE/);
  assert(!model.c.intents.some(work => work.kind === 'facilitator' && work.status === 'pending'));
});

Given('{string}同一网页路线的最终确定失败已保存且工作尚未结算', function (this: SpecWorld, role: string) {
  const context = state(this);
  if (role !== '负责人') context.checkLimit = role === '检查额度用完的检查员' ? 3 : 12;
  context.recovering = prepareWebExhaustedRestart(context.checkLimit);
});
When('服务重启并恢复该工作', async function (this: SpecWorld) {
  const context = state(this);
  if (context.checkLimit === undefined) modelRecoveryExhaustedRestart();
  else modelRecoveryExhaustedCheckRestart(context.checkLimit);
  context.recovered = await webExhaustedRestartAcceptance(context.recovering!);
});
Then('应根据已保存的失败结算工作并保留已有资料', function (this: SpecWorld) {
  const { after, workId } = state(this).recovered!;
  assert.equal(after.intents.find(item => item.id === workId)?.status, 'done');
  assert([after.reason, ...after.messages.map(message => message.text)].some(text => text.includes('WEB_TOOL_UNSUPPORTED_RESOURCE')));
  assert(after.artifacts.some(item => item.id === 'prior' && item.content === '已确认的材料'));
});
Then('不应扣除新的额度或发出模型和网页请求', function (this: SpecWorld) {
  const { before, after, modelRequests, physical } = state(this).recovered!;
  assert.equal(after.usage.ordinary, before.ordinary);
  assert.equal(after.usage.checks, before.checks);
  assert.equal(after.usage.retries, before.retries);
  assert.equal(modelRequests, 0);
  assert.equal(physical, 0);
});
