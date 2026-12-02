import { After, Given, Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import { EvidenceOperationAliasAcceptance } from '../evidence-operation-alias-acceptance.js';
import { assertAliasModelRejected, assertLongCursorModel, preparedAliasModel, prepareLongCursorModel,
  readLongCursorModel, rejectAliasModelPage, type AliasBoundary } from '../evidence-operation-alias-model-fixture.js';
import { toolInputsSchema } from '../../src/model-tool-schema.js';
import type { SpecWorld } from './steps.js';

const live = new WeakMap<SpecWorld, EvidenceOperationAliasAcceptance>();
const model = new WeakMap<SpecWorld, ReturnType<typeof preparedAliasModel>>();
const rejections = new WeakMap<SpecWorld, ReturnType<typeof rejectAliasModelPage>>();
const longCursors = new WeakMap<SpecWorld, ReturnType<typeof prepareLongCursorModel>>();
const longPages = new WeakMap<SpecWorld, ReturnType<typeof readLongCursorModel>>();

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

Given('已获准的保存正文返回了偏移一百万的下一页游标', function (this: SpecWorld) {
  longCursors.set(this, prepareLongCursorModel());
});
When('成员按该游标继续查读原来源', function (this: SpecWorld) {
  const prepared = longCursors.get(this)!;
  const cursor = toolInputsSchema('readEvidence')?.properties?.cursor;
  assert(cursor && typeof cursor === 'object' && typeof cursor.pattern === 'string');
  assert.match(prepared.cursor, new RegExp(cursor.pattern));
  longPages.set(this, readLongCursorModel(prepared));
});
Then('应读到该位置的正文且仍核对来源和页边界', function (this: SpecWorld) {
  assertLongCursorModel(longPages.get(this)!);
});

After(async function (this: SpecWorld) { await live.get(this)?.close(); });
