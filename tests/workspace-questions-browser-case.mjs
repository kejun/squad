import assert from 'node:assert/strict';
import { createTeamConfig } from '../team.config.ts';
import { parsedIntent } from './input-intent-fixture.ts';
import { ResilientWorkspaceBrowserFixture } from './resilient-workspace-browser-fixture.mjs';

const goal = '请将四周的项目进度汇总为一份月报，并列出延期风险。';
const question = '这份月报给管理层还是项目组阅读？';

export class WorkspaceQuestions {
  constructor(scenario) {
    this.inline = scenario === 'BT_U26';
    const config = createTeamConfig({ MODEL_BASE_URL: 'http://127.0.0.1:1/v1', MODEL_NAME: 'fixture', MODEL_NO_AUTH: 'true' });
    const adapter = { execute: async work => {
      if (work.kind === 'interpretation') return { type: 'interpretation', spec: parsedIntent(work.payload.input.action,
        { objective: goal, clarification: question, confidence: 0.4 }) };
      return { type: 'askUser', question };
    } };
    this.host = new ResilientWorkspaceBrowserFixture(scenario, { config, adapter });
  }

  async given() {
    await this.host.open();
    this.host.config.inputAnalysis = { enabled: this.inline };
    const page = this.host.page;
    this.room = await this.host.createRoom();
    await this.host.send(goal);
    const snapshot = await this.host.until(() => this.snapshot(), value => value.blockers.some(gate => gate.status === 'open'), 'human question');
    const [gate] = snapshot.blockers;
    assert.equal(snapshot.blockers.length, 1);
    assert.equal(gate.kind, this.inline ? 'clarification' : 'decision');
    assert.equal(gate.question, question);
    assert.equal(gate.requiredHuman, true);
    const task = snapshot.tasks.find(item => item.id === gate.taskId);
    assert.equal(task.phase, 'waitingHuman');
    assert(task.supervision.hardDeadlineAt > snapshot.serverTime);
    this.gate = gate;
    await page.setViewportSize({ width: 360, height: 640 });
    if (this.inline) {
      await page.getByRole('button', { name: '回复问题', exact: true }).waitFor();
      await page.getByRole('log').getByText(question, { exact: true }).waitFor();
      assert.equal((await page.locator('body').innerText()).split(question).length - 1, 1);
    } else {
      await this.dialog().getByRole('textbox', { name: '决定回复' }).waitFor();
      await this.host.capture('first-prompt');
      await page.keyboard.press('Escape');
      await this.reopen().waitFor();
      await this.host.until(() => this.reopen().evaluate(button => button === document.activeElement), Boolean, 'focus returns to opener');
    }
    await this.host.capture('pending');
  }

  async snapshot() { return (await this.host.get('/rooms/' + this.room.id)).data; }
  dialog() { return this.host.page.getByRole('dialog', { name: this.gate.title, exact: true }); }
  reopen() { return this.host.page.getByRole('button', { name: this.gate.title + '：' + question, exact: true }); }

  async act() {
    const page = this.host.page;
    if (this.inline) {
      await page.getByRole('button', { name: '回复问题', exact: true }).click();
    } else {
      await page.setViewportSize({ width: 1440, height: 920 });
      await this.host.createRoom();
      await this.host.selectRoom(this.room);
      await this.reopen().waitFor();
    }
  }

  async verify() {
    const page = this.host.page;
    await this.host.capture('after-action');
    assert.equal(await page.getByRole('dialog').count(), 0);
    if (this.inline) {
      assert.equal(await page.getByRole('textbox').count(), 1);
      const input = page.getByRole('textbox', { name: '群聊消息输入框' });
      assert(await input.evaluate(element => element === document.activeElement));
      assert.equal(await input.inputValue(), '');
    } else {
      await this.reopen().press('Enter');
      await this.dialog().getByText(question, { exact: true }).waitFor();
      assert.equal(await this.dialog().getByRole('textbox', { name: '决定回复' }).inputValue(), '');
      await this.host.capture('reopened');
    }
    assert.deepEqual((await this.snapshot()).blockers, [this.gate]);
    assert.equal(this.host.posts.filter(post => post.path.endsWith('/messages')).length, 1);
    assert.equal(this.host.posts.filter(post => /blocker-decision|host-approval|operation-reconcile/.test(post.path)).length, 0);
    this.host.completed.push(this.host.scenario);
  }
  async close() { await this.host.close(); }
}
