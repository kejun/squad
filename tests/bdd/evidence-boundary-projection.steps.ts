import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { LocalFixture } from '../local-tools-fixture.js';
import { userMessages, type SchemaRequest } from '../model-request-schema-fixture.js';
import type { SpecWorld } from './steps.js';

const derivedPath = '.tmp/evidence-boundary.txt';
const derivedBody = '派生'.repeat(2_000);
const derivedTail = '派生文件的末尾𠮷。';
const derivedText = `🗂前${derivedBody}${derivedTail}`;
const replacedText = 'REPLACED_AFTER_WORKSPACE_CAPTURE';
const protectedText = 'BOUNDARY_FIXTURE_UNAUTHORIZED_BODY';
const originalText = ['甲', '乙', '丙', '丁', '戊', '己'].map(section => section.repeat(4_000)).join('') + '从未保存的原始末尾';
const completeOutput = 'A'.repeat(4_000) + 'B'.repeat(4_000) + 'C'.repeat(1_003);
const captureScript = 'capture-original.cjs';
const finalAnswer = { type: 'answer', text: '已核查有权访问的证据范围。' };

type Source = '已冻结的派生工作区文件' | '未截断的命令输出' | '已截断的原文采集' | '未获授权的工作区文件';
interface Scenario { fixture: LocalFixture; source: Source; ownerId: string }
const scenarios = new WeakMap<SpecWorld, Scenario>();

function scenario(world: SpecWorld): Scenario {
  const prepared = scenarios.get(world);
  assert(prepared);
  return prepared;
}

function latestToolResult(request: SchemaRequest) {
  return userMessages(request).filter(message => message.type === 'local_tool_result').at(-1);
}

function record(value: unknown): Record<string, unknown> {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

After(async function (this: SpecWorld) { await scenarios.get(this)?.fixture.close(); });

Given('成员请求查读「{word}」', async function (this: SpecWorld, source: Source) {
  const fixture = await LocalFixture.create('方案师', true, false, { ordinaryLimit: 40 });
  const owner = fixture.h.engine.pending(fixture.h.room, fixture.h.task).find(work => work.kind === 'owner');
  assert(owner);
  scenarios.set(this, { fixture, source, ownerId: owner.id });
  if (source === '已冻结的派生工作区文件') {
    await mkdir(join(fixture.source, '.tmp'), { recursive: true });
    await writeFile(join(fixture.source, derivedPath), derivedText);
  } else if (source === '已截断的原文采集' || source === '未截断的命令输出') {
    const commandOutput = source === '未截断的命令输出' ? completeOutput : originalText;
    await writeFile(join(fixture.source, captureScript), `process.stdout.write(${JSON.stringify(commandOutput)});`);
  } else {
    assert.equal(source, '未获授权的工作区文件');
    await writeFile(join(fixture.source, '.env'), protectedText);
  }
});

When('宿主查读并将该证据投影给模型', { timeout: 30_000 }, async function (this: SpecWorld) {
  const { fixture, source, ownerId } = scenario(this);
  if (source === '已截断的原文采集' || source === '未截断的命令输出') {
    fixture.beforeModelResponse = async (request, turn) => {
      if (turn === 0) {
        fixture.replies.push({ type: 'runCli', executable: 'node', args: [captureScript] });
        return;
      }
      assert(turn <= 8, '证据分页应该在有限请求内抵达保存末尾');
      const previous = latestToolResult(request);
      const sourceOperationId = fixture.h.context().intents.find(work => work.id === ownerId)
        ?.localOperations?.find(op => op.action.type === 'runCli')?.id;
      assert(sourceOperationId, '应由实际命令建立已保存源');
      const cursor = previous?.code === 'EVIDENCE_PAGE' ? record(previous.data).nextCursor : undefined;
      if (turn === 1 || typeof cursor === 'string') {
        fixture.replies.push({ type: 'readEvidence', sourceOperationId, stream: 'stdout', ...(cursor ? { cursor } : {}) });
      } else if (source === '未截断的命令输出' && cursor === null) {
        fixture.replies.push({ type: 'readEvidence', sourceOperationId, stream: 'stdout', position: 'next' });
      }
    };
  } else {
    const inputs = source === '已冻结的派生工作区文件' ? { path: derivedPath, start: 2 } : { path: '.env' };
    fixture.replies.push({ type: 'invokeSkill', name: 'system.readWorkspaceText', inputs });
    if (source === '已冻结的派生工作区文件') {
      fixture.beforeModelResponse = async (request, turn) => {
        if (turn !== 1) return;
        const first = latestToolResult(request);
        if (first?.code !== 'WORKSPACE_TEXT_PAGE') return;
        const cursor = record(first.data).nextCursor;
        assert(typeof first.operationId === 'string' && typeof cursor === 'string');
        const file = join(fixture.source, derivedPath);
        await writeFile(`${file}.new`, replacedText);
        await rename(`${file}.new`, file);
        fixture.replies.push({ type: 'readEvidence', sourceOperationId: first.operationId, stream: 'stdout', cursor });
      };
    }
  }
  assert(await fixture.runner(finalAnswer).runOne(fixture.h.room, fixture.h.task, ownerId));
});

Then('应给出「{word}」', function (this: SpecWorld, conclusion: string) {
  const { fixture, ownerId } = scenario(this);
  const owner = fixture.h.context().intents.find(work => work.id === ownerId);
  assert(owner);
  const result = latestToolResult(fixture.requests.at(-1)!);
  assert(result, `模型应收到查读结果：${conclusion}`);
  assert.equal(result.untrusted, true);
  const data = record(result.data);

  if (conclusion === '仅当前派生文件的确切末尾') {
    const first = latestToolResult(fixture.requests[1]!);
    assert(first?.code === 'WORKSPACE_TEXT_PAGE');
    assert.equal(first.ok, true);
    assert.partialDeepStrictEqual(record(first.data), { text: derivedBody, atSavedBoundary: false, atSourceEnd: false });
    assert.equal(result.code, 'EVIDENCE_PAGE');
    assert.equal(result.ok, true);
    assert.equal(data.text, derivedTail);
    const evidence = record(data.evidence);
    const metadata = record(evidence.workspaceText);
    const end = Array.from(derivedText).length;
    assert.partialDeepStrictEqual(metadata, { path: derivedPath, start: 2, end, totalCodePoints: end, atSourceEnd: true, sourceComplete: false });
    assert.partialDeepStrictEqual(data, { atSavedBoundary: true, atSourceEnd: true, nextCursor: null });
    const version = createHash('sha256').update(derivedText).digest('hex');
    assert.equal(metadata.sourceVersion, version);
    assert(typeof metadata.sourceId === 'string' && metadata.sourceId.length > 0);
    assert.partialDeepStrictEqual(record(data.coverage), { sourceId: metadata.sourceId, sourceVersion: version, unit: 'codepoint',
      start: 4_002, end, totalCodePoints: end, sourceComplete: false });
    const saved = owner.localOperations?.find(op => op.id === first.operationId);
    assert.equal(saved?.status, 'succeeded');
    assert.equal(record(saved?.result?.data.workspaceText).sourceVersion, version);
    assert.equal(saved?.result?.data.stdout, derivedBody + derivedTail);
    assert(fixture.requests.every(request => request.messages.every(message => !message.content.includes(replacedText))));
    assert.equal(fixture.backend.calls.length, 0);
  } else if (conclusion === '命令输出的确切末尾且原文仍待核对') {
    const command = owner.localOperations?.find(op => op.action.type === 'runCli');
    assert.partialDeepStrictEqual(command?.result?.data, { stdout: completeOutput, stdoutTruncated: false });
    const pages = owner.localOperations?.filter(op => op.result?.code === 'EVIDENCE_PAGE') ?? [];
    assert.deepEqual(pages.map(op => op.result!.data.atOutputEnd), [false, false, true]);
    const last = latestToolResult(fixture.requests.at(-2)!);
    assert.partialDeepStrictEqual(last, { code: 'EVIDENCE_PAGE', data: { end: 9_003, nextCursor: null, atSavedBoundary: true,
      atOutputEnd: true, atSourceEnd: false, sourceComplete: false, coverage: { sourceComplete: false } } });
    assert.partialDeepStrictEqual(result, { code: 'EVIDENCE_READ_COMPLETE', data: { nextUnreadCursor: null,
      atSavedBoundary: true, atOutputEnd: true, atSourceEnd: false, sourceComplete: false } });
    assert.equal(fixture.backend.calls.length, 1);
  } else if (conclusion === '保存末尾且原文仍不完整') {
    assert.equal(result.code, 'EVIDENCE_PAGE');
    assert.equal(result.ok, true);
    const source = owner.localOperations?.find(op => op.action.type === 'runCli');
    assert(source?.result?.ok);
    const saved = source.result.data.stdout;
    assert(typeof saved === 'string');
    assert.equal(source.result.data.truncated, true);
    assert(saved.length < originalText.length && originalText.startsWith(saved));
    assert.equal(data.nextCursor, null);
    assert.equal(data.atSavedBoundary, true);
    assert.equal(data.atOutputEnd, false);
    assert.equal(data.atSourceEnd, false);
    assert.equal(data.sourceComplete, false);
    const end = Array.from(saved).length;
    assert.equal(data.end, end);
    const offset = data.offset;
    assert(typeof offset === 'number' && offset > 0);
    assert.equal(data.text, Array.from(saved).slice(offset).join(''));
    assert.partialDeepStrictEqual(record(data.evidence), { sourceOperationId: source.id, completeness: 'truncated' });
    assert.equal(data.capturedContentHash, createHash('sha256').update(saved).digest('hex'));
    assert.partialDeepStrictEqual(record(data.coverage), { start: offset, end, totalCodePoints: end, sourceComplete: false, unit: 'codepoint' });
    assert.equal(fixture.backend.calls.length, 1);
  } else {
    assert.equal(conclusion, '拒绝读取且不暴露正文');
    assert.equal(result.ok, false);
    assert.equal(result.code, 'WORKSPACE_TEXT_PATH_FORBIDDEN');
    assert(!Object.hasOwn(data, 'text'));
    assert(fixture.requests.every(request => request.messages.every(message => !message.content.includes(protectedText))));
    assert.equal(owner.localOperations?.find(op => op.id === result.operationId)?.status, 'failed');
    assert.equal(fixture.backend.calls.length, 0);
  }
});
