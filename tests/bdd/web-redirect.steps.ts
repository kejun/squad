import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import { readSavedEvidence } from '../../src/evidence-reader.js';
import { CloudflareWebTools, MemoryStore, OpenAICompatibleAdapter, TeamEngine, WorkRunner } from '../../src/index.js';
import { requiredSourceCoverage } from '../../src/resource-acquisition.js';
import { modelResponse, regenerationConfig, type CapturedModelRequest } from '../model-regeneration-fixture.js';
import { userMessages } from '../model-request-schema-fixture.js';
import type { SpecWorld } from './steps.js';

const entry = 'https://travel.example/guide_old';
const sameSite = 'https://travel.example/en/guide';
const otherSite = 'https://new-travel.example/en/guide';
const completeText = '完整指南：入境前请检查有效护照。';
const fragment = '指南片段：入境前请检查';

function prepare(finalUrl: string, status: 200 | 206) {
  const clock = () => 0;
  const config = regenerationConfig();
  config.deliveryReport = 'summary';
  config.inputAnalysis = { enabled: false };
  config.localTools = { enabled: false };
  const room = 'web-redirect';
  const engine = new TeamEngine(new MemoryStore(), config, clock);
  const text = `读取 ${entry} 的完整正文并注明来源。`;
  const submitted = engine.submit(room, { id: 'read', text, goal: { text, constraints: [], criteria: [], requiredArtifacts: 0 } });
  assert(submitted.ok && submitted.taskId);
  const taskId = submitted.taskId;
  const body = status === 206 ? fragment : completeText;
  const calls: string[] = [];
  const web = new CloudflareWebTools({ env: {}, transport: async input => {
    const url = String(input);
    calls.push(url);
    if (url === entry) return new Response(null, { status: 302, headers: { location: finalUrl } });
    assert.equal(url, finalUrl);
    const headers = { 'content-type': 'text/plain', ...(status === 206 ? { 'content-range': `bytes 0-${Buffer.byteLength(body) - 1}/100` } : {}) };
    return new Response(body, { status, headers });
  } });
  const requests: CapturedModelRequest[] = [];
  const adapter = new OpenAICompatibleAdapter(config, { clock, transport: async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as CapturedModelRequest;
    requests.push(request);
    if (requests.length === 1) return modelResponse({ type: 'web_fetch', url: entry });
    const result = userMessages(request).find(item => item.type === 'web_fetch_result');
    const source = typeof result?.text === 'string' && /^web_fetch: (\S+) · /.exec(result.text)?.[1];
    const content = typeof result?.text === 'string' && /<untrusted_web_content>\n([\s\S]*)\n<\/untrusted_web_content>/.exec(result.text)?.[1];
    if (!source || !content) return modelResponse({ type: 'answer', status: 'failed', text: '没有可引用的网页正文。' });
    const citation = `${content}\n来源：${source}`;
    return (result.hostEvidence as { status?: string } | undefined)?.status === 'incomplete'
      ? modelResponse({ type: 'answer', status: 'partial', text: citation })
      : modelResponse({ type: 'deliver', text: citation, artifactIds: [] });
  } });
  const context = () => engine.view(room, taskId)!.context;
  const run = () => new WorkRunner(engine, adapter, clock, undefined, web).runOne(room, taskId);
  return { body, calls, context, finalUrl, requests, run };
}

const scenarios = new WeakMap<SpecWorld, ReturnType<typeof prepare>>();

Given('用户要求读取一个会发生「{word}」的公网网址', function (this: SpecWorld, kind: string) {
  assert(kind === '同站跳转' || kind === '跨站跳转');
  scenarios.set(this, prepare(kind === '同站跳转' ? sameSite : otherSite, 200));
});

Given('用户要求读取一个公网网址的完整正文', function (this: SpecWorld) {
  scenarios.set(this, prepare(sameSite, 206));
});

When('负责人跟随跳转取得并查阅完整正文', async function (this: SpecWorld) {
  assert(await scenarios.get(this)!.run());
});

When('负责人跟随真实跳转后只取得该网页的正文片段', async function (this: SpecWorld) {
  assert(await scenarios.get(this)!.run());
});

function readRedirectEvidence(fixture: ReturnType<typeof prepare>, complete: boolean) {
  const context = fixture.context();
  const work = context.intents.find(item => item.kind === 'owner');
  assert(work);
  assert.deepEqual(fixture.calls, [entry, fixture.finalUrl]);
  assert.equal(work.hostAcquisitions?.length, 1);
  const receipt = work.hostAcquisitions![0]!;
  const actual = { kind: 'url', url: fixture.finalUrl };
  const status = complete ? 'acquired' : 'incomplete';
  assert.partialDeepStrictEqual(receipt, { requestedResource: { kind: 'url', url: entry }, resource: actual, status, complete });
  const modelReceipt = userMessages(fixture.requests[1]!).find(item => item.type === 'web_fetch_result');
  assert.partialDeepStrictEqual(modelReceipt, { hostEvidence: { evidenceId: receipt.id, status } });
  assert.equal(context.candidate?.text, `${fixture.body}\n来源：${fixture.finalUrl}`);
  const evidence = readSavedEvidence(context, work, { type: 'readEvidence', stream: 'stdout', sourceOperationId: receipt.id });
  assert.partialDeepStrictEqual(evidence, { ok: true, data: { text: fixture.body, sourceComplete: complete, evidence: {
    completeness: complete ? 'complete' : 'truncated', resourceId: JSON.stringify(actual),
  } } });
}

Then('应保存入口和实际来源且正文可按实际来源引用', function (this: SpecWorld) {
  readRedirectEvidence(scenarios.get(this)!, true);
});

Then('应按实际来源提供带截断标记的片段', function (this: SpecWorld) {
  readRedirectEvidence(scenarios.get(this)!, false);
});

Then('该必需入口应计为已取得', function (this: SpecWorld) {
  const context = scenarios.get(this)!.context();
  assert.deepEqual(requiredSourceCoverage(context), { required: 1, acquired: 1, missing: 0, pending: [] });
  assert.equal(context.outcome, 'complete');
});

Then('该必需入口应保留完整来源缺口', function (this: SpecWorld) {
  const context = scenarios.get(this)!.context();
  assert.deepEqual(requiredSourceCoverage(context), { required: 1, acquired: 0, missing: 1, pending: [{ kind: 'url', url: entry }] });
  assert.notEqual(context.outcome, 'complete');
});
