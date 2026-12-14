import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { act } from 'react';
import type { WebBlocker, WebTask } from '../../src/web/contracts.js';
import { SourceUIFixture } from '../artifact-source-ui-fixture.js';
import { PanelFixture } from '../panel-fixture.js';
import { WorkspaceRevision } from '../workspace-revision-browser-case.mjs';
import type { SpecWorld } from './steps.js';

const drafts = new WeakMap<SpecWorld, SourceUIFixture>();
const panels = new WeakMap<SpecWorld, PanelFixture>();
const revisions = new WeakMap<SpecWorld, WorkspaceRevision>();
const timeout = { timeout: 45_000 };
async function clickButton(label: string) {
  const button = [...document.querySelectorAll('button')].find(el => el.textContent?.trim() === label);
  assert(button, label);
  await act(async () => { button.click(); });
}
const month = (phase: WebTask['phase']): WebTask => ({
  id: 'month', owner: 'A', goal: '汇总四周月报', phase, outcome: phase === 'ended' ? 'partial' : null,
  reason: '', usage: { ordinary: 1, checks: 1 }, limits: { ordinary: 20, checks: 4 }, artifacts: [], board: [], trace: [],
});
const travel = (phase: WebTask['phase']): WebTask => ({ ...month(phase), id: 'travel', goal: '制定旅行攻略' });
const gate = (id: string, question: string): WebBlocker => ({
  id, taskId: 'month', question, version: 1, epoch: 1, goalVersion: 1, kind: 'clarification', scope: 'task',
  requiredHuman: true, title: '需要你的回复', status: 'open', actions: [{ id: 'reply', label: '回复', requiresText: true }],
});

After(timeout, async function (this: SpecWorld) {
  await drafts.get(this)?.close();
  await panels.get(this)?.close();
  await revisions.get(this)?.close();
});

Given('月报执行期间用户已起草一条补充要求', async function (this: SpecWorld) {
  const fixture = new SourceUIFixture();
  drafts.set(this, fixture);
  await fixture.mount();
  await fixture.update({ ...fixture.snapshot, tasks: [month('running'), travel('queued')], activeTaskId: 'month' });
  await fixture.text('按周列出每周交付量');
});
When('排队的攻略任务接替月报并且用户尝试发送原草稿', async function (this: SpecWorld) {
  const f = drafts.get(this)!;
  await f.update({ ...f.snapshot, tasks: [month('ended'), travel('running')], activeTaskId: 'travel' });
  await f.click('发送消息');
});
Then('网页保留原文且明确重新选择目标前不得把要求交给攻略', async function (this: SpecWorld) {
  const f = drafts.get(this)!;
  assert.equal(f.posts.length, 0);
  assert.equal(f.dom.draft, '按周列出每周交付量');
  assert.match(f.body, /制定旅行攻略/);
  await clickButton('改为补充当前任务');
  assert.equal(f.posts.length, 0);
  await f.click('发送消息');
  assert.equal(f.posts.length, 1);
  assert.partialDeepStrictEqual(f.posts[0], { text: '按周列出每周交付量', intent: 'supplement', replyToTaskId: 'travel' });
});

Given('用户已在月报任务中起草对统计口径的澄清', async function (this: SpecWorld) {
  const fixture = new SourceUIFixture();
  drafts.set(this, fixture);
  await fixture.mount();
  await fixture.update({ ...fixture.snapshot, activeTaskId: 'month', tasks: [month('waitingHuman')],
    blockers: [gate('metric', '按什么口径统计？')] });
  await fixture.text('按签约金额统计');
});
When('同一任务改问统计日期且用户按下发送键', async function (this: SpecWorld) {
  const f = drafts.get(this)!;
  await f.update({ ...f.snapshot, activeTaskId: 'month', tasks: [month('waitingHuman')],
    blockers: [gate('date', '统计截止哪天？')] });
  await act(async () => {
    f.dom.label('群聊消息输入框').dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event);
  });
});
Then('网页保留原答复且明确选择新问题前不得提交', async function (this: SpecWorld) {
  const f = drafts.get(this)!;
  assert.equal(f.posts.length, 0);
  assert.equal(f.dom.draft, '按签约金额统计');
  await clickButton('改为回复当前问题');
  assert.equal(f.posts.length, 0);
  await f.text('截止到 11 月 30 日');
  await f.click('发送消息');
  assert.equal(f.posts.length, 1);
  assert.partialDeepStrictEqual(f.posts[0], { text: '截止到 11 月 30 日', intent: 'decision', replyToTaskId: 'month', clarificationGateId: 'date' });
});

Given('用户填写了独立委托草稿', async function (this: SpecWorld) {
  const panel = new PanelFixture();
  panels.set(this, panel);
  await panel.mount({ activeTaskId: 'month', tasks: [month('running')] });
  await panel.typeMessage('补上周报链接');
  await panel.click('新委托');
  await panel.typeMessage('整理今天的科技新闻');
});
When('用户尝试使用模板并在同一浏览器会话刷新', async function (this: SpecWorld) {
  const panel = panels.get(this)!;
  await act(async () => { panel.query('.starter-prompt').click(); });
  await panel.cancel('组件卸载');
  await panel.mount({ activeTaskId: 'month', tasks: [month('running')] });
});
Then('原文仍可恢复且新委托与活动任务补充互不覆盖', async function (this: SpecWorld) {
  const panel = panels.get(this)!;
  assert.equal(panel.draft, '整理今天的科技新闻');
  assert.equal(panel.label('新委托').getAttribute('aria-pressed'), 'true');
  await panel.click('新委托');
  assert.equal(panel.draft, '补上周报链接');
  await panel.click('新委托');
  await panel.click('发送消息');
  assert.equal(panel.posts.length, 1);
  assert.partialDeepStrictEqual(panel.posts[0]?.body, { text: '整理今天的科技新闻', intent: 'new' });
  assert.equal(panel.draft, '补上周报链接');
});

Given('用户正在查看可继续的已结束月报', timeout, async function (this: SpecWorld) {
  const revision = new WorkspaceRevision();
  revisions.set(this, revision);
  await revision.given();
});
When('用户要求在原任务继续并只修订正文', timeout, async function (this: SpecWorld) {
  await revisions.get(this)!.act();
});
Then('继续请求应同时包含原任务归属和具体修订说明', timeout, async function (this: SpecWorld) {
  await revisions.get(this)!.verify();
});
