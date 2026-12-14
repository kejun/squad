import { Given, Then, When } from '@cucumber/cucumber';
import { piBrowser } from '../pi-reentry-browser-case.mjs';
import type { SpecWorld } from './steps.js';

const timeout = { timeout: 45_000 };

Given('"T1"正在后端运行', timeout, async function (this: SpecWorld) {
  await piBrowser(this).running();
});
When('用户关闭网页后重新进入同一个群', timeout, async function (this: SpecWorld) {
  await piBrowser(this).reenter();
});
Then('后端工作不应因为网页关闭而取消', timeout, async function (this: SpecWorld) {
  await piBrowser(this).verifyExecution();
});
Then('页面应恢复当前权威状态和已有消息', timeout, async function (this: SpecWorld) {
  await piBrowser(this).verifySnapshot();
});
Then('不应重新提交原委托', timeout, async function (this: SpecWorld) {
  await piBrowser(this).verifyNoResubmit();
});
