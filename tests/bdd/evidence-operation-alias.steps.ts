import { After, Given, Then, When } from '@cucumber/cucumber';
import { EvidenceOperationAliasAcceptance } from '../evidence-operation-alias-acceptance.js';
import { assertAliasModelRejected, preparedAliasModel, rejectAliasModelPage, type AliasBoundary } from '../evidence-operation-alias-model-fixture.js';
import type { SpecWorld } from './steps.js';

const live = new WeakMap<SpecWorld, EvidenceOperationAliasAcceptance>();
const model = new WeakMap<SpecWorld, ReturnType<typeof preparedAliasModel>>();
const rejections = new WeakMap<SpecWorld, ReturnType<typeof rejectAliasModelPage>>();

Given('成员已取得一份包含多页正文的授权网页回执', async function (this: SpecWorld) {
  live.set(this, await EvidenceOperationAliasAcceptance.start());
});
When('成员用网页请求 ID 查读首页，再交替用两种身份复读和继续翻页', async function (this: SpecWorld) {
  await live.get(this)!.readPages();
});
Then('应使用同一规范回执和可信游标，且每个不同页只消费一次读取额度', function (this: SpecWorld) {
  live.get(this)!.assertCanonicalPages();
});
Then('不应再次抓取网页', function (this: SpecWorld) {
  live.get(this)!.assertNoFetchReplay();
});

Given('成员持有「{word}」的网页请求 ID', function (this: SpecWorld, boundary: AliasBoundary) {
  model.set(this, preparedAliasModel(boundary));
});
When('成员用该网页请求 ID 查读证据', function (this: SpecWorld) {
  rejections.set(this, rejectAliasModelPage(model.get(this)!));
});
Then('应拒绝查读且不公开正文或消费读取额度', function (this: SpecWorld) {
  assertAliasModelRejected(rejections.get(this)!);
});

After(async function (this: SpecWorld) { await live.get(this)?.close(); });
