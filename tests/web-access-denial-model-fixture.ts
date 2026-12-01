import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { readSavedEvidence } from '../src/evidence-reader.js';
import { OpenAICompatibleAdapter } from '../src/model-adapter.js';
import { resolveModel } from '../src/model-config.js';
import { hostEvidenceReference, missingResourceAcquisitions, savedAcquisitions, savedResourceAcquisitions, unavailableWebEvidenceIds } from '../src/resource-acquisition.js';
import { evidenceCloseoutOutput, type WorkScope } from '../src/runner.js';
import { persistTask, restoreTask } from '../src/task.machine.js';
import { evidenceIndex } from '../src/task/evidence.js';
import { requestPageOperation, settlePageOperation } from './evidence-pagination-model-fixture.js';
import { documentUrl, receiptModel, recordWebObservation } from './execution-receipts-model-fixture.js';
import { modelResponse, type CapturedModelRequest } from './model-regeneration-fixture.js';
import { userMessages } from './model-request-schema-fixture.js';
import type { LocalModel } from './local-model-fixture.js';

export const webDenialPages = {
  独立的访问拒绝提示: 'Access denied',
  独立的禁止访问状态: '403 Forbidden',
  HTML拒绝访问页: '<!doctype html><html><head><title>403 Forbidden</title><style>h1 { color: brown; }</style></head><body><main><h1>Access Denied</h1><p>You do not have permission to access this resource.</p></main></body></html>',
  中文拒绝访问提示: '访问被拒绝。',
  普通正文引用错误术语: 'Diagnostic handbook. A returned “Access denied” means the process lacks permission.',
  Markdown同名标题有正文: '# Forbidden\n\nThis guide describes how to document a permission failure and provides examples for operators.',
  HTML同名标题有正文: '<!doctype html><html><head><title>Access Denied</title></head><body><h1>Access Denied</h1><article><p>This report contains the timetable and measurements from the permission audit.</p></article></body></html>',
  只截取到网页标题: '# Access Denied',
} as const;

export const legacyRejectedPages = {
  独立的访问拒绝提示: webDenialPages.独立的访问拒绝提示,
  正文只有英文登录提示: '<main>Sign in to view this document.</main>',
  正文只有中文登录提示: '<main><p>登录后查看该文档。</p></main>',
} as const;

export function oldDenialSnapshot(content: string = webDenialPages.独立的访问拒绝提示) {
  const model = receiptModel(documentUrl);
  const observed = recordWebObservation(model);
  assert(observed.reply.ok);
  const owner = model.work;
  assert(model.send({ type: 'BLOCKED', workId: owner.id, fence: owner, reason: '协调读取保存的网页回执' }).ok);
  const coordinator = model.c.intents.find(work => work.kind === 'facilitator')!;
  assert(model.send({ type: 'CLAIM', intentId: coordinator.id }).ok);
  model.work = model.c.intents.find(work => work.id === coordinator.id)!;
  const action = { type: 'readEvidence', sourceOperationId: observed.receipt.id, stream: 'stdout' } as const;
  assert(requestPageOperation(model, action, 'prior-page').ok);
  settlePageOperation(model, 'prior-page', readSavedEvidence(model.c, model.work, action));
  const snapshot = structuredClone(persistTask(model.snapshot)) as { context: LocalModel['c'] };
  // Preserve the exact pre-change form, including the canonical snapshot string and acquired status.
  const receipt = snapshot.context.intents[0]!.hostAcquisitions![0]!;
  receipt.content = content;
  receipt.contentHash = createHash('sha256').update(receipt.content).digest('hex');
  receipt.sourceSnapshot = JSON.stringify({ url: documentUrl, content: receipt.content });
  receipt.snapshot = JSON.stringify({ ...JSON.parse(receipt.snapshot), content: receipt.content, contentHash: receipt.contentHash, sourceSnapshot: receipt.sourceSnapshot });
  const oldPage = snapshot.context.intents.find(work => work.id === coordinator.id)!.localOperations![0]!.result!;
  oldPage.data.text = receipt.content;
  return { model, snapshot, receipt: structuredClone(receipt) };
}

export function restoreDenialSnapshot(state: ReturnType<typeof oldDenialSnapshot>) {
  state.model.snapshot = restoreTask(state.snapshot);
}

export function assertRestoredDenial({ model, receipt }: ReturnType<typeof oldDenialSnapshot>, status = 'access_denied') {
  assert.deepEqual(savedAcquisitions(model.c), [receipt]);
  assert.deepEqual(savedResourceAcquisitions(model.c), []);
  assert.equal(missingResourceAcquisitions(model.c).length, 1);
  assert.equal(hostEvidenceReference(receipt).status, status);
  assert.deepEqual(evidenceIndex(model.c, model.work), []);
  const before = model.c.usage.ordinary;
  assert.equal(requestPageOperation(model, { type: 'readEvidence', sourceOperationId: receipt.id, stream: 'stdout', position: 'next' }, 'historical-denial').code,
    'EVIDENCE_UNAVAILABLE');
  assert.equal(model.c.usage.ordinary, before);
  assert.deepEqual(savedAcquisitions(model.c), [receipt]);
}

export async function assertDenialCloseout({ model, receipt }: ReturnType<typeof oldDenialSnapshot>) {
  const work = model.c.intents.find(item => item.id === model.work.id)!;
  const operations = work.localOperations!;
  assert.notEqual(receipt.workId, work.id);
  assert.equal(operations[0]!.result?.data.text, receipt.content);
  const oldPage = operations[0]!.action;
  assert(oldPage.type === 'readEvidence');
  const unavailableEvidenceIds = unavailableWebEvidenceIds(model.c, new Set([oldPage.sourceOperationId]));
  assert.deepEqual(unavailableEvidenceIds, [receipt.id]);
  const scope: WorkScope = { receiptSources: () => ({ operations, acquisitions: [], unavailableEvidenceIds }),
    readFinalization: () => ({ reason: 'evidenceProtocol', deadline: 100, requestUsed: false }),
    authorizeAdditionalRequest: (_id, purpose) => assert.equal(purpose, 'readFinalization'),
    findSkills: async () => assert.fail('Unexpected skill search'),
    webSearch: async () => assert.fail('Unexpected Web search'), webFetch: async () => assert.fail('Unexpected Web fetch'),
  };
  assert.deepEqual(evidenceCloseoutOutput(work, scope), { type: 'decision', decision: { action: 'continue',
    reason: '证据读取已停止。未覆盖或无法核实的范围仍待核验。目前没有可用的正文回执。' } });
  const config = { ...model.c.config, models: { default: 'fixture', services: { fixture: { baseUrl: 'https://model.example/v1', model: 'fixture' } } } };
  const binding = resolveModel(config, work.kind, work.target);
  assert(binding);
  const requests: CapturedModelRequest[] = [];
  const adapter = new OpenAICompatibleAdapter(config, { clock: () => 1, transport: async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return modelResponse({ type: 'decision', decision: { action: 'continue', reason: '未取得原文。' } });
  } });
  await adapter.execute({ ...work, model: binding }, new AbortController().signal, scope);
  assert.equal(requests.length, 1);
  const projected = userMessages(requests[0]!);
  assert(projected.some(item => item.type === 'evidence_read_limit'));
  assert(!projected.some(item => item.type === 'saved_evidence_page'));
  assert(!JSON.stringify(projected).includes(receipt.content));
}

function assertFreshAcquisition(content: string, denied: boolean) {
  const model = receiptModel(documentUrl);
  const { receipt, reply } = recordWebObservation(model, { content, contentHash: createHash('sha256').update(content).digest('hex') });
  assert(reply.ok);
  assert.equal(receipt.status, denied ? 'access_denied' : 'acquired');
  assert.equal(savedResourceAcquisitions(model.c).length, denied ? 0 : 1);
  assert.equal(evidenceIndex(model.c, model.work).length, denied ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertFreshAcquisition(webDenialPages.HTML拒绝访问页, true);
  assertFreshAcquisition(webDenialPages.HTML同名标题有正文, false);
  const previous = oldDenialSnapshot();
  restoreDenialSnapshot(previous);
  assertRestoredDenial(previous);
  await assertDenialCloseout(previous);
  console.log('Web denial model gate: fresh and restored rejection, positive HTML and page budget.');
}
