import assert from 'node:assert/strict';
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
