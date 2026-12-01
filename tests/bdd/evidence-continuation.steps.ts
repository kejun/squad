import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { LocalAction } from '../../src/local-operation.js';
import { LocalFixture } from '../local-tools-fixture.js';
import { userMessages, type SchemaRequest } from '../model-request-schema-fixture.js';
import type { SpecWorld } from './steps.js';

type Scenario = 'next' | 'repair' | 'alternate';
type Source = 'A' | 'B';
const bodyLength = 12_345;
const alternateLength = 7_618;
const finalAnswer = '已保存可核对的正文。';
const capture = (source: Source, length: number) => ({ type: 'runCli', executable: 'node',
  args: ['-e', `process.stdout.write(${JSON.stringify(source)}.repeat(${length}))`] });

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { release, promise };
}

class EvidenceContinuationScenario {
  private readonly ready = barrier();
  private readonly proceed = barrier();
  private execution?: Promise<boolean>;
  private requestBase = 0;
  private readonly ordinaryBase: number;
  private workId: string;
  private readonly feedback: Record<string, unknown>[] = [];
  private readonly recovery: Record<string, unknown>[] = [];
  private finalOnly = false;

  private constructor(readonly fixture: LocalFixture, readonly scenario: Scenario) {
    const { h } = fixture;
    const owner = h.engine.pending(h.room, h.task).find(work => work.kind === 'owner');
    assert(owner);
    this.workId = owner.id;
    this.ordinaryBase = h.context().usage.ordinary;
  }

  static async create(scenario: Scenario) {
    const fixture = await LocalFixture.create('方案师', true, false, { ordinaryLimit: 45, retriesLimit: 1 });
    return new EvidenceContinuationScenario(fixture, scenario);
  }

  private work() {
    const work = this.fixture.h.context().intents.find(item => item.id === this.workId);
    assert(work);
    return work;
  }

  private source(source: Source) {
    const captures = this.fixture.h.context().intents.flatMap(work => work.localOperations ?? [])
      .filter(operation => operation.action.type === 'runCli' && operation.result?.ok);
    const operation = captures[source === 'A' ? 0 : 1];
    assert(operation);
    return operation.id;
  }

  private read(source: Source, position?: 'next' | 'issued' | 'invalid'): Extract<LocalAction, { type: 'readEvidence' }> {
    const action = { type: 'readEvidence', sourceOperationId: this.source(source), stream: 'stdout' } as const;
    if (position === 'next') return { ...action, position };
    if (position === 'invalid') return { ...action, cursor: '8000' };
    if (position === 'issued') {
      const cursor = this.pages(source).at(-1)?.result?.data.nextCursor;
      assert.equal(typeof cursor, 'string');
      return { ...action, cursor: String(cursor) };
    }
    return action;
  }

  private pages(source: Source) {
    return (this.work().localOperations ?? []).filter(op => op.action.type === 'readEvidence'
      && op.action.sourceOperationId === this.source(source) && op.result?.code === 'EVIDENCE_PAGE');
  }

  private async assignTwoSources() {
    const { h, replies } = this.fixture;
    this.fixture.beforeModelResponse = async (_request, index) => {
      replies.push(index === 0 ? capture('A', bodyLength) : index === 1 ? capture('B', alternateLength)
        : { type: 'help', target: 'builder-2', question: '查读两份已获准正文', expected: '注明各资料的阅读范围',
          refs: [this.source('A'), this.source('B')] });
    };
    assert(await this.fixture.runner().runOne(h.room, h.task, this.workId));
    const helper = h.engine.pending(h.room, h.task).find(work => work.kind === 'assistance');
    assert(helper);
    assert.deepEqual(helper.evidenceRefs, [this.source('A'), this.source('B')]);
    this.workId = helper.id;
  }

  async start() {
    const { h, replies, requests } = this.fixture;
    if (this.scenario === 'alternate') await this.assignTwoSources();
    this.requestBase = requests.length;
    const success = { type: 'answer', text: finalAnswer, ...(this.scenario === 'alternate' ? { status: 'partial' } : {}) };
    const actionA = () => this.read('A', 'next');
    const actionB = () => this.read('B', 'next');
    const normal = this.scenario === 'next'
      ? [() => capture('A', bodyLength), () => this.read('A'), actionA, actionA, actionA, actionA, () => success]
      : this.scenario === 'repair'
        ? [() => capture('A', bodyLength), () => this.read('A'), () => this.read('A', 'issued'), () => this.read('A', 'invalid'), actionA, () => success]
        : [() => this.read('A'), () => this.read('A', 'invalid'), actionB, actionB, () => success];
    const pauseAt = this.scenario === 'next' ? 2 : this.scenario === 'repair' ? 3 : 1;
    let step = 0;
    this.fixture.beforeModelResponse = async request => {
      const blocks = userMessages(request as SchemaRequest);
      if (blocks.some(block => block.type === 'evidence_read_limit')) {
        this.finalOnly = true;
        replies.push(success);
        return;
      }
      const feedback = blocks.find(block => block.code === 'invalid_tool_request' && block.type === 'readEvidence');
      if (request.messages[0]?.content.includes('Tool rewrite JSON Schema:')) {
        assert(feedback);
        this.feedback.push(feedback);
        replies.push(this.read('A', this.scenario === 'alternate' ? 'invalid' : undefined));
        return;
      }
      const recovery = blocks.find(block => block.type === 'evidence_read_recovery');
      if (recovery && !this.recovery.length) this.recovery.push(recovery);
      if (step === pauseAt) { this.ready.release(); await this.proceed.promise; }
      assert(normal[step], 'Fixture exhausted its planned model replies');
      replies.push(normal[step++]!());
    };
    this.execution = this.fixture.runner().runOne(h.room, h.task, this.workId);
    assert(await Promise.race([this.ready.promise.then(() => true), this.execution.then(() => false)]));
    assert.equal(this.pages('A').length, this.scenario === 'repair' ? 2 : 1);
  }

  async complete() { this.proceed.release(); assert(await this.execution); }

  assertNext() {
    assert.deepEqual(this.pages('A').map(op => [op.result?.data.offset, op.result?.data.end]),
      [[0, 4_000], [4_000, 8_000], [8_000, 12_000], [12_000, bodyLength]]);
    assert.equal(this.finalOnly, false);
  }

  assertEof() {
    const eof = this.work().localOperations?.find(op => op.result?.code === 'EVIDENCE_READ_COMPLETE');
    assert.equal(eof?.result?.data.nextUnreadCursor, null);
    assert.equal(eof.result.data.text, undefined);
    assert.equal(this.fixture.backend.calls.length, 1);
    this.assertOwnerCharges(4);
  }

  assertFeedback() {
    const [feedback] = this.feedback;
    assert.equal(this.feedback.length, 1);
    assert.deepEqual(feedback?.invalidFields, ['readEvidence.cursor']);
    assert.deepEqual(feedback.editableFields, ['cursor', 'position']);
    assert.deepEqual(feedback.currentFields, { sourceOperationId: this.source('A'), stream: 'stdout' });
    const repeated = this.work().localOperations?.find(op => op.result?.code === 'EVIDENCE_PAGE_ALREADY_READ');
    assert(repeated?.result);
    assert.equal(repeated.result.data.pageOperationId, this.pages('A')[0]!.id);
    assert.equal(repeated.result.data.nextUnreadCursor, this.pages('A')[1]!.result?.data.nextCursor);
    assert(!Object.hasOwn(repeated.result.data, 'nextCursor'));
    assert.equal(repeated.result.data.text, undefined);
  }

  assertRepairedContinuation() {
    assert.deepEqual(this.pages('A').map(op => op.result?.data.offset), [0, 4_000, 8_000]);
    assert.equal(this.fixture.backend.calls.length, 1);
    this.assertOwnerCharges(3);
  }

  private assertOwnerCharges(pages: number) {
    assert.equal(this.fixture.h.context().usage.ordinary - this.ordinaryBase,
      this.fixture.requests.length - this.requestBase + this.fixture.backend.calls.length + pages);
  }

  assertAlternate() {
    assert.equal(this.feedback.length, 1);
    assert.equal(this.finalOnly, false);
    const [recovery] = this.recovery;
    assert.deepEqual(recovery?.action, this.read('B', 'next'));
    assert.equal(recovery?.sourceOperationId, this.source('A'));
    assert.deepEqual(this.pages('A').map(op => op.result?.data.end), [4_000]);
    assert.deepEqual(this.pages('B').map(op => [op.result?.data.offset, op.result?.data.end]),
      [[0, 4_000], [4_000, alternateLength]]);
    assert.equal(this.fixture.backend.calls.length, 2);
    assert.equal(this.fixture.h.context().results.find(result => result.workId === this.workId)?.status, 'partial');
  }

  async close() { this.proceed.release(); await this.execution?.catch(() => {}); await this.fixture.close(); }
}

const scenarios = new WeakMap<SpecWorld, EvidenceContinuationScenario>();
function scenario(world: SpecWorld) { const current = scenarios.get(world); assert(current); return current; }
async function prepare(world: SpecWorld, kind: Scenario) {
  const current = await EvidenceContinuationScenario.create(kind);
  scenarios.set(world, current);
  await current.start();
}

After(async function (this: SpecWorld) { await scenarios.get(this)?.close(); });
Given('负责人已读过一份已获准来源的首页', async function (this: SpecWorld) { await prepare(this, 'next'); });
When('模型指定原来源和输出流并要求从已保存进度继续', async function (this: SpecWorld) { await scenario(this).complete(); });
Then('宿主应按顺序返回尚未读过的页', function (this: SpecWorld) { scenario(this).assertNext(); });
Then('已到保存末尾时应报告边界且不重新采集', function (this: SpecWorld) { scenario(this).assertEof(); });

Given('负责人已读到一份已保存正文的第二页', async function (this: SpecWorld) { await prepare(this, 'repair'); });
When('模型误传游标并重读首页后要求宿主选择下一页', async function (this: SpecWorld) { await scenario(this).complete(); });
Then('诊断应指出无效字段且旧页回执应给出当前未读位置', function (this: SpecWorld) { scenario(this).assertFeedback(); });
Then('宿主应从当前未读位置续读且不重复扣除首页额度', function (this: SpecWorld) { scenario(this).assertRepairedContinuation(); });

Given('两份已获准资料均有保存正文且第二份仍待查读', async function (this: SpecWorld) { await prepare(this, 'alternate'); });
When('第一份的游标修正耗尽后模型转向第二份', async function (this: SpecWorld) { await scenario(this).complete(); });
Then('应保留第一份已有正文并按原权限继续查读第二份', function (this: SpecWorld) { scenario(this).assertAlternate(); });
