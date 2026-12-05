import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { OpenAICompatibleAdapter, SqliteStore, TeamEngine, WorkRunner } from '../src/index.js';
import { nextToolCallId } from '../src/task/tool-loop.js';
import type { LocalOperation } from '../src/local-operation.js';
import type { Intent } from '../src/types.js';
import type { WebTools } from '../src/web-tools.js';
import { LocalFixture } from './local-tools-fixture.js';
import { userMessages, type SchemaRequest } from './model-request-schema-fixture.js';
import { modelResponse } from './model-regeneration-fixture.js';

export type OutputShape = '空结果' | '正文完全相同' | '正文近似且关键事实相同';
export type EffectKind = '未分类的动作' | '写入动作';
export type ProgressKind = '新的授权证据范围' | '可核实的实际效果' | '可区分的新命令结果' | '否定范围变化的命令正文';
export type CloseoutKind = '再次请求工具' | '无效结构' | '额度用尽';
export type LoopBoundary = '收尾领取前重启' | '收尾领取后重启' | '用户停止' | '用户明确续办';

type Script = (request: SchemaRequest, index: number) => unknown;
type Pause = number | 'finalRequested' | 'finalPersisted';
function barrier() {
  let release!: () => void;
  const reached = new Promise<void>(resolve => { release = resolve; });
  return { reached, release };
}
const safetyAnswer = '工具循环夹具已达安全上限，运行时仍未收尾。';
const staleAnswer = '迟到的旧工作收尾回包不得进入当前结果。';
const verifiedAnswer = '已核对更新后的账目与相关来源。';
const sourceUrl = 'https://example.test/ledger.json';
const originalBody = '{"entity":"Atlas LLC","amount":-130.50,"count":120}';
const revisedBody = '{"entity":"Delta LLC","amount":-145.75,"count":125}';
const safetyToolLimit = 12;
const receiptCount = 10;
const repeatedDecisions = 8;
const decisionContext = 'The record lists the same reviewed materials. '.repeat(2) + 'Can this case be closed now? ';
const requiresAction = `${decisionContext}No, further action is required.`;
const requiresNoAction = `${decisionContext}No further action is required.`;
const ledgerRow = (index: number) => ({ account: `Ledger ${101 + index}`, amount: -130_50 - index * 125, count: 120 + index });
const readLedger = (index: number) => ({ type: 'runCli', executable: 'node',
  args: ['-e', 'process.stdout.write(JSON.stringify(JSON.parse(process.argv[1])))', JSON.stringify(ledgerRow(index))] });
const writeAction = (body: string) => ({ type: 'runCli', executable: 'node', args: ['-e',
  `require('node:fs').writeFileSync('source.txt', ${JSON.stringify(body)}); process.stdout.write('write completed')`] });
const unclassifiedAction = { type: 'runCli', executable: 'node', args: ['-e', 'process.stdout.write("same opaque result")'] };
const webSearch = (query: string) => ({ type: 'web_search', query, limit: 1 });
const discovery = (reordered = false) => reordered
  ? { inputs: { commands: ['awk'], query: 'text processing' }, name: 'system.discoverHost', type: 'invokeSkill' }
  : { type: 'invokeSkill', name: 'system.discoverHost', inputs: { query: 'text processing', commands: ['awk'] } };
const openFetch = { type: 'web_fetch', url: sourceUrl, format: 'raw' };
const finalDirective = (request: SchemaRequest) => userMessages(request).find(message => message.type === 'evidence_read_limit');
const outputFact = 'Account Atlas LLC retained a balance of -130.50 USD in its 120 posted items. The recorded settlement date stayed 2026-05-02. The account ledger is reconciled by the same accounting source. The reported values apply to the account above.';

export class ToolLoopRunnerFixture {
  readonly requests: SchemaRequest[] = [];
  readonly searches: { query: string; text: string }[] = [];
  readonly fetches: string[] = [];
  readonly offered: unknown[] = [];
  private readonly ownerId: string;
  private readonly startingOrdinary: number;
  private outputShape: OutputShape = '正文完全相同';
  private progressKind?: ProgressKind;
  private readonly observedFetches = [originalBody, revisedBody];
  private paused?: { release: () => void; execution: Promise<boolean> };
  private runner?: WorkRunner;
  private reopened?: SqliteStore;
  private oldAttempt?: Intent;
  private oldReceipts?: LocalOperation[];
  private reopenedRequests = 0;

  private constructor(readonly local: LocalFixture) {
    const { h } = local;
    const owner = h.engine.pending(h.room, h.task).find(work => work.kind === 'owner');
    assert(owner);
    this.ownerId = owner.id;
    this.startingOrdinary = h.context().usage.ordinary;
  }

  static async create(ordinaryLimit = 80) {
    return new ToolLoopRunnerFixture(await LocalFixture.create('方案师', true, false, { ordinaryLimit }));
  }

  private readonly web: WebTools = {
    search: async ({ query }) => {
      const index = this.searches.length;
      let text = this.outputShape === '空结果' ? '' : outputFact;
      if (this.outputShape === '正文近似且关键事实相同' && index % 2 !== 0) {
        text = outputFact.replace('posted items. The recorded', 'posted items, The recorded');
      }
      this.searches.push({ query, text });
      return { output: { metadata: { query, requestId: `search-${index}`, latencyMs: 4 + index },
        items: text ? [{ url: sourceUrl, title: 'Account ledger', description: text }] : [] }, text };
    },
    fetch: async input => {
      const content = this.observedFetches[this.fetches.length];
      assert(content);
      assert.equal(input.url, sourceUrl);
      this.fetches.push(content);
      return { output: { url: input.url, finalUrl: input.url, status: 200, contentType: 'application/json', via: 'raw',
        content, totalChars: content.length, headers: {}, bytes: Buffer.byteLength(content), redirects: [], offset: 0, nextOffset: null }, text: content };
    },
  };

  private execute(provide: (request: SchemaRequest) => unknown, workId = this.ownerId) {
    const { h, runtime } = this.local;
    const adapter = new OpenAICompatibleAdapter(h.config, { clock: () => h.now, transport: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as SchemaRequest;
      this.requests.push(request);
      h.now += 10;
      const choice = await provide(request);
      this.offered.push(choice);
      return modelResponse(choice);
    } });
    this.runner = new WorkRunner(h.engine, adapter, () => h.now, globalThis.fetch, this.web, runtime);
    return this.runner.runOne(h.room, h.task, workId);
  }

  private async stage(script: Script, final: unknown, pause: Pause, limit = safetyToolLimit) {
    let offered = 0;
    const observed = barrier(), continuation = barrier();
    const { engine } = this.local.h;
    const beginFinalization = engine.beginReadFinalization.bind(engine);
    if (pause === 'finalPersisted') {
      engine.beginReadFinalization = (...args) => {
        const result = beginFinalization(...args);
        if (result.ok && this.work().readProgress?.finalization?.reason === 'toolCallRepeated') {
          // Simulate process loss after the engine commits closeout but before it reserves model I/O.
          observed.release();
          this.runner!.detachExecutions();
        }
        return result;
      };
    }
    try {
      const execution = this.execute(async request => {
        const isFinal = !!finalDirective(request);
        if (isFinal ? pause === 'finalRequested' : offered === pause) {
          observed.release();
          await continuation.reached;
        }
        if (isFinal) return final;
        return offered < limit ? script(request, offered++) : { type: 'answer', text: safetyAnswer };
      });
      this.paused = { release: continuation.release, execution };
      assert(await Promise.race([observed.reached.then(() => true), execution.then(() => false)]),
        `Work settled before reaching fixture boundary ${pause}`);
    } finally {
      if (pause === 'finalPersisted') engine.beginReadFinalization = beginFinalization;
    }
  }

  async complete() {
    assert(this.paused);
    this.paused.release();
    assert(await this.paused.execution);
  }

  repeatDiscovery() {
    return this.stage((_request, index) => ({ ...discovery(index % 2 === 1), purpose: `核对候选工具，理由 ${index + 1}` }), discovery(true), 1);
  }

  repeatCli(kind: EffectKind) {
    const action = kind === '写入动作' ? writeAction('authoritative') : unclassifiedAction;
    return this.stage(() => action, action, 2);
  }

  alternateRoutes() {
    const search = webSearch('common account record');
    return this.stage((_request, index) => index % 2 ? search : discovery(), search, 2);
  }

  changeUnproductiveQueries(shape: OutputShape) {
    this.outputShape = shape;
    return this.stage((_request, index) => webSearch(`ledger records scope hint ${index + 1}`), webSearch('unwanted request after closeout'), 1);
  }

  async prepareProgress(kind: ProgressKind) {
    if (kind === '否定范围变化的命令正文') {
      await this.stage((_request, index) => {
        if (index >= repeatedDecisions + 2) return { type: 'answer', text: verifiedAnswer };
        // Distinct arguments allow each command to settle while its output can stay the same.
        const text = index < repeatedDecisions ? requiresAction : requiresNoAction;
        return { type: 'runCli', executable: 'node', args: ['-e', 'process.stdout.write(process.argv[1])', text, String(index)] };
      }, { type: 'answer', text: safetyAnswer }, repeatedDecisions);
      assert.equal(this.work().toolLoop?.noProgress, repeatedDecisions - 1);
      return;
    }
    this.outputShape = '空结果';
    return this.stage((_request, index) => {
      if (this.progressKind === '可区分的新命令结果' && index >= 7) {
        if (index < 7 + receiptCount) return readLedger(index - 7);
        if (index >= 7 + receiptCount + 2) return { type: 'answer', text: verifiedAnswer };
        return webSearch(`empty-progress-control ${index + 1}`);
      }
      if (index === 7) return this.progressKind === '新的授权证据范围' ? openFetch : writeAction(revisedBody);
      if (this.progressKind === '新的授权证据范围' && index === 8) return openFetch;
      if (index < 11) return webSearch(`empty-progress-control ${index + 1}`);
      return { type: 'answer', text: verifiedAnswer };
    }, { type: 'answer', text: safetyAnswer }, 7, 22);
  }

  async continueWithProgress(kind: ProgressKind) {
    this.progressKind = kind;
    await this.complete();
  }

  private work() {
    const owner = this.local.h.context().intents.find(work => work.id === this.ownerId);
    assert(owner);
    return owner;
  }

  private operations() { return this.work().localOperations ?? []; }

  private finalTurns() { return this.requests.map(finalDirective).filter(directive => directive !== undefined); }

  private assertCloseout(reason: string, modelRequests: number, finalRequests = 1) {
    const { h } = this.local;
    assert.equal(this.requests.length, modelRequests, 'Model continued calling tools after the expected trigger');
    assert.deepEqual(this.finalTurns().map(directive => directive.reason), finalRequests ? [reason] : []);
    assert(!this.offered.some(output => typeof output === 'object' && output !== null && 'text' in output && output.text === safetyAnswer),
      'The fixture safety answer must not be required');
    const work = this.work();
    const context = h.context();
    assert.equal(work.status, 'done');
    assert.equal(work.outputRepair, undefined, 'Closeout cannot start protocol repair');
    assert(context.artifacts.every(artifact => artifact.id === context.resilience?.frozen?.reportArtifactId),
      'Invalid closeout can leave a host failure report, never a model artifact');
    assert.equal(context.candidate, null, 'Invalid closeout cannot create a delivery candidate');
    assert.match(context.reason, /待核验/);
  }

  assertRepeatedDiscovery(budgetAvailable = true, purposes?: string[]) {
    this.assertCloseout('toolCallRepeated', budgetAvailable ? 3 : 2, budgetAvailable ? 1 : 0);
    const operations = this.operations();
    assert.equal(operations.length, 2);
    assert(operations.every(operation => operation.action.type === 'discoverHost' && operation.result?.ok));
    const visible = userMessages(this.requests.at(-1)!).filter(item => item.type === 'local_tool_result' && item.code === 'discoverHost');
    assert.deepEqual(visible.map(item => item.purpose), purposes
      ?? Array<string>(budgetAvailable ? 2 : 1).fill('Use system.discoverHost for the assigned work.'));
    assert.equal(this.local.backend.calls.length, 0);
    assert.equal(this.local.h.context().usage.ordinary - this.startingOrdinary, budgetAvailable ? 3 : 2);
  }

  assertRepeatedCli() {
    this.assertCloseout('toolCallRepeated', 4);
    const operations = this.operations();
    assert.equal(operations.length, 3);
    assert(operations.every(operation => operation.action.type === 'runCli' && operation.result?.ok));
    assert(operations.every(operation => operation.result?.data.stdout && !((operation.result?.data.outputFiles as { path: string }[] | undefined)?.length)));
    assert.equal(this.local.backend.calls.length, 3, 'The completed attempts must be real process calls and the fourth must never start');
    for (const operation of operations) assert(this.local.h.context().reason.includes(operation.id), 'Actual command receipts remain cited');
  }

  assertAlternationStopped() {
    this.assertCloseout('toolCallOscillation', 5);
    assert.equal(this.operations().filter(operation => operation.action.type === 'discoverHost' && operation.result?.ok).length, 2);
    assert.equal(this.searches.length, 2);
    assert.equal(this.local.backend.calls.length, 0);
  }

  assertStalled(shape: OutputShape) {
    // Search output is exploratory until it leads to independently verified progress.
    const tools = 8;
    this.assertCloseout('toolCallStalled', tools + 1);
    assert.equal(this.searches.length, tools);
    assert.equal(new Set(this.searches.map(receipt => receipt.query)).size, tools);
    assert.equal(new Set(this.searches.map(receipt => receipt.text)).size, shape === '正文近似且关键事实相同' ? 2 : 1);
    assert.equal(this.local.backend.calls.length, 0);
  }

  assertContinuedAfterProgress(kind: ProgressKind) {
    if (kind === '否定范围变化的命令正文') {
      assert.deepEqual(this.finalTurns().map(turn => turn.reason), [], 'A change in the scope of negation must not end tool work');
      const receipts = this.operations().filter(operation => operation.action.type === 'runCli' && operation.result?.ok);
      assert.deepEqual(receipts.map(operation => operation.result!.data.stdout), [
        ...Array<string>(repeatedDecisions).fill(requiresAction), requiresNoAction, requiresNoAction,
      ]);
      assert.equal(this.local.backend.calls.length, repeatedDecisions + 2);
      assert.equal(this.work().toolLoop?.noProgress, 1, 'The next duplicate starts a new no-progress count');
      assert.deepEqual(this.offered.at(-1), { type: 'answer', text: verifiedAnswer });
      return;
    }
    assert.equal(this.requests.length, kind === '可区分的新命令结果' ? 7 + receiptCount + 2 + 1 : 12);
    assert.equal(this.finalTurns().length, 0);
    assert.deepEqual(this.offered.at(-1), { type: 'answer', text: verifiedAnswer });
    assert.equal(this.searches.length, kind === '可核实的实际效果' ? 10 : 9);
    assert(this.searches.every(receipt => receipt.text === ''));
    if (kind === '新的授权证据范围') {
      const verified = this.work().hostAcquisitions?.filter(acquisition => acquisition.status === 'acquired') ?? [];
      assert.deepEqual(this.fetches, [originalBody, revisedBody]);
      assert.deepEqual(verified.map(acquisition => acquisition.content), this.fetches);
      assert.equal(new Set(verified.map(acquisition => acquisition.contentHash)).size, 2);
      assert.equal(this.local.backend.calls.length, 0);
    } else if (kind === '可核实的实际效果') {
      const [changed] = this.operations().filter(operation => operation.action.type === 'runCli');
      const outputFiles = changed?.result?.data.outputFiles as { path: string; hash: string }[] | undefined;
      const expected = createHash('sha256').update(revisedBody).digest('hex');
      assert(outputFiles?.some(file => file.path === 'source.txt' && file.hash === expected));
      assert.equal(this.local.backend.calls.length, 1);
    } else {
      const receipts = this.operations().filter(operation => operation.action.type === 'runCli');
      assert.equal(receipts.length, receiptCount);
      assert.equal(this.local.backend.calls.length, receiptCount);
      assert(receipts.every(operation => operation.result?.ok && Array.isArray(operation.result.data.outputFiles)
        && operation.result.data.outputFiles.length === 0));
      assert.deepEqual(receipts.map(operation => JSON.parse(String(operation.result?.data.stdout))),
        Array.from({ length: receiptCount }, (_, index) => ledgerRow(index)));
    }
  }

  async reachBoundary(boundary: LoopBoundary | '收尾续跑') {
    const pause = boundary === '收尾领取前重启' || boundary === '收尾续跑' ? 'finalPersisted' : 'finalRequested';
    await this.stage(() => discovery(), { type: 'answer', text: staleAnswer }, pause);
    this.oldAttempt = this.work();
    this.oldReceipts = this.operations();
    assert.equal(this.oldReceipts.length, 2);
    assert.equal(this.oldAttempt.readProgress?.finalization?.reason, 'toolCallRepeated');
    assert.equal(this.oldAttempt.readProgress?.finalization?.requestUsed, pause === 'finalRequested');
  }

  private async reopenStore(useNewConnection: boolean) {
    const { h, root } = this.local;
    this.runner?.detachExecutions();
    this.paused?.release();
    await this.paused?.execution;
    if (useNewConnection) {
      h.store.close();
      this.reopened = new SqliteStore(join(root, 'team.sqlite'));
      h.engine = new TeamEngine(this.reopened, h.config, () => h.now);
    }
    h.engine.recover(h.room);
  }

  async recoverOrStop(boundary: LoopBoundary) {
    const { h } = this.local;
    if (boundary === '收尾领取前重启' || boundary === '收尾领取后重启') {
      await this.reopenStore(true);
      const previous = this.requests.length;
      assert(await this.execute(() => ({ type: 'answer', text: verifiedAnswer })));
      this.reopenedRequests = this.requests.length - previous;
      return;
    }
    assert(h.event({ type: 'STOP' }).ok);
    const cancel = h.engine.pending(h.room, h.task).find(work => work.kind === 'cancel');
    if (cancel) assert(await this.runner!.runOne(h.room, h.task, cancel.id));
    await this.complete();
    assert.equal(h.context().outcome, 'stopped');
    if (boundary === '用户明确续办') {
      const result = h.engine.submit(h.room, { id: 'manual-loop-continue', text: '请重新核对工具说明。', intent: 'continue', replyToTaskId: h.task });
      assert(result.ok, result.code);
      const fresh = h.engine.pending(h.room, h.task).find(work => work.kind === 'owner');
      assert(fresh && fresh.id !== this.ownerId);
      let calls = 0;
      assert(await this.execute(request => {
        assert(!finalDirective(request), 'A user continuation must have its own tool-call allowance');
        return calls++ === 0 ? discovery() : { type: 'answer', text: verifiedAnswer };
      }, fresh.id));
      const work = h.context().intents.find(work => work.id === fresh.id);
      assert.equal(work?.localOperations?.length, 1);
      assert.equal(work.localOperations[0]!.result?.code, 'discoverHost');
    }
  }

  assertBoundary(boundary: LoopBoundary) {
    const { h } = this.local;
    assert(this.oldAttempt && this.oldReceipts);
    assert.deepEqual(this.operations(), this.oldReceipts);
    assert.equal(this.work().readProgress?.finalization?.reason, 'toolCallRepeated');
    assert.equal(this.work().readProgress?.finalization?.requestUsed, true);
    assert.equal(this.reopenedRequests, boundary === '收尾领取前重启' ? 1 : 0);
    assert.equal(this.finalTurns().length, 1);
    assert.equal(this.local.backend.calls.length, 0);
    assert(!h.context().messages.some(message => message.text.includes(staleAnswer)));
    assert.notEqual(h.context().candidate?.text, staleAnswer);
    const stale = h.engine.admitToolCall(h.room, h.task, this.oldAttempt, nextToolCallId(this.work()),
      { fingerprint: 'f'.repeat(64), readOnly: true });
    assert.equal(stale.ok, false);
  }

  async finishCloseout(kind: CloseoutKind) {
    await this.reopenStore(false);
    const result = kind === '无效结构' ? { type: 'answer', text: ['not a text result'] } : discovery(true);
    assert(await this.execute(() => result));
  }

  async close() {
    this.runner?.detachExecutions();
    this.paused?.release();
    await this.paused?.execution.catch(() => {});
    if (!this.reopened) return this.local.close();
    try { await this.local.runtime.close(); }
    finally {
      this.reopened.close();
      await rm(this.local.root, { recursive: true, force: true });
    }
  }
}
