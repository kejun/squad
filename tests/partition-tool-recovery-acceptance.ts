import assert from 'node:assert/strict';
import { CloudflareWebTools, WorkFailure, WorkRunner } from '../src/index.js';
import { verifiedResourceAcquisition } from '../src/resource-acquisition.js';
import type { DiscussionRound, Intent, TaskContext } from '../src/types.js';
import { hostUntil } from './host-approval-fixture.js';
import { MapReduceFixture } from './map-reduce-fixture.js';
import { modelResponse } from './model-regeneration-fixture.js';

const readings = [
  ['https://docs.fixture.example/saved-rail.md', '可核对的铁路路线'],
  ['https://docs.fixture.example/saved-station.md', '可核对的车站时段'],
] as const;
const misses = [
  'https://docs.fixture.example/missing-rail.md',
  'https://docs.fixture.example/missing-station.md',
  'https://docs.fixture.example/missing-route.md',
];
const tools = [...readings.map(([url]) => url), ...misses];

/** Only provider and webpage transport are scripted, using production adapter, admission and persistence. */
export class PartitionToolRecoveryAcceptance extends MapReduceFixture {
  private readonly fetched: string[] = [];
  private readonly runner: WorkRunner;
  private target!: Intent;
  private modelTurns = 0;
  private finishThirdFailure: (() => Promise<void>) | undefined;
  private execution?: Promise<boolean>;
  private waitedUsage!: TaskContext['usage'];

  constructor(sqlite: boolean) {
    super(undefined, sqlite);
    this.config.limits.retries = 2;
    const reply = this.response!;
    this.response = request => {
      if (request.kind !== 'assistance' || (request.context.partition as { id?: string })?.id !== 'alpha') return reply(request);
      const turn = this.modelTurns++;
      assert(tools[turn], 'An exhausted shard may not ask for another model turn');
      const result = modelResponse({ type: 'web_fetch', url: tools[turn] });
      if (turn < tools.length - 1) return result;
      return new Response(new ReadableStream<Uint8Array>({
        start: controller => {
          this.finishThirdFailure = async () => {
            const bytes = await result.arrayBuffer();
            controller.enqueue(new Uint8Array(bytes));
            controller.close();
          };
        },
        cancel: () => { this.finishThirdFailure = undefined; },
      }));
    };
    const web = new CloudflareWebTools({ env: {}, transport: async url => {
      const address = String(url);
      this.fetched.push(address);
      const content = readings.find(([resource]) => resource === address)?.[1];
      if (content) return new Response(content, { headers: { 'content-type': 'text/markdown' } });
      assert(misses.includes(address));
      throw new WorkFailure('web_fetch_unsupported_resource');
    } });
    this.runner = new WorkRunner(this.engine, this.adapter, () => this.now, undefined, web);
  }

  private sourceWork() {
    const current = this.context().intents.find(work => work.id === this.target.id);
    assert(current);
    return current;
  }

  async prepare() {
    await this.recognize();
    this.target = this.pending('assistance').find(work => (work.payload.partition as { id: string }).id === 'alpha')!;
    this.execution = this.runner.runOne(this.room, this.task, this.target.id);
    await hostUntil(() => this.finishThirdFailure, callback => !!callback);
    const before = this.sourceWork();
    assert.equal(before.status, 'inflight');
    assert.equal(before.hostAcquisitions?.filter(verifiedResourceAcquisition).length, 2);
    assert.equal(before.toolRecovery?.failures.length, 2);
    this.waitedUsage = this.context().usage;
  }

  async exhaust() {
    assert(this.finishThirdFailure);
    await this.finishThirdFailure();
    assert(await this.execution);
  }

  assertPartial() {
    const work = this.sourceWork();
    assert.equal(work.status, 'done');
    assert.equal(work.attempt, 1);
    const material = this.context().discussion?.results.find(result => result.workId === work.id);
    assert.equal(material?.status, 'partial');
    assert.match(material.reason ?? '', /尚未核实.*TOOL_RECOVERY_EXHAUSTED/);
    assert.equal(work.hostAcquisitions?.filter(verifiedResourceAcquisition).length, 2);
    for (const [url, content] of readings) {
      const receipt = work.hostAcquisitions!.find(item => item.resource.kind === 'url' && item.resource.url === url);
      assert(receipt);
      assert(material.answer.includes(url));
      assert(material.answer.includes(content));
      assert(material.answer.includes(receipt.id));
    }
  }

  async assertHandoff() {
    assert.deepEqual(this.fetched, tools);
    assert.equal(this.modelTurns, 5);
    assert.equal(this.context().usage.ordinary, this.waitedUsage.ordinary + 1, 'Only the real last tool is charged after its model response');
    assert.equal(this.context().usage.retries, this.waitedUsage.retries);
    assert.equal(this.sourceWork().toolRecovery?.failures.length, 2);
    const [peer] = this.pending('assistance');
    assert(peer && peer.id !== this.sourceWork().id && peer.payload.partitionAttempt === 1);
    assert(await this.runner.runOne(this.room, this.task, peer.id));
    const [summary] = this.pending('discussionSummary');
    assert(summary);
    assert(await this.runner.runOne(this.room, this.task, summary.id));
    const summaryInput = this.requests.find(request => request.kind === 'discussionSummary')?.context.discussion as DiscussionRound;
    const own = summaryInput.results.find(result => result.workId === this.sourceWork().id);
    assert.equal(own?.status, 'partial');
    assert(own.answer.includes(readings[0][1]) && own.answer.includes(readings[1][1]));
    assert.equal(this.pending('owner').length, 1);
    assert.equal(this.modelTurns, 5);
  }

  async shutdown() {
    this.runner.detachExecutions();
    await this.execution?.catch(() => {});
    this.close();
  }
}
