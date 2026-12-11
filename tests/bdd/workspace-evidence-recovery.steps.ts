import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { After, Before, Given, Then, When } from '@cucumber/cucumber';
import { TeamEngine } from '../../src/engine.js';
import { SqliteStore } from '../../src/store.js';
import { saveEvidence } from '../helpers.js';
import { LocalFixture } from '../local-tools-fixture.js';
import { outputSchemas, userMessages, type JsonSchema, type SchemaRequest } from '../model-request-schema-fixture.js';
import { assertWorkspaceEvidenceRequest, type SavedWorkspacePage } from '../workspace-evidence-request-assertion.js';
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
const sha256 = (body: string) => createHash('sha256').update(body).digest('hex');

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

  private expectedPages(count: 1 | 2 | 3 | 4): SavedWorkspacePage[] {
    const sources = [
      { path: longPath, body: longBody, length: 10_312 },
      { path: shortPath, body: shortBody, length: 2_624 },
    ] as const;
    const ranges = [
      { source: 0, offset: 0, end: 4_000, text: longFirst },
      { source: 1, offset: 0, end: 2_624, text: shortBody },
      { source: 0, offset: 4_000, end: 8_000, text: longSecond },
      { source: 0, offset: 8_000, end: 10_312, text: longThird },
    ] as const;
    // These sources were acquired by the assistance work itself. The owner's private receipt was never assigned.
    const work = this.work;
    const reads = work.localOperations ?? [];
    assert(!work.evidenceRefs?.includes(this.privateId));
    return ranges.slice(0, count).map(({ source, offset, end, text }, index) => {
      const capture = reads[source];
      const page = reads[index];
      const { path, body, length } = sources[source];
      const version = sha256(body);
      assert(capture?.action.type === 'readWorkspaceText' && page, `缺少已保存的页 ${path} [${offset}, ${end})`);
      assert.equal(capture.action.path, path);
      assert.equal(capture.result?.data.stdout, body);
      const snapshot = capture.result?.data.workspaceText as { sourceId?: string } | undefined;
      assert(snapshot?.sourceId, `缺少已保存的来源 ${path}`);
      assert.partialDeepStrictEqual(snapshot, { path, sourceVersion: version, totalCodePoints: length });
      const coverage = { sourceId: snapshot.sourceId, sourceVersion: version, start: offset, end,
        totalCodePoints: length, sourceComplete: true, unit: 'codepoint' };
      const action = offset === 0 ? { type: 'readWorkspaceText', path }
        : { type: 'readEvidence', sourceOperationId: capture.id, stream: 'stdout' };
      assert.partialDeepStrictEqual(page, { status: 'succeeded', action, result: {
        ok: true, code: offset === 0 ? 'WORKSPACE_TEXT_PAGE' : 'EVIDENCE_PAGE',
        data: { offset, end, coverage, ...(offset > 0 && { text }) },
      } });
      return { operationId: page.id, sourceOperationId: capture.id, stream: 'stdout', offset, end, text, coverage };
    });
  }

  private runAttempt() {
    const { fixture } = this;
    return fixture.runner(finalAnswer).runOne(fixture.h.room, fixture.h.task, this.workId);
  }

  async run(mode: 'closeout' | 'resume' | 'budget' | 'repair') {
    const { fixture } = this;
    const interruptAt = mode === 'repair' ? 2 : mode === 'resume' ? 4 : undefined;
    fixture.beforeModelResponse = async (_request, turn) => {
      if (turn === 2) await Promise.all([unlink(join(fixture.source, longPath)), unlink(join(fixture.source, shortPath))]);
      if (mode === 'budget' && turn === 4) {
        this.budgetRequest = turn;
        fixture.replies.push({ type: 'answer', status: 'partial', text: '保存正文超出本轮上下文。' });
        return;
      }
      if (turn === interruptAt) throw new TypeError('Controlled transport interruption');
      if (turn === 0) fixture.replies.push(readWorkspace(longPath));
      if (turn === 1) fixture.replies.push(readWorkspace(shortPath));
      if (turn === 2 || turn === 3) fixture.replies.push(continueEvidence(this.longId));
      if (mode === 'closeout' && (turn === 4 || turn === 5)) fixture.replies.push(continueEvidence(this.shortId));
    };
    assert(await this.runAttempt());
    if (interruptAt === undefined) return;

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
    fixture.beforeModelResponse = undefined;
    if (mode === 'repair') {
      const next = continueEvidence(this.longId);
      const invalid = { type: 'readEvidence', sourceOperationId: this.longId, stream: 'stdout', cursor: '8000' };
      fixture.replies.push(next, next, invalid, invalid);
    } else {
      fixture.replies.push(continueEvidence(this.privateId), continueEvidence(this.shortId));
    }
    assert(await this.runAttempt());
  }

  assertCloseout() {
    const { requests } = this.fixture;
    const [long, short, second, third] = this.reads;
    assert(long && short && second && third);
    const longSnapshot = long.result?.data.workspaceText;
    const shortSnapshot = short.result?.data.workspaceText;
    assert.partialDeepStrictEqual(longSnapshot, { path: longPath, start: 0, end: 10_312, totalCodePoints: 10_312,
      sourceVersion: sha256(longBody) });
    assert.partialDeepStrictEqual(shortSnapshot, { path: shortPath, start: 0, end: 2_624, totalCodePoints: 2_624,
      sourceVersion: sha256(shortBody) });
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
    const { gaps } = assertWorkspaceEvidenceRequest(final, this.expectedPages(4), [privateBody]);
    assert.deepEqual(gaps, []);
  }

  assertResumed() {
    const { requests } = this.fixture;
    const first = requests[this.resumedRequest]!;
    const { gaps } = assertWorkspaceEvidenceRequest(first, this.expectedPages(4), [privateBody]);
    assert.deepEqual(gaps, []);
    assert.partialDeepStrictEqual(savedPage(first, this.shortId), { untrusted: true, sourceOperationId: this.shortId,
      text: shortBody, offset: 0, end: 2_624, nextCursor: null });
    const denied = this.reads[4]!;
    assert.partialDeepStrictEqual(denied, { action: { type: 'readEvidence', sourceOperationId: this.privateId },
      result: { ok: false, code: 'EVIDENCE_UNAVAILABLE', data: {} } });
    assert.partialDeepStrictEqual(toolResult(requests[this.resumedRequest + 1]!, denied.id), { ok: false, code: 'EVIDENCE_UNAVAILABLE' });
    assert(requests.every(request => request.messages.every(message => !message.content.includes(privateBody))));
  }

  assertNoNewReads() {
    this.assertOriginalReads(6, this.resumedRequest >= 0 ? 1 : 0);
    const completed = this.reads.at(-1)?.result;
    assert.partialDeepStrictEqual(completed, { ok: false, code: 'EVIDENCE_READ_COMPLETE', data: {
      sourceOperationId: this.shortId, nextUnreadCursor: null,
    } });
  }

  assertShortDuringContinuation() {
    const nextPage = this.fixture.requests[this.resumedRequest + 1]!;
    const { gaps } = assertWorkspaceEvidenceRequest(nextPage, this.expectedPages(3), [privateBody]);
    assert.deepEqual(gaps, []);
  }

  assertRepairCloseout() {
    const { requests } = this.fixture;
    const rewrites = requests.filter(request => request.messages[0]?.content.includes('Tool rewrite JSON Schema:'));
    assert.deepEqual(rewrites, [requests.at(-2)], '最终作答前应发生一次失败的工具纠错');
    assert.partialDeepStrictEqual(userMessages(rewrites[0]!)[0], { type: 'readEvidence', invalidFields: ['readEvidence.cursor'] });
    const final = requests.at(-1)!;
    const closeout = userMessages(final).find(message => message.type === 'evidence_read_limit');
    assert(closeout);
    assert.deepEqual(Object.keys(outputSchemas(closeout.schema as JsonSchema)), ['answer']);
    assert(!Object.hasOwn(final, 'tools'));
    assert.partialDeepStrictEqual(this.work.readProgress?.finalization, { reason: 'evidenceProtocol', requestUsed: true });
    const { gaps } = assertWorkspaceEvidenceRequest(final, this.expectedPages(4), [privateBody]);
    assert.deepEqual(gaps, []);
    assert.equal(this.work.toolLoop?.sequence, 4);
    assert(this.fixture.h.context().results.some(result => result.workId === this.workId && result.answer === finalAnswer.text));
    this.assertOriginalReads(4, 2);
  }

  private assertOriginalReads(operations: number, retries: number) {
    assert.deepEqual(this.reads.slice(0, 4).map(operation => operation.result?.code),
      ['WORKSPACE_TEXT_PAGE', 'WORKSPACE_TEXT_PAGE', 'EVIDENCE_PAGE', 'EVIDENCE_PAGE']);
    assert.deepEqual(this.reads.slice(0, 2).map(operation => operation.result?.data.stdout), [longBody, shortBody]);
    assert.equal(this.reads.length, operations);
    assert.equal(this.fixture.backend.calls.length, 0);
    assert.equal(this.work.readProgress?.advances, 4);
    const { usage } = this.fixture.h.context();
    assert.equal(usage.ordinary - this.usageBefore, this.fixture.requests.length + 4);
    assert.equal(usage.retries - this.retryUsageBefore, retries);
  }

  assertGap() {
    const request = this.fixture.requests[this.budgetRequest];
    assert(request, `应发出包括正文缺口的请求，各次输入字节数 ${this.fixture.requests.map(item =>
      item.messages.reduce((size, message) => size + Buffer.byteLength(message.content), 0)).join('、')}`);
    const expected = this.expectedPages(4);
    const { pages, gaps } = assertWorkspaceEvidenceRequest(request, expected, [privateBody]);
    assert(pages.length, '预算场景应仍可发送部分正文');
    const continuationGap = gaps.find(gap => gap.sourceOperationId === this.longId && gap.offset > 0);
    assert(continuationGap, '预算场景应报告已保存的长文件续页缺口');
    for (const gap of gaps) {
      const path = gap.sourceOperationId === this.longId ? longPath : shortPath;
      assert.partialDeepStrictEqual(gap, { path }, '缺口应直接指明原工作区文件路径');
    }

    const twoSources = this.fixture.requests[2]!;
    const firstPages = this.expectedPages(2);
    assertWorkspaceEvidenceRequest(this.fixture.requests[1]!, this.expectedPages(1), [privateBody]);
    assertWorkspaceEvidenceRequest(twoSources, firstPages, [privateBody]);
    assertWorkspaceEvidenceRequest(this.fixture.requests[3]!, this.expectedPages(3), [privateBody]);
    const originalLong = savedPage(twoSources, this.longId);
    const longPayload = JSON.stringify(originalLong);
    const shortPayload = JSON.stringify(toolResult(twoSources, this.shortId));
    const longWire = twoSources.messages.find(message => message.content === longPayload);
    const shortWire = twoSources.messages.find(message => message.content === shortPayload);
    assert(longWire && shortWire, '反例必须来自确实发送了两份正文的同一模型请求');
    const onlyLong = { messages: twoSources.messages.filter(message => message !== shortWire) };
    assert.throws(() => assertWorkspaceEvidenceRequest(onlyLong, firstPages), /既未发送正文也未报告缺口/);
    assert.throws(() => assertWorkspaceEvidenceRequest({ messages: [...onlyLong.messages, longWire] }, firstPages), /正文页重复发送/);

    const wrongVersion = { ...longWire, content: JSON.stringify({ ...originalLong,
      coverage: { ...firstPages[0]!.coverage, sourceVersion: sha256('长文件之前的版本') } }) };
    assert.throws(() => assertWorkspaceEvidenceRequest({ messages: twoSources.messages.map(message => message === longWire ? wrongVersion : message) },
      firstPages), /正文页不属于已保存且获授权的来源、版本和范围/);

    const withoutContinuationGap = { messages: request.messages.flatMap(message => {
      if (!message.content.startsWith('{"type":"saved_evidence_gaps",')) return [message];
      const notice = JSON.parse(message.content) as { ranges: typeof gaps };
      const ranges = notice.ranges.filter(range => range.sourceOperationId !== continuationGap.sourceOperationId
        || range.offset !== continuationGap.offset);
      return ranges.length ? [{ ...message, content: JSON.stringify({ ...notice, ranges }) }] : [];
    }) };
    assert.throws(() => assertWorkspaceEvidenceRequest(withoutContinuationGap, expected), /既未发送正文也未报告缺口/);

    const { sourceOperationId, stream, offset, end, coverage } = firstPages[0]!;
    const overlap = { role: 'user', content: JSON.stringify({ type: 'saved_evidence_gaps', ranges: [{ sourceOperationId, stream, offset, end, coverage }] }) };
    assert.throws(() => assertWorkspaceEvidenceRequest({ messages: [...twoSources.messages, overlap] }, firstPages), /同一范围同时发送正文并报告缺口/);
    const privateWire = { role: 'user', content: JSON.stringify({ ...originalLong, sourceOperationId: this.privateId }) };
    assert.throws(() => assertWorkspaceEvidenceRequest({ messages: [...twoSources.messages, privateWire] }, firstPages), /正文页不属于已保存且获授权的来源/);
  }

  async close() {
    this.reopened?.close();
    await this.fixture.close();
  }
}

const runs = new WeakMap<SpecWorld, WorkspaceEvidenceRun>();
const limitedContexts = new WeakSet<SpecWorld>();
const repairCloseouts = new WeakSet<SpecWorld>();
function run(world: SpecWorld) {
  const prepared = runs.get(world);
  assert(prepared);
  return prepared;
}

After(async function (this: SpecWorld) { await runs.get(this)?.close(); });
Before({ tags: '@BT_L205' }, function (this: SpecWorld) { limitedContexts.add(this); });
Before({ tags: '@BT_L216' }, function (this: SpecWorld) { repairCloseouts.add(this); });

Given('协助者获准读取一份10312码点和一份2624码点的工作区文件', async function (this: SpecWorld) {
  const fixture = await LocalFixture.create('方案师', true, false, { ordinaryLimit: 40,
    ...(limitedContexts.has(this) ? { contextWindowTokens: 63_000 } : {}),
    ...(repairCloseouts.has(this) ? { retriesLimit: 2 } : {}) });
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
When('协助者首读两份文件、从检查点继续翻阅长文件且查读纠错失败', async function (this: SpecWorld) { await run(this).run('repair'); });
Then('模型请求应包含正确的首屏、续页和来源范围，综合时应收到两份正文', function (this: SpecWorld) { run(this).assertCloseout(); });
Then('恢复后的请求应取得已读完的短文件正文且不泄漏未分配来源', function (this: SpecWorld) { run(this).assertResumed(); });
Then('恢复正文应沿用已保存的快照和读取进度且不另行采集或扣费', function (this: SpecWorld) { run(this).assertNoNewReads(); });
Then('模型请求应无重复地带入获准版本的正文并逐一指出未带入的文件和码点范围', function (this: SpecWorld) { run(this).assertGap(); });
Then('续读长文件时模型应收到短文件完整的2624码点', function (this: SpecWorld) { run(this).assertShortDuringContinuation(); });
Then('最终作答请求应包含两份完整正文且不产生额外工具调用', function (this: SpecWorld) { run(this).assertRepairCloseout(); });

const firstReads = new WeakMap<SpecWorld, { fixture: LocalFixture; workId: string; checking: boolean }>();
After({ tags: '@BT_L220' }, async function (this: SpecWorld) { await firstReads.get(this)?.fixture.close(); });

Given('主工作区有两份交接文档及一份私有临时文件，且「{word}」尚未执行本地操作', async function (this: SpecWorld, role: string) {
  const checking = role === '核检员';
  assert(checking || role === '讨论成员');
  const fixture = await LocalFixture.create(checking ? '方案师' : '后台讨论', true);
  const { h, source } = fixture;
  if (checking) {
    const owner = h.claim('owner');
    assert(h.event({ type: 'DELIVER', workId: owner.id, fence: owner, text: '交接两份文档，请核检。', artifactIds: [] }).ok);
  }
  const work = h.engine.pending(h.room, h.task).find(item => item.kind === (checking ? 'check' : 'assistance'))!;
  firstReads.set(this, { fixture, workId: work.id, checking });
  assert.equal(work.localOperations?.length ?? 0, 0);
  await mkdir(join(source, '.tmp'), { recursive: true });
  await writeFile(join(source, 'first.md'), '交接原文一');
  await writeFile(join(source, 'second.md'), '交接原文二');
  await writeFile(join(source, '.tmp', 'private.md'), privateBody);
});

When('该成员首先查读一份交接文档，主工作区更新后再查读另一份文档及私有文件', async function (this: SpecWorld) {
  const { fixture, workId, checking } = firstReads.get(this)!;
  fixture.beforeModelResponse = async (_request, index) => {
    if (index === 1) await writeFile(join(fixture.source, 'second.md'), '首次查读后写入的新正文');
  };
  fixture.replies.push(readWorkspace('first.md'), readWorkspace('second.md'), readWorkspace('.tmp/private.md'),
    checking ? { type: 'check', passed: true, gaps: [] } : { type: 'answer', text: '已核对两份文件。' });
  assert(await fixture.runner().runOne(fixture.h.room, fixture.h.task, workId));
});

Then('两次交接正文均应来自首次读取时的副本，私有文件读取失败且不透露正文', function (this: SpecWorld) {
  const { fixture, workId } = firstReads.get(this)!;
  const ops = fixture.h.context().intents.find(work => work.id === workId)!.localOperations!;
  assert.deepEqual(ops.map(op => op.action.type), ['readWorkspaceText', 'readWorkspaceText', 'readWorkspaceText']);
  assert.equal(ops[0]!.result?.code, 'WORKSPACE_TEXT_PAGE');
  assert.deepEqual(ops.slice(0, 2).map(op => op.result?.data.stdout), ['交接原文一', '交接原文二']);
  assert.equal(ops[2]!.result?.ok, false);
  assert(!JSON.stringify(fixture.requests).includes(privateBody));
  assert(!JSON.stringify(ops).includes(privateBody));
});

const interruptedReads = new WeakMap<SpecWorld, { fixture: LocalFixture; operationId: string; copyKey: string }>();
After({ tags: '@BT_L221' }, async function (this: SpecWorld) { await interruptedReads.get(this)?.fixture.close(); });

Given('核检员已冻结工作副本，正文读取中断后经核对尚未执行', async function (this: SpecWorld) {
  const fixture = await LocalFixture.create('方案师', true);
  const { h, runtime } = fixture;
  const owner = h.claim('owner');
  assert(h.event({ type: 'DELIVER', workId: owner.id, fence: owner, text: '请核对文件。', artifactIds: [] }).ok);
  const check = h.claim('check');
  assert(h.engine.beginExecution(h.room, h.task, check));
  const action = { type: 'readWorkspaceText', path: 'source.txt' } as const;
  const namespace = h.engine.localNamespace(h.room, h.task);
  const policy = runtime.resourcePolicy(check, action, namespace)!;
  const op = h.engine.requestLocal(h.room, h.task, check.id, check.attempt, action, [], runtime.workspaceId(check, namespace), policy);
  const copyKey = policy.resourceLeases.find(lease => lease.phase === 'prepare')!.key;
  interruptedReads.set(this, { fixture, operationId: op.id, copyKey });
  const claim = h.engine.claimLocal(h.room, h.task, check.id, op.id, check.attempt);
  assert(claim.response.ok && claim.operation?.sessionId);
  const identity = { intentId: check.id, operationId: op.id, sessionId: claim.operation.sessionId };
  const controller = new AbortController();
  await assert.rejects(runtime.execute(check, claim.operation, controller.signal, () => {}, undefined, undefined, metadata => {
    assert(h.event({ type: 'LOCAL_PREPARED', ...identity, ...metadata, fence: check }).ok);
    controller.abort();
  }), { name: 'AbortError' });
  assert(h.event({ type: 'LOCAL_RESULT', ...identity, result: { ok: false, code: 'interrupted', data: {} }, settled: false, effectsKnown: false }).ok);
  assert(h.event({ type: 'LOCAL_RECONCILE', ...identity, resolution: 'notStarted', detail: '读取文件前已中断。' }).ok);
});

When('主工作区更新，另一读取持有同一副本的租约', async function (this: SpecWorld) {
  const { fixture, copyKey } = interruptedReads.get(this)!;
  await writeFile(join(fixture.source, 'source.txt'), '更新后的正文');
  fixture.h.store.transact('reader', tx => assert(tx.acquireResources!([{ key: copyKey, mode: 'read', phase: 'execute' }], 'reader')));
});

Then('重新领取应等待已有读取释放，随后应能查读原先冻结的正文', async function (this: SpecWorld) {
  const { fixture, operationId, copyKey } = interruptedReads.get(this)!;
  const { h, runtime } = fixture;
  const check = h.claim('check');
  assert(h.engine.beginExecution(h.room, h.task, check));
  const claim = () => h.engine.claimLocal(h.room, h.task, check.id, operationId, check.attempt);
  assert.equal(claim().response.code, 'WORKSPACE_BUSY');
  h.store.transact('reader', tx => tx.releaseResources!([copyKey], 'reader'));
  const { response, operation } = claim();
  assert(response.ok && operation?.sessionId);
  const identity = { intentId: check.id, operationId, sessionId: operation.sessionId };
  const read = await runtime.execute(check, operation, new AbortController().signal, () => {}, undefined, undefined, metadata => {
    assert(h.event({ type: 'LOCAL_PREPARED', ...identity, ...metadata, fence: check }).ok);
  });
  assert(h.event({ type: 'LOCAL_RESULT', ...identity, ...read }).ok);
  assert.equal(read.result.code, 'WORKSPACE_TEXT_PAGE');
  assert.equal(read.result.data.stdout, 'authoritative');
});
