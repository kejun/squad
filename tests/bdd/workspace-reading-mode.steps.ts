import { After, Given, Then, When } from '@cucumber/cucumber';
import { WorkspaceReadingMode } from '../workspace-reading-mode-browser-case.mjs';
import type { SpecWorld } from './steps.js';

const cases = new WeakMap<SpecWorld, WorkspaceReadingMode>();
const timeout = { timeout: 45_000 };
After(timeout, async function (this: SpecWorld) { await cases.get(this)?.close(); });

Given('用户在桌面工作区打开了一份已交付的报告', timeout, async function (this: SpecWorld) {
  const reading = new WorkspaceReadingMode();
  cases.set(this, reading);
  await reading.given();
});
When('用户展开报告阅读后还原并在手机上查看同一报告', timeout, async function (this: SpecWorld) {
  await cases.get(this)!.act();
});
Then('还原保留阅读位置和面板偏好，手机整屏阅读关闭后焦点回到详情按钮或引用输入框', timeout, async function (this: SpecWorld) {
  await cases.get(this)!.verify();
});
