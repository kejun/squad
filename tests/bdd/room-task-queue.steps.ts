import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { MemoryStore, SqliteStore, TeamEngine, WorkRunner, type Store } from '../../src/index.js';
import type { WebTask } from '../../src/web/contracts.js';
import { configuration } from '../helpers.js';
import { PanelFixture } from '../panel-fixture.js';
import type { SpecWorld } from './steps.js';

const fixtures = new WeakMap<SpecWorld, PanelFixture>();
const admissions = new WeakMap<SpecWorld, { engine: TeamEngine; store: Store; directory?: string }>();
const room = 'room-admission';
function fixture(world: SpecWorld) {
  const result = fixtures.get(world);
  assert(result);
  return result;
}

After(async function (this: SpecWorld) {
  await fixtures.get(this)?.close();
  const admission = admissions.get(this);
  admission?.store.close();
  if (admission?.directory) rmSync(admission.directory, { force: true, recursive: true });
});

Given('群聊输入区有一项正在等用户回复的任务', async function (this: SpecWorld) {
  const task: WebTask = { id: 'task:original', goal: '原委托', owner: 'A', phase: 'waitingHuman', outcome: null, reason: '请补充资料',
    usage: { ordinary: 1, checks: 0 }, limits: { ordinary: 10, checks: 1 }, artifacts: [], board: [], trace: [] };
  const panel = new PanelFixture();
  fixtures.set(this, panel);
  await panel.mount({ activeTaskId: task.id, tasks: [task] });
});

When('用户用输入区另开一条独立委托', async function (this: SpecWorld) {
  const panel = fixture(this);
  await panel.click('另写新委托');
  assert.equal(panel.label('返回原草稿').getAttribute('aria-pressed'), 'true');
  await panel.typeMessage('@B 整理另一个问题');
  await panel.click('发送消息');
});

Then('输入应作为同群新委托提交', function (this: SpecWorld) {
  const [post] = fixture(this).posts;
  assert.equal(post?.url, '/api/rooms/first/messages');
  assert.equal(post.body.intent, 'new');
  assert.equal(post.body.text, '@B 整理另一个问题');
  assert(!Object.hasOwn(post.body, 'replyToTaskId'));
});

When('用户继续回复原任务', async function (this: SpecWorld) {
  const panel = fixture(this);
  await panel.typeMessage('补上原资料');
  await panel.click('发送消息');
});

Then('回复应附原任务的标识', function (this: SpecWorld) {
  const [, post] = fixture(this).posts;
  assert.equal(post?.url, '/api/rooms/first/messages');
  assert.equal(post.body.intent, 'decision');
  assert.equal(post.body.replyToTaskId, 'task:original');
  assert.equal(post.body.text, '补上原资料');
});

When('原任务恢复执行后用户继续补充资料', async function (this: SpecWorld) {
  const panel = fixture(this);
  await panel.setActivePhase('running');
  await panel.typeMessage('再补一条原任务资料');
  await panel.click('发送消息');
});

Then('补充也应附原任务的标识', function (this: SpecWorld) {
  const post = fixture(this).posts[2];
  assert.equal(post?.url, '/api/rooms/first/messages');
  assert.equal(post.body.intent, 'supplement');
  assert.equal(post.body.replyToTaskId, 'task:original');
  assert.equal(post.body.text, '再补一条原任务资料');
});

Given('一条独立委托为{string}登记了成员 B 且保存于{string}队列', function (this: SpecWorld, role: string, backend: string) {
  const directory = backend === 'SQLite' ? mkdtempSync(join(tmpdir(), 'gherkin-admission-')) : undefined;
  const store = directory ? new SqliteStore(join(directory, 'team.sqlite')) : new MemoryStore();
  const engine = new TeamEngine(store, configuration(), () => 100);
  admissions.set(this, { store, engine, ...(directory ? { directory } : {}) });
  assert(engine.submit(room, { id: 'active', text: '整理方案' }).ok);
  assert.equal(engine.submit(room, { id: 'first', text: role === '负责人' ? '@B 新委托' : '大家独立评审这个方案', intent: 'new' }).code, 'QUEUED');
  assert.equal(engine.submit(room, { id: 'last', text: '整理独立清单', intent: 'new' }).code, 'QUEUED');
  const queued = engine.view(room, 'task:first')!;
  assert.equal(queued.phase, 'queued');
  assert.equal(queued.context.owner, role === '负责人' ? 'B' : 'A');
  if (role === '指定评审成员') assert(queued.context.queuedStartup?.reviewTargets?.includes('B'));
});

When('服务移除 B 后重启且原任务结算', function (this: SpecWorld) {
  const admission = admissions.get(this)!;
  if (admission.directory) {
    admission.store.close();
    admission.store = new SqliteStore(join(admission.directory, 'team.sqlite'));
  }
  const config = admission.engine.config;
  admission.engine = new TeamEngine(admission.store, { ...config, bots: config.bots.filter(bot => bot.id !== 'B') }, () => 200);
  admission.engine.recover(room);
  assert.equal(admission.engine.view(room, 'task:first')?.phase, 'queued');
  assert(admission.engine.send(room, 'task:active', { type: 'STOP', id: 'stop-active', at: 200 }).ok);
});

Then('应暂停队首并说明 B 不可用，且没有启动工作或消耗执行与重试额度', async function (this: SpecWorld) {
  const { engine, store } = admissions.get(this)!;
  assert.equal(store.read(room).activeTaskId, 'task:first');
  const blocked = engine.view(room, 'task:first')!;
  assert.equal(blocked.phase, 'waitingHuman');
  assert.match(blocked.context.reason, /成员 B.*不可用/);
  assert(engine.timeline(room).some(message => message.taskId === 'task:first' && message.text === blocked.context.reason));
  assert.deepEqual(engine.pending(room, 'task:first'), []);
  const runner = new WorkRunner(engine, { async execute() { assert.fail('暂停委托启动了模型请求'); } }, () => 200);
  assert.equal(await runner.runOne(room, 'task:first'), false);
  engine.recover(room);
  const context = engine.view(room, 'task:first')!.context;
  assert.equal(context.reason, blocked.context.reason);
  assert.equal(context.intents.length, 0);
  assert.deepEqual([context.usage.ordinary, context.usage.retries], [0, 0]);
});

Then('后续委托应继续等待至用户处理该项', function (this: SpecWorld) {
  const { engine } = admissions.get(this)!;
  assert.equal(engine.view(room, 'task:last')?.phase, 'queued');
  const gate = engine.view(room, 'task:first')!.context.resilience?.gates.find(gate => gate.status === 'open');
  assert(gate && gate.decisions?.includes('skip'));
  assert(engine.send(room, 'task:first', { type: 'HUMAN_GATE_DECISION', gateId: gate.id, decision: 'skip', id: 'skip-first', at: 200 }).ok);
  assert.equal(engine.view(room)?.context.taskId, 'task:last');
  assert.equal(engine.pending(room, 'task:last')[0]?.kind, 'owner');
});
