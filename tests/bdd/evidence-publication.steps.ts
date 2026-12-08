import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { EvidencePublicationAcceptance } from '../evidence-publication-acceptance.js';
import type { SpecWorld } from './steps.js';

const runs = new WeakMap<SpecWorld, EvidencePublicationAcceptance>();
function run(world: SpecWorld) {
  const fixture = runs.get(world);
  assert(fixture);
  return fixture;
}

After(async function (this: SpecWorld) { await runs.get(this)?.close(); });
Given('当前工作区有一份获准查读的长文件和一份单页短文件', async function (this: SpecWorld) {
  runs.set(this, await EvidencePublicationAcceptance.create());
});
When('负责人查读两份文件并在模型服务中断后恢复核对和交付', { timeout: 30_000 }, async function (this: SpecWorld) {
  await run(this).submitAndRecover();
});
Then('恢复后的模型请求应保留短文件和长文件续页并列明未纳入的范围', function (this: SpecWorld) {
  run(this).verifyModelRequests();
});
Then('用户可读取的发布产物应包含来源、版本、原文引用和具体缺口', function (this: SpecWorld) {
  run(this).verifyPublicArtifact();
});
