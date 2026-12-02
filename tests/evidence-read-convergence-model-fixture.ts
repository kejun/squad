import assert from 'node:assert/strict';
import { readSavedEvidence, workspaceTextReceipt } from '../src/evidence-reader.js';
import { unreadEvidenceAlternative } from '../src/task/evidence.js';
import { resolveLocalResourcePolicy } from '../src/local-resource-policy.js';
import { readExplorationLimit, readFinalizationReason, readStallMs } from '../src/task/read-progress.js';
import { readFinalizationWake } from '../src/task/scheduling.js';
import { taskPhase } from '../src/task.machine.js';
import type { HostApproval, LocalAction, LocalToolResult } from '../src/local-operation.js';
import { requestPageOperation, settlePageOperation } from './evidence-pagination-model-fixture.js';
import { LocalModel } from './local-model-fixture.js';

function model() {
  return new LocalModel(input => {
    Object.assign(input.config.limits, { ordinary: Number.MAX_SAFE_INTEGER, workTimeoutMs: 600_000 });
  });
}

function current(m: LocalModel) { return m.c.intents.find(work => work.id === m.work.id)!; }

function delegate(m: LocalModel, refs: string[] = [], requestId = 'inspect') {
  assert(m.send({ type: 'HELP', workId: m.work.id, fence: m.work, caller: 'A', target: 'B', requestId,
    question: '核对已分配资料', expected: '证据和缺口', refs }).ok);
  const helper = m.c.intents.at(-1)!;
  assert(m.send({ type: 'CLAIM', intentId: helper.id }).ok);
  m.work = m.c.intents.find(work => work.id === helper.id)!;
  assert.equal(taskPhase(m.snapshot), 'waitingAssistance');
}

function command(m: LocalModel, id: string, executable: string, stdout: string, truncated = false) {
  assert(requestPageOperation(m, { type: 'runCli', executable, args: [] }, id).ok);
  settlePageOperation(m, id, { ok: true, code: 'succeeded', data: { stdout, truncated } });
}

function page(m: LocalModel, id: string, sourceOperationId: string, cursor?: string): LocalToolResult {
  const action = { type: 'readEvidence', sourceOperationId, stream: 'stdout', ...(cursor ? { cursor } : {}) } as const;
  assert(requestPageOperation(m, action, id).ok);
  const result = readSavedEvidence(m.c, current(m), action);
  settlePageOperation(m, id, result);
  return result;
}

function reserve(m: LocalModel, readFinalization?: true) {
  const work = current(m);
  return m.send({ type: 'CONSUME', intentId: work.id, attempt: work.attempt, fence: work, readFinalization });
}

function close(m: LocalModel) {
  const work = current(m);
  return m.send({ type: 'BEGIN_READ_FINALIZATION', intentId: work.id, attempt: work.attempt, fence: work });
}

function handoff(m: LocalModel, requestId: string) {
  const work = current(m), resultId = `result:${work.id}`;
  const result = { requestId, resultId, status: 'partial', answer: '已读保存范围，原文仍待核验。', fence: work };
  assert(m.send({ ...result, type: 'RECORD_RESULT', workId: work.id, attempt: work.attempt }).ok);
  assert.equal(m.c.results.find(item => item.resultId === resultId)?.status, 'partial');
  assert(m.send({ ...result, type: 'HELP_RESULT' }).ok);
  const pending = m.c.intents.filter(item => item.kind === 'owner' && item.status === 'pending');
  assert.equal(pending.length, 1);
  assert.equal(taskPhase(m.snapshot), 'running');
  return pending[0]!;
}

// One captured range can complete its assigned snapshot without establishing original source completeness.
{
  const m = model();
  command(m, 'assigned', 'reader', '已保存资料', true);
  delegate(m, ['assigned']);
  const result = page(m, 'read-assigned', 'assigned');
  assert.equal(result.data.nextCursor, null);
  assert.equal((result.data.evidence as { completeness: string }).completeness, 'truncated');
  assert.equal(readFinalizationReason(current(m), m.at), 'coverageComplete');
  assert(close(m).ok);
  const finalization = structuredClone(current(m).readProgress!.finalization);
  m.at++;
  assert(close(m).ok);
  assert.deepEqual(current(m).readProgress!.finalization, finalization);
  assert.equal(reserve(m).code, 'READ_FINALIZATION_REQUIRED');
  assert(reserve(m, true).ok);
  assert.equal(reserve(m, true).code, 'READ_FINALIZATION_UNAVAILABLE');
  assert.equal(m.send({ type: 'REGENERATE_MODEL_OUTPUT', intentId: m.work.id, issue: 'invalid_json' }).code, 'READ_FINALIZATION_REQUIRED');
  assert.equal(m.send({ type: 'LOCAL_REQUEST', intentId: m.work.id, operationId: 'late-tool', namespace: 'c'.repeat(64),
    requestHash: 'a'.repeat(64), action: { type: 'readEvidence', sourceOperationId: 'assigned', stream: 'stdout' },
    parentAttempt: m.work.attempt, messages: [], fence: m.work }).code, 'READ_FINALIZATION_REQUIRED');

  // The LocalModel persists and rehydrates after every event; host recovery must not buy another final call.
  assert(m.send({ type: 'RECOVER', config: m.c.config }).ok);
  assert(current(m).readProgress?.finalization?.requestUsed);
  const charged = m.c.usage.ordinary;
  assert(m.send({ type: 'CLAIM', intentId: m.work.id }).ok);
  assert.equal(m.c.usage.ordinary, charged);
  assert.equal(reserve(m, true).code, 'READ_FINALIZATION_UNAVAILABLE');
  assert(m.send({ type: 'STOP' }).ok);
  assert(!m.send({ type: 'RECORD_RESULT', workId: m.work.id, requestId: 'inspect', resultId: 'after-stop',
    status: 'partial', answer: '已有证据', fence: m.work }).ok);
  assert.equal(m.c.results.length, 0);
}

// A restored, unused closeout keeps its single authorized synthesis after the old stage timer elapsed.
{
  const m = model();
  command(m, 'legacy-closeout-source', 'reader', '已保存资料');
  delegate(m, ['legacy-closeout-source']);
  page(m, 'legacy-closeout-page', 'legacy-closeout-source');
  assert(close(m).ok);
  const oldStageDeadline = m.at + 30_000;
  Object.assign(current(m).readProgress!.finalization!, { deadline: oldStageDeadline });
  m.at = oldStageDeadline + 1;
  assert(m.send({ type: 'RECOVER', config: m.c.config }).ok);
  assert(m.send({ type: 'CLAIM', intentId: m.work.id }).ok);
  const before = m.c.usage.ordinary;
  const authorized = reserve(m, true);
  assert(authorized.ok, authorized.code);
  assert.equal(m.c.usage.ordinary - before, 1);
  assert.equal(reserve(m, true).code, 'READ_FINALIZATION_UNAVAILABLE');
  m.at = current(m).deadline!;
  assert.equal(reserve(m, true).code, 'WORK_EXPIRED');
}

// Captured content identity survives different operation IDs and intervening opaque command routes.
{
  const m = model(); delegate(m);
  for (let index = 0; index < 3; index++) {
    command(m, `tail-${index}`, 'tail', '固定的 25 行');
    if (index < 2) command(m, `awk-${index}`, 'awk', '');
  }
  assert.equal(readFinalizationReason(current(m), m.at), 'duplicateRead');
  assert(close(m).ok);
  handoff(m, 'inspect');
}

// Reordering the same trusted set or creating a new help identity cannot buy another exploration.
{
  const m = model();
  for (const id of ['source-a', 'source-b', 'source-c']) command(m, id, 'reader', `captured ${id}`);
  delegate(m, ['source-a', 'source-b']);
  page(m, 'page-a', 'source-a');
  page(m, 'page-b', 'source-b');
  assert(close(m).ok);
  m.work = handoff(m, 'inspect');
  assert(m.send({ type: 'CLAIM', intentId: m.work.id }).ok);
  m.work = current(m);
  const before = m.c.usage.ordinary;
  delegate(m, ['source-b', 'source-a'], 'same-scope');
  assert(current(m).readProgress?.finalization?.requestUsed);
  assert.equal(m.c.usage.ordinary, before);
  assert.equal(reserve(m, true).code, 'READ_FINALIZATION_UNAVAILABLE');
  m.work = handoff(m, 'same-scope');
  assert(m.send({ type: 'CLAIM', intentId: m.work.id }).ok);
  m.work = current(m);
  delegate(m, ['source-c'], 'new-scope');
  assert.equal(current(m).readProgress?.finalization, undefined);
  assert(page(m, 'page-c', 'source-c').ok);
  handoff(m, 'new-scope');
  assert(m.send({ type: 'RETRY_ASSISTANCE', requestId: 'inspect', text: '重新核查同一已分配范围' }).ok);
  const manual = m.c.intents.at(-1)!;
  assert.equal(manual.kind, 'assistance');
  assert.deepEqual(manual.evidenceRefs, ['source-a', 'source-b']);
  assert.equal(manual.readProgress?.finalization, undefined);
}

// A new saved range or capture renews the allowance. A duplicate capture only advances on an unread range.
{
  const m = model();
  command(m, 'first-capture', 'reader', 'a'.repeat(8001));
  const first = page(m, 'first-page', 'first-capture');
  assert.equal(current(m).readProgress!.operationsWithoutProgress, 0);
  m.at += 10;
  assert(reserve(m).ok);
  const second = page(m, 'second-page', 'first-capture', String(first.data.nextCursor));
  assert(second.ok);
  assert.equal(current(m).readProgress!.lastAdvancedAt, m.at);
  assert.equal(current(m).readProgress!.operationsWithoutProgress, 0);
  m.at += 10;
  command(m, 'replacement-capture', 'reader', 'b'.repeat(8001));
  page(m, 'replacement-page', 'replacement-capture');
  assert.equal(current(m).readProgress!.lastAdvancedAt, m.at);
  assert.equal(current(m).readProgress!.advances, 3);
  m.at += 10;
  command(m, 'duplicate-capture', 'again', 'b'.repeat(8001));
  const duplicate = page(m, 'duplicate-page', 'duplicate-capture');
  assert(duplicate.ok);
  assert.equal(current(m).readProgress!.advances, 3);
  for (let index = 1; index < readExplorationLimit - 2; index++) command(m, `no-page-${index}`, 'reader', '');
  assert.equal(current(m).readProgress!.operationsWithoutProgress, readExplorationLimit - 1);
  page(m, 'duplicate-new-page', 'duplicate-capture', String(duplicate.data.nextCursor));
  assert.equal(current(m).readProgress!.advances, 4);
  assert.equal(current(m).readProgress!.operationsWithoutProgress, 0);
  assert.equal(readFinalizationReason(current(m), m.at), undefined);
}

// The first successful claim counts even if the new operation returns a duplicate body.
// A pending operation at the threshold can still be approved and reclaimed after recovery.
{
  const m = model();
  command(m, 'initial-source', 'reader', '已有资料');
  page(m, 'initial-page', 'initial-source');
  const oldProgress = current(m).readProgress!;
  delete oldProgress.operationsWithoutProgress;
  Object.assign(oldProgress, { reservations: readExplorationLimit });
  assert(reserve(m).ok, 'A mixed old-format reservation count cannot close the new operation counter');
  for (let count = 1; count < readExplorationLimit; count++) {
    assert(reserve(m).ok);
    command(m, `duplicate-${count}`, 'reader', '同一正文');
    assert.equal(current(m).readProgress?.operationsWithoutProgress, count);
  }

  const reason = '读取宿主已授权资料';
  assert(m.request({ type: 'runCli', executable: 'reader', execution: 'host', reason, args: [] }).ok);
  assert.equal(m.claim(false).code, 'WORKSPACE_BUSY');
  assert.equal(current(m).readProgress?.operationsWithoutProgress, readExplorationLimit - 1);
  assert(m.claim().ok);
  assert.equal(current(m).readProgress?.operationsWithoutProgress, readExplorationLimit);
  assert.equal(close(m).code, 'LOCAL_OPERATION_PENDING');
  assert.equal(readFinalizationWake(m.c, current(m), m.at), undefined);
  const approval: HostApproval = { id: 'limit-approval', digest: 'a'.repeat(64), status: 'pending', expiresAt: 200_000,
    plan: { executable: '/bin/reader', cwd: '/task', args: [], reason, host: 'test-host', account: 'test-user',
      workspaceRevision: 'b'.repeat(64), executableHash: 'c'.repeat(64), environmentHash: 'd'.repeat(64) } };
  assert(m.send({ type: 'LOCAL_APPROVAL_REQUIRED', intentId: m.work.id, operationId: 'op1', sessionId: 'session1', approval, fence: m.work }).ok);
  assert(m.send({ type: 'RECOVER', config: m.c.config }).ok);
  m.at += readStallMs + 1;
  const pending = current(m).localOperations!.at(-1)!;
  assert.equal(pending.status, 'awaitingApproval');
  assert(m.send({ type: 'LOCAL_APPROVAL_DECISION', intentId: m.work.id, operationId: pending.id,
    approvalId: pending.approval!.id, decision: 'approve', fence: m.work }).ok);
  assert(m.send({ type: 'CLAIM', intentId: m.work.id }).ok);
  m.work = current(m);
  assert(m.claim().ok);
  assert.equal(current(m).localOperations!.at(-1)!.attempt, 2);
  assert.equal(current(m).readProgress?.operationsWithoutProgress, readExplorationLimit);
  assert(m.started().ok);
  assert(m.result().ok);
  assert.equal(current(m).localOperations!.at(-1)!.status, 'succeeded');
  assert.equal(reserve(m).code, 'READ_FINALIZATION_REQUIRED');
  assert.equal(m.request().code, 'READ_FINALIZATION_REQUIRED');
  assert.equal(readFinalizationReason(current(m), m.at), 'coverageStalled');
  assert(close(m).ok);
}

// An authorized handed-off page contributes to coverage without advancing the new work.
{
  const m = model();
  command(m, 'handoff-capture', 'reader', 'a'.repeat(4_001));
  const initial = page(m, 'handoff-first-page', 'handoff-capture');
  delegate(m, ['handoff-capture']);
  command(m, 'repeated-capture', 'again', 'a'.repeat(4_001));
  assert(page(m, 'repeated-first-page', 'repeated-capture').ok);
  assert.equal(current(m).readProgress?.advances, undefined);
  assert(page(m, 'handoff-last-page', 'handoff-capture', String(initial.data.nextCursor)).ok);
  assert.equal(current(m).readProgress?.advances, 1);
  assert.equal(readFinalizationReason(current(m), m.at), 'coverageComplete');
}

// Workspace capture age schedules a durable close while keeping ordinary scheduler custody intact.
{
  const m = model(); delegate(m);
  const work = current(m);
  const action: LocalAction = { type: 'readWorkspaceText', path: '.tmp/tail.txt', start: 0, end: 25 };
  const lease = resolveLocalResourcePolicy({ workspaceId: 'task-workspace', execution: 'sandbox',
    sandboxConfinesWorkspace: false, isolatedWork: false, action: 'readWorkspaceText' });
  assert(lease.resourceLeases.every(item => item.mode === 'read'));
  const pending = { intentId: work.id, parentAttempt: work.attempt, fence: work, operationId: 'workspace' };
  const request = { ...pending, type: 'LOCAL_REQUEST', namespace: 'c'.repeat(64), requestHash: 'a'.repeat(64), action, messages: [], workspaceId: 'task-workspace' };
  assert.equal(m.send(request).code, 'INVALID_LOCAL_RESOURCES');
  assert(m.send({ ...request, resourceLeases: lease.resourceLeases, conflictKey: lease.conflictKey }).ok);
  assert.equal(readFinalizationWake(m.c, current(m), m.at), undefined);
  assert(m.send({ ...pending, type: 'LOCAL_CLAIM', leaseAvailable: true, sessionId: 'workspace' }).ok);
  settlePageOperation(m, 'workspace', { ok: true, code: 'WORKSPACE_TEXT_PAGE', data: {
    stdout: '固定范围', coverage: { sourceId: 'path', sourceVersion: 'digest', start: 0, end: 4, sourceComplete: true, totalCodePoints: 4, unit: 'codepoint' },
  } });
  const due = m.at + readStallMs;
  assert.equal(readFinalizationWake(m.c, current(m), m.at), due);
  m.at = due;
  assert.equal(readFinalizationReason(current(m), m.at), 'deadline');
  assert(close(m).ok);
  assert.equal(readFinalizationWake(m.c, current(m), m.at), undefined);
}

// An assigned derived suffix completes only its frozen span and retains the unknown prefix.
{
  const m = model();
  const workspaceId = 'suffix-workspace', path = '.tmp/partial.txt', operationId = 'captured-suffix';
  const plan = resolveLocalResourcePolicy({ workspaceId, execution: 'sandbox', sandboxConfinesWorkspace: false,
    isolatedWork: false, action: 'readWorkspaceText' });
  const base = { intentId: m.work.id, operationId, parentAttempt: m.work.attempt, fence: m.work };
  assert(m.send({ ...base, type: 'LOCAL_REQUEST', namespace: 'c'.repeat(64), requestHash: 'a'.repeat(64),
    action: { type: 'readWorkspaceText', path, start: 8000 }, messages: [], workspaceId, ...plan }).ok);
  assert(m.send({ ...base, type: 'LOCAL_CLAIM', sessionId: operationId, leaseAvailable: true }).ok);
  const firstPage = workspaceTextReceipt(operationId, 'a'.repeat(4_000) + '末尾', {
    sourceId: 'a'.repeat(64), sourceVersion: 'b'.repeat(64), path, start: 8_000, end: 12_002, totalCodePoints: 12_002,
    sourceComplete: false, atSourceEnd: true, nextStart: null,
  });
  settlePageOperation(m, operationId, firstPage);
  delegate(m, [operationId]);
  const saved = page(m, 'suffix-page', operationId, String(firstPage.data.nextCursor));
  assert.equal(saved.data.sourceComplete, false);
  assert.equal(saved.data.atSourceEnd, true);
  assert.equal((saved.data.coverage as { start: number }).start, 12_000);
  assert.equal(readFinalizationReason(current(m), m.at), 'coverageComplete');
}

// Re-reading a page twice establishes a source-local stall even with unverified CLI output between reads.
{
  const m = model();
  command(m, 'read-source-a', 'reader', '甲'.repeat(4_001));
  command(m, 'read-source-b', 'reader', '乙'.repeat(4_001));
  delegate(m, ['read-source-a', 'read-source-b']);
  assert.equal(page(m, 'read-a-first', 'read-source-a').code, 'EVIDENCE_PAGE');
  assert.equal(page(m, 'read-a-duplicate', 'read-source-a').code, 'EVIDENCE_PAGE_ALREADY_READ');
  command(m, 'unverified-stdout', 'reader', '另一个普通命令回显');
  assert.equal(page(m, 'read-a-duplicate-next', 'read-source-a').code, 'EVIDENCE_PAGE_ALREADY_READ');
  assert.deepEqual(current(m).readProgress?.evidencePageStall, { sourceOperationId: 'read-source-a', stream: 'stdout', count: 2 });
  assert.deepEqual(unreadEvidenceAlternative(m.c, current(m), 'read-source-a'),
    { type: 'readEvidence', sourceOperationId: 'read-source-b', stream: 'stdout', position: 'next' });
  assert.equal(page(m, 'read-b-first', 'read-source-b').code, 'EVIDENCE_PAGE');
  assert.equal(current(m).readProgress?.evidencePageStall, undefined);
}

// Crossing the read deadline rejects a new tool but accepts a valid result from admitted model work.
{
  const m = model();
  command(m, 'read-deadline-source', 'reader', '一次查读');
  page(m, 'read-deadline-page', 'read-deadline-source');
  assert(reserve(m).ok);
  m.at += readStallMs + 1;
  assert.equal(m.request().code, 'READ_FINALIZATION_REQUIRED');
  assert(close(m).ok);
  assert(m.send({ type: 'DELIVER', workId: m.work.id, fence: m.work, text: '合法答复', artifactIds: [] }).ok);
  assert.equal(m.c.candidate?.text, '合法答复');
  assert.equal(current(m).readProgress?.finalization?.requestUsed, false);
}

console.log('Evidence read convergence: coverage, duplicate feedback, authorized alternatives, deadlines, recovery and single final request passed.');
