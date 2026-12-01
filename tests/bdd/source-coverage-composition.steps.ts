import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { LocalRuntime, OpenAICompatibleAdapter, SqliteStore, TeamEngine, WorkRunner } from '../../src/index.js';
import type { ExecutionObservation } from '../../src/measurement.js';
import type { WebFetchToolOutput, WebTools } from '../../src/web-tools.js';
import { ControlledProcessBackend, localConfig, removeFixture } from '../local-tools-fixture.js';
import { modelResponse, type CapturedModelRequest } from '../model-regeneration-fixture.js';
import { userMessages } from '../model-request-schema-fixture.js';
import type { SpecWorld } from './steps.js';

const command = 'squad-composed-document-reader';
const prefix = 'https://team.yuque.com/team/book/';
const documentId = 'verified-original';
const url = prefix + documentId;
const filename = '原文.md';
const body = '# 完整标题 𠮷🧪\n' + '0123456789'.repeat(880) + '\n';
const stdout = JSON.stringify({ id: documentId, namespace: 'team', complete: true, body }) + '\n';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const rejectedPages = {
  登录跳转: { finalUrl: 'https://www.yuque.com/login', content: '<title>Login</title><body>unrelated-login-body</body>', code: 'WEB_FETCH_AUTHENTICATION_REQUIRED' },
  资源错配: { finalUrl: 'https://unrelated.example/other-document', content: 'unrelated-resource-body', code: 'WEB_FETCH_RESOURCE_MISMATCH' },
};
type WebCase = keyof typeof rejectedPages;
type PageCase = '纯偏移量游标' | '续读与空游标混用';

const gateway = (name: string, inputs: object) => ({ type: 'invokeSkill', name: `system.${name}`, inputs });
const message = (request: CapturedModelRequest, type: string, code?: string) =>
  userMessages(request).reverse().find(item => item.type === type && (code === undefined || item.code === code));
const localResult = (request: CapturedModelRequest, code: string) => message(request, 'local_tool_result', code);
const read = (sourceOperationId: string) => ({ type: 'readEvidence', sourceOperationId, stream: 'stdout' } as const);

class SourceComposition {
  readonly previousPath = process.env.PATH;
  readonly backend = new ControlledProcessBackend();
  readonly requests: CapturedModelRequest[] = [];
  readonly observations: ExecutionObservation[] = [];
  readonly fetchedUrls: string[] = [];
  readonly room = 'composed-source';
  readonly workspace: string;
  readonly store: SqliteStore;
  readonly engine: TeamEngine;
  readonly taskId: string;
  runtime?: LocalRuntime;
  webCase?: WebCase;
  workspaceBeforeSave?: string[];

  private constructor(readonly root: string) {
    this.workspace = join(root, 'workspace');
    this.store = new SqliteStore(join(root, 'team.sqlite'));
    const config = localConfig();
    config.deliveryReport = 'summary';
    config.limits.ordinary = 60;
    this.engine = new TeamEngine(this.store, config, () => 0);
    const text = `读取 ${url} 并交付保存的完整原文。`;
    const submitted = this.engine.submit(this.room, { id: 'submit', text, goal: {
      text, constraints: [], criteria: [], requiredArtifacts: 1, resourceRequirements: [{ resource: { kind: 'url', url }, freshness: 'saved' }],
    } });
    assert(submitted.ok && submitted.taskId);
    this.taskId = submitted.taskId;
  }

  static async create() {
    const fixture = new SourceComposition(await mkdtemp(join(tmpdir(), 'squad-composed-source-')));
    try {
      await fixture.open();
      return fixture;
    } catch (error) {
      await fixture.close();
      throw error;
    }
  }

  private async open() {
    const bin = join(this.root, 'host-bin');
    const executable = join(bin, command);
    const script = `#!${process.execPath}\nif (process.argv[2] !== 'document' || process.argv[3] !== ${JSON.stringify(url)}) process.exit(61);\nprocess.stdout.write(${JSON.stringify(stdout)});\n`;
    await Promise.all([mkdir(this.workspace), mkdir(bin)]);
    await writeFile(executable, script, { mode: 0o755 });
    process.env.PATH = [bin, this.previousPath].filter(Boolean).join(':');
    this.runtime = await LocalRuntime.create({ dataRoot: join(this.root, 'runtime'), workspaceRoot: this.workspace,
      skillRoots: [], cliCatalog: [], backend: this.backend, clock: () => 0,
      acquisitionReaders: [{ id: 'composed-document', version: '1', command, argsPrefix: ['document'], format: 'json-document',
        resource: { kind: 'url-argument', index: 1 }, reading: { urlPrefix: prefix, namespaceField: 'namespace', namespaceValue: 'team', completeField: 'complete' },
        hostRead: { executablePath: executable, executableHash: digest(script) },
      }],
    });
    assert.equal(this.runtime.toolInventory().cli.entries.length, 0, 'the host reader is absent from the published CLI inventory');
  }

  context() { return this.engine.view(this.room, this.taskId)!.context; }

  async run(pageCase: PageCase) {
    assert(this.webCase && this.runtime);
    const rejected = rejectedPages[this.webCase];
    let responseError: unknown;
    let rejectedId: string;
    let capture: ReturnType<typeof read>;
    let verified: { sourceEvidenceId: string; contentHash: string };
    const next = () => ({ ...capture, position: 'next' });
    const reply: ((request: CapturedModelRequest) => unknown)[] = [
      () => ({ type: 'web_fetch', url }),
      request => {
        const evidence = message(request, 'web_fetch_result', rejected.code)?.hostEvidence as { evidenceId?: string } | undefined;
        assert(evidence?.evidenceId, `Expected ${rejected.code} with a saved diagnostic ID`);
        rejectedId = evidence.evidenceId;
        return { ...read(rejectedId), position: 'next' };
      },
      () => gateway('discoverHost', { query: '宿主文档读取工具', commands: [command] }),
      () => gateway('describeCli', { command, execution: 'sandbox' }),
      () => ({ type: 'runCli', executable: command, args: ['document', url], execution: 'host', reason: '读取用户指定的文档正文' }),
      request => {
        const acquired = localResult(request, 'succeeded');
        assert(typeof acquired?.operationId === 'string');
        capture = read(acquired.operationId);
        const [candidate] = (acquired.sourceAcquisitions ?? []) as typeof verified[];
        const data = acquired.data as { stdout?: string; truncated?: boolean };
        assert(typeof candidate?.sourceEvidenceId === 'string' && candidate.contentHash === digest(body),
          `Expected original source metadata for the CLI receipt. Stored statuses: ${this.context().intents.flatMap(work =>
            work.hostAcquisitions?.map(item => `${item.source}:${item.status}:${item.complete}`) ?? []).join(', ')}. Stdout length ${data.stdout?.length}, truncated ${data.truncated}.`);
        verified = { sourceEvidenceId: candidate.sourceEvidenceId, contentHash: candidate.contentHash };
        return next();
      },
      () => pageCase === '纯偏移量游标' ? { ...capture, cursor: '4000' } : { ...next(), cursor: null },
      () => pageCase === '纯偏移量游标' ? next() : { ...capture, cursor: null },
      ...(pageCase === '续读与空游标混用' ? [next] : []),
      next,
      async () => {
        this.workspaceBeforeSave = (await readdir(this.workspace, { recursive: true })).sort();
        return gateway('saveEvidenceArtifact', { sourceEvidenceId: rejectedId, expectedContentHash: digest(rejected.content), name: '无效网页.md' });
      },
      () => gateway('saveEvidenceArtifact', { sourceEvidenceId: verified.sourceEvidenceId, expectedContentHash: verified.contentHash, name: filename }),
      request => {
        const result = localResult(request, 'EVIDENCE_ARTIFACT_SAVED')?.data as { artifact?: { id: string } } | undefined;
        assert(result?.artifact?.id, `Expected a saved original artifact ID. Observed ${userMessages(request).map(item => item.code).filter(Boolean).join(', ')}.`);
        return { type: 'deliver', text: '已取得并保存指定文档原文。', artifactIds: [result.artifact.id] };
      },
    ];
    const adapter = new OpenAICompatibleAdapter(this.engine.config, { clock: () => 0, transport: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as CapturedModelRequest;
      const respond = reply[this.requests.length];
      this.requests.push(request);
      try {
        assert(respond, 'Unexpected additional model request');
        return modelResponse(await respond(request));
      } catch (error) {
        responseError ??= error;
        throw error;
      }
    } });
    const web: WebTools = { search: async () => assert.fail('Unrequested Web search'), fetch: async input => {
      this.fetchedUrls.push(input.url);
      const { finalUrl, content } = rejected;
      const output = { url: input.url, finalUrl, content, offset: 0, nextOffset: null, totalChars: content.length, status: 200 } as WebFetchToolOutput;
      return { output, text: content };
    } };
    const runner = new WorkRunner(this.engine, adapter, () => 0, undefined, web, this.runtime,
      (_context, event) => this.observations.push(event));
    const completed = await runner.runOne(this.room, this.taskId);
    if (responseError) throw responseError;
    assert(completed);
    assert.equal(this.requests.length, reply.length);
  }

  async close() {
    if (this.previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = this.previousPath;
    try { await this.runtime?.close(); } finally { this.store.close(); await removeFixture(this.root); }
  }
}

const fixtures = new WeakMap<SpecWorld, SourceComposition>();
const fixture = (world: SpecWorld) => fixtures.get(world)!;
After(async function (this: SpecWorld) { await fixtures.get(this)?.close(); });

Given('用户要求交付指定文档的原文且已登记宿主只读工具', async function (this: SpecWorld) {
  fixtures.set(this, await SourceComposition.create());
});
Given('网页读取该文档时得到「{word}」', function (this: SpecWorld, kind: WebCase) {
  assert(Object.hasOwn(rejectedPages, kind));
  fixture(this).webCase = kind;
});
When('负责人查询宿主工具获取原文并修复「{word}」', { timeout: 30_000 }, function (this: SpecWorld, pageCase: PageCase) {
  return fixture(this).run(pageCase);
});

Then('应明确网页失败原因和 CLI 所需环境且不向模型提供无效网页正文', function (this: SpecWorld) {
  const f = fixture(this), rejected = rejectedPages[f.webCase!];
  assert.partialDeepStrictEqual(message(f.requests[1]!, 'web_fetch_result', rejected.code), { ok: false, acquired: false });
  assert.partialDeepStrictEqual(localResult(f.requests[2]!, 'EVIDENCE_UNAVAILABLE'), { ok: false });
  assert.partialDeepStrictEqual(localResult(f.requests[3]!, 'discoverHost'), { data: { cli: { commands: [{ command, host: 'found', sandbox: 'not_found' }] } } });
  assert.partialDeepStrictEqual(localResult(f.requests[4]!, 'CLI_REQUIRES_HOST'), { ok: false, data: { command, requiredExecution: 'host' } });
  assert(f.requests.every(request => request.messages.every(item => !item.content.includes(rejected.content))));
  assert(!f.observations.some(event => event.phase === 'local.approvalRequired'));
});

Then('宿主应从已保存位置续读并保持原文的采集来源', function (this: SpecWorld) {
  const f = fixture(this), [owner] = f.context().intents.filter(work => work.kind === 'owner');
  assert(owner);
  const operations = owner.localOperations ?? [];
  const host = operations.find(op => op.action.type === 'runCli');
  assert(host?.action.type === 'runCli');
  assert.equal(host.action.execution, 'host');
  assert.equal(host.result?.data.stdout, stdout);
  const [rewrite] = f.requests.filter(request => request.messages[0]?.content.includes('Tool rewrite JSON Schema:'));
  assert(rewrite);
  assert.partialDeepStrictEqual(message(rewrite, 'readEvidence', 'invalid_tool_request'), {
    invalidFields: [f.webCase === '登录跳转' ? 'readEvidence.cursor' : 'readEvidence.position'],
    currentFields: { sourceOperationId: host.id, stream: 'stdout' },
  });
  const pages = operations.filter(op => op.result?.code === 'EVIDENCE_PAGE');
  assert.deepEqual(pages.map(op => [op.result?.data.offset, op.result?.data.end]), [[0, 4_000], [4_000, 8_000], [8_000, Array.from(stdout).length]]);
  assert(pages.every(op => op.action.type === 'readEvidence' && op.action.sourceOperationId === host.id));
  assert.equal(pages.at(-1)?.result?.data.nextCursor, null);
  assert.equal(pages.map(op => op.result?.data.text).join(''), stdout);
  const source = owner.hostAcquisitions?.find(item => item.operationId === host.id);
  assert(source);
  assert.partialDeepStrictEqual(source, { source: 'runCli', status: 'acquired', requestedResource: { kind: 'url', url }, complete: true, contentHash: digest(body) });
  const saves = operations.filter(op => op.action.type === 'saveEvidenceArtifact');
  assert.deepEqual(saves.map(op => op.result?.code), ['EVIDENCE_ARTIFACT_SOURCE_UNAVAILABLE', 'EVIDENCE_ARTIFACT_SAVED']);
  assert(saves.every(op => op.startedAt === undefined && op.approval === undefined));
  assert.partialDeepStrictEqual(saves[1]!.result?.data, { sourceEvidence: { sourceEvidenceId: source.id, sourceOperationId: host.id,
    contentHash: digest(body), capturedAt: source.at } });
});

Then('应原样交付原文且全程只发出一次网页请求和启动一次宿主命令', async function (this: SpecWorld) {
  const f = fixture(this), context = f.context();
  assert.deepEqual(f.fetchedUrls, [url]);
  assert.equal(f.backend.calls.length, 0);
  const launches = f.observations.flatMap(event => event.phase === 'local.processStarted' ? [event.action] : []);
  assert.deepEqual(launches, ['runCli']);
  const saved = context.artifacts.filter(item => item.name === filename);
  assert.equal(saved.length, 1);
  assert.equal(saved[0]?.content, body);
  assert(context.publishedDelivery?.artifactIds.includes(saved[0]!.id));
  assert(!context.artifacts.some(item => item.name === '无效网页.md'));
  assert.equal(context.outcome, 'complete');
  assert.deepEqual((await readdir(f.workspace, { recursive: true })).sort(), f.workspaceBeforeSave);
});
