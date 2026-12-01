import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { OpenAICompatibleAdapter, WorkRunner } from '../../src/index.js';
import type { HostEvidenceReference } from '../../src/resource-acquisition.js';
import type { WebFetchToolOutput, WebTools } from '../../src/web-tools.js';
import { documentUrl } from '../execution-receipts-model-fixture.js';
import { LocalFixture } from '../local-tools-fixture.js';
import { modelResponse, type CapturedModelRequest } from '../model-regeneration-fixture.js';
import { userMessages } from '../model-request-schema-fixture.js';
import { assertDenialCloseout, assertRestoredDenial, legacyRejectedPages, oldDenialSnapshot, restoreDenialSnapshot, webDenialPages } from '../web-access-denial-model-fixture.js';
import type { SpecWorld } from './steps.js';

const runs = new WeakMap<SpecWorld, { f: LocalFixture; content: string; complete: boolean; requests: CapturedModelRequest[]; taskId: string }>();
const old = new WeakMap<SpecWorld, ReturnType<typeof oldDenialSnapshot>>();
const room = 'web-access-denial';
const { url } = documentUrl;
const result = (request: CapturedModelRequest, type: string) => userMessages(request).reverse().find(item => item.type === type);

After(async function (this: SpecWorld) { await runs.get(this)?.f.close(); });
Given('任务需要从同一地址取得网页正文且宿主返回「{word}」', async function (this: SpecWorld, label: keyof typeof webDenialPages) {
  assert(Object.hasOwn(webDenialPages, label));
  const f = await LocalFixture.create('方案师', true);
  const text = `读取 ${url} 的正文`;
  const submit = f.h.engine.submit(room, { id: 'read', text, goal: { text, constraints: [], criteria: [], requiredArtifacts: 0,
    resourceRequirements: [{ resource: documentUrl, freshness: 'saved' }],
  } });
  assert(submit.ok && submit.taskId);
  runs.set(this, { f, content: webDenialPages[label], complete: label !== '只截取到网页标题', requests: [], taskId: submit.taskId });
});

When('负责人获取该网页并通过回执查读', async function (this: SpecWorld) {
  const run = runs.get(this)!;
  let fetched = 0;
  const adapter = new OpenAICompatibleAdapter(run.f.h.config, { clock: () => 0, transport: async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as CapturedModelRequest;
    run.requests.push(request);
    if (run.requests.length === 1) return modelResponse({ type: 'web_fetch', url });
    if (run.requests.length === 2) {
      const host = result(request, 'web_fetch_result')?.hostEvidence as HostEvidenceReference | undefined;
      assert(host?.evidenceId);
      return modelResponse({ type: 'readEvidence', sourceOperationId: host.evidenceId, stream: 'stdout', position: 'next' });
    }
    return modelResponse({ type: 'answer', text: '已处理该网页回执。' });
  } });
  const web: WebTools = { search: async () => assert.fail('Unexpected search'), fetch: async input => {
    assert.equal(++fetched, 1);
    assert.equal(input.url, url);
    const { content, complete } = run;
    return { output: { url, finalUrl: url, content, offset: 0, nextOffset: complete ? null : content.length,
      totalChars: content.length + (complete ? 0 : 200), status: 200 } as WebFetchToolOutput, text: content };
  } };
  const runner = new WorkRunner(run.f.h.engine, adapter, () => 0, undefined, web, run.f.runtime);
  assert(await runner.runOne(room, run.taskId));
  assert.equal(fetched, 1);
  assert.equal(run.requests.length, 3);
});

Then('宿主应将网页记录为「{word}」', function (this: SpecWorld, status: string) {
  const { f, content, taskId, requests } = runs.get(this)!;
  const context = f.h.engine.view(room, taskId)!.context;
  const evidence = context.intents.find(work => work.kind === 'owner')?.hostAcquisitions;
  assert.equal(evidence?.length, 1);
  assert.partialDeepStrictEqual(evidence?.[0], { status, content, requestedResource: documentUrl, resource: documentUrl });
  assert.partialDeepStrictEqual(result(requests[1]!, 'required_source_coverage'), {
    required: 1, acquired: Number(status === 'acquired'), missing: Number(status !== 'acquired'),
  });
});

Then('模型应收到「{word}」', function (this: SpecWorld, expected: string) {
  const { content, requests } = runs.get(this)!;
  const web = result(requests[1]!, 'web_fetch_result');
  const page = result(requests[2]!, 'local_tool_result');
  if (expected === '拒绝诊断') {
    assert.partialDeepStrictEqual(web, { ok: false, code: 'WEB_FETCH_ACCESS_DENIED', acquired: false, hostEvidence: { status: 'access_denied' } });
    assert(web && !Object.hasOwn(web, 'text'));
    assert.partialDeepStrictEqual(page, { ok: false, code: 'EVIDENCE_UNAVAILABLE' });
  } else if (expected === '可读片段') {
    assert.partialDeepStrictEqual(web, { text: content, hostEvidence: { status: 'incomplete' } });
    assert.partialDeepStrictEqual(page, { ok: true, code: 'EVIDENCE_PAGE', data: { text: content, sourceComplete: false } });
  } else {
    assert.equal(expected, '原始正文');
    assert.partialDeepStrictEqual(web, { text: content, hostEvidence: { status: 'acquired' } });
    assert.partialDeepStrictEqual(page, { ok: true, code: 'EVIDENCE_PAGE', data: { text: content } });
  }
});

Given('已保存的旧任务把「{word}」记录为可用正文', function (this: SpecWorld, label: keyof typeof legacyRejectedPages) {
  assert(Object.hasOwn(legacyRejectedPages, label));
  old.set(this, oldDenialSnapshot(legacyRejectedPages[label]));
});
When('宿主恢复旧任务并核对该网页回执', function (this: SpecWorld) { restoreDenialSnapshot(old.get(this)!); });
Then('应识别为「{word}」，并从已验证来源和可读证据中排除旧网页', function (this: SpecWorld, status: string) {
  assertRestoredDenial(old.get(this)!, status);
});
Then('收尾综合不应重新提供另一工作已保存的受阻网页', function (this: SpecWorld) { return assertDenialCloseout(old.get(this)!); });
