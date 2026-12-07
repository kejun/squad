import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { WorkRunner, type WorkAdapter } from '../../src/runner.js';
import { CloudflareWebTools } from '../../src/web-tools.js';
import { PartitionResilienceEngineFixture } from '../partition-resilience-acceptance.js';
import { webEnv } from '../web-tools-fixture.js';
import type { SpecWorld } from './steps.js';

const directUrl = 'https://docs.example.com/healthy';
const searchBody = Response.json({ items: [{ url: directUrl, title: '已恢复的搜索资料' }] });

class WebReadFixture extends PartitionResilienceEngineFixture {
  readonly first: string;
  readonly peer: string;
  readonly direct: string;
  readonly calls: { at: number; kind: 'search' | 'direct'; query?: string }[] = [];
  retryAt = 0;
  healthyResult?: unknown;
  probe?: { requested: () => void; response: Promise<Response> };
  private readonly tools: CloudflareWebTools;
  constructor() {
    super(input => { input.config.localTools = { enabled: false }; input.config.limits.workTimeoutMs = 120_000; },
      spec => { spec.decomposition!.partitions = spec.decomposition!.partitions.slice(0, 4); });
    const [first, peer, direct] = this.pending('assistance');
    assert(first && peer && direct);
    this.first = first.id; this.peer = peer.id; this.direct = direct.id;
    this.tools = new CloudflareWebTools({ env: webEnv, clock: () => this.sequence, transport: this.transport });
  }
  private status = 429;
  private transport: typeof fetch = async (url, init) => {
    if (String(url) === directUrl) {
      this.calls.push({ at: this.sequence, kind: 'direct' });
      return new Response('健康路径资料。', { headers: { 'content-type': 'text/plain' } });
    }
    assert(String(url).endsWith('/ai/websearch/'));
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    this.calls.push({ at: this.sequence, kind: 'search', query });
    if (this.calls.length === 1) {
      const headers = { 'Retry-After': this.status === 429 ? '45' : new Date(45_000).toUTCString() };
      this.retryAt = this.status === 429 ? this.sequence + 45_000 : 45_000;
      return new Response(null, { status: this.status, headers });
    }
    const probe = this.probe;
    if (probe) {
      delete this.probe;
      probe.requested();
      return probe.response;
    }
    return searchBody.clone();
  };
  private readonly adapter: WorkAdapter = { execute: async (work, signal, scope) => {
    if (work.id === this.first && work.attempt > 1) {
      const text = (work.payload.webReadProbe as { text?: string } | undefined)?.text;
      assert(typeof text === 'string' && text.includes('已恢复的搜索资料'), '模型应收到已完成的宿主探测');
      return { type: 'answer', text };
    }
    const result = work.id === this.direct ? await scope.webFetch({ url: directUrl }, signal)
      : await scope.webSearch({ query: work.id === this.first ? '第一份资料' : '第二份资料' }, signal);
    return { type: 'answer', text: result.text };
  } };
  run(workId: string) {
    assert(this.engine);
    return new WorkRunner(this.engine, this.adapter, () => this.sequence, undefined, this.tools).runOne(this.room, this.task, workId);
  }
  async waitForRecovery(diagnostic: string) {
    assert(diagnostic === '可信限流' || diagnostic === '网关服务故障');
    this.status = diagnostic === '可信限流' ? 429 : 503;
    assert(await this.run(this.first));
    const ordinary = this.context.usage.ordinary;
    assert(await this.run(this.peer));
    assert.equal(this.context.usage.ordinary, ordinary + 1, '等待分片只领取模型请求，不扣没有执行的联网额度');
    assert(await this.run(this.direct));
    this.healthyResult = this.context.discussion!.results.find(result => result.workId === this.direct);
    const active = this.context.intents.find(work => work.id === this.first);
    const before = { deadline: active?.deadline, spend: this.context.usage.ordinary };
    this.reopen();
    this.sequence = this.retryAt - 1;
    this.engine!.tick(this.room);
    assert.equal(await this.run(this.first), false);
    assert.equal(await this.run(this.peer), false);
    assert.equal(this.context.usage.ordinary, before.spend);
    assert.equal(this.context.intents.find(work => work.id === this.first)?.deadline, before.deadline);
  }
  async verifySingleProbe() {
    const probeStarted = deferred<void>();
    const release = deferred<Response>();
    this.probe = { requested: probeStarted.resolve, response: release.promise };
    this.sequence = this.retryAt;
    this.engine!.tick(this.room);
    const running = this.run(this.first);
    try {
      await Promise.race([probeStarted.promise, running.then(accepted => {
        assert.fail(`到期分片未发出探测：${JSON.stringify({ accepted, reply: this.context.reply,
          readiness: this.context.discussion?.mapReduce?.scheduling?.readPrerequisites })}`);
      })]);
      assert.equal(await this.run(this.peer), false);
      assert.deepEqual(this.calls.filter(call => call.kind === 'search').map(call => call.at), [this.calls[0]!.at, this.retryAt]);
    } finally { release.resolve(searchBody.clone()); await running; }
    assert(await this.run(this.peer));
    assert.deepEqual(this.calls.filter(call => call.kind === 'search').map(call => call.query),
      ['第一份资料', '第一份资料', '第二份资料']);
    assert.equal(this.context.usage.retries, 1);
    assert.deepEqual(this.context.discussion!.results.find(result => result.workId === this.direct), this.healthyResult);
    assert.equal(this.context.discussion!.results.filter(result => [this.first, this.peer].includes(result.workId ?? '')
      && result.status === 'success').length, 2);
  }
}

const fixtures = new WeakMap<SpecWorld, WebReadFixture>();
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(world: SpecWorld) {
  const prepared = fixtures.get(world);
  assert(prepared);
  return prepared;
}

After(function (this: SpecWorld) { fixtures.get(this)?.close(); });
Given('分片通过同一网页搜索额度查找不同资料，另一分片直接读取网页', function (this: SpecWorld) {
  fixtures.set(this, new WebReadFixture());
});
When('搜索服务返回「{word}」且任务在等待期间重启', async function (this: SpecWorld, diagnostic: string) {
  await fixture(this).waitForRecovery(diagnostic);
});
Then('同一搜索路径在服务指定的时间前不得再次请求，直接读取仍应完成', function (this: SpecWorld) {
  const prepared = fixture(this);
  assert.deepEqual(prepared.calls.map(call => call.kind), ['search', 'direct']);
  assert.partialDeepStrictEqual(prepared.healthyResult, { status: 'success' });
});
Then('到期后应只放行一次同路径探测，成功后只继续未完成分片', async function (this: SpecWorld) {
  await fixture(this).verifySingleProbe();
});
