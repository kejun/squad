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

async function beginMonthlyDraft(world: SpecWorld, text: string) {
  const fixture = new SourceUIFixture();
  drafts.set(world, fixture);
  await fixture.mount();
  await fixture.update({ ...fixture.snapshot, tasks: [month('running'), travel('queued')], activeTaskId: 'month' });
  await fixture.text(text);
}
Given('月报执行期间用户已起草一条补充要求', async function (this: SpecWorld) {
  await beginMonthlyDraft(this, '按周列出每周交付量');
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
  await clickButton('补充到当前任务');
  assert.equal(f.posts.length, 0);
  await f.click('发送消息');
  assert.equal(f.posts.length, 1);
  assert.partialDeepStrictEqual(f.posts[0], { text: '按周列出每周交付量', intent: 'supplement', replyToTaskId: 'travel' });
});

When('攻略接替月报后用户分别查看另写委托与沿用原文的选项', async function (this: SpecWorld) {
  const f = drafts.get(this)!;
  await f.update({ ...f.snapshot, tasks: [month('ended'), travel('running')], activeTaskId: 'travel' });
  await f.click('另写新委托');
  assert.equal(f.dom.draft, '');
  await f.click('返回原草稿');
});
Then('页面标明草稿原属月报和当前攻略并且只有沿用操作带入原文', async function (this: SpecWorld) {
  const f = drafts.get(this)!;
  assert.match(f.body, /原任务 · 汇总四周月报/);
  assert.match(f.body, /当前任务 · 制定旅行攻略/);
  assert.equal(f.dom.draft, '按周列出每周交付量');
  assert(f.dom.label('发送消息').hasAttribute('disabled'));
  assert(!f.body.includes('Enter 发送'));
  await clickButton('用此草稿新建委托');
  assert.equal(f.posts.length, 0);
  assert.equal(f.dom.draft, '按周列出每周交付量');
  assert.match(f.body, /独立新委托/);
  await f.click('发送消息');
  assert.equal(f.posts.length, 1);
  assert.partialDeepStrictEqual(f.posts[0], { text: '按周列出每周交付量', intent: 'new' });
  assert(!('replyToTaskId' in f.posts[0]!));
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
  await pressEnter(f);
});
async function pressEnter(f: SourceUIFixture) {
  await act(async () => {
    f.dom.label('群聊消息输入框').dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event);
  });
}
Given('月报任务中起草的修改要求提到了尚未交付的文件', async function (this: SpecWorld) {
  await beginMonthlyDraft(this, '修改 月报.md 补齐数据');
});
When('攻略接替月报后用户按回车并尝试点击发送', async function (this: SpecWorld) {
  const f = drafts.get(this)!;
  await f.update({ ...f.snapshot, tasks: [month('ended'), travel('running')], activeTaskId: 'travel' });
  await pressEnter(f);
  await f.click('发送消息');
});
Then('修改要求应当保留且未经确认不得发送给攻略', function (this: SpecWorld) {
  const f = drafts.get(this)!;
  assert.equal(f.posts.length, 0);
  assert.equal(f.dom.draft, '修改 月报.md 补齐数据');
  assert(f.dom.label('发送消息').hasAttribute('disabled'));
  assert.match(f.body, /当前任务 · 制定旅行攻略/);
});
Then('网页保留原答复且明确选择新问题前不得提交', async function (this: SpecWorld) {
  const f = drafts.get(this)!;
  assert.equal(f.posts.length, 0);
  assert.equal(f.dom.draft, '按签约金额统计');
  assert.match(f.body, /原问题 · 按什么口径统计？/);
  assert.match(f.body, /当前问题 · 统计截止哪天？/);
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
  await panel.click('另写新委托');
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
  assert.equal(panel.label('返回原草稿').getAttribute('aria-pressed'), 'true');
  await panel.click('返回原草稿');
  assert.equal(panel.draft, '补上周报链接');
  await panel.click('打开独立草稿');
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

const pendingMetric = () => ({ activeTaskId: 'month', blockers: [gate('metric', '按什么口径统计？')] });

Given('月报任务正在等待用户澄清统计口径', async function (this: SpecWorld) {
  const f = new SourceUIFixture();
  drafts.set(this, f);
  await f.mount();
  await f.update({ ...f.snapshot, ...pendingMetric(), tasks: [month('waitingHuman')] });
  assert.equal(f.dom.query('.task-status-button').getAttribute('data-tone'), 'details');
});
When('服务同时报告执行故障', async function (this: SpecWorld) {
  const f = drafts.get(this)!;
  await f.update({ ...f.snapshot, ...pendingMetric(), tasks: [{ ...month('waitingHuman'), supervision: {
    status: 'faulted', reason: '执行服务发生错误，正在自动核查与恢复。', nextWakeAt: null, hardDeadlineAt: null,
  } }] });
});
Then('输入区仍能看到故障原因和原有回复入口', function (this: SpecWorld) {
  const f = drafts.get(this)!;
  const status = f.dom.query('.task-status-button');
  assert.equal(status.getAttribute('data-tone'), 'fault');
  assert.match(status.textContent!, /执行服务故障/);
  assert.match(status.textContent!, /正在自动核查与恢复/);
  const reply = f.dom.query('.question-entry .question-reply');
  assert.equal(reply.getAttribute('aria-label'), '需要你的回复：按什么口径统计？');
  assert.equal(reply.hasAttribute('disabled'), false);
  assert.deepEqual(f.posts, []);
});
