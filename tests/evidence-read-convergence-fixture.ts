import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OpenAICompatibleAdapter, WorkRunner } from '../src/index.js';
import type { LocalOperation } from '../src/local-operation.js';
import type { RecordedResult } from '../src/types.js';
import type { WebTools } from '../src/web-tools.js';
import { readExplorationLimit, readStallMs } from '../src/task/read-progress.js';
import { hostUntil } from './host-approval-fixture.js';
import { LocalFixture } from './local-tools-fixture.js';
import { userMessages, type SchemaRequest } from './model-request-schema-fixture.js';
import { modelResponse } from './model-regeneration-fixture.js';

const documentPath = 'doc1124.md';
const tailPath = 'tail.txt';
const forbiddenPath = 'after-closeout.txt';
const requestedUrl = 'https://docs.example.test/book/source';
const tailOffset = 8_762;
const lead = '甲'.repeat(3_858) + 'é' + 'x'.repeat(4_903);
const tail = Array.from({ length: 25 }, (_, index) => String(index + 1).padStart(2, '0') + ' ' + 't'.repeat(index < 23 ? 79 : 78)).join('\n');
const original = lead + tail;
const second = '第二份资料。'.repeat(1_834);
const secondPath = 'second.md';
const rawTail = 'require("node:fs").readFileSync(' + JSON.stringify(documentPath) + ', "utf8").slice(' + tailOffset + ')';
const safetyAnswer = '夹具封顶后终止，运行时没有收敛。';
const validReadingAnswer = '已逐页核对两份获准资料。';
const finalClaimStdout = '已批准的第八项工具回执';
const emergencyRequests = 14;

type ScenarioKind = 'terminal' | 'opaque' | 'multiple' | 'legacy' | 'stdout';
type ProviderScript = (request: SchemaRequest, index: number) => unknown | Promise<unknown>;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function localCommand(snippet: string) { return { type: 'runCli', executable: 'node', args: ['-e', snippet] }; }
function printFile(path: string) { return localCommand(`process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(path)}, 'utf8'))`); }
function writeTail(print = false) {
  return localCommand(`const tail=${rawTail};require('node:fs').writeFileSync('.tmp/${tailPath}', tail);${print ? 'process.stdout.write(tail);' : ''}`);
}
function invalidCloseout() { return localCommand(`require('node:fs').writeFileSync(${JSON.stringify(forbiddenPath)}, 'write after closeout')`); }
function readPage(sourceOperationId: string, cursor?: string | null) {
  return { type: 'readEvidence', sourceOperationId, stream: 'stdout', ...(cursor === undefined ? {} : { cursor }) };
}

function closeout(request: SchemaRequest) { return userMessages(request).some(message => message.type === 'evidence_read_limit'); }
function toolResult(request: SchemaRequest) { return userMessages(request).filter(message => message.type === 'local_tool_result').at(-1); }

export class EvidenceReadConvergenceFixture {
  readonly requests: SchemaRequest[] = [];
  readonly captured: LocalOperation[] = [];
  private workId = '';
  private launchBaseline = 0;
  private webFetches = 0;
  private paused?: { release: () => void; execution: Promise<void> };
  private claimLimitRunner?: WorkRunner;
  private claimLimitExecution?: Promise<void>;
  private redelegation?: { assistantId: string; originalResult: RecordedResult; modelBaseline: number };
  private readonly stdoutObservations: { advances: number; progress: boolean; noProgress: number }[] = [];

  private constructor(private readonly local: LocalFixture) {}

  static async create(kind: ScenarioKind) {
    const fixture = new EvidenceReadConvergenceFixture(await LocalFixture.create('方案师', true, false, { ordinaryLimit: 80 }));
    try { await fixture.prepare(kind); return fixture; }
    catch (error) { await fixture.close(); throw error; }
  }

  private async prepare(kind: ScenarioKind) {
    const f = this.local;
    assert.equal(original.length, 10_834);
    assert.equal(Buffer.byteLength(original), 18_551);
    assert.equal(tail.length, 2_072);
    await writeFile(join(f.source, documentPath), original);
    if (kind === 'multiple' || kind === 'stdout') await writeFile(join(f.source, secondPath), second);
    f.h.room = 'evidence-read-convergence';
    const text = '按分工查读已保存的证据范围并注明缺口。';
    const task = f.h.engine.submit(f.h.room, { id: 'evidence-convergence', text,
      goal: { text, constraints: [], criteria: [], requiredArtifacts: 0,
        ...(kind === 'opaque' ? { resourceRequirements: [{ resource: { kind: 'url', url: requestedUrl }, freshness: 'current' }] } : {}) } });
    assert(task.ok && task.taskId);
    f.h.task = task.taskId;
    if (kind === 'stdout') {
      await this.prepareStdoutCoverage();
      return;
    }
    const captures = kind === 'multiple' ? [printFile(documentPath), printFile(secondPath)]
      : kind === 'opaque' ? [writeTail(true)] : kind === 'legacy' ? [] : [localCommand(`process.stdout.write(${rawTail});`)];
    f.beforeModelResponse = async (request, index) => {
      const saved = toolResult(request);
      if (saved?.code === 'succeeded' && typeof saved.operationId === 'string') this.sourceOperations.push(saved.operationId);
      f.replies.push(captures[index] ?? { type: 'help', target: 'builder-2',
        question: '仅查读已获准的证据并核对 8000 至 12376 字符范围。', expected: '已确认的范围和无法证实的缺口。', refs: this.sourceOperations });
    };
    assert(await f.runner().runOne(f.h.room, f.h.task));
    const context = f.h.context();
    const assistant = f.h.engine.pending(f.h.room, f.h.task).find(work => work.kind === 'assistance');
    assert(assistant);
    assert.deepEqual(assistant.evidenceRefs ?? [], this.sourceOperations);
    this.workId = assistant.id;
    this.launchBaseline = f.backend.calls.length;
    const operations = context.intents.flatMap(work => work.localOperations ?? []);
    this.captured.push(...operations.filter(operation => this.sourceOperations.includes(operation.id)));
    assert.deepEqual(this.captured.map(operation => operation.result?.data.stdout), kind === 'multiple' ? [original, second] : kind === 'legacy' ? [] : [tail]);
  }

  private readonly sourceOperations: string[] = [];

  private async prepareStdoutCoverage() {
    const { h } = this.local;
    const owner = h.engine.pending(h.room, h.task).find(work => work.kind === 'owner');
    assert(owner);
    this.workId = owner.id;
    const commands = [printFile(documentPath), printFile(secondPath), printFile(documentPath)];
    await this.pauseBeforeAction(commands.length, (_request, index) => {
      if (index < commands.length) return commands[index];
      const pageIndex = index - commands.length;
      if (pageIndex > 0) {
        const { readProgress, toolLoop } = this.work();
        assert(readProgress?.advances !== undefined && toolLoop);
        this.stdoutObservations.push({ advances: readProgress.advances,
          progress: toolLoop.history.at(-1)?.observation?.progress === true, noProgress: toolLoop.noProgress });
      }
      return pageIndex < commands.length ? readPage(this.captured[pageIndex]!.id) : { type: 'answer', text: validReadingAnswer };
    });
    this.captured.push(...this.operations());
    assert.deepEqual(this.captured.map(operation => operation.result?.data.stdout), [original, second, original]);
    this.launchBaseline = this.local.backend.calls.length;
  }

  private async run(script: ProviderScript, registerRunner?: (runner: WorkRunner) => void) {
    const f = this.local;
    const web: WebTools = {
      search: async () => assert.fail('This fixture does not use Web search'),
      fetch: async input => {
        this.webFetches++;
        const content = '另一份资料，不能证明请求的正文。';
        const output = { url: input.url, finalUrl: 'https://docs.example.test/elsewhere', status: 200, contentType: 'text/plain', via: 'raw' as const,
          content, totalChars: content.length, headers: {}, bytes: Buffer.byteLength(content), redirects: [], offset: 0, nextOffset: null };
        return { output, text: content };
      },
    };
    const adapter = new OpenAICompatibleAdapter(f.h.config, { clock: () => f.h.now, transport: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as SchemaRequest;
      const index = this.requests.length;
      this.requests.push(request);
      f.h.now += 10;
      return modelResponse(index >= emergencyRequests ? { type: 'answer', text: safetyAnswer, status: 'partial' } : await script(request, index));
    } });
    const runner = new WorkRunner(f.h.engine, adapter, () => f.h.now, globalThis.fetch, web, f.runtime);
    registerRunner?.(runner);
    assert(await runner.runOne(f.h.room, f.h.task, this.workId));
  }

  private work() { return this.local.h.context().intents.find(work => work.id === this.workId)!; }
  private operations() { return this.work().localOperations ?? []; }
  private result() { return this.local.h.context().results.filter(result => result.workId === this.workId); }

  private async pauseBeforeAction(pauseAt: number, script: ProviderScript) {
    const observed = deferred(), release = deferred();
    const execution = this.run(async (request, index) => {
      if (index === pauseAt) { observed.resolve(); await release.promise; }
      return script(request, index);
    });
    this.paused = { release: release.resolve, execution };
    assert(await Promise.race([observed.promise.then(() => true), execution.then(() => false)]), `Expected model turn ${pauseAt} before continuing`);
  }

  async reachLastPage() {
    await this.pauseBeforeAction(1, () => readPage(this.sourceOperations[0]!));
    const page = this.operations().find(operation => operation.result?.code === 'EVIDENCE_PAGE');
    assert.equal(page?.result?.data.text, tail);
    assert.equal(page?.result?.data.nextCursor, null);
  }

  async continuePausedWork() {
    assert(this.paused);
    this.paused.release();
    await this.paused.execution;
  }

  async delegateSameEvidenceAgain() {
    const f = this.local;
    assert(f.h.engine.flushResults(f.h.room, f.h.task), 'The original partial result must be handed to the owner');
    const [originalResult] = this.result();
    assert(originalResult);
    const owner = f.h.engine.pending(f.h.room, f.h.task).find(work => work.kind === 'owner');
    assert(owner);
    f.beforeModelResponse = undefined;
    f.replies.push({ type: 'help', target: 'builder-2', question: '再次核对这一批已存证据的边界。',
      expected: '已核对范围及缺口。', refs: this.sourceOperations });
    const runner = f.runner();
    const modelBaseline = f.requests.length;
    assert(await runner.runOne(f.h.room, f.h.task, owner.id));
    assert.equal(f.requests.length, modelBaseline + 1, 'The owner must issue a new automatic delegation');
    const assistant = f.h.engine.pending(f.h.room, f.h.task).find(work => work.kind === 'assistance' && work.id !== this.workId);
    assert(assistant);
    assert.deepEqual(assistant.evidenceRefs, this.sourceOperations);
    this.redelegation = { assistantId: assistant.id, originalResult, modelBaseline: f.requests.length };
    assert(await runner.runOne(f.h.room, f.h.task, assistant.id));
  }

  assertSameEvidenceNotReopened() {
    const f = this.local;
    assert(this.redelegation);
    const { assistantId, originalResult, modelBaseline } = this.redelegation;
    assert.equal(f.requests.length, modelBaseline, 'Automatic re-delegation must not request a model');
    assert.equal(f.backend.calls.length, this.launchBaseline, 'Automatic re-delegation must not launch a command');
    assert.deepEqual(this.result(), [originalResult]);
    const replayResults = f.h.context().results.filter(result => result.workId === assistantId);
    assert.deepEqual(replayResults.map(result => result.status), ['partial']);
    assert(replayResults[0]!.answer?.includes(this.sourceOperations[0]!));
    assert(f.h.engine.flushResults(f.h.room, f.h.task), 'The repeated assignment must hand off its durable result');
    this.assertSourcesIntact();
  }

  async runOpaqueLoop() {
    const file = { type: 'runCli', executable: 'awk', cwd: '.tmp' } as const;
    const actions = [
      { ...file, args: ['NR>=26 && NR<=45', tailPath] },
      { type: 'web_fetch', url: requestedUrl },
      { type: 'runCli', executable: 'wc', args: ['-m', tailPath], cwd: '.tmp' },
      { type: 'invokeSkill', name: 'system.discoverHost', inputs: { commands: ['awk', 'wc'] } },
      { ...file, args: ['NR>=1 && NR<=9', tailPath] },
      { ...file, args: ['NR>=10 && NR<=25', tailPath] },
    ];
    await this.run((request, index) => closeout(request) ? invalidCloseout() : actions[index % actions.length]);
  }

  async reachClaimLimitApproval() {
    const { h } = this.local;
    this.claimLimitExecution = this.run((request, index) => {
      if (closeout(request)) return invalidCloseout();
      if (index < readExplorationLimit - 1) return localCommand(`process.stdout.write('命令回执 ${index + 1}')`);
      assert.equal(index, readExplorationLimit - 1);
      h.now += readStallMs - 500;
      return { type: 'runCli', executable: process.execPath, args: ['-e', `process.stdout.write(${JSON.stringify(finalClaimStdout)})`],
        execution: 'host', reason: '核对需宿主执行的最后一项资料' };
    }, runner => { this.claimLimitRunner = runner; });
    const awaiting = await Promise.race([
      hostUntil(() => this.operations().at(-1), op => op?.status === 'awaitingApproval'),
      this.claimLimitExecution.then(() => undefined),
    ]);
    assert(awaiting?.approval, 'The eighth operation must reach the existing approval path before closeout');
    assert.equal(awaiting.attempt, 1);
    assert.equal(this.work().readProgress?.operationsWithoutProgress, readExplorationLimit);
  }

  async recoverAndApproveClaimLimit() {
    const { h } = this.local;
    this.claimLimitRunner?.suspendApprovals(h.room, h.task);
    await this.claimLimitExecution;
    h.reopen();
    h.now += 1_000;
    const pending = this.operations().at(-1);
    assert(pending?.approval && pending.status === 'awaitingApproval');
    assert(h.event({ type: 'LOCAL_APPROVAL_DECISION', intentId: this.workId, operationId: pending.id,
      approvalId: pending.approval.id, decision: 'approve', fence: this.work() }).ok);
    await this.run(request => {
      assert(closeout(request), 'Replayed approval should settle before the sole model closeout');
      return { type: 'answer', status: 'partial', text: '已保留工具回执，仍缺少可信原文覆盖。' };
    });
  }

  assertClaimLimitReceipt() {
    const receipt = this.operations().at(-1);
    assert.equal(receipt?.attempt, 2);
    assert.equal(receipt.status, 'succeeded');
    assert.equal(receipt.result?.data.execution, 'host');
    assert.equal(receipt.result?.data.stdout, finalClaimStdout);
  }

  assertClaimLimitCloseout() {
    assert.equal(this.operations().length, readExplorationLimit);
    assert.equal(this.work().readProgress?.operationsWithoutProgress, readExplorationLimit);
    assert.equal(this.work().readProgress?.finalization?.reason, 'coverageStalled');
    assert.equal(this.result()[0]?.status, 'partial');
    this.assertSingleCloseout();
  }

  async prepareLegacyTail() {
    const window = (end: number) => ({ type: 'runCli', executable: 'awk', args: [`NR>=1 && NR<=${end}`, tailPath], cwd: '.tmp' });
    const actions = [window(26), { type: 'runCli', executable: 'wc', args: ['-m', tailPath], cwd: '.tmp' }, window(31),
      { type: 'invokeSkill', name: 'system.discoverHost', inputs: { commands: ['awk'] } }, window(42)];
    await this.pauseBeforeAction(1, (request, index) => !index ? writeTail() : closeout(request)
      ? invalidCloseout() : actions[(index - 1) % actions.length]);
    const operation = this.operations()[0];
    assert.equal(operation?.status, 'succeeded');
    assert(operation);
    this.captured.push(operation);
    assert.equal(await readFile(join(this.local.source, '.tmp', tailPath), 'utf8'), tail);
    const context = this.local.h.context();
    const assistant = context.intents.find(work => work.id === this.workId);
    assert.equal(assistant?.evidenceRefs?.length ?? 0, 0);
    assert.equal(context.goal.resourceRequirements?.length ?? 0, 0);
  }

  async runIncreasingCoverage() {
    let source = 0;
    await this.run((request, index) => {
      if (!index) return readPage(this.sourceOperations[source]!);
      const result = toolResult(request);
      assert.equal(result?.code, 'EVIDENCE_PAGE');
      const data = result?.data as { nextCursor: string | null };
      if (typeof data.nextCursor === 'string') {
        assert(!closeout(request), 'A closeout may not suppress the next authorized page');
        return readPage(this.sourceOperations[source]!, data.nextCursor);
      }
      source++;
      if (this.sourceOperations[source]) {
        assert(!closeout(request), 'A closeout may not suppress an authorized unread source');
        return readPage(this.sourceOperations[source]!);
      }
      return { type: 'answer', text: validReadingAnswer };
    });
  }

  private assertSourcesIntact() {
    const saved = this.local.h.context().intents.flatMap(work => work.localOperations ?? []);
    for (const source of this.captured) assert.deepEqual(saved.find(operation => operation.id === source.id)?.result, source.result);
  }

  private get modelCloseouts() { return this.requests.filter(closeout); }

  private assertSingleCloseout() {
    assert.equal(this.modelCloseouts.length, 1, `Expected a single evidence closeout in ${this.requests.length} requests`);
    assert(closeout(this.requests.at(-1)!), 'The model must not be called after evidence closeout');
    const request = userMessages(this.modelCloseouts[0]!).find(message => message.type === 'evidence_read_limit');
    const schema = request?.schema as { properties?: { type?: { const?: string } }; additionalProperties?: boolean; required?: string[] };
    assert.equal(schema?.properties?.type?.const, 'answer');
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, ['type', 'text']);
  }

  assertTerminalBound() {
    assert.equal(this.local.backend.calls.length, this.launchBaseline, 'Saved EOF forbids a new source launch');
    this.assertSingleCloseout();
    this.assertSourcesIntact();
    assert.equal(this.operations().filter(operation => operation.result?.code === 'EVIDENCE_PAGE').length, 1);
    this.assertDeterministicResult();
  }

  async assertOpaqueBound() {
    this.assertSingleCloseout();
    const work = this.work();
    assert.equal(work.readProgress?.operationsWithoutProgress, readExplorationLimit);
    assert.equal(work.readProgress?.finalization?.reason, 'coverageStalled');
    assert.equal(this.requests.length, readExplorationLimit + this.webFetches + 1);
    const calls = this.local.backend.calls.slice(this.launchBaseline);
    assert(calls.some(call => call.args[0] === 'NR>=26 && NR<=45' && call.args[1] === tailPath), 'Expected actual local range subprocess evidence');
    assert(calls.some(call => call.args[0] === '-m' && call.args[1] === tailPath), 'Expected actual local count subprocess evidence');
    assert(calls.length <= 8, `Unproductive commands were not bounded: ${calls.length}`);
    assert(this.webFetches > 0);
    assert(work.hostAcquisitions?.some(receipt => receipt.status === 'resource_mismatch'));
    assert(this.operations().some(operation => operation.action.type === 'discoverHost' && operation.result?.ok));
    assert(!this.operations().some(operation => operation.action.type === 'runCli' && operation.action.args.some(arg => arg.includes(forbiddenPath))));
    assert.equal(await readFile(join(this.local.source, '.tmp', tailPath), 'utf8'), tail);
    await assert.rejects(readFile(join(this.local.source, forbiddenPath)), { code: 'ENOENT' });
    this.assertSourcesIntact();
  }

  async assertLegacyBound() {
    this.assertSingleCloseout();
    const reads = this.operations().filter(operation => operation.action.type === 'runCli' && operation.action.executable === 'awk');
    assert.deepEqual(reads.map(read => read.result?.data.stdout), [tail + '\n', tail + '\n', tail + '\n']);
    assert.equal(new Set(reads.map(read => read.action.type === 'runCli' ? read.action.args[0] : undefined)).size, 3);
    assert(this.operations().some(operation => operation.action.type === 'runCli' && operation.action.executable === 'wc' && operation.result?.ok));
    assert.equal(this.local.backend.calls.length - this.launchBaseline, 5, 'Only one file write and four real local reads may run');
    assert.equal(await readFile(join(this.local.source, '.tmp', tailPath), 'utf8'), tail);
    await assert.rejects(readFile(join(this.local.source, forbiddenPath)), { code: 'ENOENT' });
    this.assertSourcesIntact();
    this.assertDeterministicResult();
  }

  assertDeterministicResult() {
    const [record] = this.result();
    assert.equal(this.result().length, 1, 'The current worker must have one durable result');
    assert.equal(record!.status, 'partial');
    assert(record!.answer && !record!.answer.includes(safetyAnswer));
    assert(record!.answer.includes(this.captured[0]!.id) || record!.answer.includes('证据'));
    assert.equal(this.local.h.context().artifacts.length, 0);
    assert.equal(this.local.h.context().candidate, null);
  }

  assertIncreasingCoverage() {
    const results = this.result();
    assert.deepEqual(results.map(result => [result.status, result.answer]), [['success', validReadingAnswer]]);
    assert(this.modelCloseouts.length <= 1);
    if (this.modelCloseouts.length) assert(closeout(this.requests.at(-1)!));
    assert.equal(this.local.backend.calls.length, this.launchBaseline, 'Reading new saved pages must use the original acquisitions');
    const pages = this.operations().filter(operation => operation.action.type === 'readEvidence' && operation.result?.code === 'EVIDENCE_PAGE');
    for (const capture of this.captured) {
      const fromSource = pages.filter(operation => operation.action.type === 'readEvidence' && operation.action.sourceOperationId === capture.id);
      assert.deepEqual(fromSource.map(operation => operation.result?.data.offset), [0, 4_000, 8_000]);
      assert(fromSource.slice(0, -1).every(operation => typeof operation.result?.data.nextCursor === 'string'));
      assert.equal(fromSource.at(-1)?.result?.data.nextCursor, null);
      assert.equal(fromSource.map(operation => operation.result?.data.text).join(''), capture.result?.data.stdout);
    }
    this.assertSourcesIntact();
  }

  assertDistinctStdoutCoverage() {
    const pages = this.operations().filter(operation => operation.result?.code === 'EVIDENCE_PAGE');
    assert.deepEqual(pages.map(page => [page.result!.data.offset, page.result!.data.text]),
      [[0, original.slice(0, 4_000)], [0, second.slice(0, 4_000)], [0, original.slice(0, 4_000)]]);
    assert.deepEqual(this.stdoutObservations.slice(0, 2), [
      { advances: 1, progress: true, noProgress: 0 }, { advances: 2, progress: true, noProgress: 0 },
    ]);
    assert.equal(this.local.backend.calls.length, this.launchBaseline);
  }

  assertDuplicateStdoutStall() {
    assert.deepEqual(this.stdoutObservations.slice(2), [{ advances: 2, progress: false, noProgress: 1 }]);
  }

  async close() {
    try {
      this.claimLimitRunner?.abortExecutions(this.local.h.room, this.local.h.task);
      await this.claimLimitExecution;
      this.paused?.release();
      await this.paused?.execution;
    }
    finally { await this.local.close(); }
  }
}
