import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import { MemoryStore, OpenAICompatibleAdapter, TeamEngine, WorkRunner } from '../../src/index.js';
import { readSavedEvidence } from '../../src/evidence-reader.js';
import type { TaskContext } from '../../src/types.js';
import type { WebFetchToolOutput, WebTools } from '../../src/web-tools.js';
import { modelResponse, regenerationConfig, type CapturedModelRequest } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

const urls = Array.from({ length: 10 }, (_, index) => `https://team.yuque.com/team/book/source-${index + 1}`);
const rejectedPages = new Map([
  ['登录跳转', { url: 'https://www.yuque.com/login', content: '<html><title>Login</title><body>unrelated-page-body</body></html>' }],
  ['其他资源', { url: 'https://example.invalid/wrong-source', content: 'unrelated-page-body' }],
]);
const runs = new WeakMap<SpecWorld, { requests: CapturedModelRequest[]; run(): Promise<boolean>; context(): TaskContext }>();

Given('用户明确要求读取十个来源且网页读取其中一个时返回{string}', function (this: SpecWorld, page: string) {
  const config = regenerationConfig();
  config.deliveryReport = 'summary';
  config.inputAnalysis = { enabled: false };
  config.localTools = { enabled: false };
  const clock = () => 0;
  const engine = new TeamEngine(new MemoryStore(), config, clock);
  const submitted = engine.submit('coverage', { id: 'read', text: '读取以下十篇材料', goal: {
    text: '读取以下十篇材料', constraints: [], criteria: [], requiredArtifacts: 0,
    resourceRequirements: urls.map(url => ({ resource: { kind: 'url', url }, freshness: 'saved' })),
  } });
  assert(submitted.ok && submitted.taskId);
  const taskId = submitted.taskId;
  const requested = urls.slice(0, 3);
  const requests: CapturedModelRequest[] = [];
  const adapter = new OpenAICompatibleAdapter(config, { clock, transport: async (_url, init) => {
    const url = requested[requests.length];
    requests.push(JSON.parse(String(init?.body)));
    return modelResponse(url ? { type: 'web_fetch', url } : { type: 'answer', status: 'partial', text: '已经取得两篇材料。' });
  } });
  const web: WebTools = { search: async () => assert.fail('Unexpected search'), fetch: async ({ url }) => {
    assert(requested.includes(url));
    const rejected = url === requested[0] ? rejectedPages.get(page)! : undefined;
    const content = rejected?.content ?? `完整正文 ${url}`;
    const finalUrl = rejected?.url ?? url;
    const output = { url, finalUrl, content, offset: 0, nextOffset: null, totalChars: content.length, status: 200 } as WebFetchToolOutput;
    return { output, text: content };
  } };
  const runner = new WorkRunner(engine, adapter, clock, undefined, web);
  runs.set(this, { requests, run: () => runner.runOne('coverage', taskId), context: () => engine.view('coverage', taskId)!.context });
});

When('负责人接收网页回执并取得两个其他来源', async function (this: SpecWorld) {
  assert(await runs.get(this)!.run());
});

function record(request: CapturedModelRequest, type: string) {
  return request.messages.flatMap(message => {
    if (message.role !== 'user' || !message.content.startsWith('{')) return [];
    const entry = JSON.parse(message.content);
    return entry.type === type ? [entry] : [];
  }).at(-1);
}

Then('模型应收到{string}和有限的待获取来源而没有无效网页正文', function (this: SpecWorld, code: string) {
  const [first, second] = runs.get(this)!.requests;
  assert.partialDeepStrictEqual(record(second!, 'web_fetch_result'), { ok: false, code, acquired: false });
  assert(!JSON.stringify(second).includes('unrelated-page-body'));
  const initial = record(first!, 'required_source_coverage');
  assert.partialDeepStrictEqual(initial, { required: 10, acquired: 0, missing: 10 });
  assert(initial.pending.length > 0 && initial.pending.length < 10);
});

Then('无效网页回执不能作为证据分页读取', function (this: SpecWorld) {
  const run = runs.get(this)!;
  const context = run.context();
  const work = context.intents.find(item => item.kind === 'owner')!;
  const failure = record(run.requests[1]!, 'web_fetch_result');
  assert(work.hostAcquisitions?.some(receipt => receipt.id === failure.hostEvidence.evidenceId));
  assert.deepEqual(readSavedEvidence(context, work, { type: 'readEvidence', stream: 'stdout', sourceOperationId: failure.hostEvidence.evidenceId }),
    { ok: false, code: 'EVIDENCE_UNAVAILABLE', data: {} });
});

Then('宿主应计为两个来源已验证八个待获取并保留稳定请求前缀', function (this: SpecWorld) {
  const [first, , , last] = runs.get(this)!.requests;
  const coverage = record(last!, 'required_source_coverage');
  assert.partialDeepStrictEqual(coverage, { required: 10, acquired: 2, missing: 8 });
  assert.deepEqual(coverage.pending[0], { kind: 'url', url: urls[0] });
  assert(!coverage.pending.some((source: { url: string }) => urls.slice(1, 3).includes(source.url)));
  assert.deepEqual(last!.messages.slice(0, 2), first!.messages.slice(0, 2));
});

Given('用户列出一个应读取的来源和一个禁止访问的输出示例地址', function (this: SpecWorld) {
  const config = regenerationConfig();
  config.deliveryReport = 'summary';
  config.inputAnalysis = { enabled: false };
  config.localTools = { enabled: false };
  const clock = () => 0;
  const engine = new TeamEngine(new MemoryStore(), config, clock);
  const url = urls[0]!;
  const text = `读取以下链接的说明：\n- ${url}\n输出示例地址 https://example.invalid/callback。该地址仅作示例，禁止访问。`;
  const submit = engine.submit('coverage', { id: 'source-list', text, goal: { text, constraints: [], criteria: [], requiredArtifacts: 0 } });
  assert(submit.ok && submit.taskId);
  const taskId = submit.taskId;
  const requests: CapturedModelRequest[] = [];
  const adapter = new OpenAICompatibleAdapter(config, { clock, transport: async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return modelResponse(requests.length === 1 ? { type: 'web_fetch', url } : { type: 'deliver', artifactIds: [], text: '使用说明和示例已整理。' });
  } });
  const web: WebTools = { search: async () => assert.fail('Unexpected search'), fetch: async input => {
    assert.equal(input.url, url);
    const content = '完整使用说明';
    return { output: { url, finalUrl: url, content, offset: 0, nextOffset: null, totalChars: content.length, status: 200 } as WebFetchToolOutput, text: content };
  } };
  const runner = new WorkRunner(engine, adapter, clock, undefined, web);
  runs.set(this, { requests, run: () => runner.runOne('coverage', taskId), context: () => engine.view('coverage', taskId)!.context });
});

When('负责人只读取指定来源并交付', async function (this: SpecWorld) {
  assert(await runs.get(this)!.run());
});

Then('任务覆盖应为一项已验证且可以完整交付', function (this: SpecWorld) {
  const run = runs.get(this)!;
  assert.partialDeepStrictEqual(record(run.requests[0]!, 'required_source_coverage'), {
    required: 1, acquired: 0, missing: 1, pending: [{ kind: 'url', url: urls[0] }],
  });
  assert.partialDeepStrictEqual(record(run.requests[1]!, 'required_source_coverage'), { required: 1, acquired: 1, missing: 0, pending: [] });
  assert.equal(run.context().outcome, 'complete');
});
