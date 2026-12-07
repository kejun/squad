import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { partitionReadPathProblem } from '../src/task/read-prerequisite.js';
import { nextToolCallId } from '../src/task/tool-loop.js';
import { toolLoopInputKey } from '../src/tool-loop-fingerprint.js';
import { CapacityModel } from './map-capacity-model-fixture.js';
import type { Intent } from '../src/types.js';

export function webReadPrerequisiteModelGate() {
  const model = new CapacityModel(input => { input.config.limits.workTimeoutMs = 120_000; });
  model.claim(); model.consume();
  assert(model.interpret().ok);
  const start = (candidate: Intent | undefined = model.pending('assistance')[0]) => {
    assert(candidate);
    const claim = model.send({ type: 'CLAIM', intentId: candidate.id });
    assert(claim.ok, claim.code);
    return structuredClone(model.context.intents.find(work => work.id === candidate.id)!);
  };
  const lookup = start();
  const other = start();
  const key = `web_search:${'a'.repeat(64)}`;
  const directKey = `web_fetch:${'b'.repeat(64)}`;
  const callId = nextToolCallId(lookup);
  const requestId = `request:${lookup.id}:${lookup.attempt}:web_search:1`;
  const envelope = { intentId: lookup.id, attempt: lookup.attempt, fence: lookup };
  const webRequest = { type: 'web_search', input: { query: '纯模型检查', limit: 5 } } as const;

  assert(model.send({ ...envelope, type: 'ADMIT_TOOL_CALL', callId,
    call: { fingerprint: toolLoopInputKey(webRequest.type, webRequest.input)!, readOnly: true, exploratory: true } }).ok);
  const consumed = { ...envelope, type: 'CONSUME', id: requestId, capability: 'web_search', webRoute: 'c'.repeat(64) } as const;
  assert(model.send(consumed).ok);
  const observation = { digest: 'd'.repeat(64), useful: false, managedFailure: true,
    webPrerequisite: { key, kind: 'rate_limited', retryAfterMs: 45_000, operationId: requestId, webRequest } } as const;
  const forged = model.send({ ...envelope, type: 'OBSERVE_TOOL_CALL', callId,
    observation: { ...observation, webPrerequisite: { ...observation.webPrerequisite, operationId: requestId.replace(/1$/, '2') } } });
  assert.equal(forged.code, 'INVALID_TOOL_OBSERVATION');
  assert.equal(partitionReadPathProblem(model.context, other, key, model.sequence), null);

  assert(model.send({ ...envelope, type: 'OBSERVE_TOOL_CALL', callId, observation }).ok);
  const retryAt = model.sequence + 45_000;
  const used = model.context.usage.ordinary;
  assert(partitionReadPathProblem(model.context, other, key, retryAt - 1));
  assert.equal(partitionReadPathProblem(model.context, other, directKey, retryAt - 1), null);
  assert(model.send({ ...envelope, type: 'READ_PREREQUISITE_DEFER', key }).ok);
  assert(model.send({ type: 'RECOVER', config: model.context.config }).ok);
  assert.equal(model.context.usage.ordinary, used);
  assert(partitionReadPathProblem(model.context, lookup, key, retryAt - 1));

  model.sequence = retryAt - 1;
  const probe = start(model.pending('assistance').find(work => work.id === lookup.id));
  assert.deepEqual(probe.readPrerequisiteRetry?.webRequest, webRequest);
  const probeRequest = { type: 'CONSUME', capability: 'web_search', id: `request:${probe.id}:${probe.attempt}:web_search:1`,
    webRoute: 'c'.repeat(64), intentId: probe.id, attempt: probe.attempt, fence: probe } as const;
  assert(model.send(probeRequest).ok);
  const beforeRestart = structuredClone(model.context.usage);
  assert(model.send({ type: 'RECOVER', config: model.context.config }).ok);
  assert.deepEqual(model.context.usage, beforeRestart);
  assert.equal(model.context.discussion?.mapReduce?.scheduling?.readPrerequisites?.find(item => item.key === key)?.status, 'exhausted');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) webReadPrerequisiteModelGate();
