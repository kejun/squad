import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { EvidenceReadConvergenceFixture } from '../evidence-read-convergence-fixture.js';
import { assertPendingWebCloseout, pendingWebCloseout } from '../execution-receipts-model-fixture.js';
import { OpenAICompatibleAdapter, WorkRunner } from '../../src/index.js';
import { withFixtureAcceptance } from '../delivery-protocol-fixture.js';
import { Harness } from '../helpers.js';
import { sourceUrl, webFixture, webModelConfig } from '../web-tools-fixture.js';
import type { SpecWorld } from './steps.js';

const fixtures = new WeakMap<SpecWorld, EvidenceReadConvergenceFixture>();
const webPending = new WeakMap<SpecWorld, ReturnType<typeof pendingWebCloseout>>();
const webSettled = new WeakMap<SpecWorld, ReturnType<ReturnType<typeof pendingWebCloseout>>>();
function fixture(world: SpecWorld) { const current = fixtures.get(world); assert(current); return current; }

After(async function (this: SpecWorld) { await fixtures.get(this)?.close(); });

Given('分工仅需一份授权材料且成员已读到其保存末页', async function (this: SpecWorld) {
  const current = await EvidenceReadConvergenceFixture.create('terminal');
  fixtures.set(this, current);
  await current.reachLastPage();
});

When('成员在末页后继续请求同一范围', async function (this: SpecWorld) { await fixture(this).continuePausedWork(); });

Then('不得再次采集且应进入最多一次的收尾', function (this: SpecWorld) { fixture(this).assertTerminalBound(); });

Given('只读取证的协助工作已保存部分材料', async function (this: SpecWorld) {
  fixtures.set(this, await EvidenceReadConvergenceFixture.create('opaque'));
});

When('模型交替调用本地命令网页和网关且成功回执始终无新增可信覆盖', async function (this: SpecWorld) {
  await fixture(this).runOpaqueLoop();
});

Then('达到无进展界限后应停止取证并保留已有材料', async function (this: SpecWorld) { await fixture(this).assertOpaqueBound(); });

Then('收尾结果无效时应直接按已有证据和缺口结算', function (this: SpecWorld) { fixture(this).assertDeterministicResult(); });

Given('只读取证已使用七项无进展操作且第八项操作正在等待宿主批准', async function (this: SpecWorld) {
  const current = await EvidenceReadConvergenceFixture.create('terminal');
  fixtures.set(this, current);
  await current.reachClaimLimitApproval();
});

When('服务重启后用户批准第八项操作且回执仍未增加可信覆盖', async function (this: SpecWorld) {
  await fixture(this).recoverAndApproveClaimLimit();
});

Then('第八项操作应结算并保留回执', function (this: SpecWorld) { fixture(this).assertClaimLimitReceipt(); });

Then('系统应在累计八项操作后收尾且不启动新的取证操作', function (this: SpecWorld) { fixture(this).assertClaimLimitCloseout(); });

Given('协助工作分配了可完整查读的多页证据', async function (this: SpecWorld) {
  fixtures.set(this, await EvidenceReadConvergenceFixture.create('multiple'));
});

When('成员连续查到尚未读取的授权范围', async function (this: SpecWorld) { await fixture(this).runIncreasingCoverage(); });

Then('各新增范围都应计为进展并保留下一页', function (this: SpecWorld) { fixture(this).assertIncreasingCoverage(); });

Given('负责人已保存两份不同的普通命令正文且第一份正文有另一份相同回执', async function (this: SpecWorld) {
  fixtures.set(this, await EvidenceReadConvergenceFixture.create('stdout'));
});

When('负责人依次查读两份正文的首页及第一份正文的另一回执首页', async function (this: SpecWorld) {
  await fixture(this).continuePausedWork();
});

Then('两份正文的新增范围都应推进并重置无进展计数', function (this: SpecWorld) { fixture(this).assertDistinctStdoutCoverage(); });

Then('同一快照的重复范围应累计一次无进展', function (this: SpecWorld) { fixture(this).assertDuplicateStdoutStall(); });

Given('旧协助工作已生成派生文件且未明确分配证据', async function (this: SpecWorld) {
  const current = await EvidenceReadConvergenceFixture.create('legacy');
  fixtures.set(this, current);
  await current.prepareLegacyTail();
});

When('成员改变本地读取窗口并交替查看计数而没有取得新内容', async function (this: SpecWorld) {
  await fixture(this).continuePausedWork();
});

Then('相同成功输出重复两次后应收尾且不再启动工具', async function (this: SpecWorld) { await fixture(this).assertLegacyBound(); });

Given('协助者已对指定证据结算部分结果', async function (this: SpecWorld) {
  const current = await EvidenceReadConvergenceFixture.create('terminal');
  fixtures.set(this, current);
  await current.reachLastPage();
  await current.continuePausedWork();
  current.assertTerminalBound();
});

When('负责人再次自动分派同一批证据', async function (this: SpecWorld) { await fixture(this).delegateSameEvidenceAgain(); });

Then('应保留原部分结果并结算本次协助且不再次调用协助模型或启动命令', function (this: SpecWorld) { fixture(this).assertSameEvidenceNotReopened(); });

Given('工作已有证据进展且新网页取证已获准', function (this: SpecWorld) { webPending.set(this, pendingWebCloseout()); });
When('网页回执在无进展期限之后返回并确认新证据', function (this: SpecWorld) { webSettled.set(this, webPending.get(this)!()); });
Then('收尾应等待这次取证结算并接受已验证的新进展', function (this: SpecWorld) { assertPendingWebCloseout(webSettled.get(this)!); });

const savedWebStates = new WeakMap<SpecWorld, {
  web: ReturnType<typeof webFixture>; beganAt: number; advances: (number | undefined)[]; prompts: string[];
}>();

Given('负责人要分页读取一份可以核验的网页', function (this: SpecWorld) {
  const config = webModelConfig();
  config.limits.workTimeoutMs = 600_000;
  this.h = new Harness(config);
  const web = webFixture({ pageChars: 8 });
  web.state.content = '01234567abcdefghIJKLMNOPqrstuvwx';
  savedWebStates.set(this, { web, beganAt: this.h.now, advances: [], prompts: [] });
});

When('首次取证后的第40、80和120秒依次读取新页、重复页和另一新页', async function (this: SpecWorld) {
  const state = savedWebStates.get(this)!;
  const turns = [
    { elapsed: 0, output: { type: 'web_fetch', url: sourceUrl } },
    { elapsed: 40_000, output: { type: 'web_fetch', url: sourceUrl, offset: 8 } },
    { elapsed: 80_000, output: { type: 'web_fetch', url: sourceUrl, offset: 8 } },
    { elapsed: 120_000, output: { type: 'web_fetch', url: sourceUrl, offset: 16 } },
    { elapsed: 120_000, output: { type: 'answer', text: '已读到第三页的 IJKLMNOP' } },
  ];
  const adapter = new OpenAICompatibleAdapter(this.h.config, { clock: () => this.h.now, transport: async (_url, init) => {
    const turn = turns.shift();
    assert(turn, '正常答复后不应继续请求模型');
    const body = JSON.parse(String(init?.body));
    state.prompts.push(JSON.stringify(body.messages));
    const owner = this.h.context().intents.find(item => item.kind === 'owner' && item.status === 'inflight');
    state.advances.push(owner?.readProgress?.lastAdvancedAt);
    this.h.now = state.beganAt + turn.elapsed;
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(withFixtureAcceptance(turn.output, body)) } }] });
  } });
  assert(await new WorkRunner(this.h.engine, adapter, () => this.h.now, undefined, state.web.tools).runOne(this.h.room, this.h.task));
});

Then('网页只下载一次且应在第120秒取得新页并正常完成', function (this: SpecWorld) {
  const { web, prompts } = savedWebStates.get(this)!;
  assert.equal(web.calls.length, 1);
  assert.equal(prompts.length, 5);
  assert(prompts[4]!.includes('IJKLMNOP'), '最后一次答复应拿到已保存网页的第三页');
  assert.equal(this.h.context().candidate?.text, '已读到第三页的 IJKLMNOP');
});

Then('只有网页快照中的新增区间应延长无进展期限', function (this: SpecWorld) {
  const { beganAt, advances } = savedWebStates.get(this)!;
  assert.deepEqual(advances, [undefined, beganAt, beganAt + 40_000, beganAt + 40_000, beganAt + 120_000]);
});
