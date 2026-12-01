import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { LocalFixture } from '../local-tools-fixture.js';
import type { HostAcquisition } from '../../src/resource-acquisition.js';
import type { LocalOperation } from '../../src/local-operation.js';
import type { SpecWorld } from './steps.js';

const original = '首行记录。\n保留原始字符 𠮷、🧪 和尾随换行。\n';
const foreignBody = '仅存在于另一任务的受保护正文。';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const name = '已核实原文.md';
const script = 'saved-source.cjs';
type Source = '获授权的完整原文' | '只有标准输出' | '采集失败' | '正文截断' | '正文哈希不匹配' | '其他任务的回执';
type SaveChoice = 'twice' | 'once' | 'stop';
interface Trial {
  f: LocalFixture;
  owner: string;
  source: Source;
  action?: { type: 'invokeSkill'; name: string; inputs: { sourceEvidenceId: string; expectedContentHash: string; name: string } };
  originalReceipt?: HostAcquisition;
  choice: ReturnType<typeof controlled<SaveChoice>>;
  running: Promise<boolean>;
  launches: number;
  files: string[];
  stoppedAfterClaim: boolean;
}

const trials = new WeakMap<SpecWorld, Trial>();
const answer = { type: 'answer', text: '已处理原文保存请求。' };
const workspaceFiles = async (path: string) => (await readdir(path, { recursive: true })).sort();

function controlled<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function ownerId(f: LocalFixture) {
  const work = f.h.engine.pending(f.h.room, f.h.task).find(item => item.kind === 'owner');
  assert(work);
  return work.id;
}

function work(f: LocalFixture, id: string) {
  const found = f.h.context().intents.find(item => item.id === id);
  assert(found);
  return found;
}

async function localSource(source: Source, documentId = 'one', text = original) {
  const registered = source !== '只有标准输出' && source !== '其他任务的回执';
  const f = await LocalFixture.create('方案师', true, false, { ordinaryLimit: 50, runtimeOptions: {
    acquisitionReaders: registered ? [{ id: 'staged-document', version: '1', command: 'node', argsPrefix: [script],
      format: 'json-document', resource: { kind: 'document-argument', service: 'fixture', namespace: 'saved', index: 1 } }] : [],
  } });
  const output = JSON.stringify({ id: documentId, body: text }) + (source === '正文截断' ? ' '.repeat(20_000) : '');
  await writeFile(join(f.source, script), `process.stdout.write(${JSON.stringify(output)}); process.exitCode = ${Number(source === '采集失败')};`);
  f.replies.push({ type: 'runCli', executable: 'node', args: [script, documentId] });
  return f;
}

async function otherTaskReceipt() {
  const fixture = await localSource('获授权的完整原文', 'outside', foreignBody);
  try {
    const owner = ownerId(fixture);
    assert(await fixture.runner(answer).runOne(fixture.h.room, fixture.h.task, owner));
    const selected = work(fixture, owner).hostAcquisitions?.find(item => item.status === 'acquired');
    assert(selected);
    return selected;
  } finally { await fixture.close(); }
}

async function prepare(world: SpecWorld, source: Source) {
  const outside = source === '其他任务的回执' ? await otherTaskReceipt() : undefined;
  const f = await localSource(source);
  const owner = ownerId(f), choice = controlled<SaveChoice>(), ready = controlled<void>();
  let saveChoice: SaveChoice;
  const trial: Trial = { f, owner, source, choice, running: Promise.resolve(false), launches: 0, files: [], stoppedAfterClaim: false };
  trials.set(world, trial);
  f.beforeModelResponse = async (_request, turn) => {
    if (turn === 1) {
      const ownerWork = work(f, owner), capture = ownerWork.localOperations?.find(op => op.action.type === 'runCli');
      assert(capture);
      const receipt = ownerWork.hostAcquisitions?.[0];
      if (source === '采集失败') assert.equal(receipt?.status, 'unknown');
      else if (source === '正文截断') {
        assert.equal(capture.result?.data.truncated, true);
        assert.equal(receipt?.status, 'incomplete');
      } else if (source === '获授权的完整原文' || source === '正文哈希不匹配') {
        assert.equal(receipt?.status, 'acquired');
        assert(receipt);
        trial.originalReceipt = receipt;
      } else assert.equal(receipt, undefined);
      const sourceEvidenceId = outside?.id ?? receipt?.id ?? capture.id;
      const expectedContentHash = source === '正文哈希不匹配' ? 'f'.repeat(64) : outside?.contentHash ?? receipt?.contentHash ?? hash(original);
      trial.action = { type: 'invokeSkill', name: 'system.saveEvidenceArtifact', inputs: { sourceEvidenceId, expectedContentHash, name } };
      trial.files = await workspaceFiles(f.source);
      trial.launches = f.backend.calls.length;
      ready.resolve();
      saveChoice = await choice.promise;
      f.replies.push(trial.action);
    } else if (turn === 2 && saveChoice === 'twice') {
      assert(trial.action);
      f.replies.push(trial.action);
    }
  };
  trial.running = f.runner(answer, (_context, event) => {
    if (event.phase !== 'local.claimed' || event.action !== 'saveEvidenceArtifact' || saveChoice !== 'stop') return;
    const op = work(f, owner).localOperations?.find(item => item.id === event.operationId);
    assert.equal(op?.status, 'claimed');
    assert(f.h.event({ type: 'STOP' }).ok);
    trial.stoppedAfterClaim = true;
  }).runOne(f.h.room, f.h.task, owner);
  await Promise.race([ready.promise, trial.running.then(() => assert.fail('The original acquisition did not reach the controlled second request'))]);
}

function trial(world: SpecWorld) {
  const prepared = trials.get(world);
  assert(prepared);
  return prepared;
}

function savedOps(prepared: Trial): LocalOperation[] {
  return work(prepared.f, prepared.owner).localOperations?.filter(op => op.action.type === 'saveEvidenceArtifact') ?? [];
}

After(async function (this: SpecWorld) {
  const prepared = trials.get(this);
  if (!prepared) return;
  prepared.choice.resolve('once');
  try { await prepared.running; } finally { await prepared.f.close(); }
});

Given('负责人已有一条获授权的完整原文回执', { timeout: 30_000 }, function (this: SpecWorld) { return prepare(this, '获授权的完整原文'); });
Given('模型选用了「{word}」', { timeout: 30_000 }, function (this: SpecWorld, source: Source) { return prepare(this, source); });

async function runSave(world: SpecWorld, choice: SaveChoice) {
  const prepared = trial(world);
  prepared.choice.resolve(choice);
  assert(await prepared.running);
}

When('模型用同一回执和哈希两次请求保存原文', function (this: SpecWorld) { return runSave(this, 'twice'); });
When('模型请求保存该原文', function (this: SpecWorld) { return runSave(this, 'once'); });
When('原文保存请求领取后且结算前停止任务', function (this: SpecWorld) { return runSave(this, 'stop'); });

Then('应保存一份原文产物并返回同一产物标识和原回执来源', function (this: SpecWorld) {
  const prepared = trial(this), source = prepared.originalReceipt, operations = savedOps(prepared);
  assert(source);
  assert.deepEqual(operations.map(op => op.result?.code), ['EVIDENCE_ARTIFACT_SAVED', 'EVIDENCE_ARTIFACT_SAVED']);
  assert.deepEqual(operations.map(op => op.result?.data.reused), [false, true]);
  const artifacts = prepared.f.h.context().artifacts.filter(artifact => artifact.name === name);
  assert.equal(artifacts.length, 1);
  const expected = { sourceEvidenceId: source.id, sourceOperationId: source.operationId, contentHash: hash(original), capturedAt: source.at };
  assert.equal(artifacts[0]!.content, original);
  assert.deepEqual(artifacts[0]!.sourceEvidence, expected);
  assert.deepEqual(operations.map(op => op.result?.data), [false, true].map(reused =>
    ({ artifact: { id: artifacts[0]!.id, name, sha256: hash(original) }, sourceEvidence: expected, reused })));
  assert(prepared.f.requests[1]?.messages.some(message => message.content.includes('sourceAcquisitions') && message.content.includes(source.id)));
  assert(prepared.f.requests.at(-1)?.messages.some(message => message.content.includes('EVIDENCE_ARTIFACT_SAVED') && message.content.includes(artifacts[0]!.id)));
});

Then('应拒绝保存且不泄露无权查看的正文', function (this: SpecWorld) {
  const prepared = trial(this);
  assert.deepEqual(savedOps(prepared).map(op => op.result), [{ ok: false, code: 'EVIDENCE_ARTIFACT_SOURCE_UNAVAILABLE', data: {} }]);
  assert(!prepared.f.h.context().artifacts.some(artifact => artifact.name === name));
  assert(prepared.f.requests.every(request => request.messages.every(message => !message.content.includes(foreignBody))));
});

Then('无须再次启动命令', async function (this: SpecWorld) {
  const prepared = trial(this);
  assert.equal(prepared.f.backend.calls.length, prepared.launches);
  assert.deepEqual(await workspaceFiles(prepared.f.source), prepared.files);
  assert(savedOps(prepared).every(op => op.startedAt === undefined && op.approval === undefined && op.workspaceId === undefined));
});

Then('不应产生新的原文产物、工作区文件或发布', async function (this: SpecWorld) {
  const prepared = trial(this), context = prepared.f.h.context();
  assert(prepared.stoppedAfterClaim);
  assert.equal(context.outcome, 'stopped');
  assert(!context.artifacts.some(artifact => artifact.name === name));
  assert.equal(context.publishedDelivery, undefined);
  assert.deepEqual(await workspaceFiles(prepared.f.source), prepared.files);
  assert.equal(prepared.f.backend.calls.length, prepared.launches);
});
