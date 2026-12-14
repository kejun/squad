import assert from 'node:assert/strict';
import { createTeamConfig } from '../team.config.ts';
import { ResilientWorkspaceBrowserFixture } from './resilient-workspace-browser-fixture.mjs';
import { fixtureCheck } from './delivery-protocol-fixture.ts';

const revision = '只修订正文，保留原摘要。';
const draft = '稍后再发的消息';

export class WorkspaceRevision {
  constructor() {
    const config = createTeamConfig({ MODEL_BASE_URL: 'http://127.0.0.1:1/v1', MODEL_NAME: 'fixture', MODEL_NO_AUTH: 'true' });
    const adapter = { execute: async work => {
      if (work.kind === 'facilitator') return { type: 'decision', decision: { action: 'finish', reason: '月报初稿待修订' } };
      if (work.kind === 'check') return fixtureCheck(work.payload.candidate);
      if (this.taskId) return { type: 'deliver', text: '四周月报已修订。', artifactIds: [] };
      return { type: 'answer', status: 'partial', text: '月报初稿，仅汇总了前三周。' };
    } };
    this.host = new ResilientWorkspaceBrowserFixture('BT_U25', { config, adapter });
  }

  async snapshot() { return (await this.host.get('/rooms/' + this.room.id)).data; }
  composer() { return this.host.page.getByRole('textbox', { name: '群聊消息输入框' }); }

  async given() {
    await this.host.open();
    this.room = await this.host.createRoom();
    await this.host.send('汇总四周月报');
    const snapshot = await this.host.until(() => this.snapshot(), data => data.tasks[0]?.phase === 'ended', 'ended monthly report');
    assert.equal(snapshot.tasks[0].outcome, 'partial');
    assert.equal(snapshot.activeTaskId, null);
    this.taskId = snapshot.tasks[0].id;
    await this.host.page.getByRole('button', { name: '继续执行', exact: true }).waitFor();
    await this.composer().fill(draft);
  }

  async act() {
    const page = this.host.page;
    await page.getByRole('button', { name: '继续执行', exact: true }).click();
    await page.getByRole('textbox', { name: '修订要求', exact: true }).fill(revision);
    await this.host.capture('revision');
    const response = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/messages'));
    await page.getByRole('button', { name: '沿用原窗口继续', exact: true }).click();
    assert((await response).ok());
  }

  async verify() {
    const posts = this.host.posts.filter(post => post.body.intent === 'continue');
    assert.equal(posts.length, 1);
    const [{ path, body }] = posts;
    assert.equal(path, '/api/rooms/' + this.room.id + '/messages');
    assert.partialDeepStrictEqual(body, { replyToTaskId: this.taskId, text: revision });
    assert(!('newWindowMs' in body || 'extraOrdinary' in body));
    const snapshot = await this.snapshot();
    assert.equal(snapshot.tasks.length, 1);
    assert(snapshot.messages.some(message => message.kind === 'user' && message.taskId === this.taskId && message.text === revision));
    assert.equal(await this.composer().inputValue(), draft);
    this.host.completed.push(this.host.scenario);
  }

  async close() { await this.host.close(); }
}
