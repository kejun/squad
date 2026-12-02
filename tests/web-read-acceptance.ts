import assert from 'node:assert/strict';
import { WorkFailure, WorkRunner } from '../src/runner.js';
import { webFixture, scriptedModel, webModelConfig, sourceUrl, answer } from './web-tools-fixture.js';
import { Harness } from './helpers.js';
import { MapReduceFixture } from './map-reduce-fixture.js';
import { modelResponse } from './model-regeneration-fixture.js';

function fetchPage(offset?: number) {
  return { type: 'web_fetch', url: sourceUrl, ...(offset === undefined ? {} : { offset }) };
}

export async function prepareWebPage() {
  const fixture = webFixture({ pageChars: 8 }), config = webModelConfig(), harness = new Harness(config);
  const model = scriptedModel(config, [fetchPage(), fetchPage(8), fetchPage(), answer]);
  fixture.state.custom = async () => new Response(fixture.calls.length === 1 ? 'ABCDEFGHabcdefgh12345678' : 'QRSTUVWXqrstuvwx87654321',
    { headers: { 'content-type': 'text/markdown' } });
  let firstSaved!: () => void;
  const first = new Promise<void>(resolve => { firstSaved = resolve; });
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const runner = new WorkRunner(harness.engine, { supportsReadFinalization: true, execute: (work, signal, scope) =>
    model.adapter.execute(work, signal, { ...scope, webFetch: async (input, requestSignal) => {
      const result = await scope.webFetch(input, requestSignal);
      if (fixture.calls.length === 1 && !input.offset) { firstSaved(); await paused; }
      return result;
    } }) }, () => harness.now, undefined, fixture.tools);
  const running = runner.runOne(harness.room, harness.task);
  await Promise.race([first, running.then(() => { throw new Error('Work settled before saving its first page'); })]);
  assert.equal(harness.context().intents[0]!.hostAcquisitions?.[0]?.content, 'ABCDEFGHabcdefgh12345678');
  return { fixture, harness, model, running, resume };
}

export async function runWebPage({ fixture, harness, model, running, resume }: Awaited<ReturnType<typeof prepareWebPage>>) {
  resume();
  assert(await running);
  const toolResult = (request: number) => model.requests[request]!.messages.flatMap(message => {
    try {
      const parsed = JSON.parse(message.content) as { type?: string; text?: string; bodyIncluded?: boolean; offset?: number; nextOffset?: number; hostEvidence?: { evidenceId?: string } };
      return parsed.type === 'web_fetch_result' ? [parsed] : [];
    } catch { return []; }
  });
  return { physical: fixture.calls.length, first: toolResult(1).at(-1), next: toolResult(2).at(-1), latest: toolResult(3).at(-1),
    previous: toolResult(3).find(item => item.offset === 8), receipts: harness.context().intents[0]!.hostAcquisitions! };
}

export async function prepareWebPageAuthorization() {
  const f = new MapReduceFixture(undefined, true), fixture = webFixture({ pageChars: 8 });
  try {
    await f.recognize();
    const [source, reader] = f.pending('assistance');
    assert(source && reader && source.id !== reader.id);
    const replies = [fetchPage(), { type: 'answer', text: '已核实来源', status: 'success' },
      fetchPage(8), { type: 'answer', text: '已读当前资料', status: 'success' }];
    f.response = () => modelResponse(replies.shift());
    const runner = new WorkRunner(f.engine, f.adapter, () => f.now, undefined, fixture.tools);
    fixture.state.content = 'ABCDEFGHprivate-text';
    assert(await runner.runOne(f.room, f.task, source.id));
    const first = f.context().intents.find(work => work.id === source.id)!.hostAcquisitions![0]!;
    assert(!f.context().intents.find(work => work.id === reader.id)?.evidenceRefs?.includes(first.id));
    return { f, fixture, runner, reader, first };
  } catch (error) { f.close(); throw error; }
}

export async function webPageAuthorizationAcceptance({ f, fixture, runner, reader, first }: Awaited<ReturnType<typeof prepareWebPageAuthorization>>) {
  fixture.state.content = 'QRSTUVWXpublic-body';
  assert(await runner.runOne(f.room, f.task, reader.id));
  const second = f.context().intents.find(work => work.id === reader.id)!.hostAcquisitions![0]!;
  const request = f.requests.filter(item => item.kind === 'assistance').at(-1)!;
  return { physical: fixture.calls.length, text: request.messages.map(message => message.content).join(' | '), first, second };
}

export async function webHttpDenialAcceptance(status: 401 | 403, responseType: string) {
  const fixture = webFixture({ env: {}, pageChars: 8 }), config = webModelConfig(), harness = new Harness(config);
  const model = scriptedModel(config, [fetchPage(), fetchPage(), fetchPage(8), answer]);
  fixture.state.custom = async () => {
    if (fixture.calls.length === 1) return new Response('ABCDEFGHprivate-text', { headers: { 'content-type': 'text/markdown' } });
    const type = responseType === 'HTML 错误' ? 'text/html' : 'text/plain';
    const body = responseType === '无正文' ? null : 'body-from-denied-web-server';
    return new Response(body, { status, headers: { 'content-type': type } });
  };
  const runner = new WorkRunner(harness.engine, model.adapter, () => harness.now, undefined, fixture.tools);
  assert(await runner.runOne(harness.room, harness.task));
  const receipt = harness.context().intents[0]!.hostAcquisitions!.at(-1)!;
  const text = model.requests[3]!.messages.map(message => message.content).join(' | ');
  return { physical: fixture.calls.length, receipt, text };
}

export async function webFailureAtBudgetAcceptance() {
  const fixture = webFixture(), config = webModelConfig();
  config.limits.ordinary = 2;
  const harness = new Harness(config), model = scriptedModel(config, [fetchPage()]);
  fixture.state.custom = async () => { throw new WorkFailure('web_fetch_unsupported_resource'); };
  const runner = new WorkRunner(harness.engine, model.adapter, () => harness.now, undefined, fixture.tools);
  assert(await runner.runOne(harness.room, harness.task));
  return { modelRequests: model.requests.length, physical: fixture.calls.length, context: harness.context() };
}

export function prepareWebExhaustedRestart(checks?: number) {
  const config = webModelConfig(), fixture = webFixture();
  if (checks !== undefined) config.limits.checks = checks;
  const harness = new Harness(config);
  const owner = harness.claim('owner');
  if (checks !== undefined) assert(harness.event({ type: 'DELIVER', workId: owner.id, attempt: owner.attempt,
    fence: owner, text: '待检查的阶段成果', artifactIds: [] }).ok);
  const work = checks === undefined ? owner : harness.claim('check');
  const event = (body: Record<string, unknown>) => harness.event({ ...body, intentId: work.id, fence: work, attempt: work.attempt } as never);
  const webRoute = 'a'.repeat(64);
  for (const number of [1, 2, 3]) {
    const requestId = `request:${work.id}:${work.attempt}:web_fetch:${number}`;
    assert(harness.engine.send(harness.room, harness.task, { type: 'CONSUME', id: requestId, at: harness.now, intentId: work.id,
      fence: work, attempt: work.attempt, capability: 'web_fetch', webRoute }).ok);
    assert(event({ type: 'RECORD_TOOL_FAILURE', requestId, tool: 'web_fetch', code: 'WEB_TOOL_UNSUPPORTED_RESOURCE' }).ok);
  }
  assert(harness.event({ type: 'ARTIFACT', artifact: { id: 'prior', name: '已有资料.md', content: '已确认的材料' } }).ok);
  const before = structuredClone(harness.context().usage);
  return { config, fixture, harness, work, before };
}

export async function webExhaustedRestartAcceptance({ config, fixture, harness, work, before }: ReturnType<typeof prepareWebExhaustedRestart>) {
  harness.reopen();
  const model = scriptedModel(config, []);
  const runner = new WorkRunner(harness.engine, model.adapter, () => harness.now, undefined, fixture.tools);
  assert(await runner.runOne(harness.room, harness.task, work.id));
  return { before, after: harness.context(), physical: fixture.calls.length, modelRequests: model.requests.length, workId: work.id };
}
