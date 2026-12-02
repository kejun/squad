import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { SpecWorld } from './steps.js';
import { PartitionToolRecoveryAcceptance } from '../partition-tool-recovery-acceptance.js';
import { applyPartitionRecovery, assertBoundary, assertPartitionEvidence, assertPartitionFailed, deliverBoundary, finishPartitionRecovery,
  partitionRecoveryModel, type PartitionRecoveryModelCase } from '../partition-tool-recovery-model.fixture.js';

const models = new WeakMap<SpecWorld, PartitionRecoveryModelCase>();
const integrations = new WeakMap<SpecWorld, PartitionToolRecoveryAcceptance[]>();
const boundaryReplies = new WeakMap<SpecWorld, ReturnType<typeof deliverBoundary>>();
const model = (world: SpecWorld) => { const scenario = models.get(world); assert(scenario); return scenario; };
const fixtures = (world: SpecWorld) => { const setups = integrations.get(world); assert(setups); return setups; };

After(async function (this: SpecWorld) {
  for (const fixture of integrations.get(this) ?? []) await fixture.shutdown();
});
Given('当前分片已保存两份可核对正文并用完同一网页路线的两次重选机会', async function (this: SpecWorld) {
  models.set(this, partitionRecoveryModel());
  const setups = [new PartitionToolRecoveryAcceptance(false), new PartitionToolRecoveryAcceptance(true)];
  integrations.set(this, setups);
  for (const fixture of setups) await fixture.prepare();
});
When('当前分片再次遇到同类确定的网页失败', async function (this: SpecWorld) {
  applyPartitionRecovery(model(this));
  for (const fixture of fixtures(this)) await fixture.exhaust();
});
Then('原分片应按部分完成交回已保存内容及来源并标明缺口', function (this: SpecWorld) {
  assertPartitionEvidence(model(this));
  for (const fixture of fixtures(this)) fixture.assertPartial();
});
Then('不应增加额外重选、模型请求或工具执行且既有成果应交给归并', async function (this: SpecWorld) {
  finishPartitionRecovery(model(this));
  for (const fixture of fixtures(this)) await fixture.assertHandoff();
});
Given('当前分片仅有{string}且已用完同一网页路线的两次重选机会', function (this: SpecWorld, material: string) {
  models.set(this, partitionRecoveryModel(material));
});
When('系统结算该分片再次确定失败的网页工具', function (this: SpecWorld) { applyPartitionRecovery(model(this)); });
Then('应保留分片原失败原因且不向归并交付这些素材', function (this: SpecWorld) { assertPartitionFailed(model(this)); });
Given('当前分片有合法正文且已用完同一网页路线的两次重选机会', function (this: SpecWorld) {
  models.set(this, partitionRecoveryModel());
});
When('分片结算遇到{string}', function (this: SpecWorld, boundary: string) {
  boundaryReplies.set(this, deliverBoundary(model(this), boundary));
});
Then('应保留原{string}且不得把可核对的正文变成该分片的交付', function (this: SpecWorld, outcome: string) {
  const reply = boundaryReplies.get(this);
  assert(reply);
  assertBoundary(model(this), outcome, reply);
});
