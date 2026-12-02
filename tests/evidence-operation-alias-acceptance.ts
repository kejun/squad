import assert from 'node:assert/strict';
import { CloudflareWebTools } from '../src/web-tools.js';
import { OpenAICompatibleAdapter } from '../src/model-adapter.js';
import { WorkRunner } from '../src/runner.js';
import { modelResponse } from './model-regeneration-fixture.js';
import { aliasText } from './evidence-operation-alias-model-fixture.js';
import { LocalFixture } from './local-tools-fixture.js';
import { hostUntil } from './host-approval-fixture.js';

const sourceUrl = 'https://documents.example/team/alias.md';

export class EvidenceOperationAliasAcceptance {
  private readonly calls: string[] = [];
  private readonly fetches: string[] = [];
  private readonly readCharges: number[] = [];
  private readonly workId: string;
  private readonly execution: Promise<boolean>;
  private releaseModel!: () => void;
  private readingTurn = false;

  static async start() {
    const fixture = await LocalFixture.create('后台讨论', true);
    const suite = new EvidenceOperationAliasAcceptance(fixture);
    try {
      await hostUntil(() => suite.readingTurn, Boolean);
      assert.equal(suite.work().hostAcquisitions?.length, 1);
      assert.equal(suite.work().hostAcquisitions?.[0]?.status, 'acquired');
      return suite;
    } catch (error) {
      await suite.close();
      throw error;
    }
  }

  private constructor(private readonly fixture: LocalFixture) {
    const { h } = fixture;
    this.workId = h.engine.pending(h.room, h.task).find(item => item.kind === 'assistance')!.id;
    const originalAdmit = h.engine.admitToolCall.bind(h.engine);
    h.engine.admitToolCall = (...args) => {
      const reply = originalAdmit(...args);
      if (reply.ok) this.calls.push(args[4].fingerprint);
      return reply;
    };
    const originalClaim = h.engine.claimLocal.bind(h.engine);
    h.engine.claimLocal = (...args) => {
      const before = h.context().usage.ordinary;
      const result = originalClaim(...args);
      if (result.operation?.action.type === 'readEvidence') this.readCharges.push(h.context().usage.ordinary - before);
      return result;
    };
    const tools = new CloudflareWebTools({ env: {}, transport: async (url) => {
      this.fetches.push(String(url));
      return new Response(aliasText, { headers: { 'content-type': 'text/markdown' } });
    } });
    let turn = 0;
    const release = new Promise<void>(resolve => { this.releaseModel = resolve; });
    const adapter = new OpenAICompatibleAdapter(h.config, { clock: () => h.now, transport: async () => {
      turn++;
      if (turn === 1) return modelResponse({ type: 'web_fetch', url: sourceUrl });
      const receipt = this.work().hostAcquisitions?.[0];
      assert(receipt?.status === 'acquired');
      if (turn === 2) {
        this.readingTurn = true;
        await release;
      }
      if (turn === 5) return modelResponse({ type: 'answer', status: 'success', text: '已保留网页正文并查读最终页。' });
      assert(turn <= 4, 'Unexpected model continuation');
      return modelResponse({ type: 'readEvidence', sourceOperationId: turn === 3 ? receipt.id : receipt.operationId,
        stream: 'stdout', ...(turn === 4 ? { position: 'next' } : {}) });
    } });
    const runner = new WorkRunner(h.engine, adapter, () => h.now, undefined, tools, fixture.runtime);
    this.execution = runner.runOne(h.room, h.task, this.workId);
  }

  private work() { return this.fixture.h.context().intents.find(item => item.id === this.workId)!; }

  async readPages() {
    this.releaseModel();
    assert(await this.execution);
  }

  assertCanonicalPages() {
    const work = this.work();
    const source = work.hostAcquisitions![0]!;
    const operations = work.localOperations!;
    assert.deepEqual(operations.map(op => op.action.type === 'readEvidence' && op.action.sourceOperationId), [source.id, source.id, source.id]);
    assert.deepEqual(operations.map(op => op.result?.code), ['EVIDENCE_PAGE', 'EVIDENCE_PAGE_ALREADY_READ', 'EVIDENCE_PAGE']);
    assert.equal(operations[0]!.requestHash, operations[1]!.requestHash);
    assert.equal(this.calls[1], this.calls[2], 'Alias and canonical reads share a tool call fingerprint');
    assert.equal(operations[2]!.action.type === 'readEvidence' && operations[2]!.action.cursor, operations[0]!.result!.data.nextCursor);
    assert.deepEqual(this.readCharges, [1, 0, 1]);
    assert.equal(`${operations[0]!.result!.data.text}${operations[2]!.result!.data.text}`, aliasText);
    assert.equal(operations[2]!.result!.data.atSourceEnd, true);
  }

  assertNoFetchReplay() {
    assert.deepEqual(this.fetches, [sourceUrl]);
    assert.equal(this.fixture.backend.calls.length, 0);
  }

  async close() {
    this.releaseModel();
    await this.execution.catch(() => undefined);
    await this.fixture.close();
  }
}
