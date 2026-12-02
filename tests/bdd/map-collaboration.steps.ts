import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { setTimeout } from 'node:timers/promises';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { CommandResult, InputAction, InputIntentSpec, Intent } from '../../src/index.js';
import type { RoomSnapshot, WebBlocker } from '../../src/web/contracts.js';
import { createWebServer } from '../../src/web/http.js';
import { WebService } from '../../src/web/service.js';
import { InputIntentFixture, intentConfig, parsedIntent } from '../input-intent-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

const tripGoal = '制定一份 15 天的欧洲自由行攻略。';
const defaults = ['9 月中下旬出行', '中等预算', '巴黎—瑞士—意大利路线'];
const replyText = '按默认方案';
const followupDecision = '费用必须按当地货币展示';
const clarification = `请确认路线与预算。默认采用${defaults.join('、')}。`;
const plan = {
  kind: 'mapReduce' as const,
  sharedInputs: defaults,
  partitions: [
    { id: 'transport', objective: '核对城际交通', expectedOutput: '列出各段车程、票价及出处' },
    { id: 'lodging', objective: '核对各站住宿', expectedOutput: '列出建议区域、每晚价格区间及出处' },
  ],
  synthesis: '按同一路线、日期和预算口径合并核对结果。',
};
const choices = {
  继续澄清: { mode: 'clarify', reason: '目的地和预算决定后才能核对行程。' },
  负责人直做: { mode: 'singleOwner', reason: '现有材料完整，只需按天整合。' },
  可并行分工: { mode: 'parallel', reason: '交通和住宿核查可独立完成并汇入同一行程。' },
} as const;
type Choice = keyof typeof choices;

function spec(action: InputAction, choice: Choice): InputIntentSpec {
  return parsedIntent(action, {
    objective: tripGoal, constraints: choice === '继续澄清' ? [] : defaults,
    expectedOutputs: ['15 天逐日行程'], acceptanceCriteria: ['交通、住宿与预算和路线一致'],
    collaboration: choices[choice],
    intentDetails: { participants: [], actions: [{ action: '制定', target: '15 天自由行攻略' }],
      confirmedConditions: choice === '继续澄清' ? [] : defaults },
    clarification: choice === '继续澄清' ? clarification : null,
    decomposition: choice === '可并行分工' ? plan : null,
  });
}

class CollaborationCase {
  readonly model = new InputIntentFixture(intentConfig({ retries: 0 }));
  readonly starts: Intent[] = [];
  choice: Choice = '继续澄清';
  askForDecision = false;
  readonly service = new WebService({ ...this.model.config, bots: this.model.config.bots.slice(0, 3) }, ':memory:', { execute: async (work, signal, scope) => {
    if (work.kind === 'interpretation') return this.model.adapter.execute(work, signal, scope);
    this.starts.push(work);
    if (work.kind === 'owner' && this.askForDecision) {
      this.askForDecision = false;
      return { type: 'askUser', question: '是否用当地货币展示费用？' };
    }
    signal.throwIfAborted();
    return new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  readonly server = createWebServer(this.service);
  readonly room = this.service.createRoom().id;
  gate?: WebBlocker;
  origin = '';
  taskId = '';

  async start() {
    this.model.response = request => {
      const { action } = request.context.input as { action: InputAction };
      const result = spec(action, this.choice);
      // A legacy model may still return a decomposition for an ordinary decision.
      if (action === 'decision') delete result.collaboration;
      return modelResponse({ type: 'interpretation', spec: result });
    };
    await new Promise<void>((resolve, reject) => this.server.once('error', reject).listen(0, '127.0.0.1', resolve));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    const response = await this.post('messages', { id: 'travel-request', text: tripGoal });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert(response.data.taskId);
    this.taskId = response.data.taskId;
  }

  async post(route: string, body: object) {
    const response = await fetch(`${this.origin}/api/rooms/${this.room}/${route}`, { method: 'POST',
      headers: { origin: this.origin, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) });
    return { status: response.status, data: await response.json() as CommandResult };
  }

  task(snapshot = this.service.snapshot(this.room)) { return snapshot.tasks.find(task => task.id === this.taskId)!; }

  async until(condition: (snapshot: RoomSnapshot) => boolean, expected: string) {
    const deadline = Date.now() + 3000;
    do {
      const snapshot = this.service.snapshot(this.room);
      if (condition(snapshot)) return snapshot;
      await setTimeout(5);
    } while (Date.now() < deadline);
    const snapshot = this.service.snapshot(this.room);
    assert.fail(`${expected}，实际为 ${this.task(snapshot).phase}，调用 ${this.starts.map(work => work.kind).join(', ')}`);
  }

  async waitForGate() {
    const snapshot = await this.until(view => view.blockers?.some(gate => gate.status === 'open') ?? false, '等待用户回复');
    this.gate = snapshot.blockers!.find(gate => gate.status === 'open')!;
  }

  clarify(entry: string, id = 'confirm-defaults', text = replyText) {
    assert(this.gate);
    if (entry === '澄清卡') return this.post('blocker-decision', { id, taskId: this.taskId,
      blockerId: this.gate.id, blockerVersion: this.gate.version, actionId: 'reply', text });
    assert.equal(entry, '聊天框');
    return this.post('messages', { id, intent: 'decision', replyToTaskId: this.taskId, clarificationGateId: this.gate.id, text });
  }

  async partitionStarts() {
    await this.until(() => this.starts.filter(work => work.kind === 'assistance').length === 2, '两名成员分别开始独立核对');
    return this.starts.filter(work => work.kind === 'assistance');
  }

  async close() {
    await this.service.close();
    if (this.server.listening) {
      this.server.closeAllConnections();
      await new Promise<void>(resolve => this.server.close(() => resolve()));
    }
    this.model.close();
  }
}

const cases = new WeakMap<SpecWorld, CollaborationCase>();
const current = (world: SpecWorld) => cases.get(world)!;
function create(world: SpecWorld) { const run = new CollaborationCase(); cases.set(world, run); return run; }

After(async function (this: SpecWorld) { await current(this)?.close(); });

async function openClarification(world: SpecWorld) {
  const run = create(world);
  await run.start();
  await run.waitForGate();
  assert.equal(run.gate!.question, clarification);
  assert.equal(run.gate!.kind, 'clarification');
  assert.equal(run.starts.length, 0);
  return run;
}

async function confirm(run: CollaborationCase, entry: string) {
  run.choice = '可并行分工';
  const response = await run.clarify(entry);
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(response.data.taskId, run.taskId);
  await run.until(view => run.task(view).inputAnalyses?.at(-1)?.status === 'resolved', '保存澄清后的分工选择');
}

Given('欧洲自由行攻略正在等待用户确认路线和预算且有两名空闲成员', async function (this: SpecWorld) { await openClarification(this); });
When('用户通过「{word}」回复按默认方案并完成可并行的解析', async function (this: SpecWorld, entry: string) { await confirm(current(this), entry); });
Then('应保存原攻略目标和已确认条件及可并行的依据', function (this: SpecWorld) {
  const run = current(this), snapshot = run.service.snapshot(run.room), task = run.task(snapshot), interpretation = task.inputAnalyses!.at(-1)!;
  assert.equal(task.goal, tripGoal);
  assert.equal(snapshot.messages.filter(message => message.taskId === run.taskId && message.author === 'user' && message.text === replyText).length, 1);
  assert.equal(interpretation.rawText, replyText);
  assert.equal(interpretation.goalVersion, run.gate!.goalVersion);
  assert.deepEqual(interpretation.spec, spec('supplement', '可并行分工'));
  assert.deepEqual(run.model.requests.map(request => request.kind), ['interpretation', 'interpretation']);
});
Then('应给两名不同成员分别安排交通核对和住宿核对', async function (this: SpecWorld) {
  const run = current(this), workers = await run.partitionStarts();
  assert.equal(new Set(workers.map(work => work.target)).size, 2);
  assert(workers.every(work => work.target !== run.task().owner));
  assert.deepEqual(workers.map(work => work.payload.partition), plan.partitions);
  assert.deepEqual(workers.map(work => (work.payload.discussion as { mapReduce: { sharedInputs: string[] } }).mapReduce.sharedInputs), [defaults, defaults]);
  assert.deepEqual(run.starts.map(work => work.kind), ['assistance', 'assistance']);
});

Given('群聊中有两名空闲的协助成员', function (this: SpecWorld) {
  const run = create(this);
  const snapshot = run.service.snapshot(run.room);
  assert.equal(snapshot.agents.filter(agent => agent.id !== run.service.config.defaultBot).length, 2);
  assert.equal(snapshot.works.length, 0);
});
When('用户提交新的旅行规划请求并取得「{word}」和依据', async function (this: SpecWorld, choice: Choice) {
  const run = current(this);
  run.choice = choice;
  await run.start();
  await run.until(view => Boolean(run.task(view).inputAnalyses?.at(-1)?.spec), '保存初始分工选择');
});
Then('应记录该分工选择和依据并「{word}」', async function (this: SpecWorld, dispatch: string) {
  const run = current(this);
  assert.deepEqual(run.task().inputAnalyses?.at(-1)?.spec, spec('request', run.choice));
  assert.deepEqual(run.model.requests.map(request => request.kind), ['interpretation']);
  if (dispatch === '等待用户且不启动任何成员') {
    assert.equal(run.task().phase, 'waitingHuman');
    assert.equal(run.starts.length, 0);
  } else if (dispatch === '只安排负责人') {
    await run.until(() => run.starts.length === 1, dispatch);
    assert.deepEqual(run.starts.map(work => [work.kind, work.target]), [['owner', 'A']]);
  } else {
    assert.equal(dispatch, '分别安排两项核对');
    assert.deepEqual((await run.partitionStarts()).map(work => work.payload.partition), plan.partitions);
  }
});

Given('旅行任务等待一个与输入澄清无关的用户决定', async function (this: SpecWorld) {
  const run = create(this);
  run.choice = '负责人直做';
  run.askForDecision = true;
  await run.start();
  await run.waitForGate();
  assert.equal(run.gate!.question, '是否用当地货币展示费用？');
  assert.equal(run.gate!.kind, 'decision');
});
When('用户通过聊天框回复该决定并取得可并行的解析', async function (this: SpecWorld) {
  const run = current(this);
  run.choice = '可并行分工';
  const response = await run.post('messages', { id: 'ordinary-decision', intent: 'decision', replyToTaskId: run.taskId, text: followupDecision });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  await run.until(() => run.starts.length >= 2, '按用户决定继续负责人工作');
});
Then('任务应按新的决定继续且不得启动澄清分片', function (this: SpecWorld) {
  const run = current(this), task = run.task(), interpretation = task.inputAnalyses!.at(-1)!;
  assert.equal(interpretation.action, 'decision');
  assert.equal(interpretation.goalVersion, run.gate!.goalVersion + 1);
  assert.deepEqual(interpretation.spec?.decomposition, plan);
  assert(task.board.some(entry => entry.kind === 'decision' && entry.text === followupDecision));
  assert.deepEqual(run.starts.map(work => [work.kind, work.target]), [['owner', 'A'], ['owner', 'A']]);
});

Given('欧洲自由行攻略已接受同一澄清答复并安排两项核对', async function (this: SpecWorld) {
  const run = await openClarification(this);
  await confirm(run, '澄清卡');
  await run.partitionStarts();
});
When('用户通过「{word}」对已回答的澄清提交「{word}」', async function (this: SpecWorld, entry: string, text: string) {
  const response = await current(this).clarify(entry, 'obsolete-clarification', text);
  assert.equal(response.status, 409, JSON.stringify(response.data));
});
Then('应拒绝该答复且不停止当前工作或重复安排分片', function (this: SpecWorld) {
  const run = current(this), snapshot = run.service.snapshot(run.room);
  assert.equal(run.task(snapshot).outcome, null);
  assert.deepEqual(run.task(snapshot).inputAnalyses?.map(input => input.id), ['travel-request', 'confirm-defaults']);
  assert.deepEqual(snapshot.works.filter(work => work.kind === 'assistance').map(work => [work.id, work.status]),
    run.starts.map(work => [work.id, 'inflight']));
  assert.deepEqual(run.model.requests.map(request => request.kind), ['interpretation', 'interpretation']);
});

When('用户通过聊天框对当前澄清发送停止指令', async function (this: SpecWorld) {
  const response = await current(this).clarify('聊天框', 'stop-while-clarifying', '停止');
  assert.equal(response.status, 200, JSON.stringify(response.data));
});
Then('应停止任务且不得继续解析或安排成员', function (this: SpecWorld) {
  const run = current(this);
  assert.equal(run.task().outcome, 'stopped');
  assert.deepEqual(run.task().inputAnalyses?.map(input => input.id), ['travel-request']);
  assert.deepEqual(run.model.requests.map(request => request.kind), ['interpretation']);
  assert.equal(run.starts.length, 0);
});
