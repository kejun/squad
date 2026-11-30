import assert from 'node:assert/strict';
import { it } from 'vitest';
import { hostReadAuthorization, type HostCommandPlan, type HostReadAuthorization } from '../src/local-operation.js';
import { persistTask, restoreTask } from '../src/task.machine.js';
import type { TaskContext } from '../src/types.js';
import { LocalModel, localModelInput } from './local-model-fixture.js';

const reader = { type: 'runCli', executable: 'fixture-docs', args: ['doc', 'get', 'article'], execution: 'host', reason: '读取任务指定文档' } as const;
const request = { ...reader, args: [...reader.args] };
const plan: HostCommandPlan = { executable: '/usr/bin/fixture-docs', args: [...request.args], cwd: '/work',
  workspaceRevision: 'c'.repeat(64), executableHash: 'd'.repeat(64), environmentHash: 'e'.repeat(64),
  host: 'localhost', account: 'fixture-user', reason: reader.reason };
const verification = { verifier: 'fixture-documents', binding: 'f'.repeat(64) };

function claimed(model = new LocalModel(), action = request) {
  assert(model.request(action).ok);
  assert(model.claim().ok);
  return model;
}

function authorize(model: LocalModel) {
  return hostReadAuthorization(model.op!, model.work, model.c.config, structuredClone(plan), verification);
}

function start(model: LocalModel, hostRead: HostReadAuthorization) {
  return model.send({ type: 'LOCAL_STARTED', intentId: model.work.id, operationId: 'op1', sessionId: 'session1',
    workspaceRevision: plan.workspaceRevision, isolated: false, hostRead });
}

function alterSavedContext(model: LocalModel, change: (context: TaskContext) => void) {
  const saved = structuredClone(persistTask(model.snapshot)) as { context: TaskContext };
  change(saved.context);
  model.snapshot = restoreTask(saved);
}

it('starts a verified read once and records one ordinary execution charge', () => {
  const model = claimed();
  const proof = authorize(model);
  assert.equal(model.c.usage.ordinary, 1);
  assert(start(model, proof).ok);
  assert.equal(model.op?.status, 'running');
  assert.deepEqual(model.op?.hostRead, verification);
  assert.equal(model.op?.approval, undefined);
  assert.equal(start(model, proof).code, 'LOCAL_SESSION_MISMATCH');
  assert.equal(model.c.usage.ordinary, 2);
  assert(model.result().ok);
  assert.equal(model.op?.status, 'succeeded');
});

const mismatches: Array<[string, (model: LocalModel, proof: HostReadAuthorization) => void]> = [
  ['configuration version', (_model, proof) => { proof.configVersion = 'changed'; }],
  ['tool configuration version', (_model, proof) => { proof.toolVersion = 'changed'; }],
  ['claim session', (model, proof) => { proof.claim = hostReadAuthorization({ ...model.op!, sessionId: 'other-session' },
    model.work, model.c.config, plan, verification).claim; }],
  ['command arguments', (_model, proof) => { proof.plan.args.push('--write'); }],
  ['workspace revision', (_model, proof) => { proof.plan.workspaceRevision = 'b'.repeat(64); }],
  ['runtime binding', (_model, proof) => { proof.binding = 'model asserted read-only'; }],
  ['manual approval requirement', (model) => { alterSavedContext(model, context => { context.intents[0]!.localOperations![0]!.forceManualApproval = true; }); }],
];

it.each(mismatches)('rejects a claimed start with a mismatched %s', (_kind, change) => {
  const model = claimed();
  const proof = authorize(model);
  change(model, proof);
  assert.equal(start(model, proof).code, 'INVALID_HOST_READ_AUTHORIZATION');
  assert.equal(model.op?.startedAt, undefined);
  assert.equal(model.c.usage.ordinary, 1);
});

it('rejects a read authorization supplied in a model tool call', () => {
  const model = new LocalModel();
  const action = { ...request, hostRead: { kind: 'registered_read', ...verification } };
  assert.equal(model.request(action).code, 'INVALID_LOCAL_REQUEST');
  assert.equal(model.op, undefined);
});

it.each([['relative working directory', { cwd: 'other' }], ['skill', { skillId: 'unknown' }],
  ['artifact', { artifactPath: 'report.txt' }], ['stdin', { stdin: { path: 'inputs.json' } }]])(
  'keeps an invocation using %s behind approval', (_kind, extra) => {
    const model = claimed(new LocalModel(), { ...request, ...extra });
    assert.equal(start(model, authorize(model)).code, 'INVALID_HOST_READ_AUTHORIZATION');
    assert.equal(model.started().code, 'HOST_APPROVAL_REQUIRED');
    assert.equal(model.op?.startedAt, undefined);
  });

it('rechecks budget after the non-billable preparation claim', () => {
  const model = claimed(new LocalModel(input => { input.config.limits.ordinary = 2; }));
  alterSavedContext(model, context => { context.usage.ordinary = 2; });
  assert.equal(start(model, authorize(model)).code, 'BUDGET_EXHAUSTED');
  assert.equal(model.op?.startedAt, undefined);
  assert.equal(model.c.usage.ordinary, 2);
});

it.each([
  ['deadline', (model: LocalModel) => { model.at = model.work.deadline!; }, 'WORK_EXPIRED'],
  ['local permission', (model: LocalModel) => { alterSavedContext(model, context => { context.config.localTools = { enabled: false }; }); }, 'LOCAL_TOOLS_DISABLED'],
  ['outdated goal', (model: LocalModel) => { alterSavedContext(model, context => { context.goalVersion++; }); }, 'STALE_WORK'],
] as const)('rechecks %s at the verified read start', (_condition, change, code) => {
  const model = claimed();
  const proof = authorize(model);
  change(model);
  assert.equal(start(model, proof).code, code);
  assert.equal(model.op?.startedAt, undefined);
  assert.equal(model.c.usage.ordinary, 1);
});

it('blocks host start after the user stops the task while preparation is in progress', () => {
  const model = claimed();
  const proof = authorize(model);
  assert(model.send({ type: 'STOP' }).ok);
  assert(!start(model, proof).ok);
  assert.equal(model.op?.startedAt, undefined);
  assert.equal(model.c.usage.ordinary, 1);
});

it('recovery of a confirmed non-start invalidates the previous read authorization', () => {
  const model = claimed();
  const proof = authorize(model);
  assert(start(model, proof).ok);
  assert(model.send({ type: 'RECOVER', config: localModelInput().config }).ok);
  assert.equal(model.op?.status, 'uncertain');
  assert(model.send({ type: 'LOCAL_RECONCILE', intentId: model.work.id, operationId: 'op1', sessionId: 'session1',
    resolution: 'notStarted', detail: 'The durable launcher did not start the child' }).ok);
  assert(model.send({ type: 'CLAIM', intentId: model.work.id }).ok);
  model.work = model.c.intents[0]!;
  assert(model.claim().ok);
  const ordinaryAfterClaim = model.c.usage.ordinary;
  assert.equal(start(model, proof).code, 'INVALID_HOST_READ_AUTHORIZATION');
  assert(start(model, authorize(model)).ok);
  assert.equal(model.c.usage.ordinary, ordinaryAfterClaim);
});
