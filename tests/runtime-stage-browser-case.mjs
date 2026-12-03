import assert from 'node:assert/strict';
import { ResilientWorkspaceBrowserFixture } from './resilient-workspace-browser-fixture.mjs';
import { stageSave, stageSplit } from './runtime-stage-acceptance.ts';
import { configuration } from './helpers.ts';
import { fixtureCheck } from './delivery-protocol-fixture.ts';

export class RuntimeStageBrowserCase {
  constructor() {
    this.abort = new AbortController();
    this.release = () => {};
  }

  open() {
    this.startup = this.start();
    return this.startup;
  }

  async start() {
    const config = configuration({ ordinary: 24, assists: 8 });
    config.bots = [config.bots[0], ...['B', 'C'].map(id => ({ id, name: id, instructions: '', tools: [] }))];
    const held = new Promise(resolve => { this.release = resolve; });
    const adapter = { execute: async (work, signal) => {
      if (work.kind === 'check') return fixtureCheck(work.payload.candidate);
      if (work.kind === 'assistance') {
        await held;
        signal.throwIfAborted();
        return { type: 'answer', text: '已保存分片证据' };
      }
      const progress = work.payload.stageProgress;
      if (!progress) return stageSave('候选城市', '已保存路线前置事实：巴黎和罗马。');
      if (progress.results.length === 1) return stageSplit('路线候选', [progress.results[0].id]);
      return { type: 'answer', text: '完成逐日路线安排。' };
    } };
    this.host = new ResilientWorkspaceBrowserFixture('BT_Q80', { config, adapter });
    const signal = this.abort.signal;
    await this.host.open(signal);
    signal.throwIfAborted();
    this.room = await this.host.createRoom();
    await this.host.send('制订十五天欧洲自由行攻略');
    await this.host.until(() => this.host.get('/rooms/' + this.room.id),
      response => response.data.tasks?.some(task => task.stage?.queue?.active === 2 && task.stage?.queue?.queued === 1),
      'stage queue and saved facts');
  }

  async act() {
    const page = this.host.page;
    const details = page.getByRole('complementary', { name: '任务详情', exact: true });
    if (!(await details.isVisible())) await page.locator('header').getByRole('button', { name: '查看任务详情', exact: true }).click();
    await details.waitFor();
  }

  async verify() {
    const page = this.host.page;
    const panel = page.getByRole('region', { name: '阶段进度', exact: true });
    await panel.getByRole('heading', { name: '路线候选', exact: true }).waitFor();
    await panel.getByText('在途 2 · 排队 1 · 已结算 0', { exact: true }).waitFor();
    await panel.getByText('阶段成果（1）', { exact: true }).click();
    await panel.getByRole('button', { name: '查看 阶段成果.md', exact: true }).click();
    await page.getByText('已保存路线前置事实：巴黎和罗马。', { exact: true }).waitFor();
    await this.host.capture('stage-source');
    this.host.completed.push('BT_Q80');
  }

  markFailed(message) { this.failure = message; }

  async close() {
    this.abort.abort();
    this.release();
    await this.startup?.catch(() => {});
    if (!this.host) return;
    if (this.failure) {
      this.host.failed = true;
      this.host.failureReason = this.failure;
    }
    await this.host.close();
    assert.equal(this.host.pageErrors.length, 0);
  }
}
