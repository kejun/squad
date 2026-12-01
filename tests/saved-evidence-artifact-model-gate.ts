import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { evidenceArtifactSaveReady, type LocalAction } from '../src/local-operation.js';
import { observeResourceAcquisition, operationAcquisitionSnapshot, type HostAcquisition } from '../src/resource-acquisition.js';
import { LocalModel } from './local-model-fixture.js';

const text = '已核实的原文 ☘️\n第二行保留尾随字符。\n';
const hash = createHash('sha256').update(text).digest('hex');
const resource = { kind: 'document', service: 'fixture', namespace: 'shared', id: 'one' } as const;
const name = '原文.md';

function acquire(model: LocalModel, mode: 'complete' | 'failed' | 'truncated' | 'stdout') {
  assert(model.request().ok);
  assert(model.claim().ok);
  assert(model.started().ok);
  assert(model.result({ result: { ok: mode !== 'failed', code: mode === 'failed' ? 'failed' : 'succeeded',
    data: { stdout: text, truncated: mode === 'truncated', exitCode: mode === 'failed' ? 1 : 0 } } }).ok);
  const operation = model.op!;
  if (mode === 'stdout') return operation.id;
  const receipt: HostAcquisition = observeResourceAcquisition({ id: mode + ':acquisition', taskId: model.c.taskId,
    operationId: operation.id, workId: model.work.id, attempt: model.work.attempt, epoch: model.c.epoch, goalVersion: model.c.goalVersion,
    requestHash: operation.requestHash, source: 'runCli', requestedResource: resource, resource, documentId: resource.id,
    content: text, contentHash: hash, verifier: { id: 'fixture', version: '1' }, at: operation.finishedAt!,
    sourceSnapshot: operationAcquisitionSnapshot(operation), complete: mode !== 'truncated', executionSucceeded: mode !== 'failed' });
  assert(model.send({ type: 'RECORD_ACQUISITION', intentId: model.work.id, receipt }).ok);
  assert.equal(receipt.status, mode === 'complete' ? 'acquired' : mode === 'failed' ? 'unknown' : 'incomplete');
  return receipt.id;
}

function save(model: LocalModel, operationId: string, sourceEvidenceId: string, expectedContentHash = hash, stop = false) {
  const action: LocalAction = { type: 'saveEvidenceArtifact', sourceEvidenceId, expectedContentHash, name };
  const context = { intentId: model.work.id, operationId, fence: model.work };
  assert(model.send({ ...context, type: 'LOCAL_REQUEST', action, namespace: 'c'.repeat(64), requestHash: 'a'.repeat(64),
    parentAttempt: model.work.attempt, messages: [] }).ok);
  const sessionId = operationId + ':session';
  assert(model.send({ ...context, type: 'LOCAL_CLAIM', sessionId, parentAttempt: model.work.attempt, leaseAvailable: true }).ok);
  assert.equal(model.send({ ...context, type: 'LOCAL_STARTED', sessionId }).code, 'EVIDENCE_ARTIFACT_NO_PROCESS');
  if (stop) assert(model.send({ type: 'STOP' }).ok);
  const settlement = { ...context, type: 'LOCAL_RESULT', sessionId, settled: true, effectsKnown: true,
    result: { ok: true, code: evidenceArtifactSaveReady, data: {} } } as const;
  assert.equal(model.send({ ...settlement, result: { ...settlement.result, data: { stdout: 'forged text' } } }).code, 'INVALID_EVIDENCE_ARTIFACT_RESULT');
  assert(model.send(settlement).ok);
  assert.equal(model.send(settlement).code, 'LOCAL_SESSION_MISMATCH');
  return model.c.intents.find(item => item.id === model.work.id)?.localOperations?.find(op => op.id === operationId);
}

{
  const model = new LocalModel();
  const id = acquire(model, 'complete');
  const first = save(model, 'create', id);
  const duplicate = save(model, 'reuse', id);
  assert.equal(first?.result?.code, 'EVIDENCE_ARTIFACT_SAVED');
  assert.equal(duplicate?.result?.code, 'EVIDENCE_ARTIFACT_SAVED');
  assert.equal(first?.result?.data.reused, false);
  assert.equal(duplicate?.result?.data.reused, true);
  assert.equal(model.c.artifacts.length, 1);
  const artifact = model.c.artifacts[0]!;
  assert.deepEqual(duplicate?.result?.data.artifact, { id: artifact.id, name, sha256: hash });
  assert.deepEqual(artifact.sourceEvidence, { sourceEvidenceId: id, sourceOperationId: 'op1', contentHash: hash, capturedAt: model.at });
  assert.equal(artifact.content, text);
  assert.equal(JSON.stringify(first?.result).includes(text), false);
  assert.equal(model.c.publishedDelivery, undefined);
}

for (const mode of ['stdout', 'failed', 'truncated', 'wrongHash', 'otherTask'] as const) {
  const model = new LocalModel();
  const id = acquire(model, mode === 'wrongHash' || mode === 'otherTask' ? 'complete' : mode);
  const op = save(model, 'deny', mode === 'otherTask' ? 'another-task:acquisition' : id, mode === 'wrongHash' ? 'b'.repeat(64) : hash);
  assert.deepEqual(op?.result, { ok: false, code: 'EVIDENCE_ARTIFACT_SOURCE_UNAVAILABLE', data: {} });
  assert.deepEqual(model.c.artifacts, []);
}

{
  const model = new LocalModel();
  const id = acquire(model, 'complete');
  const action = { type: 'saveEvidenceArtifact', sourceEvidenceId: id, expectedContentHash: hash, name };
  const request = { type: 'LOCAL_REQUEST', intentId: model.work.id, operationId: 'out-of-scope', namespace: 'c'.repeat(64),
    requestHash: 'a'.repeat(64), parentAttempt: model.work.attempt, messages: [], fence: model.work };
  assert.equal(model.send({ ...request, action: { ...action, name: '../outside.md' } }).code, 'INVALID_LOCAL_REQUEST');
  assert.equal(model.send({ ...request, action, workspaceId: 'workspace:/outside' }).code, 'EVIDENCE_ARTIFACT_NOT_ALLOWED');
  assert(model.send({ type: 'HELP', workId: model.work.id, fence: model.work, caller: model.work.target, target: 'B', requestId: 'dependent',
    question: '检查现有证据', expected: '答复' }).ok);
  const assistant = model.c.intents.find(item => item.kind === 'assistance' && item.status === 'pending');
  assert(assistant);
  assert(model.send({ type: 'CLAIM', intentId: assistant.id }).ok);
  const claimed = model.c.intents.find(item => item.id === assistant.id)!;
  assert.equal(model.send({ ...request, action, intentId: claimed.id, fence: claimed, parentAttempt: claimed.attempt }).code, 'EVIDENCE_ARTIFACT_NOT_ALLOWED');
}

{
  const model = new LocalModel();
  const id = acquire(model, 'complete');
  const op = save(model, 'stopped', id, hash, true);
  assert.deepEqual(op?.result, { ok: false, code: 'cancelled', data: {} });
  assert(!model.c.artifacts.some(artifact => artifact.name === name));
  assert.equal(model.c.publishedDelivery, undefined);
}

console.log('BT_L151–153 saved original artifact XState gate passed through persisted snapshot round trips.');
