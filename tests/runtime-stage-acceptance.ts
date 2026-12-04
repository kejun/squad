import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamEngine } from '../src/engine.js';
import { OpenAICompatibleAdapter } from '../src/model-adapter.js';
import { WorkRunner } from '../src/runner.js';
import { SqliteStore } from '../src/store.js';
import { stageSources, type StageStep } from '../src/task/stages.js';
import type { Goal, Intent, TaskEvent, TeamConfig } from '../src/types.js';
import { fixtureJudgments, fixtureWorkInput } from './delivery-protocol-fixture.js';
import { configuration } from './helpers.js';
import { modelResponse } from './model-regeneration-fixture.js';
import { checkReviewSources, type AcceptanceCriterion } from '../src/delivery-acceptance.js';

type ProviderRequest = ReturnType<typeof fixtureWorkInput> & { messages: { role: string; content: string }[] };
type Reply = (request: ProviderRequest) => unknown | Promise<unknown>;
interface RuntimeStageOptions {
  task?: { text: string; goal: Goal };
  deliveryReport?: 'summary';
}
const partition = (id: string) => ({ id, objective: `调查${id}`, expectedOutput: `保留${id}资料与出处` });
export const stageSave = (name: string, text: string, inputs: string[] = []) => ({
  type: 'stage', step: { action: 'save', name, text, inputs: inputs.map(id => ({ id })) } satisfies StageStep,
});
export const stageSplit = (name: string, ids: string[], parts = ['交通', '住宿', '景点']) => ({
  type: 'stage', step: { action: 'split', name, inputs: ids.map(id => ({ id })), synthesis: '按证据归并并报告缺口',
    partitions: parts.map(partition) } satisfies StageStep,
});

export class RuntimeStageFixture {
  readonly room = 'stage-room';
  readonly task: string;
  readonly path: string;
  readonly requests: ProviderRequest[] = [];
  private readonly scripts = new Map<string, Reply>();
  private readonly failures: unknown[] = [];
  private readonly adapter: OpenAICompatibleAdapter;
  store: SqliteStore;
  engine: TeamEngine;
  private now = Date.now();

  private constructor(private readonly root: string, private readonly server: Server, readonly config: TeamConfig, task?: RuntimeStageOptions['task']) {
    this.path = join(root, 'stages.sqlite');
    this.store = new SqliteStore(this.path);
    this.engine = new TeamEngine(this.store, this.config, () => this.now);
    const result = this.engine.submit(this.room, { id: 'travel', ...(task ?? { text: '制订一份十五天的欧洲自由行攻略',
      goal: { text: '制订一份十五天的欧洲自由行攻略', constraints: ['使用公开资料'], criteria: ['列出逐日行程与费用'], requiredArtifacts: 0 } }) });
    assert(result.ok && result.taskId);
    this.task = result.taskId;
    this.adapter = new OpenAICompatibleAdapter(this.config, { clock: () => this.now });
  }

  static async open(helpers = 2, ordinary = 40, options: RuntimeStageOptions = {}) {
    const root = await mkdtemp(join(tmpdir(), 'squad-stage-'));
    let fixture: RuntimeStageFixture;
    const server = createServer(async (request, response) => {
      try {
        let raw = '';
        for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw) as { messages: ProviderRequest['messages'] };
        const input = { ...fixtureWorkInput(body), messages: body.messages };
        fixture.requests.push(input);
        const reply = fixture.scripts.get(input.workId);
        assert(reply, `unexpected model request ${input.workId}`);
        const model = modelResponse(await reply(input));
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(await model.text());
      } catch (error) {
        fixture.failures.push(error);
        response.writeHead(500).end('fixture failed');
      }
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const config = configuration({ ordinary, assists: 16, retries: 0, workTimeoutMs: 20_000 });
      if (options.deliveryReport) config.deliveryReport = options.deliveryReport;
      config.inputAnalysis = { enabled: false };
      config.bots = [config.bots[0]!, ...['B', 'C'].slice(0, helpers).map(id => ({ id, name: id, instructions: '', tools: [] }))];
      config.models = { default: 'stage-fixture', services: { 'stage-fixture': {
        model: 'scripted-stage', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      } } };
      fixture = new RuntimeStageFixture(root, server, config, options.task);
      return fixture;
    } catch (error) {
      server.close();
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  }

  context() { return this.engine.view(this.room, this.task)!.context; }
  pending(kind: Intent['kind']) { return this.engine.pending(this.room, this.task).filter(work => work.kind === kind); }

  async run(work: Intent, reply: Reply) {
    assert(work);
    this.scripts.set(work.id, reply);
    try {
      const runner = new WorkRunner(this.engine, this.adapter, () => this.now);
      assert(await runner.runOne(this.room, this.task, work.id));
      if (this.failures.length) throw this.failures.shift();
    } finally { this.scripts.delete(work.id); }
  }

  runOwner(output: unknown) { return this.run(this.pending('owner')[0]!, () => output); }

  async start(split = true) {
    await this.runOwner(stageSave('候选城市', '巴黎、罗马，先核实公开交通资料。'));
    const id = this.context().stages!.results[0]!.id;
    if (split) await this.runOwner(stageSplit('路线候选', [id]));
    return id;
  }

  async twoInFlight(failTraffic = false) {
    const works = this.pending('assistance');
    assert.equal(works.length, 2);
    let signalStarted!: () => void;
    let signalRelease!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    const release = new Promise<void>(resolve => { signalRelease = resolve; });
    let arrivals = 0;
    const running = works.map(work => this.run(work, async ({ context }) => {
      assert.equal((context.stage as { inputs: { id: string }[] }).inputs[0]!.id, this.context().stages!.results[0]!.id);
      assert((context.artifacts as { content?: string }[]).some(artifact => artifact.content?.includes('巴黎、罗马')));
      if (++arrivals === 2) signalStarted();
      await release;
      if (failTraffic && (context.partition as { id: string }).id === '交通')
        return { type: 'answer', status: 'failed', text: '已确认原交通资料无法取得' };
      return { type: 'answer', text: `原始证据 ${String(context.question)}` };
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([started, Promise.all(running).then(() => assert.fail('分片在屏障前退出')),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('两次真实 HTTP 请求未同时到达')), 5000); })]);
      const queue = this.context().discussion!.mapReduce!.queue!;
      assert.equal(queue.filter(part => part.status === 'queued').length, 1);
      assert.equal(this.context().intents.filter(item => item.kind === 'assistance' && item.status === 'inflight').length, 2);
    } finally {
      clearTimeout(timer);
      signalRelease();
      await Promise.all(running);
    }
    const third = this.pending('assistance')[0]!;
    assert(works.some(work => work.target === third.target));
    await this.run(third, ({ context }) => ({ type: 'answer', text: `原始证据 ${String(context.question)}` }));
    assert.equal(this.context().stages!.handoffs.length, 1);
  }

  async settle(length = 0, failTraffic = false) {
    for (let i = 0; i < 3; i++) {
      await this.run(this.pending('assistance')[0]!, ({ context }) => {
        const part = context.partition as { id: string };
        return { type: 'answer', status: failTraffic && part.id === '交通' ? 'failed' : 'success',
          text: failTraffic && part.id === '交通' ? '已确认原交通资料无法取得' : `原始证据 ${part.id} ` + 'x'.repeat(length) };
      });
    }
  }

  async repair(cities: string) {
    const outcomes = this.context().stages!.results.filter(result => result.partition);
    const failed = outcomes.find(result => result.status === 'failed')!;
    const preserved = outcomes.filter(result => result.status === 'success');
    assert.equal(preserved.length, 2);
    await this.runOwner({ type: 'stage', step: { action: 'save', name: '补查交通', text: '已改用铁路官方时刻表',
      inputs: [{ id: cities }], replaces: failed.id } });
    const updated = this.context().stages!.results.at(-1)!;
    assert.equal(updated.replaces, failed.id);
    assert.equal(updated.partition?.id, '交通');
    assert(preserved.every(result => stageSources(this.context()).usable.has(result.id)));
    assert.equal(this.requests.filter(request => (request.context.partition as { id?: string } | undefined)?.id === '交通').length, 1);
    return [updated.id, ...preserved.map(result => result.id)];
  }

  async nextStage(inputIds: string[]) {
    await this.runOwner(stageSave('已选路线', '采用巴黎至罗马的已核对路线。', inputIds));
    const route = this.context().stages!.results.at(-1)!.id;
    await this.runOwner(stageSplit('逐日行程', [route], ['前七日', '后八日']));
    for (const work of this.pending('assistance')) await this.run(work, ({ context }) => {
      assert.equal((context.stage as { inputs: { id: string }[] }).inputs[0]!.id, route);
      return { type: 'answer', text: '依已选路线安排日程与费用' };
    });
    const inspected = checkReviewSources(this.context());
    const lodging = this.context().stages!.results.find(result => result.partition?.id === '住宿')!;
    assert(inspected.find(source => source.id === lodging.id)?.stdout?.includes('原始证据'));
    assert(inspected.some(source => source.stdout?.includes('依已选路线')));
    await this.runOwner({ type: 'deliver', artifactIds: [], text: '巴黎至罗马十五日行程和费用，交通来自已核对路线。' });
    const check = this.pending('check')[0];
    if (check) await this.run(check, ({ context }) => {
      assert((context.sourceIndex as { id: string }[]).some(source => source.id === lodging.id));
      return fixtureJudgments(context.requirements as AcceptanceCriterion[]);
    });
    assert.equal(this.context().outcome, 'complete');
    assert.equal(this.context().stages!.handoffs.length, 2);
  }

  claimResult(work: Intent, type: 'ordinary' | 'uncertain' = 'ordinary') {
    const claimed = this.engine.claim(this.room, this.task, work.id);
    assert(claimed);
    assert(this.send({ type: 'CONSUME', intentId: work.id, attempt: claimed.attempt, id: `request:${work.id}`, at: this.now, fence: claimed }).ok);
    if (type === 'uncertain') {
      const reason = '已发出的运行效果仍待核对';
      assert(this.send({ id: `uncertain:${work.id}`, at: this.now, type: 'WORK_FAILED', intentId: work.id,
        reason, transient: false, resultUncertain: true, attempt: claimed.attempt, fence: claimed }).ok);
    }
    return { id: `completion:${work.id}`, at: this.now, type: 'DISCUSSION_RESULT' as const,
      discussionId: claimed.discussionId!, workId: claimed.id, attempt: claimed.attempt, fence: claimed,
      status: 'success' as const, text: '已保存原始证据' };
  }

  send(event: TaskEvent) { return this.engine.send(this.room, this.task, event); }

  reopen() {
    this.store.close();
    this.now++;
    this.store = new SqliteStore(this.path);
    this.engine = new TeamEngine(this.store, this.config, () => this.now);
    this.engine.recover(this.room);
  }

  async close() {
    this.store.close();
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
    await rm(this.root, { recursive: true, force: true });
  }
}
