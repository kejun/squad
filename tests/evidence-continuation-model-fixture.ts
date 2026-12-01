import assert from 'node:assert/strict';
import { readSavedEvidence } from '../src/evidence-reader.js';
import type { LocalAction } from '../src/local-operation.js';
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

function modelWithCapture() {
  const model = new LocalModel();
  assert(requestPageOperation(model, { type: 'runCli', executable: 'node', args: ['read.js'] }, capture).ok);
  settlePageOperation(model, capture, { ok: true, code: 'succeeded', data: { stdout: body, truncated: false } });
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

function verifySourceAuthorization() {
  const model = delegatedEvidence(false);
  const before = model.c.usage.ordinary;
  assert.equal(requestPageOperation(model, { ...nextPage, sourceOperationId: 'owner-source' }, 'forbidden').code, 'EVIDENCE_UNAVAILABLE');
  assert.equal(model.c.usage.ordinary, before);
}


function verifyStrictFieldsAndStop() {
  const model = modelWithCapture();
  assert.equal(model.send({ type: 'LOCAL_REQUEST', ...localRequest(model, 'mixed', { ...nextPage, cursor: null }) }).code, 'INVALID_LOCAL_REQUEST');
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
  verifySourceAuthorization();
  verifyStrictFieldsAndStop();
}

if (import.meta.main) {
  verifyEvidenceContinuation();
  console.log('Evidence continuation model gate: host-selected pages, saved EOF, immutable recovery and source authorization.');
}
