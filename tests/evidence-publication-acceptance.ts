import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalRuntime } from '../src/local-runtime.js';
import { createWebServer } from '../src/web/http.js';
import { WebService } from '../src/web/service.js';
import type { RoomSnapshot } from '../src/web/contracts.js';
import type { Intent } from '../src/types.js';
import { buildDetailDocument } from '../web/src/detail-document.js';
import { configuration } from './helpers.js';
import { userMessages, type SchemaRequest } from './model-request-schema-fixture.js';
import { assertWorkspaceEvidenceRequest, type SavedWorkspacePage } from './workspace-evidence-request-assertion.js';

const longPath = 'long-evidence.txt';
const shortPath = 'short-evidence.txt';
const longPages = ['设备标定：' + '甲'.repeat(1995) + 'A'.repeat(2000),
  '续页频率：' + '乙'.repeat(1382) + 'B'.repeat(2613), '末页温度：' + 'C'.repeat(2307)];
const shortBody = '短件结论：' + '短'.repeat(769) + 'D'.repeat(1850);
const artifactName = '证据核对.md';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const contextWindowTokens = 70_000;

function readWorkspace(path: string) { return { type: 'invokeSkill', name: 'system.readWorkspaceText', inputs: { path } }; }
function next(sourceOperationId: string) { return { type: 'readEvidence', sourceOperationId, stream: 'stdout', position: 'next' }; }

interface VisibleRange { sourceOperationId: string; coverage: { sourceId: string; sourceVersion: string }; offset: number; end: number }
function report(request: SchemaRequest) {
  const pages: (VisibleRange & { text: string })[] = [];
  const gaps: VisibleRange[] = [];
  for (const message of userMessages(request)) {
    if (message.type === 'saved_evidence_page') pages.push(message as unknown as typeof pages[number]);
    if (message.type === 'saved_evidence_gaps') gaps.push(...message.ranges as VisibleRange[]);
    if (message.type === 'local_tool_result' && message.code === 'EVIDENCE_PAGE') {
      const data = message.data as Omit<typeof pages[number], 'sourceOperationId'> & { evidence?: { sourceOperationId?: string } };
      const sourceOperationId = data?.evidence?.sourceOperationId;
      if (sourceOperationId && typeof data.text === 'string') pages.push({ ...data, sourceOperationId });
    }
  }
  const range = (item: VisibleRange) => `${item.sourceOperationId} ${item.coverage.sourceId} ${item.coverage.sourceVersion} [${item.offset},${item.end})`;
  return ['# 证据核对', '', '## 已读页', ...pages.map(page => `- 已读 ${range(page)} ${Array.from(page.text).slice(0, 10).join('')}`),
    '', '## 证据缺口', ...gaps.map(gap => `- 未核实 ${range(gap)}`)].join('\n') + '\n';
}

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}
async function stop(server: Server | undefined) {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

export class EvidencePublicationAcceptance {
  private readonly requests: SchemaRequest[] = [];
  private readonly provider: Server;
  private readonly requestTimes: number[] = [];
  private providerError?: unknown;
  private readonly database: string;
  private readonly workspace: string;
  private readonly config = configuration({ ordinary: 30, retries: 1 });
  private runtime: LocalRuntime | undefined;
  private service: WebService | undefined;
  private server: Server | undefined;
  private origin = '';
  private room = '';
  private taskId = '';
  private firstCapture = '';
  private recoveredWork?: Intent;
  private publication?: RoomSnapshot;

  private constructor(readonly dir: string) {
    this.database = join(dir, 'state.sqlite');
    this.workspace = join(dir, 'workspace');
    this.provider = createServer(async (req, response) => {
      try {
        assert.equal(req.method, 'POST');
        assert.equal(req.url, '/v1/chat/completions');
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const incoming = JSON.parse(Buffer.concat(chunks).toString('utf8')) as SchemaRequest;
        const turn = this.requests.length;
        this.requests.push(incoming);
        this.requestTimes.push(Date.now());
        const action = this.action(turn, incoming);
        response.writeHead(turn === 3 ? 503 : 200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(turn === 3 ? { error: { code: 'fixture-transport-interruption' } }
          : { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(action) } }] }));
      } catch (error) {
        this.providerError = error;
        if (!response.headersSent) response.writeHead(500);
        response.end();
      }
    });
  }

  static async create() {
    const fixture = new EvidencePublicationAcceptance(await mkdtemp(join(tmpdir(), 'squad-evidence-publication-')));
    try {
      await mkdir(fixture.workspace);
      await Promise.all([writeFile(join(fixture.workspace, longPath), longPages.join('')), writeFile(join(fixture.workspace, shortPath), shortBody)]);
      const endpoint = `${await listen(fixture.provider)}/v1`;
      fixture.config.inputAnalysis = { enabled: false };
      fixture.config.deliveryReport = 'summary';
      fixture.config.models = { default: 'fixture', services: { fixture: { baseUrl: endpoint, model: 'fixture', contextWindowTokens } } };
      await fixture.openHost();
      const created = await fixture.post<{ id: string }>('/api/rooms', { title: '证据交付核验' }, 201);
      fixture.room = created.id;
      return fixture;
    } catch (error) { await fixture.close(); throw error; }
  }

  private action(turn: number, incoming: SchemaRequest) {
    if (turn === 0) return readWorkspace(longPath);
    if (turn === 1) {
      const first = userMessages(incoming).find(message => message.code === 'WORKSPACE_TEXT_PAGE');
      assert(first && typeof first.operationId === 'string');
      this.firstCapture = first.operationId;
      return readWorkspace(shortPath);
    }
    if (turn === 2 || turn === 4) return next(this.firstCapture);
    if (turn === 3) return undefined;
    assert.equal(turn, 5, '受控模型收到意外请求');
    return { type: 'deliver', text: '已核对可用正文，未纳入本轮请求的范围见证据核对报告。', artifactIds: [],
      artifacts: [{ name: artifactName, content: report(incoming) }] };
  }

  private async openHost() {
    this.runtime = await LocalRuntime.create({ dataRoot: join(this.dir, 'runtime'), workspaceRoot: this.workspace, skillRoots: [], cliCatalog: [],
      backend: { available: true, isolation: 'workspace', async execute() { assert.fail('本场景不得启动工作区命令'); } } });
    this.service = new WebService(this.config, this.database, undefined, undefined, false, this.runtime);
    await this.service.ready();
    this.server = createWebServer(this.service);
    this.origin = await listen(this.server);
  }
  private async stopHost() {
    const { server, service, runtime } = this;
    this.server = undefined;
    this.service = undefined;
    this.runtime = undefined;
    try { await stop(server); }
    finally { try { await service?.close(); } finally { await runtime?.close(); } }
  }
  private get route() { return `/api/rooms/${encodeURIComponent(this.room)}`; }
  private async post<T>(route: string, data: unknown, status: number): Promise<T> {
    const response = await fetch(this.origin + route, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data), signal: AbortSignal.timeout(4000) });
    const parsed = await response.json();
    assert.equal(response.status, status, JSON.stringify(parsed));
    return parsed as T;
  }
  private async until(predicate: (snapshot: RoomSnapshot) => boolean, label: string) {
    const end = Date.now() + 12_000;
    let last: RoomSnapshot | undefined;
    while (Date.now() < end) {
      if (this.providerError !== undefined) throw this.providerError;
      const response = await fetch(this.origin + this.route, { signal: AbortSignal.timeout(4000) });
      assert.equal(response.status, 200);
      last = await response.json() as RoomSnapshot;
      if (predicate(last)) return last;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(`超时 ${label} ${JSON.stringify(last?.tasks.map(task => [task.phase,task.outcome,task.reason,task.modelNetwork]))}`);
  }
  private owner() {
    const ctx = this.service?.engine.view(this.room, this.taskId)?.context;
    const owner = ctx?.intents.find(work => work.kind === 'owner');
    assert(owner);
    return owner;
  }
  async submitAndRecover() {
    const submitted = await this.post<{ taskId: string }>(`${this.route}/messages`, { id: 'evidence-publication',
      text: `请核对工作区文件 ${longPath} 和 ${shortPath}，交付 ${artifactName}，保留每份原文的引用和无法核实的范围。` }, 200);
    assert(typeof submitted.taskId === 'string' && submitted.taskId.length, '真实入口应创建任务');
    this.taskId = submitted.taskId;
    await this.until(snapshot => snapshot.tasks.some(task => task.modelNetwork?.status === 'waiting'), '已保存的网络重试');
    const waiting = this.owner();
    assert.equal(waiting.modelRetry?.status, 'waiting');
    assert.equal(waiting.localOperations?.length, 3);
    const { checkpoint, retryAt } = waiting.modelRetry;
    assert(checkpoint?.length && retryAt !== undefined);
    assert(waiting.localOperations.every(op => checkpoint.some(message => message.content.includes(op.id))));
    await this.stopHost();
    await Promise.all([unlink(join(this.workspace, longPath)), unlink(join(this.workspace, shortPath))]);
    await this.openHost();
    this.publication = await this.until(snapshot => snapshot.tasks.some(task => task.outcome !== null), '公开交付');
    this.recoveredWork = this.owner();
    assert.equal(this.recoveredWork.id, waiting.id);
    assert.equal(this.recoveredWork.attempt, waiting.attempt + 1);
    assert.deepEqual(this.recoveredWork.localOperations?.slice(0, 3).map(op => op.id), waiting.localOperations?.map(op => op.id));
    assert.equal(this.requests.length, 6, '原工作只应重试中断的模型请求');
    assert(this.requestTimes[4]! >= retryAt, '恢复请求不得早于保存的重试时刻');
  }

  private expected(): SavedWorkspacePage[] {
    const operations = this.recoveredWork?.localOperations;
    assert(operations && operations.length === 4, `应有四个已保存的页面，实际 ${operations?.map(op => op.result?.code)}`);
    const [long, short, middle, tail] = operations;
    assert(long && short && middle && tail);
    const longBody = longPages.join('');
    const ranges = [
      { op: long, source: long, path: longPath, body: longBody, offset: 0, end: 4_000, text: longPages[0]! },
      { op: short, source: short, path: shortPath, body: shortBody, offset: 0, end: 2_624, text: shortBody },
      { op: middle, source: long, path: longPath, body: longBody, offset: 4_000, end: 8_000, text: longPages[1]! },
      { op: tail, source: long, path: longPath, body: longBody, offset: 8_000, end: 10_312, text: longPages[2]! },
    ];
    return ranges.map(({ op, source, path, body, offset, end, text }) => {
      const sourceVersion = sha256(body);
      const totalCodePoints = Array.from(body).length;
      assert.partialDeepStrictEqual(source, { action: { type: 'readWorkspaceText', path }, result: { ok: true,
        data: { stdout: body, workspaceText: { path, sourceVersion, totalCodePoints } } } });
      const snapshot = source.result?.data.workspaceText as { sourceId?: string } | undefined;
      assert(snapshot?.sourceId);
      const coverage = { sourceId: snapshot.sourceId, sourceVersion, start: offset, end, totalCodePoints, sourceComplete: true, unit: 'codepoint' };
      const operation = offset ? { action: { type: 'readEvidence', sourceOperationId: source.id, stream: 'stdout' },
        result: { ok: true, code: 'EVIDENCE_PAGE', data: { offset, end, coverage, text } } }
        : { result: { ok: true, code: 'WORKSPACE_TEXT_PAGE', data: { offset, end, coverage } } };
      assert.partialDeepStrictEqual(op, operation);
      return { operationId: op.id, sourceOperationId: source.id, stream: 'stdout', offset, end, coverage, text };
    });
  }

  verifyModelRequests() {
    const expected = this.expected();
    const [, short, , tail] = expected;
    const initial = this.requests[2]!;
    assert.equal(assertWorkspaceEvidenceRequest(initial, expected.slice(0, 2)).gaps.length, 0);
    const shortReceipt = userMessages(initial).find(message => message.operationId === short!.operationId);
    assert.partialDeepStrictEqual(shortReceipt, { code: 'WORKSPACE_TEXT_PAGE', data: { atSourceEnd: true, nextCursor: null } });
    assertWorkspaceEvidenceRequest(this.requests[3]!, expected.slice(0, 3));
    const resumed = assertWorkspaceEvidenceRequest(this.requests[4]!, expected.slice(0, 3));
    assert(resumed.pages.some(page => page.operationId === short!.operationId), '从检查点恢复时应重新带入已读完的短文件');
    const final = assertWorkspaceEvidenceRequest(this.requests[5]!, expected);
    assert(final.pages.some(page => page.operationId === short!.operationId), '交付请求应保留已读完的短文件');
    assert(final.pages.some(page => page.operationId === tail!.operationId), '交付请求应收到从检查点继续读取的长文件末页');
    assert(final.gaps.some(gap => gap.offset > 0), '受限请求应明确披露长文件续页缺口');
  }

  verifyPublicArtifact() {
    const snapshot = this.publication;
    assert(snapshot);
    const task = snapshot.tasks.find(item => item.id === this.taskId);
    assert(task?.outcome === 'complete', '公开任务应发布有明确证据缺口的核对报告');
    const artifact = task.artifacts.find(item => item.name === artifactName);
    assert(artifact && task.currentArtifactIds?.includes(artifact.id), '公开任务应选择此次证据核对产物');
    assert(snapshot.messages.some(message => message.kind === 'final' && message.artifactIds?.includes(artifact.id)), '公开结果消息应附上产物');
    const document = buildDetailDocument(snapshot, { target: { taskId: this.taskId, artifactId: artifact.id } });
    assert(document && document.name === artifactName, '用户应能打开或下载该发布产物');
    const saved = this.expected();
    // The independent publication oracle knows the saved fixtures and the constrained turn’s intended visible ranges.
    const expected = saved.map((page, index) => ({ receipt: page.sourceOperationId, source: page.coverage.sourceId,
      version: page.coverage.sourceVersion, offset: page.offset, end: page.end,
      quote: index === 1 || index === 3 ? Array.from(page.text).slice(0, 10).join('') : '' }));
    const published = document.content.split('\n').filter(line => line.startsWith('- ')).map(line => {
      const match = /^- (已读|未核实) (\S+) ([a-f0-9]{64}) ([a-f0-9]{64}) \[(\d+),(\d+)\)(?: (.+))?$/.exec(line);
      assert(match && (match[1] === '已读') === !!match[7], `产物引用或缺口格式不正确 ${line}`);
      return { receipt: match[2]!, source: match[3]!, version: match[4]!, offset: Number(match[5]), end: Number(match[6]), quote: match[7] ?? '' };
    });
    const compare = (left: { source: string; offset: number }, right: { source: string; offset: number }) =>
      left.source.localeCompare(right.source) || left.offset - right.offset;
    assert.deepEqual(published.sort(compare), expected.sort(compare), '发布产物应逐页保留有效来源和原文引用，并明确列出缺口');
  }
  async close() {
    try { await this.stopHost(); }
    finally { try { await stop(this.provider); } finally { await rm(this.dir, { recursive: true, force: true }); } }
  }
}

if (import.meta.main) {
  const f = await EvidencePublicationAcceptance.create();
  try {
    await f.submitAndRecover();
    const failures: unknown[] = [];
    try { f.verifyModelRequests(); } catch (error) { failures.push(error); }
    try { f.verifyPublicArtifact(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, '证据交付核验失败');
  } finally { await f.close(); }
}
