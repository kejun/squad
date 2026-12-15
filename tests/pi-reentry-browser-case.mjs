import assert from 'node:assert/strict';
import { createTeamConfig } from '../team.config.ts';
import { fixtureCheck } from './delivery-protocol-fixture.ts';
import { barrier, ResilientWorkspaceBrowserFixture } from './resilient-workspace-browser-fixture.mjs';

const goal = '请整理本周项目进展。';
const result = '项目进展已整理完毕。';
const cases = new WeakMap();
// The adapter can start after the server serialized a pending work item.
// Wait for the claim in the same HTTP snapshot that we use to check its Pi ID.
const inflightWork = (snapshot, kind) => snapshot.works.find(w => w.kind === kind && w.status === 'inflight');

export function piBrowser(world) {
  if (!cases.has(world)) cases.set(world, new PiReentryBrowser());
  return cases.get(world);
}

export class PiReentryBrowser {
  owner = barrier();
  check = barrier();

  constructor() {
    const config = createTeamConfig({ MODEL_BASE_URL: 'http://127.0.0.1:1/v1', MODEL_NAME: 'fixture', MODEL_NO_AUTH: 'true' });
    const adapter = { execute: async (work, signal) => {
      if (work.kind === 'check') {
        this.checkSignal = signal;
        await this.check.promise;
        return fixtureCheck(work.payload.candidate);
      }
      assert.equal(work.kind, 'owner');
      this.ownerSignal = signal;
      await this.owner.promise;
      return { type: 'deliver', text: result, artifactIds: [] };
    } };
    this.host = new ResilientWorkspaceBrowserFixture('BT_D07', { config, adapter, backend: { piDurable: true } });
  }

  async open() {
    await this.host.open();
    assert(this.host.service.piDurableHost, 'The browser must exercise the real Pi backend');
  }

  async snapshot() {
    const reply = await this.host.get('/rooms/' + this.room.id);
    assert.equal(reply.status, 200);
    return reply.data;
  }

  async activeTask(snapshot, kind) {
    const work = inflightWork(snapshot, kind);
    assert.equal(work?.taskId, this.taskId);
    const id = await this.host.service.piDurableHost.activeTaskId(this.room.id, this.taskId, work.id);
    assert(Number.isSafeInteger(id), 'Expected a durable task for ' + kind);
    await this.host.log('pi-task', { taskId: this.taskId, workId: work.id, id });
    return id;
  }

  async running() {
    this.room = await this.host.createRoom();
    await this.host.send(goal);
    const before = await this.host.until(() => this.snapshot(),
      s => this.ownerSignal && s.tasks[0]?.phase === 'running' && inflightWork(s, 'owner'), 'owner running');
    this.taskId = before.activeTaskId;
    assert(this.taskId);
    this.original = before.messages.find(m => m.kind === 'user' && m.taskId === this.taskId);
    assert.equal(this.original?.text, goal);
    await this.activeTask(before, 'owner');
    await this.host.page.getByRole('status').getByText('正在执行', { exact: true }).waitFor();
    await this.host.capture('before-close');
  }

  async reenter() {
    const first = this.host.page;
    await first.close();
    assert.equal(this.host.context.pages().length, 0);
    // The backend must advance while no browser is connected. Hold the new phase for the fresh page.
    this.owner.release();
    const offline = await this.host.until(() => this.snapshot(),
      s => this.checkSignal && s.tasks[0]?.phase === 'checking' && inflightWork(s, 'check'), 'check without a page');
    this.checkId = await this.activeTask(offline, 'check');
    await this.host.openPage();
    assert(first.isClosed());
  }

  async verifyExecution() {
    assert.equal(this.ownerSignal.aborted, false);
    assert.equal(this.checkSignal.aborted, false);
    const current = await this.snapshot();
    assert.equal(current.activeTaskId, this.taskId);
    assert.equal(await this.activeTask(current, 'check'), this.checkId);
  }

  async verifySnapshot() {
    const { page } = this.host;
    const log = page.getByRole('log', { name: '群聊消息' });
    await page.getByRole('status').getByText('检查交付', { exact: true }).waitFor();
    assert.equal(await log.getAttribute('data-room-id'), this.room.id);
    await log.getByText(this.original.text, { exact: true }).waitFor();
    assert.equal((await this.snapshot()).messages.find(m => m.kind === 'user')?.id, this.original.id);
    await this.host.capture('reentered-checking');
    this.check.release();
    await log.getByText(result, { exact: true }).waitFor();
    await page.getByRole('status').getByText('已完成', { exact: true }).waitFor();
    await this.host.capture('completed');
  }

  async verifyNoResubmit() {
    const snapshot = await this.snapshot();
    assert.deepEqual(snapshot.tasks.map(t => [t.id, t.outcome]), [[this.taskId, 'complete']]);
    assert.deepEqual(snapshot.messages.filter(m => m.kind === 'user'), [this.original]);
    assert.equal(this.host.posts.filter(p => p.path.endsWith('/messages')).length, 1);
    assert.deepEqual(this.host.modelCalls.map(call => call.kind), ['owner', 'check']);
    this.host.completed.push(this.host.scenario);
  }

  async close() {
    this.owner.release();
    this.check.release();
    await this.host.close();
  }
}
