import { After, Given, Then, When } from '@cucumber/cucumber';
import { WorkspaceQuestions } from '../workspace-questions-browser-case.mjs';
import type { SpecWorld } from './steps.js';

const cases = new WeakMap<SpecWorld, WorkspaceQuestions>();
const timeout = { timeout: 45_000 };
After(timeout, async function (this: SpecWorld) { await cases.get(this)?.close(); });

Given('当前工作只缺一项普通输入澄清且尚未过期', timeout, async function (this: SpecWorld) {
  const fixture = new WorkspaceQuestions('BT_U26'); cases.set(this, fixture);
  await fixture.given();
});
When('用户选择回复这项澄清', timeout, async function (this: SpecWorld) { await cases.get(this)!.act(); });
Then('唯一主输入框获得焦点且没有阻塞弹窗或自动授权', timeout, async function (this: SpecWorld) { await cases.get(this)!.verify(); });

Given('用户暂时关闭了当前的必需决定提示', timeout, async function (this: SpecWorld) {
  const fixture = new WorkspaceQuestions('BT_U27'); cases.set(this, fixture);
  await fixture.given();
});
When('用户切群后返回同一未变更的请求', timeout, async function (this: SpecWorld) { await cases.get(this)!.act(); });
Then('该请求仍可主动打开且不再次自动打断或代答', timeout, async function (this: SpecWorld) { await cases.get(this)!.verify(); });

Given('用户收到必须回复的资料选择问题', timeout, async function (this: SpecWorld) {
  const fixture = new WorkspaceQuestions('BT_U39'); cases.set(this, fixture);
  await fixture.given();
});
When('用户在没有填写回复时选择稍后处理并返回该问题', timeout, async function (this: SpecWorld) { await cases.get(this)!.act(); });
Then('页面可辨认跳过的后果且没有提交空答复或跳过决定', timeout, async function (this: SpecWorld) { await cases.get(this)!.verify(); });
