import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import type { LocalToolResult } from '../src/local-operation.js';
import { nextTaskWake, pendingWork } from '../src/task/scheduling.js';
import { taskPhase } from '../src/task.machine.js';
import type { Intent } from '../src/types.js';
import { CapacityModel, capacityModelIntent } from './map-capacity-model-fixture.js';

export const yuquePath = `cli:${'a'.repeat(64)}`;
const separatePath = `cli:${'b'.repeat(64)}`;
const urls = ['account-a/book/doc-1', 'account-a/book/doc-2', 'account-a/book/doc-3', 'account-a/book/doc-4', 'account-b/book/doc-1']
  .map(path => `https://www.yuque.com/${path}`);
const source = (work: Intent) => (work.payload.partition as { id: string }).id;

export class YuquePrerequisiteModel extends CapacityModel {
  operations = 0;

  constructor(known = true) {
    super(input => {
      input.config.limits.ordinary = 100;
      input.config.limits.assists = 20;
      input.config.limits.workTimeoutMs = 120_000;
      if (known) input.readingPaths = [
        { key: yuquePath, kind: 'cli', executable: 'yuque', execution: 'sandbox', urlPrefix: 'https://www.yuque.com/account-a/book/' },
        { key: separatePath, kind: 'cli', executable: 'yuque', execution: 'sandbox', urlPrefix: 'https://www.yuque.com/account-b/book/' },
      ];
    });
    this.claim();
    this.consume();
    const spec = capacityModelIntent();
    spec.decomposition!.partitions = urls.map((url, i) => ({ id: `part-${i + 1}`, objective: `取得 ${url}`, expectedOutput: '单份正文与出处' }));
    assert(this.interpret(spec).ok);
  }

  get route() { return this.context.discussion!.mapReduce!.scheduling?.readPrerequisites?.find(state => state.key === yuquePath); }
  get queue() { return this.context.discussion!.mapReduce!.queue!; }
  get ready() { return pendingWork({ phase: taskPhase(this.snapshot), context: this.context }, this.context.config, this.sequence); }
  get wake() { return nextTaskWake({ phase: taskPhase(this.snapshot), context: this.context }, this.context.config, this.sequence); }
  get samePathAssignments() { return this.context.discussion!.mapReduce!.assignments.filter(item => item.partitionId !== 'part-5'); }

  phaseOf(work: Intent) { return this.context.intents.find(item => item.id === work.id)!; }

  start(partition = 'part-1', request = true) {
    const work = this.ready.find(item => item.kind === 'assistance' && source(item) === partition);
    assert(work, partition);
    assert(this.send({ type: 'CLAIM', intentId: work.id }).ok);
    const claimed = this.phaseOf(work);
    if (request) assert(this.send({ type: 'CONSUME', intentId: work.id, fence: claimed, attempt: claimed.attempt }).ok);
    return claimed;
  }

  reserve(work: Intent, key = yuquePath) {
    return this.send({ type: 'READ_PREREQUISITE_CLAIM', intentId: work.id, fence: work, attempt: work.attempt, key });
  }

  requestRead(work: Intent, args?: string[]) {
    const index = ++this.operations;
    const operationId = `op:${index}`, sessionId = `session:${index}`;
    const target = urls[Number(source(work).slice(5)) - 1]!;
    const action = { type: 'runCli' as const, executable: 'yuque', args: args ?? ['show', 'doc', new URL(target).pathname.slice(1)] };
    assert(this.send({ type: 'LOCAL_REQUEST', intentId: work.id, operationId, namespace: 'c'.repeat(64), requestHash: 'a'.repeat(64), action,
      parentAttempt: work.attempt, messages: [{ role: 'assistant', content: JSON.stringify(action) }], workspaceId: 'project', fence: work }).ok);
    return { operationId, sessionId };
  }

  startRead(work: Intent, operation: ReturnType<YuquePrerequisiteModel['requestRead']>) {
    const { operationId, sessionId } = operation;
    assert(this.send({ type: 'LOCAL_CLAIM', intentId: work.id, operationId, sessionId, parentAttempt: work.attempt, leaseAvailable: true, fence: work }).ok);
    assert(this.send({ type: 'LOCAL_STARTED', intentId: work.id, operationId, sessionId, workspaceRevision: 'revision1', isolated: true }).ok);
  }

  settle(work: Intent, result: LocalToolResult, authorizationDenied = false, args?: string[]) {
    const operation = this.requestRead(work, args);
    const { operationId, sessionId } = operation;
    if (authorizationDenied) {
      assert(this.send({ type: 'LOCAL_REJECTED', intentId: work.id, operationId, result, parentAttempt: work.attempt, fence: work }).ok);
      return operationId;
    }
    this.startRead(work, operation);
    assert(this.send({ type: 'LOCAL_RESULT', intentId: work.id, operationId, sessionId, result, settled: true, effectsKnown: true }).ok);
    return operationId;
  }

  authorizeLater(work: Intent) {
    return this.send({ type: 'READ_PREREQUISITE_DEFER', intentId: work.id, fence: work, attempt: work.attempt, key: yuquePath });
  }

  complete(work: Intent, text: string, failed = false) {
    assert(this.send({ type: 'DISCUSSION_RESULT', discussionId: work.discussionId!, workId: work.id, fence: work,
      attempt: work.attempt, status: failed ? 'failed' : 'success', text }).ok);
  }
}

const pendingAuthorization = { ok: false, code: 'failed', data: { exitCode: 1, stderr: 'device license authorization pending',
  readPrerequisite: { key: yuquePath, kind: 'device_authorization' } } };
const readyAuthorization = { ok: true, code: 'succeeded', data: { exitCode: 0, stdout: '有出处的正文',
  readPrerequisite: { key: yuquePath, kind: 'ready' } } };

export function initialPending() {
  const model = new YuquePrerequisiteModel(), first = model.start();
  const separate = model.start('part-5');
  return { model, first, separate };
}
export type PrerequisiteFixture = ReturnType<typeof initialPending>;

export function waitForAuthorization({ model, first }: PrerequisiteFixture) {
  assert(model.reserve(first).ok);
  const operationId = model.settle(first, pendingAuthorization);
  assert(model.authorizeLater(first).ok);
  assert.equal(model.phaseOf(first).readPrerequisiteRetry?.probeOperationId, operationId);
}

export function assertBeforeRetry({ model, first, separate }: PrerequisiteFixture) {
  assert.equal(model.samePathAssignments.length, 1);
  assert.equal(model.phaseOf(first).localOperations!.length, 1);
  const retryAt = model.route!.retryAt!;
  assert(retryAt - model.sequence >= 10_000 && retryAt - model.sequence <= 30_000);
  assert.equal(model.wake, retryAt);
  model.complete(separate, '其他账号成功');
  const usage = structuredClone(model.context.usage);
  model.sequence = retryAt - 2;
  assert.equal(model.send({ type: 'CLAIM', intentId: first.id }).code, 'READ_PREREQUISITE_WAIT');
  assert.deepEqual(model.context.usage, usage);
}

export function dueProbe({ model, first }: PrerequisiteFixture, request = true) {
  model.sequence = model.route!.retryAt!;
  const eligible = model.ready.filter(item => item.kind === 'assistance' && source(item) !== 'part-5');
  assert.deepEqual(eligible.map(item => item.id), [first.id]);
  const probe = model.start('part-1', request);
  assert.equal(probe.id, first.id);
  assert.equal(probe.attempt, first.attempt + 1);
  assert.equal(probe.deadline, first.deadline);
  assert.equal(probe.readPrerequisiteRetry?.status, 'probing');
  assert.equal(model.context.usage.retries, 1);
  assert(model.reserve(probe).ok);
  return probe;
}

export function recoverThenSucceed(fixture: PrerequisiteFixture) {
  const { model, first, separate } = fixture;
  const retryAt = model.route!.retryAt!, before = structuredClone(model.context.usage);
  const priorResult = structuredClone(model.context.discussion!.results.find(item => item.workId === separate.id));
  assert(priorResult);
  assert(model.send({ type: 'RECOVER', config: model.context.config }).ok);
  assert.equal(model.route!.retryAt, retryAt);
  assert.equal(model.phaseOf(first).deadline, first.deadline);
  assert.deepEqual(model.context.usage, before);
  const probe = dueProbe(fixture);
  model.settle(probe, readyAuthorization);
  model.complete(probe, '成功验证后完成原片');
  return { before, priorResult };
}

export function persistentFailure(fixture: PrerequisiteFixture) {
  const probe = dueProbe(fixture), { model } = fixture;
  model.settle(probe, pendingAuthorization);
  assert.equal(model.authorizeLater(probe).code, 'READ_PREREQUISITE_EXHAUSTED');
  assert(model.send({ type: 'WORK_FAILED', intentId: probe.id, fence: probe, attempt: probe.attempt,
    reason: '语雀设备授权未就绪', transient: false }).ok);
  assert.equal(model.route?.status, 'exhausted');
}

export function localInvocationFailure(reason: string) {
  const model = new YuquePrerequisiteModel(), first = model.start();
  const args = reason === '完整 URL 参数错误' ? ['show', 'doc', urls[0]!] : undefined;
  const denied = reason === '人工拒绝';
  assert(model.reserve(first).ok);
  model.settle(first, { ok: false, code: denied ? 'HOST_APPROVAL_DENIED' : 'failed',
    data: denied ? {} : { exitCode: 1, stderr: reason, readPrerequisite: { key: yuquePath, kind: 'unconfirmed' } } }, denied, args);
  model.complete(first, reason, true);
  return { model, first, reason };
}

export function assertInvocationFailure({ model, first, reason }: ReturnType<typeof localInvocationFailure>) {
  assert.equal(model.route, undefined);
  assert.equal(model.context.usage.retries, 0);
  assert.equal(model.context.discussion!.results.find(result => result.workId === first.id)?.reason, reason);
  assert(model.ready.some(work => work.kind === 'assistance' && source(work) === 'part-2'));
}

export function assertRecovery(fixture: PrerequisiteFixture, recovered: ReturnType<typeof recoverThenSucceed>) {
  const { model, first, separate } = fixture;
  assert.deepEqual(model.context.discussion!.results.find(item => item.workId === separate.id), recovered.priorResult);
  assert.equal(model.phaseOf(first).localOperations!.length, 2);
  assert.equal(model.context.usage.retries, recovered.before.retries + 1);
  assert.equal(model.samePathAssignments.filter(item => item.partitionId === 'part-1').length, 1);
  assert.equal(model.ready.filter(item => item.kind === 'assistance').length, 3);
}

export function assertPersistentFailure({ model, first }: PrerequisiteFixture) {
  const failed = model.queue.filter(part => part.partitionId !== 'part-5');
  assert(failed.every(part => part.status === 'failed' && part.reason?.includes('语雀设备授权未就绪')));
  assert.equal(model.phaseOf(first).localOperations!.length, 2);
  assert.equal(model.context.usage.retries, 1);
}

function recoverLaunchedProbe() {
  const fixture = initialPending(), { model } = fixture;
  waitForAuthorization(fixture);
  const probe = dueProbe(fixture, false);
  const operation = model.requestRead(probe);
  model.startRead(probe, operation);
  const before = structuredClone(model.context.usage);
  assert(model.send({ type: 'RECOVER', config: model.context.config }).ok);
  assert.equal(model.route?.status, 'waiting');
  assert.equal(model.phaseOf(probe).status, 'uncertain');
  assert.equal(model.samePathAssignments.length, 1);
  assert(model.send({ type: 'LOCAL_RECONCILE', ...operation, intentId: probe.id, resolution: 'receipt',
    detail: '已核对该次唯一只读探测', result: readyAuthorization }).ok);
  assert.equal(model.route?.status, 'ready');
  const resumed = model.start();
  assert.equal(resumed.localOperations?.length, 2);
  assert.equal(model.context.usage.ordinary, before.ordinary);
  assert.equal(model.context.usage.retries, before.retries);
}

function recoverUnconfirmedProbe() {
  const fixture = initialPending(), { model } = fixture;
  waitForAuthorization(fixture);
  const probe = dueProbe(fixture, false);
  model.settle(probe, { ok: false, code: 'failed', data: { exitCode: 1,
    stderr: '单文档权限拒绝', readPrerequisite: { key: yuquePath, kind: 'unconfirmed' } } });
  assert(model.send({ type: 'RECOVER', config: model.context.config }).ok);
  assert.equal(model.route?.status, 'unverified');
  const used = model.context.usage.ordinary;
  const resumed = model.start();
  assert.equal(resumed.readPrerequisiteRetry, undefined);
  assert.equal(resumed.localOperations?.length, 2);
  assert.equal(model.context.usage.ordinary, used);
}

function recoverReboundPath() {
  const fixture = initialPending(), { model, first } = fixture;
  waitForAuthorization(fixture);
  const readingPaths = model.context.readingPaths!.map(path => path.key === yuquePath ? { ...path, key: `cli:${'c'.repeat(64)}` } : path);
  assert(model.send({ type: 'RECOVER', config: model.context.config, readingPaths }).ok);
  assert.equal(model.route, undefined);
  assert.equal(model.phaseOf(first).readPrerequisiteRetry, undefined);
  assert.equal(model.phaseOf(first).localOperations?.length, 1);
  assert.equal(model.context.usage.retries, 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const due = initialPending();
  waitForAuthorization(due);
  assertBeforeRetry(due);
  dueProbe(due);
  const recovered = initialPending();
  waitForAuthorization(recovered);
  recovered.model.complete(recovered.separate, '已完成的其他账号结果');
  assertRecovery(recovered, recoverThenSucceed(recovered));
  const persistent = initialPending();
  waitForAuthorization(persistent);
  persistentFailure(persistent);
  assertPersistentFailure(persistent);
  for (const reason of ['完整 URL 参数错误', '其他参数错误', '单文档权限拒绝', '人工拒绝'])
    assertInvocationFailure(localInvocationFailure(reason));
  const unknown = new YuquePrerequisiteModel(false), first = unknown.start(), second = unknown.start('part-2');
  assert(unknown.reserve(first).ok);
  assert.equal(unknown.reserve(second).code, 'READ_PREREQUISITE_WAIT');
  assert(unknown.authorizeLater(second).ok);
  const race = unknown.start('part-3');
  assert.equal(unknown.reserve(race).code, 'READ_PREREQUISITE_WAIT');
  unknown.settle(first, readyAuthorization);
  assert(unknown.authorizeLater(race).ok);
  assert(unknown.ready.some(work => work.id === race.id));
  recoverLaunchedProbe();
  recoverUnconfirmedProbe();
  recoverReboundPath();
}
