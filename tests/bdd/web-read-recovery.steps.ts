import assert from 'node:assert/strict';
import { After, Given, When, Then } from '@cucumber/cucumber';
import { prepareWebPage, prepareWebPageAuthorization, runWebPage, webHttpDenialAcceptance, webPageAuthorizationAcceptance } from '../web-read-acceptance.js';
import type { SpecWorld } from './steps.js';

const states = new WeakMap<SpecWorld, {
  page?: Awaited<ReturnType<typeof prepareWebPage>>;
  authorizationSetup?: Awaited<ReturnType<typeof prepareWebPageAuthorization>>;
  result?: Awaited<ReturnType<typeof runWebPage>>;
  authorization?: Awaited<ReturnType<typeof webPageAuthorizationAcceptance>>;
  denial?: { status: 401 | 403; type: string };
  denied?: Awaited<ReturnType<typeof webHttpDenialAcceptance>>;
}>();
const state = (world: SpecWorld) => {
  const existing = states.get(world);
  if (existing) return existing;
  const fresh = {};
  states.set(world, fresh);
  return states.get(world)!;
};

After(async function (this: SpecWorld) {
  const prepared = states.get(this);
  prepared?.page?.resume();
  await prepared?.page?.running;
  prepared?.authorizationSetup?.f.close();
});
Given('当前工作已经保存匹配网址和读取格式的完整网页快照', async function (this: SpecWorld) { state(this).page = await prepareWebPage(); });
When('成员用返回的偏移量续读后重新请求第一页', async function (this: SpecWorld) {
  state(this).result = await runWebPage(state(this).page!);
});
Then('续页应来自原快照且不发出 HTTP 请求', function (this: SpecWorld) {
  const { first, next, previous, physical } = state(this).result!;
  assert(first && first.text?.includes('ABCDEFGH'));
  assert(next && next.text?.includes('abcdefgh'));
  assert.equal(first.hostEvidence?.evidenceId, next.hostEvidence?.evidenceId);
  assert.equal(previous?.bodyIncluded, false);
  assert.equal(previous?.nextOffset, 16);
  assert.equal(physical, 2);
});
Then('重新请求第一页应重新联网并反映新的网页内容', function (this: SpecWorld) {
  const { first, latest, receipts } = state(this).result!;
  assert(latest && latest.text?.includes('QRSTUVWX'));
  assert.notEqual(first?.hostEvidence?.evidenceId, latest.hostEvidence?.evidenceId);
  assert.deepEqual(receipts.map(receipt => receipt.content), ['ABCDEFGHabcdefgh12345678', 'QRSTUVWXqrstuvwx87654321']);
});

Given('另一工作保存了未分配给当前成员的网页快照', async function (this: SpecWorld) {
  state(this).authorizationSetup = await prepareWebPageAuthorization();
});
When('当前成员在已获准的网页工具中请求该网址的续页', async function (this: SpecWorld) { state(this).authorization = await webPageAuthorizationAcceptance(state(this).authorizationSetup!); });
Then('不应披露历史快照的正文', function (this: SpecWorld) {
  const { text, first, second } = state(this).authorization!;
  assert(!text.includes('private-text'));
  assert.notEqual(first.id, second.id);
});
Then('应从本次请求的网页读取结果生成续页', function (this: SpecWorld) {
  const { text, physical, second } = state(this).authorization!;
  assert(text.includes('public-b'));
  assert.equal(physical, 2);
  assert.equal(second.content, 'QRSTUVWXpublic-body');
});

Given('网页返回 HTTP {int} 和{string}', function (this: SpecWorld, status: 401 | 403, type: string) { state(this).denial = { status, type }; });
When('已获准的网页抓取返回结果', async function (this: SpecWorld) {
  const { status, type } = state(this).denial!;
  state(this).denied = await webHttpDenialAcceptance(status, type);
});
Then('应保存网页的{string}状态且不输出错误正文作为资料', function (this: SpecWorld, classification: string) {
  const { receipt, text, physical } = state(this).denied!;
  assert.equal(receipt.status, classification);
  assert.equal(receipt.content, '');
  assert.match(text, /WEB_FETCH_(?:ACCESS_DENIED|AUTHENTICATION_REQUIRED)/);
  assert(!text.includes('body-from-denied-web-server'));
  assert(!text.includes('private-text'));
  assert.equal(physical, 3);
});
