import assert from 'node:assert/strict';
import { deliveryValidationOperation, deliveryVerificationProblem, type DeliveryVerificationPlan } from '../src/task/verification.js';
import { LocalModel } from './local-model-fixture.js';
import { localParentProblem } from '../src/local-operation.js';
import { canObserveSkillCatalog } from '../src/task/tool-guidance.js';
import { catalogModelAcceptance } from './cli-catalog-model-fixture.js';
import { askSessionHelper, grantedSession, SessionModel } from './host-session-model-fixture.js';
import { intentToolDiscoveryModelGate } from './intent-tool-discovery-model-fixture.js';
import './tool-action-repair-model-fixture.js';

intentToolDiscoveryModelGate();
catalogModelAcceptance();
for (const constraint of ['工具关闭', '已停止', '旧目标', '未授权', '查询含空字符', '请求伪造执行批准']) {
  catalogModelAcceptance(constraint);
}
assert.equal(grantedSession().current.status, 'succeeded');

for (const kind of ['owner', 'assistance'] as const) {
  const model = new SessionModel();
  if (kind === 'assistance') askSessionHelper(model);
  const active = () => model.c.intents.find(work => work.id === model.work.id)!;
  assert.equal(active().kind, kind);
  assert.equal(localParentProblem(model.c, active(), model.at, model.work.attempt), null);
  assert.equal(canObserveSkillCatalog(model.c, active(), model.at, model.c.config), true);

  const bucket = active().bucket;
  assert(bucket !== 'none');
  const before = model.c.usage[bucket];
  const consume = () => model.send({ type: 'CONSUME', intentId: active().id, fence: active(), attempt: active().attempt });
  assert(consume().ok);
  assert.equal(model.c.usage[bucket], before);
  assert(consume().ok);
  assert.equal(model.c.usage[bucket], before + 1);
  assert.equal(active().requestCount, 2);
  assert.deepEqual(active().localOperations ?? [], []);

  assert(model.send({ type: 'STOP' }).ok);
  assert.equal(canObserveSkillCatalog(model.c, active(), model.at, model.c.config), false);
}

console.log('Private CLI model gate: claim, request accounting, owner and builder fences, stop, and host approval.');

function hostVerificationModel(mode: 'approved' | 'denied' | 'modelSelected') {
  const m = new LocalModel(input => { input.goal.text = input.message.text = '运行 npm test'; });
  assert(m.send({ type: 'DELIVER', workId: m.work.id, fence: m.work, text: 'candidate', artifactIds: [] }).ok);
  const check = m.c.intents.find(work => work.kind === 'check')!;
  assert(m.send({ type: 'CLAIM', intentId: check.id }).ok);
  m.work = m.c.intents.find(work => work.id === check.id)!;
  if (mode === 'modelSelected') assert(m.send({ type: 'CONSUME', intentId: check.id, fence: check }).ok);
  const action = { type: 'runCli', execution: 'host', executable: 'npm', args: ['test'], reason: '目录已指定宿主' };
  const envelope = { intentId: check.id, operationId: 'op1', parentAttempt: m.work.attempt, fence: check };
  assert(m.send({ ...envelope, type: 'LOCAL_REQUEST', action, messages: [], namespace: 'c'.repeat(64),
    requestHash: 'a'.repeat(64), workspaceId: 'project' }).ok);
  assert(m.claim().ok);
  assert.equal(m.started().code, 'HOST_APPROVAL_REQUIRED');
  const approval = { id: 'host-check', digest: 'd'.repeat(64), expiresAt: 900, status: 'pending', plan: {
    executable: '/bin/npm', args: action.args, reason: action.reason, cwd: '/copy', workspaceRevision: 'b'.repeat(64),
    executableHash: 'c'.repeat(64), environmentHash: 'e'.repeat(64), host: 'fixture', account: 'user' } };
  assert(m.send({ ...envelope, type: 'LOCAL_APPROVAL_REQUIRED', sessionId: 'session1', approval }).ok);
  assert(m.send({ ...envelope, type: 'LOCAL_APPROVAL_DECISION', approvalId: approval.id, decision: mode === 'denied' ? 'deny' : 'approve' }).ok);
  if (mode !== 'denied') {
    assert(m.claim().ok);
    assert(m.send({ ...envelope, type: 'LOCAL_STARTED', sessionId: 'session1', isolated: true, workspaceRevision: 'b'.repeat(64) }).ok);
    assert(m.result({ result: { ok: true, code: 'succeeded', data: { exitCode: 0, validationInputsChanged: false } } }).ok);
  }
  return m.c.intents.find(work => work.id === check.id)!;
}

const approvedVerification = hostVerificationModel('approved');
assert.equal(deliveryVerificationProblem(approvedVerification, false), null);
assert.equal(deliveryVerificationProblem(approvedVerification, true), 'WORKSPACE_VERIFICATION_REQUIRED');
assert.equal(deliveryVerificationProblem(hostVerificationModel('denied'), false), 'HOST_APPROVAL_DENIED');
assert.equal(deliveryVerificationProblem(hostVerificationModel('modelSelected'), false), 'WORKSPACE_VALIDATION_REQUIRED');
const legacy = structuredClone(approvedVerification);
const legacyPlan = legacy.payload.verification as DeliveryVerificationPlan;
assert(legacyPlan.status === 'required');
delete legacyPlan.hostOperationId;
assert.equal(deliveryValidationOperation(legacy)?.id, 'op1');
assert.equal(deliveryVerificationProblem(legacy, false), 'WORKSPACE_VALIDATION_REQUIRED');
