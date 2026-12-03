import assert from 'node:assert/strict';
import { OpenAICompatibleAdapter } from '../src/model-adapter.js';
import { WorkRunner, type WorkAdapter } from '../src/runner.js';
import { processingWindow, taskHumanGate } from '../src/task/resilience.js';
import type { ExecutionObservation } from '../src/measurement.js';
import { SqliteStore, type Store } from '../src/store.js';
import { Harness } from './helpers.js';
import { localConfig } from './local-tools-fixture.js';
import { modelResponse } from './model-regeneration-fixture.js';

function prepareWindowTransport(failure: string, store?: Store) {
  const expired = failure.startsWith('WINDOW_EXPIRED');
  const singleTimeout = failure.includes('单次');
  const withinWindow = !expired && !singleTimeout;
  const config = localConfig();
  config.resilience = { automaticTimeoutMs: withinWindow ? 15_000 : 100, repairTimeoutMs: 20, repairLimit: 2 };
  config.limits.workTimeoutMs = withinWindow ? 10_000 : 20;
  const h = new Harness(config, store);
  const observations: ExecutionObservation[] = [];
  let requests = 0;
  const provider = new OpenAICompatibleAdapter(config, { clock: () => h.now, transport: async () => {
    requests++;
    if (requests > 1) return modelResponse({ type: 'answer', text: expired ? '续窗后完成的结果' : '原窗口内完成的结果' });
    h.now = expired ? 100 : 2;
    throw new Error('controlled transport disconnect');
  } });
  const adapter: WorkAdapter = { execute: async (work, signal, scope) => {
    if (singleTimeout) h.now = work.deadline!;
    return provider.execute(work, signal, scope);
  } };
  const runner = new WorkRunner(h.engine, adapter, () => h.now, undefined, undefined, undefined,
    (_context, observation) => { if (observation.phase.startsWith('work.')) observations.push(observation as ExecutionObservation); });
  return { h, runner, observations, expired, singleTimeout, get requests() { return requests; } };
}

export function networkWindowRenewalTransport() {
  return prepareWindowTransport('WINDOW_EXPIRED', new SqliteStore(':memory:'));
}

/** Real adapter -> runner -> persisted task, with a controlled provider boundary and clock. */
export async function windowFailureTransport(failure: string) {
  const run = prepareWindowTransport(failure);
  const { h, runner, observations, expired, singleTimeout } = run;
  assert(await runner.runOne(h.room, h.task));
  const result = observations.find(item => item.phase === 'work.result');
  assert(result && result.phase === 'work.result');
  assert.equal(result.code, expired ? 'WINDOW_EXPIRED' : singleTimeout ? 'WORK_TIMEOUT' : 'MODEL_NETWORK_ERROR');
  assert.equal(run.requests, singleTimeout ? 0 : 1);
  if (expired) {
    assert.equal(h.view().phase, 'waitingHuman');
    assert.equal(h.context().outcome, null);
    assert.equal(processingWindow(h.context()).failure?.code, 'WINDOW_EXPIRED');
    assert.equal(taskHumanGate(h.context())?.cause, 'windowExpired');
    assert.equal(h.context().usage.retries, 0);
    assert(h.context().intents.every(work => work.modelRetry === undefined));
    assert.equal(h.engine.pending(h.room, h.task).filter(work => work.kind !== 'cancel').length, 0);
  } else if (singleTimeout) {
    assert.equal(h.context().usage.retries, 0);
    assert.equal(processingWindow(h.context()).failure, undefined);
    assert.notEqual(taskHumanGate(h.context())?.cause, 'windowExpired');
  } else {
    assert.equal(h.view().phase, 'running');
    const delayed = h.context().intents.find(work => work.kind === 'owner');
    assert(delayed?.modelRetry?.retryAt);
    assert.equal(delayed.modelRetry.status, 'waiting');
    assert.equal(h.context().usage.retries, 0);
    const hardDeadline = processingWindow(h.context()).hardDeadline;
    assert(delayed.modelRetry.retryAt < hardDeadline);
    h.now = delayed.modelRetry.retryAt - 1;
    assert.equal(await runner.runOne(h.room, h.task, delayed.id), false);
    assert.equal(run.requests, 1);
    h.now = delayed.modelRetry.retryAt;
    assert(await runner.runOne(h.room, h.task, delayed.id));
    assert.equal(run.requests, 2);
    assert.equal(h.context().usage.retries, 1);
    assert.equal(h.context().intents.find(work => work.id === delayed.id)?.attempt, 2);
    assert.equal(h.context().candidate?.text, '原窗口内完成的结果');
    assert.equal(processingWindow(h.context()).hardDeadline, hardDeadline);
    assert.equal(processingWindow(h.context()).failure, undefined);
  }
  return { code: result.code, requests: run.requests, phase: h.view().phase, retries: h.context().usage.retries };
}
