import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readSavedEvidence, savedPage } from '../src/evidence-reader.js';
import type { LocalAction } from '../src/local-operation.js';
import { observeResourceAcquisition } from '../src/resource-acquisition.js';
import { requestPageOperation, settlePageOperation } from './evidence-pagination-model-fixture.js';
import { receiptModel, recordWebObservation } from './execution-receipts-model-fixture.js';
import { LocalModel } from './local-model-fixture.js';

export const aliasText = '已保存的出行资料 🧭。'.repeat(405);
export const aliasBoundaries = ['其他任务的回执', '旧目标的回执', '旧执行轮次的回执', '未分配的其他成员回执', '访问已被拒绝的回执', '对应多条回执'] as const;
export type AliasBoundary = typeof aliasBoundaries[number];
const read = (id: string): Extract<LocalAction, { type: 'readEvidence' }> => ({ type: 'readEvidence', sourceOperationId: id, stream: 'stdout' });
const claim = (m: LocalModel) => {
  const pending = m.c.intents.find(item => item.kind !== 'cancel' && item.status === 'pending')!;
  assert(m.send({ type: 'CLAIM', intentId: pending.id }).ok);
  m.work = m.c.intents.find(item => item.id === pending.id)!;
};

export function preparedAliasModel(boundary?: AliasBoundary) {
  const model = receiptModel(null);
  const denial = boundary === '访问已被拒绝的回执';
  if (boundary === '其他任务的回执') return { model, receipt: recordForeignObservation().receipt };
  const { reply, receipt } = recordWebObservation(model, { content: denial ? 'Access denied' : aliasText });
  assert.equal(reply.ok, true, reply.code);
  if (boundary === '未分配的其他成员回执') {
    assert(model.send({ type: 'HELP', workId: model.work.id, fence: model.work, caller: 'A', target: 'B', requestId: 'alias-help',
      question: '核对其他资料', expected: '保留自己的资料', refs: [] }).ok);
    claim(model);
  } else if (boundary === '旧执行轮次的回执') {
    assert(model.send({ type: 'STOP' }).ok);
    assert(model.send({ type: 'SETTLE', intentId: model.work.id }).ok);
    assert(model.send({ type: 'CONTINUE' }).ok);
    claim(model);
    assert.notEqual(model.c.epoch, receipt.epoch);
  } else if (boundary === '旧目标的回执') {
    assert(model.send({ type: 'USER_INPUT', text: '当前改为新目标', goal: { ...model.c.goal, text: '新目标' } }).ok);
    assert(model.send({ type: 'SETTLE', intentId: model.work.id }).ok);
    claim(model);
    assert.notEqual(model.c.goalVersion, receipt.goalVersion);
  } else if (boundary === '对应多条回执') {
    const second = observeResourceAcquisition({ ...receipt, id: `${receipt.id}:another`, executionSucceeded: true });
    assert(model.send({ type: 'RECORD_ACQUISITION', intentId: model.work.id, receipt: second, fence: model.work, attempt: model.work.attempt }).ok);
  }
  return { model, receipt };
}

function recordForeignObservation() {
  const other = new LocalModel(input => { input.taskId = 'other-task'; });
  const recorded = recordWebObservation(other, { content: aliasText });
  assert(recorded.reply.ok);
  return recorded;
}

export function readAliasModelPages({ model, receipt }: ReturnType<typeof preparedAliasModel>) {
  const before = model.c.usage.ordinary;
  const results = [read(receipt.operationId), read(receipt.id), { ...read(receipt.operationId), position: 'next' as const }].map((action, index) => {
    const id = `alias-page:${index}`;
    const permission = requestPageOperation(model, action, id);
    assert.equal(permission.code, 'OK');
    const work = model.c.intents.find(item => item.id === model.work.id)!;
    const operation = work.localOperations!.find(item => item.id === id)!;
    assert.equal(operation.action.type, 'readEvidence');
    assert.equal(operation.action.sourceOperationId, receipt.id);
    const result = readSavedEvidence(model.c, work, operation.action);
    settlePageOperation(model, id, result);
    return { result, action: operation.action };
  });
  return { ...{ model, receipt }, before, results };
}

export function assertAliasModelPages({ model, before, results, receipt }: ReturnType<typeof readAliasModelPages>) {
  const [first, repeated, second] = results.map(item => item.result);
  assert.equal(first!.code, 'EVIDENCE_PAGE');
  assert.equal((first!.data.evidence as { evidenceId: string }).evidenceId, receipt.id);
  assert.deepEqual(repeated, { ok: true, code: 'EVIDENCE_PAGE_ALREADY_READ', data: { ...Object.fromEntries(
    ['capturedContentHash', 'offset', 'end', 'atSavedBoundary', 'atSourceEnd', 'sourceComplete'].map(key => [key, first!.data[key]])),
    sourceOperationId: receipt.id, stream: 'stdout', nextUnreadCursor: first!.data.nextCursor, pageOperationId: 'alias-page:0' } });
  assert.equal(results[2]!.action.cursor, first!.data.nextCursor);
  assert.equal(second!.code, 'EVIDENCE_PAGE');
  assert.equal(`${first!.data.text}${second!.data.text}`, aliasText);
  assert.equal(second!.data.atSourceEnd, true);
  assert.equal(model.c.usage.ordinary - before, 2);
}

export function rejectAliasModelPage({ model, receipt }: ReturnType<typeof preparedAliasModel>) {
  const before = model.c.usage.ordinary;
  const permission = requestPageOperation(model, read(receipt.operationId), 'blocked-alias');
  return { model, receipt, permission, before };
}

export function assertAliasModelRejected({ model, permission, before }: ReturnType<typeof rejectAliasModelPage>) {
  assert.equal(permission.code, 'EVIDENCE_UNAVAILABLE');
  const queued = model.c.intents.find(work => work.id === model.work.id)?.localOperations?.find(op => op.id === 'blocked-alias');
  assert.equal(queued?.result, undefined);
  assert.equal(permission.detail.includes(aliasText.slice(0, 20)), false);
  assert.equal(model.c.usage.ordinary, before);
}

export function prepareLongCursorModel() {
  const model = receiptModel(null);
  const body = 'a'.repeat(1_000_000) + 'b'.repeat(4_000) + '最后一';
  const { reply, receipt } = recordWebObservation(model, { content: body });
  assert(reply.ok);
  const action = read(receipt.id);
  const first = savedPage(body, [receipt.id, 'stdout'], undefined, 'EVIDENCE', {});
  const key = String(first.data.nextCursor).split(':')[0];
  const priorCursor = `${key}:996000`;
  const priorPage = savedPage(body, [receipt.id, 'stdout'], priorCursor, 'EVIDENCE', {});
  assert(priorPage.ok);
  // Represent the last already-issued page without executing the preceding 249 reads.
  assert(requestPageOperation(model, { ...action, cursor: priorCursor }, 'prior-long-page').ok);
  settlePageOperation(model, 'prior-long-page', priorPage);
  const cursor = String(priorPage.data.nextCursor);
  assert.equal(cursor, `${key}:1000000`);
  return { model, action, cursor };
}

export function readLongCursorModel({ model, action, cursor }: ReturnType<typeof prepareLongCursorModel>) {
  const next = { ...action, cursor };
  assert(requestPageOperation(model, next, 'next-long-page').ok);
  const work = model.c.intents.find(item => item.id === model.work.id)!;
  const page = readSavedEvidence(model.c, work, next);
  settlePageOperation(model, 'next-long-page', page);
  const invalidKey = readSavedEvidence(model.c, work, { ...next, cursor: `${'f'.repeat(64)}:1000000` });
  const invalidOffset = readSavedEvidence(model.c, work, { ...next, cursor: cursor.replace(':1000000', ':1000001') });
  const invalidStream = readSavedEvidence(model.c, work, { ...next, stream: 'stderr' });
  return { page, invalidKey, invalidOffset, invalidStream };
}

export function assertLongCursorModel({ page, invalidKey, invalidOffset, invalidStream }: ReturnType<typeof readLongCursorModel>) {
  assert.equal(page.code, 'EVIDENCE_PAGE');
  assert.deepEqual([page.data.offset, page.data.end, page.data.text], [1_000_000, 1_004_000, 'b'.repeat(4_000)]);
  assert.equal(invalidKey.code, 'EVIDENCE_CURSOR_INVALID');
  assert.equal(invalidOffset.code, 'EVIDENCE_CURSOR_INVALID');
  assert.equal(invalidStream.code, 'EVIDENCE_CURSOR_INVALID');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertAliasModelPages(readAliasModelPages(preparedAliasModel()));
  for (const boundary of aliasBoundaries) assertAliasModelRejected(rejectAliasModelPage(preparedAliasModel(boundary)));
  assertLongCursorModel(readLongCursorModel(prepareLongCursorModel()));
  console.log('BT_L174 / BT_L175 / BT_L186 real XState with persisted snapshot round trips');
}
