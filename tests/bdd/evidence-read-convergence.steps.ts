import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { EvidenceReadConvergenceFixture } from '../evidence-read-convergence-fixture.js';
import type { SpecWorld } from './steps.js';

const fixtures = new WeakMap<SpecWorld, EvidenceReadConvergenceFixture>();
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
