import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { After, Before, Given, Then, When } from '@cucumber/cucumber';
import { TeamEngine } from '../../src/engine.js';
import { SqliteStore } from '../../src/store.js';
import { saveEvidence } from '../helpers.js';
import { LocalFixture } from '../local-tools-fixture.js';
import { userMessages, type SchemaRequest } from '../model-request-schema-fixture.js';
import type { SpecWorld } from './steps.js';

const longPath = 'long-document.txt';
const shortPath = 'short-document.txt';
const longFirst = '𠮷' + '甲'.repeat(1_999) + 'A'.repeat(2_000);
const longSecond = 'é' + '乙'.repeat(1_386) + 'B'.repeat(2_613);
const longThird = 'C'.repeat(2_311) + '!';
const longBody = longFirst + longSecond + longThird;
const shortBody = '😀é' + '短'.repeat(772) + 'D'.repeat(1_850);
const privateBody = 'UNASSIGNED_WORKSPACE_EVIDENCE_MUST_STAY_PRIVATE';
const finalAnswer = { type: 'answer', status: 'success', text: '已核对两个文件的原快照。' };

function readWorkspace(path: string) {
  return { type: 'invokeSkill', name: 'system.readWorkspaceText', inputs: { path } };
}

function continueEvidence(sourceOperationId: string) {
  return { type: 'readEvidence', sourceOperationId, stream: 'stdout', position: 'next' };
}

function toolResult(request: SchemaRequest, operationId: string) {
  return userMessages(request).find(message => message.type === 'local_tool_result' && message.operationId === operationId);
}

function savedPage(request: SchemaRequest, operationId: string) {
  return userMessages(request).find(message => message.type === 'saved_evidence_page' && message.operationId === operationId);
}

class WorkspaceEvidenceRun {
  private reopened?: SqliteStore;
  private readonly usageBefore: number;
  private readonly retryUsageBefore: number;
  private resumedRequest = -1;
  private budgetRequest = -1;

  constructor(readonly fixture: LocalFixture, readonly workId: string, readonly privateId: string) {
    this.usageBefore = fixture.h.context().usage.ordinary;
    this.retryUsageBefore = fixture.h.context().usage.retries;
  }

  private get work() {
    const work = this.fixture.h.context().intents.find(item => item.id === this.workId);
    assert(work);
    return work;
  }

  private get reads() { return this.work.localOperations ?? []; }
  private get longId() { return this.reads[0]!.id; }
  private get shortId() { return this.reads[1]!.id; }

  private runAttempt() {
    const { fixture } = this;
    return fixture.runner(finalAnswer).runOne(fixture.h.room, fixture.h.task, this.workId);
  }

  async run(mode: 'closeout' | 'resume' | 'budget') {
    const { fixture } = this;
    fixture.beforeModelResponse = async (request, turn) => {
      if (turn === 2) await Promise.all([unlink(join(fixture.source, longPath)), unlink(join(fixture.source, shortPath))]);
      if (mode === 'budget' && turn >= 3 && userMessages(request).some(message => message.type === 'saved_evidence_gaps')) {
        this.budgetRequest = turn;
        fixture.replies.push({ type: 'answer', status: 'partial', text: '保存正文超出本轮上下文。' });
        return;
      }
      if (mode === 'resume' && turn === 4) throw new TypeError('Controlled transport interruption');
      if (turn === 0) fixture.replies.push(readWorkspace(longPath));
      if (turn === 1) fixture.replies.push(readWorkspace(shortPath));
      if (turn === 2 || turn === 3) fixture.replies.push(continueEvidence(this.longId));
      if (mode === 'closeout' && (turn === 4 || turn === 5)) fixture.replies.push(continueEvidence(this.shortId));
    };
    assert(await this.runAttempt());
    if (mode !== 'resume') return;

    const { h } = fixture;
    const retryAt = this.work.modelRetry?.retryAt;
    assert.equal(this.work.modelRetry?.status, 'waiting');
    assert.equal(typeof retryAt, 'number');
    assert(this.work.localCheckpoint?.messages.some(message => message.content.includes(this.shortId)
      && message.content.includes('persistedMetadataOperationId')));
    assert(!this.work.localCheckpoint?.messages.some(message => message.content.includes(shortBody)));
    const before = this.reads.map(operation => operation.id);
    const progress = this.work.readProgress;
    const deadline = this.work.deadline;

    this.reopened = new SqliteStore(join(fixture.root, 'team.sqlite'));
    h.now = retryAt!;
    h.engine = new TeamEngine(this.reopened, h.config, () => h.now);
    h.engine.recover(h.room);
    assert.deepEqual(this.reads.map(operation => operation.id), before);
    assert.deepEqual(this.work.readProgress, progress);
    assert.equal(this.work.deadline, deadline);
    this.resumedRequest = fixture.requests.length;
    fixture.beforeModelResponse = async (_request, turn) => {
      if (turn === this.resumedRequest) fixture.replies.push(continueEvidence(this.privateId));
      if (turn === this.resumedRequest + 1) fixture.replies.push(continueEvidence(this.shortId));
    };
    assert(await this.runAttempt());
  }

  assertCloseout() {
    const { requests } = this.fixture;
    const [long, short, second, third] = this.reads;
    assert(long && short && second && third);
    const longSnapshot = long.result?.data.workspaceText;
    const shortSnapshot = short.result?.data.workspaceText;
    assert.partialDeepStrictEqual(longSnapshot, { path: longPath, start: 0, end: 10_312, totalCodePoints: 10_312,
      sourceVersion: createHash('sha256').update(longBody).digest('hex') });
    assert.partialDeepStrictEqual(shortSnapshot, { path: shortPath, start: 0, end: 2_624, totalCodePoints: 2_624,
      sourceVersion: createHash('sha256').update(shortBody).digest('hex') });
    const longCursor = long.result?.data.nextCursor;
    const secondCursor = second.result?.data.nextCursor;
    assert.equal(typeof longCursor, 'string');
    assert.equal(typeof secondCursor, 'string');
    assert.notEqual(longCursor, secondCursor);
    assert.partialDeepStrictEqual(toolResult(requests[1]!, long.id), { code: 'WORKSPACE_TEXT_PAGE', data: {
      text: longFirst, offset: 0, end: 4_000, nextCursor: longCursor, workspaceText: longSnapshot,
    } });
    assert.partialDeepStrictEqual(toolResult(requests[2]!, short.id), { code: 'WORKSPACE_TEXT_PAGE', data: {
      text: shortBody, offset: 0, end: 2_624, nextCursor: null, atSourceEnd: true, workspaceText: shortSnapshot,
    } });
    assert.partialDeepStrictEqual(toolResult(requests[3]!, second.id), { code: 'EVIDENCE_PAGE', data: {
      text: longSecond, offset: 4_000, end: 8_000, nextCursor: secondCursor, coverage: second.result?.data.coverage,
    } });
    assert.partialDeepStrictEqual(toolResult(requests[4]!, third.id), { code: 'EVIDENCE_PAGE', data: {
      text: longThird, offset: 8_000, end: 10_312, nextCursor: null, atSourceEnd: true, coverage: third.result?.data.coverage,
    } });
    assert.partialDeepStrictEqual(savedPage(requests[4]!, short.id), { untrusted: true, sourceOperationId: short.id,
      text: shortBody, offset: 0, end: 2_624, nextCursor: null });

    const final = requests.at(-1)!;
    assert(userMessages(final).some(message => message.type === 'evidence_read_limit'));
    assert.deepEqual(requests.filter(request => userMessages(request).some(message => message.type === 'evidence_read_limit')), [final]);
    assert.equal(this.work.readProgress?.finalization?.requestUsed, true);
    const pages = [long, second, third, short].map(operation => savedPage(final, operation.id));
    assert.deepEqual(pages.map(page => page?.text), [longFirst, longSecond, longThird, shortBody]);
    assert.deepEqual(pages.map(page => page?.sourceOperationId), [long.id, long.id, long.id, short.id]);
    assert.deepEqual(pages.map(page => [page?.offset, page?.end]), [[0, 4_000], [4_000, 8_000], [8_000, 10_312], [0, 2_624]]);
  }

  assertResumed() {
    const { requests } = this.fixture;
    const first = requests[this.resumedRequest]!;
    assert.partialDeepStrictEqual(savedPage(first, this.shortId), { untrusted: true, sourceOperationId: this.shortId,
      text: shortBody, offset: 0, end: 2_624, nextCursor: null });
    const denied = this.reads[4]!;
    assert.partialDeepStrictEqual(denied, { action: { type: 'readEvidence', sourceOperationId: this.privateId },
      result: { ok: false, code: 'EVIDENCE_UNAVAILABLE', data: {} } });
    assert.partialDeepStrictEqual(toolResult(requests[this.resumedRequest + 1]!, denied.id), { ok: false, code: 'EVIDENCE_UNAVAILABLE' });
    assert(requests.every(request => request.messages.every(message => !message.content.includes(privateBody))));
  }

  assertNoNewReads() {
    assert.deepEqual(this.reads.slice(0, 4).map(operation => operation.result?.code),
      ['WORKSPACE_TEXT_PAGE', 'WORKSPACE_TEXT_PAGE', 'EVIDENCE_PAGE', 'EVIDENCE_PAGE']);
    assert.deepEqual(this.reads.slice(0, 2).map(operation => operation.result?.data.stdout), [longBody, shortBody]);
    assert.equal(this.reads.length, 6);
    assert.equal(this.fixture.backend.calls.length, 0);
    const completed = this.reads.at(-1)?.result;
    assert.partialDeepStrictEqual(completed, { ok: false, code: 'EVIDENCE_READ_COMPLETE', data: {
      sourceOperationId: this.shortId, nextUnreadCursor: null,
    } });
    assert.equal(this.work.readProgress?.advances, 4);
    const { usage } = this.fixture.h.context();
    const modelRequests = this.fixture.requests.length;
    const modelRetries = this.resumedRequest >= 0 ? 1 : 0;
    assert.equal(usage.ordinary - this.usageBefore, modelRequests + 4);
    assert.equal(usage.retries - this.retryUsageBefore, modelRetries);
  }

  assertGap() {
    const request = this.fixture.requests[this.budgetRequest];
    assert(request, `应发出包括正文缺口的请求，各次输入字节数 ${this.fixture.requests.map(item =>
      item.messages.reduce((size, message) => size + Buffer.byteLength(message.content), 0)).join('、')}`);
    const gaps = userMessages(request).find(message => message.type === 'saved_evidence_gaps')?.ranges;
    assert(Array.isArray(gaps) && gaps.length > 0);
    for (const range of gaps) {
      assert([this.longId, this.shortId].includes(range.sourceOperationId));
      assert.equal(range.stream, 'stdout');
      const page = this.reads.find(operation => {
        const source = operation.action.type === 'readEvidence' ? operation.action.sourceOperationId : operation.id;
        return source === range.sourceOperationId && operation.result?.data.offset === range.offset && operation.result?.data.end === range.end;
      });
      assert(page, '缺口应对应已保存的具体范围');
      assert.equal(savedPage(request, page.id), undefined);
      assert.equal((toolResult(request, page.id)?.data as { text?: string } | undefined)?.text, undefined);
      assert.deepEqual(range.coverage, page.result?.data.coverage);
    }
  }

  async close() {
    this.reopened?.close();
    await this.fixture.close();
  }
}

const runs = new WeakMap<SpecWorld, WorkspaceEvidenceRun>();
const limitedContexts = new WeakSet<SpecWorld>();
function run(world: SpecWorld) {
  const prepared = runs.get(world);
  assert(prepared);
  return prepared;
}

After(async function (this: SpecWorld) { await runs.get(this)?.close(); });
Before({ tags: '@BT_L205' }, function (this: SpecWorld) { limitedContexts.add(this); });

Given('协助者获准读取一份10312码点和一份2624码点的工作区文件', async function (this: SpecWorld) {
  const fixture = await LocalFixture.create('方案师', true, false, { ordinaryLimit: 40,
    ...(limitedContexts.has(this) ? { contextWindowTokens: 63_000 } : {}) });
  const { h } = fixture;
  const owner = h.claim('owner');
  const privateId = saveEvidence(h, owner, privateBody);
  assert(h.event({ type: 'HELP', caller: owner.target, target: 'B', workId: owner.id, fence: owner, attempt: owner.attempt,
    requestId: 'compare-workspace-documents', question: `核对 ${longPath} 和 ${shortPath} 两份文件`, expected: '综合两份材料并核对范围' }).ok);
  const work = h.engine.pending(h.room, h.task).find(item => item.kind === 'assistance');
  assert(work);
  runs.set(this, new WorkspaceEvidenceRun(fixture, work.id, privateId));
  assert.equal(Array.from(longBody).length, 10_312);
  assert.equal(Array.from(shortBody).length, 2_624);
  assert.equal(Buffer.byteLength(longBody), 17_086);
  assert.equal(Buffer.byteLength(shortBody), 4_172);
  await Promise.all([writeFile(join(fixture.source, longPath), longBody), writeFile(join(fixture.source, shortPath), shortBody)]);
});

When('协助者首读两份文件、读完长文件并进入收尾', async function (this: SpecWorld) { await run(this).run('closeout'); });
When('两份文件的读取检查点恢复并查读未分配的证据', async function (this: SpecWorld) { await run(this).run('resume'); });
When('模型上下文无法同时容纳两份文件的全部已保存页面', async function (this: SpecWorld) { await run(this).run('budget'); });
Then('模型请求应包含正确的首屏、续页和来源范围，综合时应收到两份正文', function (this: SpecWorld) { run(this).assertCloseout(); });
Then('恢复后的请求应取得已读完的短文件正文且不泄漏未分配来源', function (this: SpecWorld) { run(this).assertResumed(); });
Then('恢复正文应沿用已保存的快照和读取进度且不另行采集或扣费', function (this: SpecWorld) { run(this).assertNoNewReads(); });
Then('模型请求应指出未能带入的来源和范围', function (this: SpecWorld) { run(this).assertGap(); });
