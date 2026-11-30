import assert from 'node:assert/strict';
import { evidenceIndex } from '../src/task/evidence.js';
import type { LocalAction, LocalToolResult } from '../src/local-operation.js';
import { LocalModel } from './local-model-fixture.js';

type Read = Extract<LocalAction, { type: 'readEvidence' }>;
const command: LocalAction = { type: 'runCli', executable: 'node', args: ['read.js'] };

export function requestPageOperation(m: LocalModel, action: LocalAction, id: string) {
  const base = { intentId: m.work.id, operationId: id, parentAttempt: m.work.attempt, fence: m.work };
  assert(m.send({ ...base, type: 'LOCAL_REQUEST', action, namespace: 'c'.repeat(64), requestHash: 'a'.repeat(64), messages: [],
    ...(action.type === 'runCli' ? { workspaceId: 'project' } : {}) }).ok);
  return m.send({ ...base, type: 'LOCAL_CLAIM', sessionId: id, leaseAvailable: true });
}
export function settlePageOperation(m: LocalModel, id: string, result: LocalToolResult) {
  assert(m.send({ type: 'LOCAL_RESULT', intentId: m.work.id, operationId: id, sessionId: id, result, settled: true, effectsKnown: true }).ok);
}
export function recordedCommand(m: LocalModel, id: string) {
  assert(requestPageOperation(m, command, id).ok);
  settlePageOperation(m, id, { ok: true, code: 'succeeded', data: { stdout: id, stderr: '', truncated: false } });
}
export function delegatedEvidence(assigned: boolean) {
  const m = new LocalModel();
  recordedCommand(m, 'owner-source');
  assert(m.send({ type: 'HELP', workId: m.work.id, fence: m.work, caller: 'A', target: 'B', requestId: 'help',
    question: '核对资料', expected: '来源和结论', refs: assigned ? ['owner-source'] : [] }).ok);
  const helper = m.c.intents.at(-1)!;
  assert(m.send({ type: 'CLAIM', intentId: helper.id }).ok);
  m.work = m.c.intents.find(work => work.id === helper.id)!;
  recordedCommand(m, 'own-source');
  return m;
}
export function verifyVisibility(assigned: boolean) {
  const m = delegatedEvidence(assigned);
  const ids = evidenceIndex(m.c, m.work).map(item => item.evidenceId);
  assert.deepEqual(ids.sort(), (assigned ? ['owner-source', 'own-source'] : ['own-source']).sort());
  for (const [source, allowed] of [['own-source', true], ['owner-source', assigned], ['foreign-source', false]] as const) {
    const before = m.c.usage.ordinary;
    const action: Read = { type: 'readEvidence', sourceOperationId: source, stream: 'stdout' };
    const id = `read-${source}`;
    const claim = requestPageOperation(m, action, id);
    assert.equal(claim.code, allowed ? 'OK' : 'EVIDENCE_UNAVAILABLE');
    assert.equal(m.c.usage.ordinary - before, allowed ? 1 : 0);
    if (allowed) settlePageOperation(m, id, { ok: true, code: 'EVIDENCE_PAGE', data: { nextCursor: null } });
    else assert(m.send({ type: 'LOCAL_REJECTED', intentId: m.work.id, operationId: id, parentAttempt: m.work.attempt,
      result: { ok: false, code: claim.code, data: {} }, fence: m.work }).ok);
  }
}
export function verifyPagedCharges(stream: 'stdout' | 'stderr', duplicates: number) {
  const m = new LocalModel(); recordedCommand(m, 'source');
  const action: Read = { type: 'readEvidence', sourceOperationId: 'source', stream };
  const cursor = 'a'.repeat(64) + ':4000';
  for (const [i, continuation] of [undefined, ...Array<undefined>(duplicates).fill(undefined), cursor].entries()) {
    const before = m.c.usage.ordinary;
    const id = `page-${i}`;
    assert(requestPageOperation(m, { ...action, ...(continuation ? { cursor: continuation } : {}) }, id).ok);
    const newPage = i === 0 || continuation === cursor;
    assert.equal(m.c.usage.ordinary - before, newPage ? 1 : 0, `${stream} page ${i} duplicate count ${duplicates}`);
    settlePageOperation(m, id, { ok: true, code: newPage ? 'EVIDENCE_PAGE' : 'EVIDENCE_PAGE_ALREADY_READ', data: {
      text: '已保存正文', offset: continuation ? 4000 : 0, nextCursor: continuation ? null : cursor, atSavedBoundary: !!continuation } });
  }
  assert.equal(m.c.usage.retries, 0);
}

export function verifyReadClaimFence(fence: 'stop' | 'deadline') {
  const m = new LocalModel();
  recordedCommand(m, 'source');
  const action: Read = { type: 'readEvidence', sourceOperationId: 'source', stream: 'stdout' };
  assert(requestPageOperation(m, action, 'first').ok);
  settlePageOperation(m, 'first', { ok: true, code: 'EVIDENCE_PAGE', data: { text: 'source', nextCursor: null } });
  const before = m.c.usage.ordinary;
  assert(m.send({ type: 'LOCAL_REQUEST', intentId: m.work.id, operationId: 'op1', namespace: 'c'.repeat(64), requestHash: 'a'.repeat(64),
    action, parentAttempt: m.work.attempt, messages: [], fence: m.work }).ok);
  if (fence === 'stop') assert(m.send({ type: 'STOP' }).ok);
  else { assert(m.work.deadline !== null); m.at = m.work.deadline; }
  const claim = m.claim();
  assert.equal(claim.ok, false);
  assert.equal(m.c.usage.ordinary, before);
  assert.equal(m.c.intents[0]!.localOperations!.at(-1)!.result, undefined);
}
