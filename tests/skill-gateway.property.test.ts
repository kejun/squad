import assert from 'node:assert/strict';
import { it } from 'vitest';
import { initialTask, persistTask, restoreTask, stepTask } from '../src/task.machine.js';
import { LocalModel, localModelInput } from './local-model-fixture.js';

const original = '1'.repeat(64), next = '2'.repeat(64);
const skillId = 'local:' + 'a'.repeat(20);

it.each([{ initial: original, expected: original }, { initial: undefined, expected: next }])(
  '[BT_Y211] 领取与持久恢复保留第一次绑定的目录 $expected', ({ initial, expected }) => {
    const input = localModelInput();
    if (initial) input.skillCatalogId = initial;
    const before = initialTask(input);
    const claimed = stepTask(before, { type: 'CLAIM', intentId: before.context.intents[0]!.id,
      id: 'claim', at: 1, skillCatalogId: next });
    assert.equal(restoreTask(persistTask(claimed)).context.skillCatalogId, expected);
  });

it.each([{ catalogId: original, id: skillId, ok: true }, { catalogId: next, id: skillId, ok: false },
  { catalogId: original, id: 'local:' + 'b'.repeat(20), ok: false }])(
  '[BT_Y222] 只有同代且与具体操作相符的脚本版本可以进入恢复队列 $catalogId $id', ({ catalogId, id, ok }) => {
    const model = new LocalModel(input => { input.skillCatalogId = original; });
    const result = model.send({ type: 'LOCAL_REQUEST', intentId: model.work.id, operationId: 'op1', namespace: 'c'.repeat(64),
      requestHash: 'd'.repeat(64), parentAttempt: model.work.attempt, messages: [], workspaceId: 'project', fence: model.work,
      gatewayBinding: { catalogId, skillId: id, skillVersion: next },
      action: { type: 'runCli', executable: 'node', args: ['@skill/scripts/run.mjs', '{}'], execution: 'host', reason: '处理资料', skillId } });
    assert.equal(result.ok, ok);
    assert.deepEqual(model.op?.skillBindings, ok ? [{ skillId, skillVersion: next }] : undefined);
    assert.equal(model.op?.startedAt, undefined);
  });

it('[BT_Y224] 升级时按固定版本读取原激活回执并拒绝来自新包的绑定', () => {
  const legacy = new LocalModel();
  assert(legacy.request({ type: 'loadSkill', skillId }).ok && legacy.claim().ok);
  assert(legacy.result({ result: { ok: true, code: 'loadSkill', data: { name: 'old-skill', description: '原用途', skillId, skillVersion: original } } }).ok);
  assert(legacy.send({ type: 'BLOCKED', workId: legacy.work.id, fence: legacy.work, reason: '需重新规划' }).ok);
  const facilitator = legacy.c.intents.find(work => work.kind === 'facilitator')!;
  assert(legacy.send({ type: 'CLAIM', intentId: facilitator.id, skillCatalogId: next }).ok);
  assert.deepEqual(legacy.c.legacyCatalogPins, [{ name: 'old-skill', description: '原用途', skillId, skillVersion: original }]);
  const work = legacy.c.intents.find(item => item.id === facilitator.id)!;
  const attempt = legacy.send({ type: 'LOCAL_REQUEST', intentId: work.id, operationId: 'wrong-package', namespace: 'c'.repeat(64),
    requestHash: 'e'.repeat(64), parentAttempt: work.attempt, messages: [], fence: work, action: { type: 'loadSkill', skillId },
    gatewayBinding: { catalogId: next, skillId, skillVersion: next } });
  assert.equal(attempt.code, 'SKILL_BINDING_MISMATCH');
});
