import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { ToolLoopRunnerFixture, type CloseoutKind, type EffectKind, type LoopBoundary, type OutputShape, type ProgressKind } from '../tool-loop-runner-fixture.js';
import type { SpecWorld } from './steps.js';

const fixtures = new WeakMap<SpecWorld, ToolLoopRunnerFixture>();
const outputShapes = new WeakMap<SpecWorld, OutputShape>();
const progressKinds = new WeakMap<SpecWorld, ProgressKind>();
const boundaries = new WeakMap<SpecWorld, LoopBoundary>();
const closeouts = new WeakMap<SpecWorld, CloseoutKind>();

function fixture(world: SpecWorld) {
  const active = fixtures.get(world);
  assert(active);
  return active;
}

async function setup(world: SpecWorld, ordinaryLimit?: number) {
  const active = await ToolLoopRunnerFixture.create(ordinaryLimit);
  fixtures.set(world, active);
  return active;
}

After(async function (this: SpecWorld) { await fixtures.get(this)?.close(); });

Given('负责人已取得一个只读工具的成功回执', async function (this: SpecWorld) {
  await (await setup(this)).repeatDiscovery();
});
When('模型以不同对象键顺序和调用目的重复请求同一只读动作', async function (this: SpecWorld) { await fixture(this).complete(); });
Then('同一动作结算两次后应收尾且不再领取该动作', function (this: SpecWorld) {
  fixture(this).assertRepeatedDiscovery(true, ['核对候选工具，理由 1', '核对候选工具，理由 2']);
});

Given('当前工作反复提出「{word}」且回执没有可信进展', async function (this: SpecWorld, kind: EffectKind) {
  await (await setup(this)).repeatCli(kind);
});
When('宿主处理模型的下一次调用', async function (this: SpecWorld) { await fixture(this).complete(); });
Then('同一动作结算三次后应收尾且不得启动第四次', function (this: SpecWorld) { fixture(this).assertRepeatedCli(); });

Given('负责人使用两条工具路线取得无新增覆盖的回执', async function (this: SpecWorld) {
  await (await setup(this)).alternateRoutes();
});
When('模型按相同参数交替请求两种动作共四次', async function (this: SpecWorld) { await fixture(this).complete(); });
Then('宿主应识别 ABAB 并停下两条路线', function (this: SpecWorld) { fixture(this).assertAlternationStopped(); });

Given('工作取得的回执含「{word}」且没有可信进展', async function (this: SpecWorld, shape: OutputShape) {
  outputShapes.set(this, shape);
  await (await setup(this)).changeUnproductiveQueries(shape);
});
When('模型连续请求不同且不交替重现的参数', async function (this: SpecWorld) { await fixture(this).complete(); });
Then('无进展达到八次结算后应仅进入一次收尾', function (this: SpecWorld) {
  const shape = outputShapes.get(this);
  assert(shape);
  fixture(this).assertStalled(shape);
});

Given('当前工作在「{word}」到来前已记录无进展次数', async function (this: SpecWorld, kind: ProgressKind) {
  await (await setup(this)).prepareProgress(kind);
});
When('宿主取得「{word}」', async function (this: SpecWorld, kind: ProgressKind) {
  progressKinds.set(this, kind);
  await fixture(this).continueWithProgress(kind);
});
Then('应允许继续工具工作且重新累计无进展', function (this: SpecWorld) {
  const kind = progressKinds.get(this);
  assert(kind);
  fixture(this).assertContinuedAfterProgress(kind);
});

Given('已触发收尾的工作遇到「{word}」', async function (this: SpecWorld, boundary: LoopBoundary) {
  boundaries.set(this, boundary);
  await (await setup(this)).reachBoundary(boundary);
});
When('系统恢复或继续结算这次工作', async function (this: SpecWorld) {
  const boundary = boundaries.get(this);
  assert(boundary);
  await fixture(this).recoverOrStop(boundary);
});
Then('旧工作应保留进度和收尾额度且拒绝失效请求', function (this: SpecWorld) {
  const boundary = boundaries.get(this);
  assert(boundary);
  fixture(this).assertBoundary(boundary);
});

Given('通用循环已触发收尾且遇到「{word}」', async function (this: SpecWorld, kind: CloseoutKind) {
  closeouts.set(this, kind);
  await (await setup(this, kind === '额度用尽' ? 2 : undefined)).reachBoundary('收尾续跑');
});
When('系统处理该次收尾', async function (this: SpecWorld) {
  const kind = closeouts.get(this);
  assert(kind);
  await fixture(this).finishCloseout(kind);
});
Then('应最多请求一次综合且不重复执行工具或修复协议', function (this: SpecWorld) {
  fixture(this).assertRepeatedDiscovery(closeouts.get(this) !== '额度用尽');
});
