import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CloudflareWebTools, OpenAICompatibleAdapter, SqliteStore, TeamEngine, WorkRunner, type Intent } from '../../src/index.js';
import { persistTask, restoreTask, taskPhase } from '../../src/task.machine.js';
import { nextTaskWake, pendingWork } from '../../src/task/scheduling.js';
import type { RoomSnapshot } from '../../src/web/contracts.js';
import { createWebServer } from '../../src/web/http.js';
import { WebService } from '../../src/web/service.js';
import { HumanBlockers } from '../../web/src/HumanBlockers.js';
import { phaseLabel } from '../../web/src/ui.js';
import { InputIntentFixture, intentConfig } from '../input-intent-fixture.js';
import { LocalModel } from '../local-model-fixture.js';
import { mapIntent } from '../map-reduce-fixture.js';
import { finishMapMember, mapMember, recoveryConfiguration, startNetworkDuringRepair, waitMapMember } from '../model-network-recovery-model-fixture.js';
import { modelResponse, type CapturedModelRequest } from '../model-regeneration-fixture.js';
import { userMessages } from '../model-request-schema-fixture.js';
import { ResilientPartitionModel } from '../partition-resilience-model-fixture.js';
import type { SpecWorld } from './steps.js';

const sourceUrl = 'https://reference.example/transport';
const sourceText = '铁路在本月使用临时站台，需提前确认。';
const peerText = '同行分片已确认住宿的取消条件。';

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

class NetworkRun {
  readonly fixture = new InputIntentFixture(intentConfig({ retries: 10 }), true);
  readonly requests: CapturedModelRequest[] = [];
  readonly reads: string[] = [];
  readonly enteredFollowup = deferred();
  readonly releaseFailure = deferred();
  workId = '';
  acquisitionId = '';
  running?: Promise<boolean>;
  waiting?: Intent;
  offline = false;
  service?: WebService;
  server?: ReturnType<typeof createWebServer>;
  origin = '';

  constructor(readonly retryAfterSeconds?: number) {}

  readonly web = new CloudflareWebTools({ env: {}, transport: async input => {
    this.reads.push(String(input));
    assert.equal(String(input), sourceUrl);
    return new Response(sourceText, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  } });

  readonly adapter = new OpenAICompatibleAdapter(this.fixture.config, { clock: () => this.fixture.now, transport: async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as CapturedModelRequest;
    this.requests.push(request);
    if (this.requests.length === 1) return modelResponse({ type: 'web_fetch', url: sourceUrl });
    if (this.requests.length === 2) {
      this.enteredFollowup.release();
      await this.releaseFailure.promise;
      if (this.retryAfterSeconds !== undefined) return new Response(null, { status: 503, headers: { 'retry-after': String(this.retryAfterSeconds) } });
      throw transportError();
    }
    if (this.offline) throw transportError();
    const receipt = userMessages(request).find(message => message.type === 'web_fetch_result');
    assert.partialDeepStrictEqual(receipt, { hostEvidence: { evidenceId: this.acquisitionId, status: 'acquired' } });
    assert(typeof receipt?.text === 'string');
    assert.match(receipt.text, new RegExp(sourceText));
    return modelResponse({ type: 'answer', text: `${sourceText}\n来源 ${sourceUrl}`, status: 'success' });
  } });

  get work() {
    const work = this.fixture.context().intents.find(item => item.id === this.workId);
    assert(work);
    return work;
  }

  runAttempt() {
    return new WorkRunner(this.fixture.engine, this.adapter, () => this.fixture.now, undefined, this.web)
      .runOne(this.fixture.room, this.fixture.task, this.workId);
  }

  async acquire() {
    this.fixture.response = () => modelResponse({ type: 'interpretation', spec: mapIntent() });
    assert(this.fixture.submit().ok);
    assert(await this.fixture.run());
    const work = this.fixture.engine.pending(this.fixture.room, this.fixture.task).find(item => item.kind === 'assistance');
    assert(work);
    this.workId = work.id;
    this.running = this.runAttempt();
    await Promise.race([this.enteredFollowup.promise, this.running.then(() => assert.fail('模型应在完成网页读取后发出后续请求'))]);
    const receipt = this.work.hostAcquisitions?.[0];
    assert(receipt?.status === 'acquired');
    assert.equal(receipt.content, sourceText);
    this.acquisitionId = receipt.id;
  }

  async failFollowup() {
    this.releaseFailure.release();
    assert(await this.running);
    this.waiting = this.work;
    assert.equal(this.waiting.modelRetry?.status, 'waiting');
    assert.equal(typeof this.waiting.modelRetry.retryAt, 'number');
  }

  async probe() {
    const due = this.work.modelRetry?.retryAt;
    assert.equal(typeof due, 'number');
    this.fixture.now = due!;
    assert(await this.runAttempt());
  }

  async exhaust() {
    this.offline = true;
    await this.failFollowup();
    await this.probe();
    await this.probe();
    await this.probe();
    this.offline = false;
  }

  async finishPeer() {
    const peer = this.fixture.engine.pending(this.fixture.room, this.fixture.task)
      .find(item => item.kind === 'assistance' && item.id !== this.workId);
    assert(peer);
    const adapter = { execute: async () => ({ type: 'answer' as const, text: peerText, status: 'success' as const }) };
    const runner = new WorkRunner(this.fixture.engine, adapter, () => this.fixture.now);
    assert(await runner.runOne(this.fixture.room, this.fixture.task, peer.id));
  }

  async prepareServiceRoom(at = Date.now() - 40_000) {
    this.fixture.now = at;
    const service = new WebService(this.fixture.config, this.fixture.path!, { execute: async () => assert.fail('尚未提交任务') });
    try {
      await service.ready();
      this.fixture.room = service.createRoom('模型网络续办').id;
    } finally { await service.close(); }
  }

  async openService() {
    this.fixture.now = Date.now();
    this.service = new WebService(this.fixture.config, this.fixture.path!, { execute: (work, signal, scope) => {
      if (work.id === this.workId) return this.adapter.execute(work, signal, scope);
      return Promise.resolve({ type: 'answer', text: peerText, status: 'success' });
    } }, this.web);
    await this.service.ready();
    this.server = createWebServer(this.service);
    const server = this.server;
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    this.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async request(route = '', body?: object, expectedStatus = 200) {
    const response = await fetch(`${this.origin}/api/rooms/${this.fixture.room}${route}`, {
      ...(body ? { method: 'POST', headers: { origin: this.origin, 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(3_000),
    });
    const result: unknown = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(result));
    return result;
  }

  async untilWorkSettles() {
    const deadline = Date.now() + 3_000;
    while (this.work.status !== 'done' && Date.now() < deadline) await delay(5);
    assert.equal(this.work.status, 'done');
  }

  async close() {
    this.releaseFailure.release();
    await this.running?.catch(() => {});
    const server = this.server;
    try {
      if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await this.service?.close();
    } finally { this.fixture.close(); }
  }
}

function transportError() {
  return Object.assign(new Error('受控连接中断'), { code: 'ECONNRESET' });
}

const runs = new WeakMap<SpecWorld, NetworkRun>();
const parallelRuns = new WeakMap<SpecWorld, { model: ResilientPartitionModel; first: Intent; second: Intent; finished: Intent;
  whileProbing?: boolean; beforeStagger?: boolean; resumed?: Intent }>();
const restrictedRuns = new WeakMap<SpecWorld, { denied: LocalModel; uncertain: LocalModel; rejectedCode?: string }>();
const repairRuns = new WeakMap<SpecWorld, { model: LocalModel; original: Intent; usage: LocalModel['c']['usage'] }>();

async function acquire(world: SpecWorld) {
  const run = new NetworkRun();
  runs.set(world, run);
  await run.acquire();
  return run;
}

function current(world: SpecWorld) {
  const run = runs.get(world);
  assert(run);
  return run;
}

Given('一个正在执行的分片已保存一次读取的结果', async function (this: SpecWorld) {
  await acquire(this);
});

When('下一次模型请求发生可重试的网络故障且在退避后恢复', async function (this: SpecWorld) {
  const run = current(this);
  await run.finishPeer();
  await run.failFollowup();
  const backoff = run.waiting!.modelRetry!;
  const retryAt = backoff.retryAt!;
  assert(retryAt > run.fixture.now);
  assert.equal(await run.runAttempt(), false, '补试时间到达前不得发送请求');
  assert.equal(run.requests.length, 2);
  run.fixture.reopen();
  assert.deepEqual(run.work.modelRetry, backoff, '重开数据库后应读回原检查点与退避时间');
  const { config, room, store, task } = run.fixture;
  assert(store instanceof SqliteStore);
  const beforeRetry = [retryAt - 1];
  new TeamEngine(store, config, () => beforeRetry.shift() ?? retryAt).refreshSchedule(room);
  assert.deepEqual(store.scheduledTasks(retryAt, room).map(work => work.taskId), [task], '刷新跨过补试边界时仍应按原时间唤醒');
  await run.probe();
});

Then('故障期间应提示等待重试并保留已保存资料', function (this: SpecWorld) {
  const run = current(this);
  assert.partialDeepStrictEqual(run.waiting, { status: 'pending', modelRetry: { status: 'waiting', code: 'MODEL_NETWORK_ERROR' } });
  assert.equal(run.waiting!.hostAcquisitions?.[0]?.id, run.acquisitionId);
  assert(run.waiting!.modelRetry!.checkpoint?.some(message => message.content.includes(run.acquisitionId)));
});

Then('只应补发失败的模型请求且不应重做已完成的读取', function (this: SpecWorld) {
  const run = current(this);
  assert.deepEqual(run.reads, [sourceUrl]);
  assert.equal(run.requests.length, 3);
  const webExchange = (request: CapturedModelRequest) => userMessages(request).find(message => message.type === 'web_fetch_result');
  assert.deepEqual(webExchange(run.requests[2]!), webExchange(run.requests[1]!));
  const context = run.fixture.context();
  assert.deepEqual(run.work.hostAcquisitions, run.waiting!.hostAcquisitions);
  assert.equal(context.discussion!.mapReduce!.assignments.filter(item => item.workId === run.workId).length, 1);
  assert.partialDeepStrictEqual(context.discussion!.results.find(item => item.workId === run.workId), { status: 'success', answer: `${sourceText}\n来源 ${sourceUrl}` });
});

Given('同一任务有多个分片等待同一路径恢复且另一分片已完成', function (this: SpecWorld) {
  const model = new ResilientPartitionModel(recoveryConfiguration);
  const [first, second, finished] = model.pending('assistance').map(part => model.start(part));
  assert(first && second && finished);
  finishMapMember(model, finished, peerText);
  waitMapMember(model, first, '首个分片已保存的材料');
  waitMapMember(model, second, '第二个分片已保存的材料');
  parallelRuns.set(this, { model, first, second, finished });
});

When('下一次补试可开始且首个补试成功', function (this: SpecWorld) {
  const state = parallelRuns.get(this)!;
  const { model, first, second } = state;
  model.sequence = Math.max(mapMember(model, first.id).modelRetry!.retryAt!, mapMember(model, second.id).modelRetry!.retryAt!);
  const alreadyAssigned = model.pending('assistance').find(work => !work.modelRetry);
  assert(alreadyAssigned);
  finishMapMember(model, model.start(alreadyAssigned), '下一份健康分片已经收集完成');
  const probe = model.start(mapMember(model, first.id));
  state.whileProbing = model.send({ type: 'CLAIM', intentId: second.id }).ok;
  const response = model.send({ type: 'MODEL_NETWORK_OK', intentId: probe.id, attempt: probe.attempt, fence: probe });
  assert(response.ok, response.code);
  state.beforeStagger = model.send({ type: 'CLAIM', intentId: second.id }).ok;
  model.sequence = mapMember(model, second.id).modelRetry!.retryAt!;
  finishMapMember(model, probe, '首个分片从保存材料继续完成');
  state.resumed = model.start(mapMember(model, second.id));
});

Then('其余等待分片应在首个成功后逐步续办', function (this: SpecWorld) {
  const state = parallelRuns.get(this)!;
  assert.equal(state.whileProbing, false);
  assert.equal(state.beforeStagger, false);
  assert.partialDeepStrictEqual(state.resumed, { id: state.second.id, attempt: state.second.attempt + 1,
    modelRetry: { status: 'probing', checkpoint: [{ role: 'user', content: '第二个分片已保存的材料' }] } });
});

Then('已完成分片的结果应保留', function (this: SpecWorld) {
  const { model, finished } = parallelRuns.get(this)!;
  const peer = model.context.discussion?.results.find(item => item.workId === finished.id);
  assert.partialDeepStrictEqual(peer, { status: 'success', answer: peerText });
  assert.equal(mapMember(model, finished.id).attempt, finished.attempt);
});

Given('当前工作保存了可安全续办的进度', async function (this: SpecWorld) {
  await acquire(this);
});

When('自动补试耗尽且模型路径仍然不可用', async function (this: SpecWorld) {
  await current(this).exhaust();
});

Then('任务应提示网络续办已暂停并保留原有进度', async function (this: SpecWorld) {
  const run = current(this);
  assert.partialDeepStrictEqual(run.work, { status: 'pending', modelRetry: { status: 'paused', retries: 3 } });
  assert.deepEqual(run.work.hostAcquisitions, run.waiting!.hostAcquisitions);
  assert.deepEqual(run.reads, [sourceUrl]);
  assert.equal(run.requests.length, 5);
  assert.equal(run.fixture.context().outcome, null);
  assert.equal(await run.runAttempt(), false, '暂停后应等待用户操作');
});

Given('网络续办已暂停且任务保留了已有成果', async function (this: SpecWorld) {
  const run = new NetworkRun();
  runs.set(this, run);
  await run.prepareServiceRoom();
  await run.acquire();
  await run.finishPeer();
  await run.exhaust();
  assert.equal(run.work.modelRetry?.status, 'paused');
  await run.openService();
  const snapshot = await run.request() as RoomSnapshot;
  const task = snapshot.tasks.find(item => item.id === run.fixture.task);
  assert.partialDeepStrictEqual(task?.modelNetwork, { status: 'paused', actions: { retry: true, partial: true } });
});

When('用户选择「{word}」', async function (this: SpecWorld, choice: string) {
  const run = current(this);
  const { task: taskId } = run.fixture;
  const { epoch, goalVersion } = run.fixture.context();
  const id = 'network-user-choice';
  if (choice === '停止') {
    await run.request('/stop', { id, taskId });
  } else {
    assert(choice === '恢复重试' || choice === '交付已有成果');
    if (choice === '恢复重试') {
      await run.request('/model-network-decision', { id, taskId, epoch, goalVersion: goalVersion + 1, decision: 'retry' }, 409);
      assert.equal(run.work.modelRetry?.status, 'paused');
      assert.equal(run.requests.length, 5);
    }
    await run.request('/model-network-decision', { id, taskId, epoch, goalVersion, decision: choice === '恢复重试' ? 'retry' : 'partial' });
  }
});

Then('网络续办应「{word}」', async function (this: SpecWorld, action: string) {
  const run = current(this);
  if (action === '从原进度继续') {
    await run.untilWorkSettles();
    const result = run.fixture.context().discussion?.results.find(item => item.workId === run.workId);
    assert.partialDeepStrictEqual(result, { status: 'success', answer: `${sourceText}\n来源 ${sourceUrl}` });
    assert.equal(run.requests.length, 6);
  } else if (action === '保留成果并声明尚未完成的范围') {
    const context = run.fixture.context();
    assert.equal(context.outcome, 'partial');
    const frozen = context.resilience?.frozen;
    assert(frozen);
    assert(frozen.text.includes('分片 alpha 未完成'));
    assert(context.artifacts.some(item => frozen.artifactIds.includes(item.id) && item.content.includes(peerText)));
    assert.equal(run.requests.length, 5);
  } else {
    assert.equal(action, '停止任务并关闭网络重试');
    assert.equal(run.fixture.context().outcome, 'stopped');
    assert.equal(run.fixture.engine.pending(run.fixture.room, run.fixture.task).some(work => work.id === run.workId), false);
    assert.equal(run.requests.length, 5);
  }
  assert.deepEqual(run.reads, [sourceUrl]);
  assert.equal(run.work.hostAcquisitions?.[0]?.id, run.acquisitionId);
});

Given('同一个工作已保存检查点和下次网络补试时间', async function (this: SpecWorld) {
  const run = new NetworkRun(30);
  runs.set(this, run);
  await run.prepareServiceRoom(Date.now());
  await run.acquire();
  await run.failFollowup();
  assert.equal(run.work.modelRetry?.retryAt, run.fixture.now + 30_000);
});

When('服务重启后用户在补试前停止任务', async function (this: SpecWorld) {
  const run = current(this);
  await run.openService();
  assert.deepEqual(run.work.modelRetry, run.waiting!.modelRetry);
  const snapshot = await run.request() as RoomSnapshot;
  const task = snapshot.tasks.find(item => item.id === run.fixture.task);
  assert.partialDeepStrictEqual(task?.modelNetwork, { status: 'waiting', retryAt: run.waiting!.modelRetry!.retryAt });
  await run.request('/stop', { id: 'stop-before-retry', taskId: run.fixture.task });
});

Then('不应发出补试且应保留已有成果', async function (this: SpecWorld) {
  const run = current(this);
  run.fixture.now = run.waiting!.modelRetry!.retryAt!;
  assert.equal(await run.runAttempt(), false);
  assert.equal(run.requests.length, 2);
  assert.equal(run.fixture.context().outcome, 'stopped');
  assert.deepEqual(run.work.hostAcquisitions, run.waiting!.hostAcquisitions);
});

Given('模型请求被鉴权拒绝或原工作有尚未核实的本地操作效果', function (this: SpecWorld) {
  const denied = new LocalModel(recoveryConfiguration);
  const uncertain = new LocalModel(recoveryConfiguration);
  assert(denied.send({ type: 'CONSUME', intentId: denied.work.id }).ok);
  assert(uncertain.send({ type: 'CONSUME', intentId: uncertain.work.id }).ok);
  assert(uncertain.request().ok);
  assert(uncertain.claim().ok);
  assert(uncertain.started().ok);
  assert(uncertain.result({ effectsKnown: false }).ok);
  assert.equal(uncertain.op?.status, 'uncertain');
  restrictedRuns.set(this, { denied, uncertain });
});

When('系统结算该次异常', function (this: SpecWorld) {
  const state = restrictedRuns.get(this)!;
  const { denied, uncertain } = state;
  const failure = denied.send({ type: 'WORK_FAILED', intentId: denied.work.id, attempt: denied.work.attempt, fence: denied.work,
    code: 'MODEL_HTTP_401', reason: 'Model HTTP 401', transient: false });
  assert(failure.ok, failure.code);
  state.rejectedCode = uncertain.send({ type: 'MODEL_NETWORK_WAIT', intentId: uncertain.work.id, attempt: uncertain.work.attempt,
    fence: uncertain.work, stage: 'body', code: 'MODEL_NETWORK_ERROR' }).code;
});

Then('不应由网络续办重新启动受约束的操作', function (this: SpecWorld) {
  const { denied, uncertain, rejectedCode } = restrictedRuns.get(this)!;
  assert(denied.c.resilience?.gates.some(gate => gate.cause === 'modelServiceError' && gate.code === 'MODEL_HTTP_401' && gate.status === 'open'));
  assert.equal(denied.c.intents[0]!.modelRetry, undefined);
  assert.equal(rejectedCode, 'MODEL_NETWORK_WORK_UNAVAILABLE');
  assert.equal(uncertain.c.intents[0]!.modelRetry, undefined);
  assert.partialDeepStrictEqual(uncertain.op, { status: 'uncertain', attempt: 1 });
});

Given('当前工作在有限修复期间因模型网络故障等待补试并已保存进度', function (this: SpecWorld) {
  const model = startNetworkDuringRepair();
  const original = model.c.intents.find(work => work.id === model.work.id)!;
  assert.equal(original.modelRetry?.status, 'waiting');
  assert(original.modelRetry.checkpoint?.length);
  assert(model.send({ type: 'ARTIFACT', artifact: { id: 'saved-repair', name: '已完成分析.md', content: '有限修复期间已经取得的分析结果' } }).ok);
  repairRuns.set(this, { model, original, usage: structuredClone(model.c.usage) });
});

When('局部修复期限到达且任务总处理窗口仍有效', function (this: SpecWorld) {
  const { model } = repairRuns.get(this)!;
  const { repairDeadline, hardDeadline } = model.c.resilience!.window;
  assert(repairDeadline !== undefined && repairDeadline < hardDeadline);
  model.at = repairDeadline;
  assert(model.send({ type: 'SUPERVISE' }).ok);
});

Then('系统应保留原有进度并暂停网络续办', function (this: SpecWorld) {
  const { model, original, usage } = repairRuns.get(this)!;
  const work = model.c.intents.find(item => item.id === original.id)!;
  assert.equal(work.status, 'pending');
  assert.deepEqual(work.modelRetry, { ...original.modelRetry, status: 'paused' });
  assert.deepEqual(model.c.usage, usage);
  assert.equal(model.c.outcome, null);
  assert.equal(model.c.resilience?.frozen, undefined);
  const view = { phase: taskPhase(model.snapshot), context: model.c };
  assert(!pendingWork(view, model.c.config, model.at).some(item => item.id === work.id));
  const nextWake = nextTaskWake(view, model.c.config, model.at);
  assert(nextWake !== null && nextWake > model.at);
  assert.equal(model.send({ type: 'MODEL_NETWORK_DECISION', decision: 'retry' }).code, 'MODEL_NETWORK_RETRY_UNAVAILABLE');
});

Then('用户仍可交付已有成果或停止', function (this: SpecWorld) {
  const { model, usage } = repairRuns.get(this)!;
  const paused = structuredClone(persistTask(model.snapshot));
  assert(model.send({ type: 'MODEL_NETWORK_DECISION', decision: 'partial' }).ok);
  assert.equal(model.c.outcome, 'partial');
  assert(model.c.resilience?.frozen?.artifactIds.includes('saved-repair'));
  assert.deepEqual(model.c.usage, usage);

  model.snapshot = restoreTask(paused);
  assert(model.send({ type: 'STOP' }).ok);
  assert.equal(model.c.outcome, 'stopped');
  assert(model.c.artifacts.some(item => item.id === 'saved-repair'));
  assert.deepEqual(model.c.usage, usage);
});

Given('一个分片正在等待网络重试', async function (this: SpecWorld) {
  const run = new NetworkRun(30);
  runs.set(this, run);
  await run.prepareServiceRoom(Date.now());
  await run.acquire();
  await run.failFollowup();
  assert(run.waiting?.modelRetry?.checkpoint?.some(item => item.content.includes(run.acquisitionId)));
});

When('同一任务收到必须人工处理的授权结果', async function (this: SpecWorld) {
  const run = current(this);
  const { engine, room, task, config } = run.fixture;
  const peer = engine.pending(room, task).find(work => work.kind === 'assistance' && work.id !== run.workId);
  assert(peer);
  const adapter = new OpenAICompatibleAdapter(config, {
    clock: () => run.fixture.now,
    transport: async () => new Response(null, { status: 401 }),
  });
  const runner = new WorkRunner(engine, adapter, () => run.fixture.now);
  assert(await runner.runOne(room, task, peer.id));
  await run.openService();
});

Then('任务应提示等待用户处理并提供授权入口', async function (this: SpecWorld) {
  const run = current(this);
  const snapshot = await run.request() as RoomSnapshot;
  const task = snapshot.tasks.find(item => item.id === run.fixture.task);
  assert.partialDeepStrictEqual(task, { phase: 'waitingHuman', supervision: { status: 'waitingHuman' },
    modelNetwork: { status: 'waiting' } });
  assert.equal(phaseLabel(task), '等待你的回复');
  const blocker = snapshot.blockers?.find(item => item.taskId === run.fixture.task && item.code === 'MODEL_HTTP_401');
  assert(blocker);
  assert.partialDeepStrictEqual(blocker, { scope: 'task', requiredHuman: true, status: 'open' });
  assert.deepEqual(blocker.actions.map(action => action.id), ['skip', 'stop']);
  const controls = renderToStaticMarkup(createElement(HumanBlockers, {
    roomId: run.fixture.room, blockers: [blocker], connected: true,
  }));
  assert.match(controls, /模型服务调用失败/);
});

Then('应保留正在等待网络重试的原工作和进度', function (this: SpecWorld) {
  const run = current(this);
  assert.partialDeepStrictEqual(run.work, { id: run.waiting!.id, attempt: run.waiting!.attempt, status: 'pending' });
  assert.deepEqual(run.work.modelRetry, run.waiting!.modelRetry);
  assert.deepEqual(run.work.hostAcquisitions, run.waiting!.hostAcquisitions);
  assert.equal(run.requests.length, 2);
});

After(async function (this: SpecWorld) {
  await runs.get(this)?.close();
  runs.delete(this);
});
