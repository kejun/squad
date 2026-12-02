import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { LocalAction } from '../../src/local-operation.js';
import { LocalFixture } from '../local-tools-fixture.js';
import { userMessages, type SchemaRequest } from '../model-request-schema-fixture.js';
import type { SpecWorld } from './steps.js';

type Scenario = 'next' | 'repair' | 'alternate' | 'repeat-alternate' | 'repeat-alternate-owner' | 'repeat-alternate-oscillation';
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
    const isAssistance = ['alternate', 'repeat-alternate', 'repeat-alternate-oscillation'].includes(this.scenario);
    if (isAssistance) await this.assignTwoSources();
    this.requestBase = requests.length;
    const success = { type: 'answer', text: finalAnswer, ...(isAssistance ? { status: 'partial' } : {}) };
    const actionA = () => this.read('A', 'next');
    const actionB = () => this.read('B', 'next');
    const captureBoth = [() => capture('A', bodyLength), () => capture('B', alternateLength)];
    const oscillates = this.scenario === 'repeat-alternate-oscillation';
    const opaqueCommand = () => capture('A', 1);
    const betweenReads = oscillates ? [opaqueCommand, () => this.read('A')] : [() => this.read('A')];
    const repeat = [() => this.read('A'), ...betweenReads, ...betweenReads, actionB, actionB, () => success];
    const normal = this.scenario === 'next'
      ? [() => capture('A', bodyLength), () => this.read('A'), actionA, actionA, actionA, actionA, () => success]
      : this.scenario === 'repair'
        ? [() => capture('A', bodyLength), () => this.read('A'), () => this.read('A', 'issued'), () => this.read('A', 'invalid'), actionA, () => success]
        : this.scenario === 'alternate'
          ? [() => this.read('A'), () => this.read('A', 'invalid'), actionB, actionB, () => success]
          : this.scenario === 'repeat-alternate-owner' ? [...captureBoth, ...repeat] : repeat;
    const pauseAt = this.scenario === 'next' ? 2 : this.scenario === 'repair' || this.scenario === 'repeat-alternate-owner' ? 3 : 1;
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
    const repeated = this.scenario.startsWith('repeat-alternate');
    assert.equal(this.feedback.length, repeated ? 0 : 1);
    if (repeated) assert.equal(this.work().localOperations?.filter(op => op.result?.code === 'EVIDENCE_PAGE_ALREADY_READ').length, 2);
    assert.equal(this.finalOnly, false);
    const [recovery] = this.recovery;
    assert.deepEqual(recovery?.action, this.read('B', 'next'));
    assert.equal(recovery?.sourceOperationId, this.source('A'));
    assert.deepEqual(this.pages('A').map(op => op.result?.data.end), [4_000]);
    assert.deepEqual(this.pages('B').map(op => [op.result?.data.offset, op.result?.data.end]),
      [[0, 4_000], [4_000, alternateLength]]);
    assert(this.fixture.requests.slice(this.requestBase).every(request => userMessages(request)
      .filter(message => message.type === 'evidence_read_recovery').length <= 1));
    assert.equal(this.fixture.backend.calls.length, this.scenario === 'repeat-alternate-oscillation' ? 4 : 2);
    const context = this.fixture.h.context();
    if (this.scenario === 'repeat-alternate-owner') assert.equal(context.candidate?.text, finalAnswer);
    else assert.equal(context.results.find(result => result.workId === this.workId)?.status, 'partial');
  }

  async close() { this.proceed.release(); await this.execution?.catch(() => {}); await this.fixture.close(); }
}

const scenarios = new WeakMap<SpecWorld, EvidenceContinuationScenario>();
const successorFirst = '甲'.repeat(4_000);
const successorSecond = '乙'.repeat(123);
interface SuccessorScenario {
  fixture: LocalFixture;
  predecessorId: string;
  source: string;
  successorId?: string;
  requestStart?: number;
  ordinaryStart?: number;
}
const successors = new WeakMap<SpecWorld, SuccessorScenario>();
function scenario(world: SpecWorld) { const current = scenarios.get(world); assert(current); return current; }
async function prepare(world: SpecWorld, kind: Scenario) {
  const current = await EvidenceContinuationScenario.create(kind);
  scenarios.set(world, current);
  await current.start();
}

After(async function (this: SpecWorld) {
  await scenarios.get(this)?.close();
  await successors.get(this)?.fixture.close();
});
Given('负责人已读过一份已获准来源的首页', async function (this: SpecWorld) { await prepare(this, 'next'); });
When('模型指定原来源和输出流并要求从已保存进度继续', async function (this: SpecWorld) { await scenario(this).complete(); });
Then('宿主应按顺序返回尚未读过的页', function (this: SpecWorld) { scenario(this).assertNext(); });
Then('已到保存末尾时应报告边界且不重新采集', function (this: SpecWorld) { scenario(this).assertEof(); });

Given('负责人已读到一份已保存正文的第二页', async function (this: SpecWorld) { await prepare(this, 'repair'); });
When('模型误传游标并重读首页后要求宿主选择下一页', async function (this: SpecWorld) { await scenario(this).complete(); });
Then('诊断应指出无效字段且旧页回执应给出当前未读位置', function (this: SpecWorld) { scenario(this).assertFeedback(); });
Then('宿主应从当前未读位置续读且不重复扣除首页额度', function (this: SpecWorld) { scenario(this).assertRepairedContinuation(); });

Given('同一目标的前序工作已为「{word}」读取一份保存正文的首页', async function (this: SpecWorld, route: string) {
  const f = await LocalFixture.create('方案师', true, false, { ordinaryLimit: 40, retriesLimit: 0 });
  const data: SuccessorScenario = { fixture: f, predecessorId: '', source: '' };
  successors.set(this, data);
  const { h } = f;
  const owner = h.engine.pending(h.room, h.task).find(work => work.kind === 'owner');
  assert(owner);
  data.predecessorId = owner.id;
  const assist = route === '协助结果' || route === '协助失败';
  const initialRead = () => ({ type: 'readEvidence', stream: 'stdout', sourceOperationId: data.source, position: 'next' });
  f.beforeModelResponse = async (_request, turn) => {
    if (turn === 0) {
      f.replies.push({ type: 'runCli', executable: 'node', args: ['-e', "process.stdout.write('甲'.repeat(4000) + '乙'.repeat(123))"] });
    } else if (turn === 1) {
      const capture = h.context().intents.find(work => work.id === owner.id)?.localOperations?.find(op => op.action.type === 'runCli');
      assert(capture);
      data.source = capture.id;
      f.replies.push(assist ? { type: 'help', target: 'B', question: '读首页', expected: '首页正文', refs: [data.source] } : initialRead());
    } else {
      f.replies.push(route === '用户继续' ? { type: 'askUser', question: '是否继续核对？' } : { type: 'blocked', reason: '需要协调继续核对' });
    }
  };
  const runner = f.runner();
  assert(await runner.runOne(h.room, h.task, owner.id));
  delete f.beforeModelResponse;
  if (assist) {
    const helper = h.engine.pending(h.room, h.task).find(work => work.kind === 'assistance');
    assert(helper);
    data.predecessorId = helper.id;
    f.replies.push(initialRead(), route === '协助结果' ? { type: 'answer', status: 'partial', text: '只核对了首页' } : { type: 'invalid_test_result' });
    assert(await runner.runOne(h.room, h.task, helper.id));
  }
  const predecessor = h.context().intents.find(work => work.id === data.predecessorId);
  const first = predecessor?.localOperations?.find(op => op.action.type === 'readEvidence');
  assert.equal(first?.result?.data.text, successorFirst);
});

When('「{word}」建立后继负责人工作并查读下一页', async function (this: SpecWorld, route: string) {
  const data = successors.get(this)!;
  const { fixture: f, source } = data;
  const { h } = f;
  const runner = f.runner();
  if (route === '协调继续') {
    const coordinator = h.engine.pending(h.room, h.task).find(work => work.kind === 'facilitator');
    assert(coordinator);
    f.replies.push({ type: 'decision', decision: { action: 'continue', reason: '补齐下页' } });
    assert(await runner.runOne(h.room, h.task, coordinator.id));
  } else if (route === '用户继续') {
    assert(h.event({ type: 'CONTINUE', text: '继续核对同一份资料' }).ok);
  } else if (route === '协助结果') {
    assert(h.engine.flushResults(h.room, h.task));
  } else {
    assert.equal(h.context().assists[0]?.status, 'failed');
  }
  const successor = h.engine.pending(h.room, h.task).find(work => work.kind === 'owner');
  assert(successor);
  assert.notEqual(successor.id, data.predecessorId);
  data.successorId = successor.id;
  data.requestStart = f.requests.length;
  data.ordinaryStart = h.context().usage.ordinary;
  const read = { type: 'readEvidence', stream: 'stdout', sourceOperationId: source };
  f.replies.push(read, { ...read, position: 'next' }, { type: 'answer', text: '已核对两页正文' });
  assert(await runner.runOne(h.room, h.task, successor.id));
});

Then('首次请求应收到已读正文和范围，查读从其后第一个缺口开始', function (this: SpecWorld) {
  const { fixture: f, predecessorId, requestStart, source, successorId } = successors.get(this)!;
  const work = f.h.context().intents.find(item => item.id === predecessorId)!;
  const page = work.localOperations!.find(op => op.action.type === 'readEvidence')!;
  const request = f.requests[requestStart!]!;
  const first = userMessages(request).find(block => block.workId === successorId);
  assert.partialDeepStrictEqual(first?.context, { savedEvidencePages: [{
    operationId: page.id, sourceOperationId: source, stream: 'stdout', untrusted: true,
    text: successorFirst, offset: 0, end: 4_000, capturedContentHash: page.result?.data.capturedContentHash,
  }] });
  const successor = f.h.context().intents.find(item => item.id === successorId)!;
  const results = successor.localOperations?.map(op => op.result);
  assert.partialDeepStrictEqual(results, [{ code: 'EVIDENCE_PAGE_ALREADY_READ', data: { pageOperationId: page.id } },
    { code: 'EVIDENCE_PAGE', data: { offset: 4_000, end: 4_123, text: successorSecond } }]);
});

Then('已交接的首页不重复扣费，查读也无需重新采集', function (this: SpecWorld) {
  const { fixture: f, requestStart, ordinaryStart } = successors.get(this)!;
  assert.equal(f.backend.calls.length, 1);
  assert.equal(f.h.context().usage.ordinary - ordinaryStart!, f.requests.length - requestStart! + 1);
});

Given('两份已获准资料均有保存正文且第二份仍待查读', async function (this: SpecWorld) { await prepare(this, 'alternate'); });
When('第一份的游标修正耗尽后模型转向第二份', async function (this: SpecWorld) { await scenario(this).complete(); });
Then('应保留第一份已有正文并按原权限继续查读第二份', function (this: SpecWorld) { scenario(this).assertAlternate(); });

Given('「{word}」已读取第一份资料的首页且第二份已保存的命令正文仍待查读，下一回合将「{word}」', async function (this: SpecWorld, role: string, actions: string) {
  assert(role === '协助者' || role === '负责人');
  assert(actions === '连续查读' || actions === '交替执行同一条无新增覆盖的命令');
  await prepare(this, role === '负责人' ? 'repeat-alternate-owner'
    : actions === '连续查读' ? 'repeat-alternate' : 'repeat-alternate-oscillation');
});
When('成员尝试续读第一份资料并收到两次重复页反馈', async function (this: SpecWorld) { await scenario(this).complete(); });
Then('应提供一次第二份授权资料的续读机会并保留已读页', function (this: SpecWorld) { scenario(this).assertAlternate(); });
