import assert from 'node:assert/strict';
import { readFinalizationReason } from '../src/task/read-progress.js';
import { nextToolCallId, type ToolLoopObservation } from '../src/task/tool-loop.js';
import { LocalModel } from './local-model-fixture.js';

const hash = (key: number) => key.toString(16).padStart(64, '0');

function toolModel() {
  const model = new LocalModel(input => {
    Object.assign(input.config.limits, { ordinary: Number.MAX_SAFE_INTEGER, workTimeoutMs: 600_000 });
  });
  const workId = model.work.id;
  const current = () => model.c.intents.find(work => work.id === workId)!;
  const event = () => ({ intentId: workId, attempt: current().attempt, fence: current() });
  const admit = (key: number, readOnly: boolean, callId = nextToolCallId(current()), exploratory = false) => ({ callId,
    result: model.send({ ...event(), type: 'ADMIT_TOOL_CALL', callId, call: { fingerprint: hash(key), readOnly, ...(exploratory ? { exploratory: true } : {}) } }) });
  const observe = (callId: string, observation: ToolLoopObservation, attempt = current().attempt) =>
    model.send({ ...event(), attempt, type: 'OBSERVE_TOOL_CALL', callId, observation });
  const run = (key: number, readOnly: boolean, observation: ToolLoopObservation = { digest: hash(key), useful: true }, exploratory = false) => {
    const admission = admit(key, readOnly, undefined, exploratory);
    assert.equal(admission.result.code, 'OK');
    assert.equal(observe(admission.callId, observation).code, 'OK');
  };
  const recover = () => {
    assert(model.send({ type: 'RECOVER', config: model.c.config }).ok);
    assert(model.send({ type: 'CLAIM', intentId: workId }).ok);
  };
  const close = () => model.send({ ...event(), type: 'BEGIN_READ_FINALIZATION' });
  const finalRequest = () => model.send({ ...event(), type: 'CONSUME', readFinalization: true });
  const reason = () => readFinalizationReason(current(), model.at);
  return { model, current, admit, observe, run, recover, close, finalRequest, reason };
}

for (const [readOnly, limit] of [[true, 2], [false, 3]] as const) {
  const work = toolModel();
  for (let index = 1; index <= limit; index++) {
    work.run(1, readOnly);
    assert.equal(work.reason(), index === limit ? 'toolCallRepeated' : undefined);
  }
  assert.equal(work.admit(2, readOnly).result.code, 'READ_FINALIZATION_REQUIRED');
  assert(work.close().ok);
  assert(work.finalRequest().ok);
  assert.equal(work.finalRequest().code, 'READ_FINALIZATION_UNAVAILABLE');
  work.recover();
  assert.equal(work.finalRequest().code, 'READ_FINALIZATION_UNAVAILABLE');
}

const managedFailure = { digest: hash(720), useful: false, managedFailure: true } as const;
const evidenceAlternate = { digest: hash(721), useful: false, evidenceAlternate: true } as const;
{
  const work = toolModel();
  const empty = { digest: hash(722), useful: false };
  work.run(31, true, empty);
  work.run(32, true, empty);
  work.run(31, true, empty);
  work.run(32, true, evidenceAlternate);
  assert.equal(work.reason(), undefined);
  assert.equal(work.current().toolLoop?.noProgress, 4);
  work.run(33, true, { digest: hash(723), useful: true, progress: true });
  assert.equal(work.current().toolLoop?.noProgress, 0);
}
{
  const work = toolModel();
  for (let index = 0; index < 7; index++) work.run(40 + index, true, { digest: hash(740 + index), useful: false });
  work.run(47, true, evidenceAlternate);
  assert.equal(work.reason(), 'toolCallStalled');
}
{
  const work = toolModel();
  const admitted = work.admit(21, true);
  assert(admitted.result.ok);
  assert.equal(work.observe(admitted.callId, { ...managedFailure, useful: true }).code, 'INVALID_TOOL_OBSERVATION');
  assert.equal(work.observe(admitted.callId, { ...managedFailure, progress: true }).code, 'INVALID_TOOL_OBSERVATION');
  assert(work.observe(admitted.callId, managedFailure).ok);
}

for (const readOnly of [true, false]) {
  const work = toolModel();
  const ordinary = work.model.c.usage.ordinary;
  for (let count = 1; count <= 8; count++) {
    work.run(21, readOnly, managedFailure);
    assert.equal(work.reason(), count === 8 ? 'toolCallStalled' : undefined);
    assert.equal(work.current().toolLoop?.noProgress, count);
    assert.equal(work.model.c.usage.ordinary, ordinary);
  }
  assert.equal(work.admit(21, readOnly).result.code, 'READ_FINALIZATION_REQUIRED');
}

{
  const work = toolModel();
  work.run(21, true);
  work.run(21, true, managedFailure);
  assert.equal(work.reason(), undefined);
  work.run(21, true);
  assert.equal(work.reason(), undefined);
  work.run(21, true);
  assert.equal(work.reason(), 'toolCallRepeated');
}

{
  const work = toolModel();
  for (let index = 0; index < 4; index++) {
    work.run(index % 2, true, managedFailure);
    assert.equal(work.reason(), index === 3 ? 'toolCallOscillation' : undefined);
  }
}

for (const period of [2, 3, 4]) {
  const work = toolModel();
  for (let index = 0; index < period * 2; index++) {
    work.run(index % period, index % period === 0, { digest: hash(index + 100), useful: true });
    assert.equal(work.reason(), index + 1 === period * 2 ? 'toolCallOscillation' : undefined);
  }
}

// An abandoned admission breaks the settled sequence wherever it intervenes.
for (const [pattern, readOnly, reason] of [
  [[1, 1], true, 'toolCallRepeated'],
  [[1, 1, 1], false, 'toolCallRepeated'],
  [[1, 2, 1, 2], true, 'toolCallOscillation'],
  [[1, 2, 3, 1, 2, 3], true, 'toolCallOscillation'],
  [[1, 2, 3, 4, 1, 2, 3, 4], true, 'toolCallOscillation'],
] as const) {
  for (let gap = 1; gap < pattern.length; gap++) {
    const work = toolModel();
    for (const [index, action] of pattern.entries()) {
      if (index === gap) {
        assert(work.admit(99, true).result.ok);
        work.recover();
        assert.equal(work.current().toolLoop?.noProgress, 1);
        assert.equal(work.current().toolLoop?.history.at(-1)?.observation, undefined);
      }
      work.run(action, readOnly, { digest: hash(1000 + index), useful: true });
      assert.equal(work.reason(), undefined);
    }
    for (const [index, action] of pattern.entries()) {
      work.run(action + 10, readOnly, { digest: hash(2000 + index), useful: true });
      assert.equal(work.reason(), index + 1 === pattern.length ? reason : undefined);
    }
  }
}

for (const variant of ['empty', 'exact', 'near'] as const) {
  const work = toolModel();
  const facts = hash(400);
  if (variant !== 'empty') work.run(0, true, { digest: hash(420), useful: true, similarity: { facts, vector: [[7, 50], [14, 1]] } });
  for (let index = 1; index <= 8; index++) {
    work.run(index, true, { digest: variant === 'exact' ? hash(420) : hash(500 + index), useful: variant !== 'empty',
      ...(variant === 'near' ? { similarity: { facts, vector: [[7, 50], [14, index + 1]] } } : {}) });
    assert.equal(work.current().toolLoop?.noProgress, index);
    assert.equal(work.reason(), index === 8 ? 'toolCallStalled' : undefined);
    assert(work.current().toolLoop!.history.length <= 8);
  }
}

for (const verifiedBeforeCutoff of [false, true]) {
  const work = toolModel();
  const invalid = { digest: hash(701), useful: false };
  for (let index = 1; index <= 7; index++) work.run(index, true, invalid);
  assert.equal(work.current().toolLoop?.noProgress, 7);
  if (verifiedBeforeCutoff) work.run(8, true, { digest: hash(702), useful: true, progress: true });
  work.run(9, true, invalid);
  assert.equal(work.current().toolLoop?.noProgress, verifiedBeforeCutoff ? 1 : 8);
  assert.equal(work.reason(), verifiedBeforeCutoff ? undefined : 'toolCallStalled');
  if (!verifiedBeforeCutoff) assert.equal(work.admit(10, true).result.code, 'READ_FINALIZATION_REQUIRED');
}

{
  const work = toolModel();
  work.run(1, true);
  work.run(1, true, { digest: hash(111), useful: true, progress: true });
  assert.equal(work.current().toolLoop?.noProgress, 0);
  assert.equal(work.reason(), undefined);
  work.run(1, true, { digest: hash(111), useful: true });
  assert.equal(work.current().toolLoop?.noProgress, 1);
  assert.equal(work.reason(), undefined);
  work.run(1, true, { digest: hash(112), useful: true, progress: true });
  for (let index = 2; index < 14; index++) {
    work.run(index, true, { digest: hash(index + 200), useful: true, similarity: { facts: hash(index + 300), vector: [[9, 50]] } });
    assert.equal(work.current().toolLoop?.noProgress, 0);
    assert.equal(work.reason(), undefined, 'identical tokens with different critical facts cannot prove a near repeat');
  }
}

{
  const work = toolModel();
  for (let count = 1; count <= 8; count++) {
    const first = work.admit(1, true);
    const oldAttempt = work.current().attempt;
    assert(first.result.ok);
    assert.equal(work.admit(1, true, first.callId).result.code, 'TOOL_CALL_PENDING');
    work.recover();
    assert.equal(work.observe(first.callId, { digest: hash(600), useful: true }, oldAttempt).code, 'STALE_ATTEMPT');
    assert.equal(work.current().toolLoop?.noProgress, count);
    assert.equal(work.reason(), count === 8 ? 'toolCallStalled' : undefined);
    assert.equal(work.current().toolLoop?.history.some(record => record.observation !== undefined), false);
  }
  assert(work.close().ok);
  assert(work.finalRequest().ok);
  assert(work.model.send({ type: 'STOP' }).ok);
  assert.equal(work.admit(9, true).result.code, 'STOPPED');
  assert.equal(work.observe(nextToolCallId(work.current()), { digest: hash(600), useful: true }).code, 'STOPPED');
}

for (const verifySource of [true, false]) {
  const work = toolModel();
  work.run(12, true, { digest: hash(801), useful: true }, true);
  work.run(12, true, { digest: hash(802), useful: true }, true);
  assert.equal(work.reason(), undefined, 'same search with new results can still lead to a source');
  assert.equal(work.current().toolLoop?.noProgress, 2);
  if (verifySource) {
    work.run(13, true, { digest: hash(803), useful: true, progress: true });
    assert.equal(work.current().toolLoop?.noProgress, 0);
    assert(work.admit(14, true).result.ok);
  } else {
    for (let index = 2; index < 8; index++) work.run(20 + index, true, { digest: hash(900 + index), useful: true }, true);
    assert.equal(work.reason(), 'toolCallStalled');
    assert.equal(work.admit(14, true).result.code, 'READ_FINALIZATION_REQUIRED');
    assert(work.close().ok);
    assert(work.finalRequest().ok);
    assert.equal(work.finalRequest().code, 'READ_FINALIZATION_UNAVAILABLE');
  }
}

for (const [first, available] of [['partial', true], ['failed', true], ['failed', false]] as const) {
  const model = new LocalModel(input => { if (!available) input.config.limits.ordinary = 1; });
  const work = model.work;
  const delivery = (owner: typeof work, incomplete: 'partial' | 'failed') => model.send({
    type: 'DELIVER', workId: owner.id, fence: owner, attempt: owner.attempt, text: '原文仍缺一份', artifactIds: [], incomplete,
  });
  assert(model.send({ type: 'CONSUME', intentId: work.id, fence: work }).ok);
  assert(delivery(work, first).ok);
  if (!available) {
    assert.equal(model.c.outcome, 'failed');
    assert.equal(model.c.reason, '原文仍缺一份');
    continue;
  }
  assert.equal(model.c.outcome, null);
  assert.equal(model.c.candidate?.text, first === 'partial' ? '原文仍缺一份' : undefined);
  const facilitator = model.c.intents.find(intent => intent.kind === 'facilitator' && intent.status === 'pending')!;
  assert.equal(facilitator.payload.reason, '原文仍缺一份');
  assert(model.send({ type: 'CLAIM', intentId: facilitator.id }).ok);
  assert(model.send({ type: 'COORDINATE', workId: facilitator.id, fence: facilitator,
    decision: { action: 'replan', reason: '网页需要认证', plan: '使用已获授权的读取器' } }).ok);
  const next = model.c.intents.find(intent => intent.kind === 'owner' && intent.status === 'pending')!;
  assert(model.send({ type: 'CLAIM', intentId: next.id }).ok);
  assert(delivery({ ...next, attempt: 1 }, 'partial').ok);
  assert.equal(model.c.outcome, 'partial');
  assert.equal(model.c.intents.filter(intent => intent.kind === 'facilitator').length, 1);
}

console.log('Tool loop and incomplete delivery XState: repetition, exploration, verified progress, recovery, one final request and bounded coordination passed.');
