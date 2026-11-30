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
