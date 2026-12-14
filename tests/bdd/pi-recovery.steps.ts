import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { OpenAICompatibleAdapter } from '../../src/model-adapter.js';
import { SqliteStore } from '../../src/store.js';
import { WebService } from '../../src/web/service.js';
import { processingWindow, taskHumanGate } from '../../src/task/resilience.js';
import type { WorkAdapter } from '../../src/runner.js';
import type { Intent } from '../../src/types.js';
import { hostUntil } from '../host-approval-fixture.js';
import { piFixture, type PiFixture } from '../pi-fixture.js';
import type { SpecWorld } from './steps.js';

class Recovery {
  readonly owner: string;
  readonly calls: Intent[] = [];
  deadline?: number;
  waitId?: string;
  wakeAt?: number;
  requests = 0;
  readonly adapter: WorkAdapter = { execute: async work => {
    this.calls.push(work);
    return { type: 'deliver', text: '已补全本月数据', artifactIds: [] };
  } };

  constructor(readonly f: PiFixture) {
    const text = '核实本月数据';
    const reply = f.engine.submit(f.room, { id: 'M1', text, goal: { text, criteria: ['有数据依据'], constraints: [], requiredArtifacts: 0 } });
    assert(reply.ok && reply.taskId === f.task);
    const [work] = f.engine.pending(f.room, f.task);
    assert(work?.kind === 'owner' && work.replay === 'safe');
    this.owner = work.id;
    f.adapter = this.adapter;
  }

  get view() { return this.f.engine.view(this.f.room, this.f.task)!; }
  get work() { return this.view.context.intents.find(i => i.id === this.owner)!; }
  run() { return this.f.host.runOne(this.f.room, this.f.task, this.owner); }

  async interrupt(point: 'stopped' | 'inflight') {
    const f = this.f;
    await f.close();
    const child = spawnSync(process.execPath, ['--experimental-transform-types', '--loader', './tests/fixtures/typescript-loader.mjs',
      'tests/pi-recovery-child.ts', point, f.path, f.piPath, f.room, f.task, this.owner], { encoding: 'utf8', timeout: 15_000 });
    assert.ifError(child.error);
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), { point, workId: this.owner, attempt: 1 });
  }
}

interface RecoveryWorld extends SpecWorld { recovery: Recovery; provider?: Server }

Given('任务当前处于{string}', { timeout: 20_000 }, async function (this: RecoveryWorld, state: string) {
  const f = piFixture(this);
  if (state === '已有保存的进展检查期限') f.config.limits.progressIntervalMs = 2000;
  const s = this.recovery = new Recovery(f);
  if (state === '尚有可安全恢复的未完成执行') return s.interrupt('inflight');
  if (state === '等待尚未结算的协助') {
    f.adapter = { execute: async () => ({ type: 'help', requestId: 'H1', target: 'B', question: '核对数据', expected: '核对结果' }) };
    assert(await s.run());
    const help = s.view.context.intents.find(i => i.kind === 'assistance');
    assert(help && help.deadline !== null && help.payload.requestId === 'H1');
    s.deadline = help.deadline;
    s.waitId = help.id;
  } else if (state === '等待用户决定') {
    f.adapter = { execute: async () => ({ type: 'askUser', question: '是否计入补录数据？' }) };
    assert(await s.run());
    const gate = taskHumanGate(s.view.context);
    assert(gate?.status === 'open');
    s.waitId = gate.id;
  } else {
    assert.equal(state, '已有保存的进展检查期限');
    // Two matching failures below the repetition limit make a progress check due before supervision.
    for (const id of ['failure1', 'failure2']) assert(f.engine.send(f.room, f.task, { id, at: f.now,
      type: 'FAILURE_SIGNAL', operation: 'read', parameters: 'week', resource: 'r', error: 'unavailable', result: 'failed' }).ok);
    assert.equal(f.engine.nextWake(f.room), s.view.context.nextCheckAt);
  }
  const wake = f.engine.nextWake(f.room);
  assert(wake !== null && wake > f.now);
  s.wakeAt = wake;
  await f.host.schedule(f.room, wake);
  await hostUntil(() => f.host.wake().at, at => at === wake);
});

When('后端重新打开存储并检查活动任务', async function (this: RecoveryWorld) {
  const s = this.recovery, f = s.f;
  await f.reopen();
  f.adapter = s.adapter;
  if (s.wakeAt === undefined) {
    assert.equal(s.work.status, 'inflight');
    assert(await f.host.activeTaskId(f.room, f.task, s.owner));
  }
  await f.recover();
  f.host.resume();
  if (s.wakeAt === undefined) await hostUntil(() => s.work.status, status => status === 'done');
});

Then('应恢复{string}', async function (this: RecoveryWorld, next: string) {
  const s = this.recovery, f = s.f;
  const { phase, context } = s.view;
  if (next === '恢复原执行') {
    assert.deepEqual(s.calls.map(w => [w.id, w.attempt]), [[s.owner, 2]]);
    assert.equal(context.candidate?.text, '已补全本月数据');
    return;
  }
  assert.equal(f.host.wake().at, s.wakeAt);
  assert.equal(f.engine.nextWake(f.room), s.wakeAt);
  assert.deepEqual(f.woken, []);
  if (next === '恢复等待关系及其期限') {
    assert.equal(phase, 'waitingAssistance');
    const [work] = f.engine.pending(f.room, f.task);
    assert(work && work.id === s.waitId && work.deadline === s.deadline);
    assert.equal(work.payload.requestId, 'H1');
    assert.partialDeepStrictEqual(context.assists, [{ id: 'H1', requestedBy: 'A', target: 'B', consumed: false }]);
  } else if (next === '保持等待且不调用模型') {
    assert.equal(phase, 'waitingHuman');
    assert.equal(taskHumanGate(context)?.id, s.waitId);
    assert.equal(taskHumanGate(context)?.status, 'open');
    assert.equal(s.wakeAt, processingWindow(context).hardDeadline);
    assert.deepEqual(f.engine.pending(f.room, f.task), []);
    assert.deepEqual(s.calls, []);
  } else {
    assert.equal(next, '重新安排对应检查');
    assert.equal(context.nextCheckAt, s.wakeAt);
    f.now = context.nextCheckAt;
    f.host.resume();
    await hostUntil(() => f.woken, rooms => rooms.includes(f.room));
    assert.deepEqual(f.woken, [f.room]);
    f.engine.tick(f.room);
    assert.equal(s.view.phase, 'coordinating');
    assert.equal(f.engine.pending(f.room, f.task)[0]?.kind, 'facilitator');
  }
});

Then('不应留下没有动作、等待关系或检查期限的活动任务', function (this: RecoveryWorld) {
  const { f } = this.recovery;
  const tasks = f.engine.viewTasks(f.room);
  assert(tasks.length);
  for (const { context: c, phase } of tasks) {
    assert.notEqual(phase, 'ended');
    assert(f.engine.pending(f.room, c.taskId).length || taskHumanGate(c) || c.assists.some(h => !h.consumed)
      || f.store.scheduledTasks(c.nextCheckAt, f.room).some(entry => entry.taskId === c.taskId && entry.wakeAt !== null));
  }
});

Given('存储已经无法可靠提交状态', function (this: RecoveryWorld) {
  const f = piFixture(this);
  this.recovery = new Recovery(f);
  f.store.failNextCommit = true;
});

When('有新的派发操作准备执行', async function (this: RecoveryWorld) {
  await assert.rejects(this.recovery.run(), /PI_DURABLE_UNAVAILABLE|Injected commit failure/);
});

Then('不应发出该操作', function (this: RecoveryWorld) {
  assert.deepEqual(this.recovery.calls, []);
  assert.equal(this.recovery.view.context.usage.ordinary, 0);
  assert.equal(this.recovery.work.status, 'pending');
});

// A second room loses its commit while the first adapter ignores cancellation.
// STOP cannot commit either, but closing Pi must still release the in-flight wait.
async function verifyShutdownOnStorageFault(f: PiFixture) {
  let pending: AbortSignal | undefined;
  let calls = 0;
  const config = { ...f.config, inputAnalysis: { enabled: false } };
  const adapter: WorkAdapter = { async execute(_work, signal) {
    if (++calls === 1) {
      pending = signal;
      return new Promise<never>(() => {});
    }
    const store = service.engine.store;
    assert(store instanceof SqliteStore);
    store.failNextCommit = true;
    return { type: 'deliver', text: '未提交的结果', artifactIds: [] };
  } };
  const service = new WebService(config, join(f.directory, 'closing.sqlite'), adapter,
    undefined, false, undefined, undefined, { piDurable: true });
  try {
    await service.ready();
    const first = service.createRoom().id, second = service.createRoom().id;
    assert(service.submit(first, { id: 'M1', text: '第一份月报' }).ok);
    const running = await hostUntil(() => pending, Boolean);
    assert(running && !running.aborted);
    assert(service.submit(second, { id: 'M2', text: '第二份月报' }).ok);
    await hostUntil(() => service.engine.healthy, healthy => !healthy);
    assert(!service.health().healthy && !service.piDurableHost?.healthy);
    await assert.rejects(service.close(), /Storage fault/);
    assert(running.aborted);
    assert.equal(calls, 2);
  } finally { await service.close().catch(() => {}); }
}

Then('应报告存储故障并停止新增工作', { timeout: 12_000 }, async function (this: RecoveryWorld) {
  const s = this.recovery, f = s.f;
  assert(!f.engine.healthy && !f.host.healthy);
  assert.throws(() => f.engine.submit(f.room, { id: 'M2', text: '另一个委托' }), /Storage fault/);
  await assert.rejects(s.run(), /PI_DURABLE_UNAVAILABLE/);
  assert.equal(s.calls.length, 0);
  await verifyShutdownOnStorageFault(f);
});

Then('只能在宿主恢复持久存储后重查未完成意图', async function (this: RecoveryWorld) {
  const s = this.recovery, f = s.f;
  await f.reopen();
  await f.recover();
  // Recovery of the Squad store alone is insufficient if Pi itself cannot durably admit work.
  const db = new DatabaseSync(f.piPath);
  try {
    db.exec("CREATE TRIGGER fail_admission BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT, 'admission failed'); END");
    await assert.rejects(s.run(), /admission failed/);
    assert.equal(f.host.healthy, false);
    await assert.rejects(s.run(), /PI_DURABLE_UNAVAILABLE/);
    assert.equal(s.calls.length, 0);
    assert.equal(s.work.status, 'pending');
    db.exec('DROP TRIGGER fail_admission');
  } finally { db.close(); }
  await f.reopen();
  await f.recover();
  assert(f.host.healthy);
  assert(await s.run());
  assert.deepEqual(s.calls.map(w => w.id), [s.owner]);
});

Given('{string}的停止意图已经持久保存', { timeout: 20_000 }, async function (this: RecoveryWorld, name: string) {
  assert.equal(name, 'T1');
  this.recovery = new Recovery(piFixture(this));
  await this.recovery.interrupt('stopped');
});

When('后端重启并恢复未完成工作', async function (this: RecoveryWorld) {
  const s = this.recovery, f = s.f;
  await f.reopen();
  assert(s.view.context.stopped && s.work.status === 'inflight');
  assert(await f.host.activeTaskId(f.room, f.task, s.owner));
  await f.recover();
  f.host.resume();
  await hostUntil(() => f.host.activeTaskId(f.room, f.task, s.owner), id => id === undefined);
});

Then('不应重新派发{string}的旧操作', function (this: RecoveryWorld, name: string) {
  assert.equal(name, 'T1');
  const s = this.recovery;
  assert.equal(s.view.context.outcome, 'stopped');
  assert.equal(s.work.attempt, 1);
  assert.deepEqual(s.calls, []);
});

Then('应继续结算尚未结束的在途操作', function (this: RecoveryWorld) {
  const s = this.recovery;
  assert.equal(s.view.phase, 'ended');
  assert.equal(s.work.status, 'done');
  const cancel = s.view.context.intents.find(i => i.kind === 'cancel' && i.payload.intentId === s.owner);
  assert.equal(cancel?.status, 'done');
  assert.deepEqual(s.f.engine.pending(s.f.room, s.f.task), []);
});

After({ tags: '@BT_D12' }, async function (this: RecoveryWorld) {
  const server = this.provider;
  if (server) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

Given('{string}的一个模型请求在得到完整回答前中断', async function (this: RecoveryWorld, name: string) {
  assert.equal(name, 'T1');
  const f = piFixture(this);
  const server = this.provider = createServer((request, response) => {
    request.resume();
    request.once('end', () => {
      const s = this.recovery;
      if (++s.requests === 1) {
        // Advertise a longer payload so the real HTTP client sees an interrupted body.
        response.writeHead(200, { 'content-type': 'application/json', 'content-length': 1000, connection: 'close' });
        response.end('{"choices":[{"message":{"content":');
      } else {
        const content = JSON.stringify({ type: 'answer', text: '模型已返回完整月报' });
        response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
      }
    });
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  f.config.models = { default: 'test', services: { test: { baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'test' } } };
  const s = this.recovery = new Recovery(f);
  f.adapter = new OpenAICompatibleAdapter(f.config, { clock: () => f.now, env: {} });
  assert(await s.run());
  assert.equal(s.requests, 1);
  assert.equal(s.work.modelRetry?.stage, 'body');
  assert.equal(s.work.modelRetry?.status, 'waiting');
  assert.equal(s.work.attempt, 1);
});

When('按已配置的安全恢复策略重新请求模型', async function (this: RecoveryWorld) {
  const s = this.recovery, f = s.f;
  const due = s.work.modelRetry?.retryAt;
  assert(due && due > f.now);
  await f.reopen();
  await f.recover();
  assert.equal(s.work.modelRetry?.retryAt, due);
  assert.deepEqual(f.engine.pending(f.room, f.task), []);
  f.now = due;
  assert(await s.run());
});

Then('重试应仍关联原逻辑执行', function (this: RecoveryWorld) {
  const s = this.recovery, { f } = s;
  assert.equal(f.engine.viewTasks(f.room).length, 1);
  assert.equal(s.view.context.taskId, f.task);
  assert.deepEqual(s.view.context.intents.filter(i => i.kind === 'owner').map(i => i.id), [s.owner]);
  assert.equal(s.work.modelRetry?.status, 'recovered');
  assert.equal(s.view.context.candidate?.text, '模型已返回完整月报');
});

Then('不应宣称模型提供方仅收到过一次物理请求', function (this: RecoveryWorld) {
  const s = this.recovery;
  assert.equal(s.requests, 2);
  assert.equal(s.work.attempt, 2);
  assert.equal(s.view.context.usage.ordinary, 2);
  assert.equal(s.view.context.usage.retries, 1);
});
