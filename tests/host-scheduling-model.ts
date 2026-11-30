import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { LocalModel } from './local-model-fixture.js';
import { ResilienceModel } from './task-resilience-model-fixture.js';
import { dedicatedReaderRegistration as reader } from './acquisition-reader-configuration-model-fixture.js';
import { observeCliAcquisitions } from '../src/acquisition-readers.js';
import { taskPhase } from '../src/task.machine.js';
import { handoffReady, nextTaskWake, pendingWork } from '../src/task/scheduling.js';
import { documentReadExhausted, documentReadTarget, exactDocumentReader, savedDocumentRead, unverifiedReadLimit } from '../src/task/document-read.js';
import type { LocalAction } from '../src/local-operation.js';

export function physicalWake(timeout: number, late: number) {
  const m = new LocalModel(i => { i.config.limits.workTimeoutMs = timeout; i.config.limits.progressIntervalMs = 60000; });
  assert(m.request().ok && m.claim().ok && m.started().ok);
  const at = m.work.deadline! + late, view = { phase: taskPhase(m.snapshot), context: m.c };
  const wake = nextTaskWake(view, m.c.config, at);
  assert(wake === null || wake > at);
  assert.equal(m.op!.status, 'running');
  assert(m.result().ok);
  assert.equal(nextTaskWake({ phase: taskPhase(m.snapshot), context: m.c }, m.c.config, at), m.work.deadline);
}

export function reviewWake(reverse: boolean) {
  const m = new ResilienceModel(i => { i.config.bots.push({ ...i.config.bots[1]!, id: 'C' }); });
  assert(m.send({ type: 'USER_INPUT', text: '并行核对', reviewTargets: ['B', 'C'], reviewParallel: true }).ok);
  const planner = m.claim('facilitator');
  assert(m.send({ type: 'COORDINATE', workId: planner.id, fence: planner, decision: { action: 'review', question: '核对',
    expected: '依据', reason: '并行' } }).ok);
  const members = [m.claim('assistance'), m.claim('assistance')];
  if (reverse) members.reverse();
  const record = (i: number) => { const w = members[i]!; assert(m.send({ type: 'RECORD_RESULT', workId: w.id,
    requestId: w.payload.requestId, resultId: w.id, status: 'success', answer: '依据', fence: w }).ok); };
  record(0);
  assert(!handoffReady(m.c, m.c.config));
  assert(nextTaskWake({ phase: m.phase, context: m.c }, m.c.config, m.at)! > m.at);
  record(1);
  assert(handoffReady(m.c, m.c.config));
  assert.equal(nextTaskWake({ phase: m.phase, context: m.c }, m.c.config, m.at), m.at);
}

const doc = { type: 'runCli', executable: reader.command, args: ['document', 'five'] } as const;
export function documentSelection(extra: string[]) {
  const m = new LocalModel(), action = { ...doc, args: [...doc.args] };
  assert(m.request(action).ok && m.claim().ok && m.started().ok);
  const result = { ok: true, code: 'succeeded', data: { stdout: JSON.stringify({ id: 'five', body: '固定正文' }), exitCode: 0, truncated: false } };
  assert(m.result({ result }).ok);
  const receipt = observeCliAcquisitions(m.work, m.op!, [reader], s => createHash('sha256').update(s).digest('hex'))[0]!;
  assert(m.send({ type: 'RECORD_ACQUISITION', intentId: m.work.id, receipt }).ok);
  assert.equal(savedDocumentRead(m.c, m.work, action, reader, 'project')?.id, m.op!.id);
  assert.equal(savedDocumentRead(m.c, m.work, action, { ...reader, version: 'changed' }, 'project'), undefined);
  assert.equal(savedDocumentRead(m.c, m.work, action, reader, 'other'), undefined);
  assert.equal(savedDocumentRead(m.c, m.work, action, reader, 'project', () => false), undefined);
  const pinned = { ...m.work, payload: { ...m.work.payload, resourceRequirements: [{ resource: receipt.resource, freshness: 'saved', contentHash: '0'.repeat(64) }] } };
  assert.equal(savedDocumentRead(m.c, pinned, action, reader, 'project'), undefined);
  const projection = new LocalModel(), projected = { ...action, args: [...action.args, ...extra] };
  assert(projection.request(projected).ok && projection.claim().ok && projection.started().ok && projection.result({ result }).ok);
  const partial = observeCliAcquisitions(projection.work, projection.op!, [reader], () => 'a'.repeat(64))[0]!;
  assert.equal(partial.complete, false);
  assert.notEqual(partial.status, 'acquired');
  assert.equal(exactDocumentReader([reader], { ...action, args: [...action.args, ...extra] }), undefined);
  assert.equal(exactDocumentReader([reader], { ...action, artifactPath: 'copy.md' }), undefined);
}

export function unverifiedWindows(offset: number, failed: boolean) {
  const url = 'https://example.org/docs/one';
  const m = new LocalModel(input => { input.goal.resourceRequirements = [{ resource: { kind: 'url', url }, freshness: 'current' }]; });
  const action = (n: number): Extract<LocalAction, { type: 'runCli' }> => ({ type: 'runCli', executable: 'yuque',
    args: ['show', 'doc', 'https://example.org/docs/one', '--window', String(offset + n)] });
  for (let i = 0; i < unverifiedReadLimit; i++) {
    assert(!documentReadExhausted(m.c, action(i), []));
    const id = 'read-' + i, sessionId = 'session-' + i, w = m.work;
    assert(m.send({ type: 'LOCAL_REQUEST', intentId: w.id, operationId: id, namespace: 'c'.repeat(64), requestHash: 'a'.repeat(64),
      action: action(i), parentAttempt: w.attempt, messages: [], workspaceId: 'project', fence: w }).ok);
    const claim = m.send({ type: 'LOCAL_CLAIM', intentId: w.id, operationId: id, sessionId, fence: w, parentAttempt: w.attempt, leaseAvailable: true });
    assert(claim.ok, claim.code);
    assert(m.send({ type: 'LOCAL_STARTED', intentId: w.id, operationId: id, sessionId }).ok);
    assert(m.send({ type: 'LOCAL_RESULT', intentId: w.id, operationId: id, sessionId, settled: true, effectsKnown: true,
      result: { ok: !failed, code: failed ? 'failed' : 'succeeded', data: { stdout: '片段' + i, exitCode: failed ? 1 : 0, truncated: false } } }).ok);
  }
  assert(documentReadExhausted(m.c, action(99), []));
  const wrapper = { ...action(0), executable: 'node', args: ['-e', 'execFileSync("yuque",["show","doc","' + url + '"]).toString().slice(0,2500)'] };
  assert(documentReadExhausted(m.c, wrapper, []));
  assert(!documentReadTarget(m.c.goal, { ...action(0), args: ['update', 'doc', url] }, []));
  assert(!documentReadTarget(m.c.goal, { ...wrapper, args: ['-e', 'writeFile("note", "' + url + '")'] }, []));
  const fullReader = { ...reader, command: 'yuque', argsPrefix: ['show', 'doc'], resource: { kind: 'url-argument' as const, index: 2 } };
  assert(!documentReadExhausted(m.c, { ...action(0), args: ['show', 'doc', url] }, [fullReader]));
  assert(documentReadExhausted(m.c, action(99), [fullReader]));
  assert(!documentReadExhausted(m.c, { ...action(0), args: ['show', 'doc', 'https://example.org/docs/two'] }, []));
}

export function endedWake() {
  const m = new LocalModel();
  assert(m.send({ type: 'STOP' }).ok);
  const cancel = m.c.intents.find(w => w.kind === 'cancel' && w.status === 'pending')!;
  assert(pendingWork({ phase: taskPhase(m.snapshot), context: m.c }, m.c.config).some(w => w.id === cancel.id));
}
