import assert from 'node:assert/strict';
import { readSavedEvidence } from '../src/evidence-reader.js';
import { savedContextTextLimit } from '../src/budget-defaults.js';
import type { LocalAction } from '../src/local-operation.js';
import { inheritedEvidencePages, savedEvidencePageForModel } from '../src/task/evidence.js';
import type { Intent } from '../src/types.js';
import { delegatedEvidence, requestPageOperation, settlePageOperation } from './evidence-pagination-model-fixture.js';
import { LocalModel } from './local-model-fixture.js';

const capture = 'source-alpha';
const body = '证据'.repeat(4_123);
const nextPage = { type: 'readEvidence', sourceOperationId: capture, stream: 'stdout', position: 'next' } as const;
const current = (model: LocalModel) => model.c.intents.find(work => work.id === model.work.id)!;

function localRequest(model: LocalModel, operationId: string, action: LocalAction) {
  return { intentId: model.work.id, operationId, parentAttempt: model.work.attempt, fence: model.work,
    namespace: 'c'.repeat(64), requestHash: 'a'.repeat(64), messages: [], action };
}

function modelWithCapture(stdout = body) {
  const model = new LocalModel();
  assert(requestPageOperation(model, { type: 'runCli', executable: 'node', args: ['read.js'] }, capture).ok);
  settlePageOperation(model, capture, { ok: true, code: 'succeeded', data: { stdout, truncated: false } });
  return model;
}

function operation(work: Intent, operationId: string) {
  const item = work.localOperations?.find(op => op.id === operationId);
  assert(item?.action.type === 'readEvidence');
  return { item, action: item.action };
}

function settle(model: LocalModel, operationId: string, sessionId = operationId) {
  const work = current(model);
  const { action } = operation(work, operationId);
  const result = readSavedEvidence(model.c, work, action);
  assert(model.send({ type: 'LOCAL_RESULT', intentId: work.id, operationId, sessionId, result, settled: true, effectsKnown: true }).ok);
  return result;
}

function verifyPagesAndEof() {
  const model = modelWithCapture();
  const before = model.c.usage.ordinary;
  for (const [index, start, end] of [[0, 0, 4_000], [1, 4_000, 8_000], [2, 8_000, 8_246]]) {
    const operationId = `page-${index}`;
    assert(requestPageOperation(model, nextPage, operationId).ok);
    const page = settle(model, operationId);
    assert.equal(page.code, 'EVIDENCE_PAGE');
    assert.equal(page.data.offset, start);
    assert.equal(page.data.end, end);
    assert.equal(operation(current(model), operationId).action.position, undefined);
  }
  assert(requestPageOperation(model, nextPage, 'eof').ok);
  const eof = settle(model, 'eof');
  assert.equal(eof.code, 'EVIDENCE_READ_COMPLETE');
  assert.equal(eof.data.nextUnreadCursor, null);
  assert.equal(eof.data.text, undefined);
  assert.equal(model.c.usage.ordinary - before, 3);
}

function verifySavedPositionAfterRecovery() {
  const model = modelWithCapture();
  assert(requestPageOperation(model, nextPage, 'first').ok);
  const first = settle(model, 'first');
  assert(requestPageOperation(model, nextPage, 'persisted').ok);
  assert.equal(operation(current(model), 'persisted').action.cursor, first.data.nextCursor);
  assert(model.send({ type: 'RECOVER', config: model.c.config }).ok);
  assert(model.send({ type: 'LOCAL_RECONCILE', intentId: model.work.id, operationId: 'persisted', sessionId: 'persisted',
    resolution: 'notStarted', detail: 'Saved-page reads start no external effect' }).ok);
  const claimed = model.send({ type: 'CLAIM', intentId: model.work.id });
  assert(claimed.ok, `${claimed.code}: ${current(model).status}`);
  model.work = current(model);
  const before = model.c.usage.ordinary;
  assert(model.send({ type: 'LOCAL_CLAIM', ...localRequest(model, 'persisted', nextPage), sessionId: 'restored', leaseAvailable: true }).ok);
  assert.equal(operation(current(model), 'persisted').action.cursor, first.data.nextCursor);
  assert.equal(settle(model, 'persisted', 'restored').data.offset, 4_000);
  assert.equal(model.c.usage.ordinary, before, 'Recovery must not spend the previously reserved page twice');
}

function claimNext(model: LocalModel, kind: Intent['kind']) {
  const next = model.c.intents.find(work => work.kind === kind && work.status === 'pending');
  assert(next, `Expected pending ${kind}`);
  assert(model.send({ type: 'CLAIM', intentId: next.id }).ok);
  model.work = model.c.intents.find(work => work.id === next.id)!;
}

function verifySuccessorPosition(route: 'coordination' | 'user' | 'assistance' | 'assistance failed' | 'ownership change') {
  const model = modelWithCapture();
  if (route === 'assistance' || route === 'assistance failed') {
    assert(model.send({ type: 'HELP', workId: model.work.id, fence: model.work, caller: 'A', target: 'B',
      requestId: 'help-source', question: '读取资料首页', expected: '保存首页', refs: [capture] }).ok);
    claimNext(model, 'assistance');
  }
  assert(requestPageOperation(model, nextPage, 'predecessor-first').ok);
  const first = settle(model, 'predecessor-first');
  const predecessor = model.work.id;
  if (route === 'coordination') {
    assert(model.send({ type: 'BLOCKED', workId: predecessor, fence: model.work, reason: '需要续读' }).ok);
    claimNext(model, 'facilitator');
    assert(model.send({ type: 'COORDINATE', workId: model.work.id, fence: model.work,
      decision: { action: 'continue', reason: '从缺口继续' } }).ok);
  } else if (route === 'user') {
    assert(model.send({ type: 'STOP' }).ok);
    assert(model.send({ type: 'SETTLE', intentId: predecessor }).ok);
    assert(model.send({ type: 'CONTINUE' }).ok);
  } else if (route === 'assistance') {
    const result = { requestId: 'help-source', resultId: 'help-result', fence: model.work, status: 'partial', answer: '已读取首页' };
    assert(model.send({ type: 'RECORD_RESULT', workId: predecessor, ...result }).ok);
    assert(model.send({ type: 'HELP_RESULT', ...result }).ok);
  } else if (route === 'assistance failed') {
    assert(model.send({ type: 'WORK_FAILED', intentId: predecessor, fence: model.work,
      reason: '未能提交完整核查', transient: false, resultUncertain: false }).ok);
    assert.equal(model.c.assists[0]?.status, 'failed');
  } else {
    assert(model.send({ type: 'SETTLE', intentId: predecessor }).ok);
    assert(model.send({ type: 'HANDOFF', owner: 'B' }).ok);
  }
  claimNext(model, 'owner');
  assert.notEqual(model.work.id, predecessor);
  const before = model.c.usage.ordinary;

  assert(requestPageOperation(model, { type: 'readEvidence', stream: 'stdout', sourceOperationId: capture }, 'previous-page').ok);
  assert.equal(settle(model, 'previous-page').code, 'EVIDENCE_PAGE_ALREADY_READ');
  assert.equal(model.c.usage.ordinary, before);
  assert(requestPageOperation(model, nextPage, 'successor-second').ok);
  assert.equal(operation(current(model), 'successor-second').action.cursor, first.data.nextCursor);
  assert.equal(settle(model, 'successor-second').data.offset, 4_000);
  assert(requestPageOperation(model, nextPage, 'successor-third').ok);
  assert.equal(settle(model, 'successor-third').data.offset, 8_000);
  assert(requestPageOperation(model, nextPage, 'successor-eof').ok);
  assert.equal(settle(model, 'successor-eof').code, 'EVIDENCE_READ_COMPLETE');
  assert.equal(model.c.usage.ordinary - before, 2);
}

function verifyLimitedHandoff() {
  const model = modelWithCapture('x'.repeat(92_000));
  const oldPages: string[] = [];
  const pageCount = 23;
  for (let index = 0; index < pageCount; index++) {
    const id = `previous-page-${index}`;
    assert(requestPageOperation(model, nextPage, id).ok);
    assert.equal(settle(model, id).code, 'EVIDENCE_PAGE');
    oldPages.push(id);
  }
  assert(model.send({ type: 'SETTLE', intentId: model.work.id }).ok);
  assert(model.send({ type: 'HANDOFF', owner: 'B' }).ok);
  claimNext(model, 'owner');
  const inherited = inheritedEvidencePages(model.c, model.work);
  const material = inherited.map(savedEvidencePageForModel);
  assert(inherited.length > 0 && inherited.length < pageCount);
  assert(JSON.stringify(material).length <= savedContextTextLimit);
  assert.deepEqual(inherited.map(op => op.id), oldPages.slice(0, inherited.length));

  const before = model.c.usage.ordinary;
  assert(requestPageOperation(model, nextPage, 'first-omitted-page').ok);
  const page = settle(model, 'first-omitted-page');
  assert.equal(page.code, 'EVIDENCE_PAGE');
  assert.equal(page.data.offset, material.at(-1)?.end);
  assert.equal(model.c.usage.ordinary - before, 1);
}

function verifySourceAuthorization() {
  const model = delegatedEvidence(false);
  const before = model.c.usage.ordinary;
  assert.equal(requestPageOperation(model, { ...nextPage, sourceOperationId: 'owner-source' }, 'forbidden').code, 'EVIDENCE_UNAVAILABLE');
  assert.equal(model.c.usage.ordinary, before);
}


function verifyStrictFieldsAndStop() {
  const model = modelWithCapture();
  // Model a malformed wire request at the runtime validation boundary.
  const mixed = { ...nextPage, cursor: null } as unknown as LocalAction;
  assert.equal(model.send({ type: 'LOCAL_REQUEST', ...localRequest(model, 'mixed', mixed) }).code, 'INVALID_LOCAL_REQUEST');
  const before = model.c.usage.ordinary;
  const pending = localRequest(model, 'stopped', nextPage);
  assert(model.send({ type: 'LOCAL_REQUEST', ...pending }).ok);
  assert(model.send({ type: 'STOP' }).ok);
  assert.equal(model.send({ type: 'LOCAL_CLAIM', ...pending, sessionId: 'stopped', leaseAvailable: true }).ok, false);
  assert.equal(model.c.usage.ordinary, before);
  assert.equal(operation(current(model), 'stopped').item.result, undefined);
}

export function verifyEvidenceContinuation() {
  verifyPagesAndEof();
  verifySavedPositionAfterRecovery();
  verifySuccessorPosition('coordination');
  verifySuccessorPosition('user');
  verifySuccessorPosition('assistance');
  verifySuccessorPosition('assistance failed');
  verifySuccessorPosition('ownership change');
  verifyLimitedHandoff();
  verifySourceAuthorization();
  verifyStrictFieldsAndStop();
}

if (import.meta.main) {
  verifyEvidenceContinuation();
  console.log('Evidence continuation model gate: host-selected pages, saved EOF, immutable recovery and source authorization.');
}
