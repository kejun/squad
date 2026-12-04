import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { SpecWorld } from './steps.js';
import { RuntimeStageFixture } from '../runtime-stage-acceptance.js';
import { SharedBehaviorFixture } from '../shared-agent-behavior-acceptance.js';
import {
  assertExplorationProtocol, assertExplorationRoleScope, assertIsolatedPartition, assertNoExplorationPipeline,
  assertOriginalHandoff, assertSelectiveDelivery, assertSelectiveRevision, assertSimpleDelivery,
  executeExplorationRole, executeIsolatedExploration, explorationEvidence, finishRevisedExploration,
  prepareExplorationRole, prepareIsolatedExploration, prepareRevisedExploration, prepareSimpleExploration,
  replaceAndReopen, simpleTable, type ExplorationRoleCase, type IsolatedExplorationCase, type RevisedExplorationCase,
} from '../owner-exploration-acceptance.js';

interface State {
  fixture: RuntimeStageFixture | SharedBehaviorFixture;
  role?: ExplorationRoleCase;
  isolated?: IsolatedExplorationCase;
  revised?: RevisedExplorationCase;
}
const states = new WeakMap<SpecWorld, State>();
const timeout = { timeout: 25_000 };
function state(world: SpecWorld) { const value = states.get(world); assert(value); return value; }
function runtime(world: SpecWorld) { const fixture = state(world).fixture; assert(fixture instanceof RuntimeStageFixture); return fixture; }

After(async function (this: SpecWorld) {
  const current = states.get(this);
  if (!current) return;
  try {
    const c = current.fixture.context();
    await this.attach(JSON.stringify(explorationEvidence(current.fixture.requests,
      { outcome: c.outcome, usage: c.usage, stages: c.stages, deliveryReport: c.config.deliveryReport })), 'application/json');
  } finally { await current.fixture.close(); }
});

Given('已保存一个{string}的待执行工作', timeout, async function (this: SpecWorld, mode: string) {
  const role = await prepareExplorationRole(mode);
  states.set(this, { fixture: role.fixture, role });
});
When('默认适配器执行该工作并记录实际模型请求', timeout, async function (this: SpecWorld) {
  await executeExplorationRole(state(this).role!);
});
Then('只有负责人的请求应要求按需比较替代解释', function (this: SpecWorld) {
  assertExplorationRoleScope(state(this).role!);
});
Then('请求应保留角色原协议及事实停止和额度边界', function (this: SpecWorld) {
  assertExplorationProtocol(state(this).role!);
});

Given('当前任务只有材料完整且明确的两列表格整理要求', timeout, async function (this: SpecWorld) {
  states.set(this, { fixture: await prepareSimpleExploration() });
});
When('负责人直接提交符合原协议的最终表格', timeout, async function (this: SpecWorld) {
  await runtime(this).runOwner({ type: 'deliver', text: simpleTable, artifactIds: [] });
});
Then('系统应只发出一次负责人请求并交付表格', function (this: SpecWorld) { assertSimpleDelivery(runtime(this)); });
Then('不应新增阶段分片或最终模型检查', function (this: SpecWorld) { assertNoExplorationPipeline(runtime(this)); });

Given('当前已保存共同事实且两个成员处理三个独立调查', timeout, async function (this: SpecWorld) {
  const isolated = await prepareIsolatedExploration();
  states.set(this, { fixture: isolated.fixture, isolated });
});
When('第一片返回独有结论后空闲成员领取第三片并完成归并', timeout, async function (this: SpecWorld) {
  await executeIsolatedExploration(state(this).isolated!);
});
Then('第三片只能收到指定共同材料及自己的调查任务', function (this: SpecWorld) {
  assertIsolatedPartition(state(this).isolated!);
});
Then('负责人接续应能读取每个分片的原始结论及来源', function (this: SpecWorld) {
  assertOriginalHandoff(state(this).isolated!);
});

Given('已保存待核对的旧解释依赖结论及独立成果', timeout, async function (this: SpecWorld) {
  const revised = await prepareRevisedExploration();
  states.set(this, { fixture: revised.fixture, revised });
});
When('负责人依据反证替换旧解释并重开同一个任务', timeout, async function (this: SpecWorld) {
  await replaceAndReopen(state(this).revised!);
});
When('负责人仅重算依赖结论并提交最终结果', timeout, async function (this: SpecWorld) {
  await finishRevisedExploration(state(this).revised!);
});
Then('旧解释及依赖结论应失效而独立成果继续可用', function (this: SpecWorld) {
  assertSelectiveRevision(state(this).revised!);
});
Then('负责人应只补受影响结论并沿用原独立成果交付', function (this: SpecWorld) {
  assertSelectiveDelivery(state(this).revised!);
});
