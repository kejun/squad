import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { taskPhase } from '../src/task.machine.js';
import { modelNetworkNeedsSweep } from '../src/task/model-network.js';
import { nextTaskWake, pendingWork } from '../src/task/scheduling.js';
import type { Intent, TaskInput } from '../src/types.js';
import { LocalModel } from './local-model-fixture.js';
import { ResilientPartitionModel } from './partition-resilience-model-fixture.js';

export function recoveryConfiguration(input: TaskInput) {
  input.config.models = { default: 'fixture', services: { fixture: { baseUrl: 'https://model.example/v1', model: 'fixture' } } };
  input.config.limits.workTimeoutMs = 300_000;
  input.config.limits.retries = 12;
}

function current(model: LocalModel, id = model.work.id): Intent {
  return model.c.intents.find(work => work.id === id)!;
}

function failOwner(model: LocalModel) {
  const work = current(model);
  assert(model.send({ type: 'MODEL_NETWORK_WAIT', intentId: work.id, attempt: work.attempt, fence: work,
    stage: 'request', code: 'MODEL_NETWORK_ERROR', checkpoint: [{ role: 'user', content: '已保存的读取结果' }] }).ok);
}

function ownerProbeFailure(model: LocalModel, delayMs: number) {
  const retryAt = current(model).modelRetry?.retryAt;
  assert(retryAt !== undefined && retryAt >= model.at + delayMs && retryAt <= model.at + delayMs + 250);
  model.at = retryAt;
  assert(model.send({ type: 'CLAIM', intentId: model.work.id }).ok);
  const work = current(model);
  assert(model.send({ type: 'CONSUME', intentId: work.id, attempt: work.attempt, fence: work }).ok);
  failOwner(model);
}

export function pausedNetworkOwner() {
  const model = new LocalModel(recoveryConfiguration);
  assert(model.send({ type: 'CONSUME', intentId: model.work.id }).ok);
  failOwner(model);
  ownerProbeFailure(model, 2_000);
  ownerProbeFailure(model, 5_000);
  ownerProbeFailure(model, 15_000);
  assert.equal(current(model).modelRetry?.status, 'paused');
  assert.equal(model.c.usage.retries, 3);
  return model;
}

export function resumedNetworkOwner() {
  const model = pausedNetworkOwner();
  const original = structuredClone(current(model));
  assert(model.send({ type: 'RECOVER', config: model.c.config }).ok);
  assert.deepEqual(current(model).modelRetry, original.modelRetry);
  assert(model.send({ type: 'MODEL_NETWORK_DECISION', decision: 'retry' }).ok);
  assert(model.send({ type: 'CLAIM', intentId: original.id }).ok);
  const work = current(model);
  assert.deepEqual(work.modelRetry?.checkpoint, original.modelRetry?.checkpoint);
  assert.equal(work.epoch, original.epoch);
  assert.equal(work.modelRetry?.status, 'probing');
  assert(model.send({ type: 'CONSUME', intentId: work.id, attempt: work.attempt, fence: work }).ok);
  assert(model.send({ type: 'MODEL_NETWORK_OK', intentId: work.id, attempt: work.attempt, fence: work }).ok);
  assert.equal(current(model).modelRetry?.status, 'recovered');
  return model;
}

function waitingOwner() {
  const model = new LocalModel(recoveryConfiguration);
  assert(model.send({ type: 'CONSUME', intentId: model.work.id }).ok);
  const usage = structuredClone(model.c.usage);
  failOwner(model);
  const view = { phase: taskPhase(model.snapshot), context: model.c };
  assert.deepEqual(model.c.usage, usage);
  const retryAt = current(model).modelRetry?.retryAt;
  assert(retryAt !== undefined && retryAt >= model.at + 2_000 && retryAt <= model.at + 2_250);
  assert.equal(nextTaskWake(view, model.c.config, model.at), retryAt);
  assert.equal(model.send({ type: 'CLAIM', intentId: current(model).id }).ok, false);
  assert.deepEqual(pendingWork(view, model.c.config, model.at), []);
  return model;
}

export function restartThenStop() {
  const model = waitingOwner();
  const { modelRetry } = current(model);
  assert(model.send({ type: 'RECOVER', config: model.c.config }).ok);
  assert.deepEqual(current(model).modelRetry, modelRetry);
  assert(model.send({ type: 'STOP' }).ok);
  model.at = modelRetry!.retryAt!;
  assert.equal(model.send({ type: 'CLAIM', intentId: model.work.id }).ok, false);
  assert.deepEqual(current(model).modelRetry?.checkpoint, modelRetry?.checkpoint);
  assert.equal(model.c.usage.retries, 0);
}

export function mapMember(model: ResilientPartitionModel, id: string): Intent {
  return model.context.intents.find(work => work.id === id)!;
}

export function waitMapMember(model: ResilientPartitionModel, work: Intent, checkpoint?: string) {
  const member = mapMember(model, work.id);
  assert(model.send({ type: 'MODEL_NETWORK_WAIT', intentId: member.id, attempt: member.attempt, fence: member,
    stage: 'request', code: 'MODEL_NETWORK_ERROR', ...(checkpoint ? { checkpoint: [{ role: 'user', content: checkpoint }] } : {}) }).ok);
}

export function finishMapMember(model: ResilientPartitionModel, work: Intent, text: string) {
  const member = mapMember(model, work.id);
  assert(model.send({ type: 'DISCUSSION_RESULT', discussionId: member.discussionId!, workId: member.id,
    attempt: member.attempt, fence: member, status: 'success', text }).ok);
}

export function recoveredParallelNetwork() {
  const model = new ResilientPartitionModel(recoveryConfiguration);
  const [first, second, finished, fourth] = model.pending('assistance').map(part => model.start(part));
  assert(first && second && finished && fourth);
  const receipt = model.acquire(first);
  finishMapMember(model, finished, '已经完成的分片原文');
  waitMapMember(model, first, '原网页和本地读取回执');
  waitMapMember(model, second, '第二个分片原回执');
  const firstPending = mapMember(model, first.id);
  const secondPending = mapMember(model, second.id);
  model.sequence = Math.max(firstPending.modelRetry!.retryAt!, secondPending.modelRetry!.retryAt!);
  assert.equal(model.send({ type: 'CLAIM', intentId: first.id }).ok, false,
    'A previously reserved slot remains owned by the already assigned healthy shard');
  const healthy = model.pending('assistance').find(work => !work.modelRetry);
  assert(healthy);
  const healthyActive = model.start(healthy);
  finishMapMember(model, healthyActive, '另一路分片继续处理并完成');
  const retry = model.start(mapMember(model, first.id));
  assert.equal(retry.id, first.id);
  assert.equal(retry.attempt, first.attempt + 1);
  assert.equal(retry.hostAcquisitions?.[0]?.id, receipt.id);
  assert.equal(retry.hostAcquisitions?.[0]?.attempt, first.attempt);
  assert.deepEqual(retry.modelRetry?.checkpoint, firstPending.modelRetry?.checkpoint);
  assert.equal(model.send({ type: 'CLAIM', intentId: second.id }).ok, false);
  assert(model.send({ type: 'MODEL_NETWORK_OK', intentId: retry.id, attempt: retry.attempt, fence: retry }).ok);
  assert.equal(model.send({ type: 'CLAIM', intentId: second.id }).ok, false);
  model.sequence += 1_000;
  finishMapMember(model, retry, '从原资料继续完成');
  const secondRetry = model.start(mapMember(model, second.id));
  assert.equal(secondRetry.id, second.id);
  assert(model.context.discussion?.results.some(result => result.answer === '已经完成的分片原文'));
  return { model, first, second, receipt };
}

export function frozenNetworkPartial() {
  const model = new ResilientPartitionModel(recoveryConfiguration);
  const [finished, waiting] = model.pending('assistance').map(part => model.start(part));
  assert(finished && waiting);
  finishMapMember(model, finished, '只有分片回答，没有主笔草稿');
  const member = mapMember(model, waiting.id);
  assert(model.send({ type: 'MODEL_NETWORK_WAIT', intentId: member.id, attempt: member.attempt, fence: member,
    stage: 'http', code: 'MODEL_HTTP_429', retryAfterMs: 180_000 }).ok);
  assert.equal(mapMember(model, waiting.id).modelRetry?.status, 'paused');
  assert(model.send({ type: 'MODEL_NETWORK_DECISION', decision: 'partial' }).ok);
  assert.equal(taskPhase(model.snapshot), 'ended');
  assert.equal(model.context.outcome, 'partial');
  const publication = model.context.resilience!.frozen!;
  assert.match(publication.text, /分片 part-2 未完成/);
  assert.match(publication.text, /分片 part-3 未完成/);
  assert(model.context.artifacts.some(artifact => publication.artifactIds.includes(artifact.id)
    && artifact.content.includes('只有分片回答，没有主笔草稿')));
}

function rejectPermanentAndUnknownEffects() {
  const permanent = new LocalModel(recoveryConfiguration);
  const work = current(permanent);
  assert(permanent.send({ type: 'CONSUME', intentId: work.id }).ok);
  assert.equal(permanent.send({ type: 'MODEL_NETWORK_WAIT', intentId: work.id, attempt: work.attempt, fence: work,
    stage: 'http', code: 'MODEL_HTTP_401' }).code, 'INVALID_MODEL_NETWORK_FAILURE');
  assert.equal(current(permanent).modelRetry, undefined);

  const unknown = new LocalModel(recoveryConfiguration);
  assert(unknown.send({ type: 'CONSUME', intentId: unknown.work.id }).ok);
  assert(unknown.request().ok); assert(unknown.claim().ok); assert(unknown.started().ok);
  const held = current(unknown);
  assert.equal(unknown.send({ type: 'MODEL_NETWORK_WAIT', intentId: held.id, attempt: held.attempt, fence: held,
    stage: 'body', code: 'MODEL_NETWORK_ERROR' }).code, 'MODEL_NETWORK_WORK_UNAVAILABLE');
  assert.equal(current(unknown).modelRetry, undefined);
  assert.equal(unknown.op?.status, 'running');
}

function deadlinePause() {
  const model = waitingOwner();
  model.at = current(model).modelRetry!.startedAt + 120_000;
  assert(modelNetworkNeedsSweep(model.c, model.at));
  assert(model.send({ type: 'SUPERVISE' }).ok);
  assert.equal(current(model).modelRetry?.status, 'paused');
  assert.equal(taskPhase(model.snapshot), 'running');
  assert.equal(modelNetworkNeedsSweep(model.c, model.at), false);
}

export function startNetworkDuringRepair() {
  const model = new LocalModel(recoveryConfiguration);
  const work = current(model);
  assert(model.send({ type: 'CONSUME', intentId: work.id }).ok);
  assert(model.send({ type: 'WORK_FAILED', intentId: work.id, attempt: work.attempt, fence: work,
    reason: 'temporary transport error', transient: false }).ok);
  assert(model.send({ type: 'CLAIM', intentId: work.id }).ok);
  const repairing = current(model);
  assert(model.send({ type: 'CONSUME', intentId: work.id, attempt: repairing.attempt, fence: repairing }).ok);
  failOwner(model);
  assert.equal(current(model).modelRetry?.status, 'waiting');
  return model;
}

function repairDeadlinePause() {
  const model = startNetworkDuringRepair();
  const before = current(model).modelRetry;
  const window = model.c.resilience!.window;
  model.at = window.repairDeadline!;
  assert(model.at < window.hardDeadline);
  assert(model.send({ type: 'SUPERVISE' }).ok);
  assert.equal(model.c.outcome, null);
  assert.equal(current(model).status, 'pending');
  assert.deepEqual(current(model).modelRetry, { ...before, status: 'paused' });
  const nextWake = nextTaskWake({ phase: taskPhase(model.snapshot), context: model.c }, model.c.config, model.at);
  assert(nextWake !== null && nextWake > model.at && nextWake <= window.hardDeadline);
  assert.equal(model.send({ type: 'MODEL_NETWORK_DECISION', decision: 'retry' }).code, 'MODEL_NETWORK_RETRY_UNAVAILABLE');
  assert(model.send({ type: 'MODEL_NETWORK_DECISION', decision: 'partial' }).ok);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  recoveredParallelNetwork();
  resumedNetworkOwner();
  frozenNetworkPartial();
  restartThenStop();
  rejectPermanentAndUnknownEffects();
  deadlinePause();
  repairDeadlinePause();
  console.log(JSON.stringify({ status: 'passed', cases: 'BT_L193–L199', persistence: 'real XState with controlled time and saved evidence' }));
}
