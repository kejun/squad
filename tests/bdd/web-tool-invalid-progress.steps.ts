import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import { MemoryStore, OpenAICompatibleAdapter, TeamEngine, WorkRunner } from '../../src/index.js';
import { savedResourceAcquisitions, type AcquisitionStatus } from '../../src/resource-acquisition.js';
import type { WebFetchToolInput, WebTools } from '../../src/web-tools.js';
import { userMessages, type SchemaRequest } from '../model-request-schema-fixture.js';
import { modelResponse, regenerationConfig } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

const source = 'https://team.yuque.com/team/book/requested';
const newSource = 'https://team.yuque.com/team/book/verified';
type Sample = { finalUrl: string; content: string; nextOffset: number | null };

function sample(status: AcquisitionStatus, index: number): Sample {
  switch (status) {
    case 'authentication_required': return { finalUrl: 'https://www.yuque.com/login', content: `<html><title>Login</title><p>Page ${index}</p></html>`, nextOffset: null };
    case 'resource_mismatch': return { finalUrl: 'https://example.test/different', content: `Wrong source and offset ${index}`, nextOffset: null };
    case 'access_denied': return { finalUrl: source, content: 'Access denied', nextOffset: null };
    case 'empty': return { finalUrl: source, content: ' \n', nextOffset: null };
    case 'acquired': return { finalUrl: newSource, content: '一份新的有效原文', nextOffset: null };
    case 'incomplete': {
      const content = `目标来源片段 ${index}`;
      return { finalUrl: source, content, nextOffset: index + content.length };
    }
    default: return assert.fail(`Unexpected sample ${status}`);
  }
}

const sequences = {
  连续登录跳转: Array<AcquisitionStatus>(9).fill('authentication_required'),
  连续其他来源正文: Array<AcquisitionStatus>(9).fill('resource_mismatch'),
  连续拒绝访问正文: Array<AcquisitionStatus>(9).fill('access_denied'),
  连续空白正文: Array<AcquisitionStatus>(9).fill('empty'),
  七次登录后取得新原文再遇登录: [...Array<AcquisitionStatus>(7).fill('authentication_required'), 'acquired', 'authentication_required'],
  匹配原来源的连续网页片段: Array<AcquisitionStatus>(9).fill('incomplete'),
} satisfies Record<string, AcquisitionStatus[]>;

function prepare(sequence: (typeof sequences)[keyof typeof sequences]) {
  const config = regenerationConfig({ ordinary: 40 });
  config.inputAnalysis = { enabled: false };
  config.localTools = { enabled: false };
  config.deliveryReport = 'summary';
  const clock = () => 0;
  const engine = new TeamEngine(new MemoryStore(), config, clock);
  const room = 'web-tool-invalid-progress';
  const text = '从网页查读来源并汇总。';
  const submitted = engine.submit(room, { id: 'read', text });
  assert(submitted.ok && submitted.taskId);
  const task = submitted.taskId;
  const fetched: WebFetchToolInput[] = [];
  let finalRequests = 0;
  const adapter = new OpenAICompatibleAdapter(config, { clock, transport: async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as SchemaRequest;
    const finalOnly = userMessages(request).some(block => block.type === 'evidence_read_limit');
    if (finalOnly) finalRequests++;
    const next = fetched.length;
    const step = sequence[next];
    if (finalOnly || !step) return modelResponse({ type: 'answer', text: '本轮读取结果已经汇总。' });
    return modelResponse({ type: 'web_fetch', url: step === 'acquired' ? newSource : source,
      offset: step === 'acquired' ? 0 : next + 1, format: 'raw' });
  } });
  const web: WebTools = { search: async () => assert.fail('Unexpected search'), fetch: async input => {
    const next = fetched.length;
    fetched.push(input);
    const status = sequence[next]!;
    const page = sample(status, next + 1);
    const offset = input.offset ?? 0;
    const hostCapture = status === 'access_denied' ? { url: input.url, finalUrl: page.finalUrl, status: 200,
      content: page.content, totalChars: page.content.length, headers: {}, redirects: [] } : undefined;
    const content = hostCapture ? page.content.slice(offset) : page.content;
    return { output: { url: input.url, finalUrl: page.finalUrl, content, offset, nextOffset: page.nextOffset,
      totalChars: hostCapture?.totalChars ?? (page.nextOffset === null ? page.content.length + next : 4096), status: 200,
      bytes: Buffer.byteLength(page.content), contentType: 'text/html', via: 'raw', headers: {}, redirects: [] }, text: content,
      ...(hostCapture ? { hostCapture } : {}),
      // A provider cannot set the runner's reserved provenance field.
      hostEvidence: { evidenceId: 'speculative', acquisitionId: 'speculative', sourceOperationId: 'speculative', status: 'acquired' } };
  } };
  const context = () => engine.view(room, task)!.context;
  const run = () => new WorkRunner(engine, adapter, clock, undefined, web).runOne(room, task);
  return { context, run, fetched, sequence, finalRequests: () => finalRequests };
}

const trials = new WeakMap<SpecWorld, ReturnType<typeof prepare>>();

Given('网页工具回包为「{word}」', function (this: SpecWorld, name: keyof typeof sequences) {
  const sequence = sequences[name];
  assert(sequence, name);
  trials.set(this, prepare(sequence));
});

When('模型请求不同的网页读取位置', async function (this: SpecWorld) {
  assert(await trials.get(this)!.run());
});

Then('系统应按「{word}」处理后续请求', function (this: SpecWorld, expected: string) {
  const fixture = trials.get(this)!;
  const work = fixture.context().intents.find(intent => intent.kind === 'owner');
  assert(work);
  const stops = expected === '第八次后仅请求一次总结';
  const recovers = expected === '重置无进展后提交本轮结果';
  assert.equal(fixture.fetched.length, stops ? 8 : 9);
  assert.equal(fixture.finalRequests(), stops ? 1 : 0);
  assert.equal(work.toolLoop?.noProgress, stops ? 8 : recovers ? 1 : 0);
  assert.equal(work.readProgress?.finalization?.reason, stops ? 'toolCallStalled' : undefined);
  assert.equal(work.toolLoop?.history.filter(item => item.observation?.progress === true).length, recovers ? 1 : 0);
  if (stops) {
    const observations = work.toolLoop!.history.map(item => item.observation!);
    assert(observations.every(item => !item.useful && !item.similarity));
    assert.equal(new Set(observations.map(item => item.digest)).size, 1);
  }
  assert.equal(fixture.context().outcome, 'complete');
});

Then('来源凭证应准确记录各次网页结果', function (this: SpecWorld) {
  const fixture = trials.get(this)!;
  const c = fixture.context();
  const expected = fixture.sequence.slice(0, fixture.fetched.length);
  const receipts = c.intents.flatMap(intent => intent.hostAcquisitions ?? []);
  assert.deepEqual(receipts.map(receipt => receipt.status), expected);
  assert.deepEqual(savedResourceAcquisitions(c).map(receipt => receipt.resource),
    expected.includes('acquired') ? [{ kind: 'url', url: newSource }] : []);
});
