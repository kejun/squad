import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { readFinalizationReason } from '../src/task/read-progress.js';
import { requestPageOperation, settlePageOperation } from './evidence-pagination-model-fixture.js';
import { LocalModel } from './local-model-fixture.js';

describe('[BT_L135, BT_L137] 证据收敛性质', () => {
  it.each(Array.from({ length: 12 }, (_, seed) => seed))('种子 %i 的同内容变体在恢复后仍只允许一次收尾', seed => {
    const model = new LocalModel(input => {
      Object.assign(input.config.limits, { ordinary: Number.MAX_SAFE_INTEGER, workTimeoutMs: 600_000 });
    });
    assert(model.send({ type: 'HELP', workId: model.work.id, fence: model.work, caller: 'A', target: 'B', requestId: 'seeded-help',
      question: '核对一个固定范围', expected: '说明证据边界' }).ok);
    const helperId = model.c.intents.at(-1)!.id;
    const current = () => model.c.intents.find(work => work.id === helperId)!;
    const claim = () => {
      assert(model.send({ type: 'CLAIM', intentId: helperId }).ok);
      model.work = current();
    };
    const recover = () => {
      assert(model.send({ type: 'RECOVER', config: model.c.config }).ok);
      claim();
    };
    claim();
    let operationId = 0;
    const capture = (executable: string, stdout: string, stderr: string) => {
      const id = `seed-${seed}-op-${++operationId}`;
      const action = { type: 'runCli', executable, args: [`window-${operationId}-${seed}`] } as const;
      assert(requestPageOperation(model, { ...action, args: [...action.args] }, id).ok);
      settlePageOperation(model, id, { ok: true, code: 'succeeded', data: { stdout, stderr, truncated: false } });
      model.at += 1 + (seed % 4);
    };
    const body = `相同内容 ${seed} 🛰\n`.repeat(1 + (seed % 5));
    const stdout = seed % 2 ? body : '', stderr = seed % 2 ? '' : body;
    const route = ['tail', 'awk', 'python3'];
    for (let index = 0; index < 3; index++) {
      capture(route[(seed + index) % route.length]!, stdout, stderr);
      if (index < 2) {
        assert.equal(current().readProgress?.duplicateOutputs ?? 0, index);
        assert.equal(readFinalizationReason(current(), model.at), undefined);
        for (let noise = 0; noise < (seed + index) % 4; noise++) {
          capture('wc', seed % 3 ? '' : `opaque-${index}-${noise}-${seed}`, '');
          assert.equal(current().readProgress?.duplicateOutputs ?? 0, index);
        }
        if (index === (seed % 2)) recover();
      }
    }
    assert.equal(readFinalizationReason(current(), model.at), 'duplicateRead');
    assert(model.send({ type: 'BEGIN_READ_FINALIZATION', intentId: helperId, attempt: current().attempt, fence: current() }).ok);
    const reserve = () => model.send({ type: 'CONSUME', intentId: helperId, attempt: current().attempt, fence: current(), readFinalization: true });
    assert(reserve().ok);
    assert.equal(reserve().code, 'READ_FINALIZATION_UNAVAILABLE');
    const used = model.c.usage.ordinary;
    recover();
    assert.equal(reserve().code, 'READ_FINALIZATION_UNAVAILABLE');
    assert.equal(model.c.usage.ordinary, used);
    assert(model.send({ type: 'STOP' }).ok);
    assert(!model.send({ type: 'RECORD_RESULT', workId: helperId, attempt: current().attempt, fence: current(), requestId: 'seeded-help',
      resultId: 'late', status: 'partial', answer: '迟到的收尾' }).ok);
    assert.equal(model.c.results.length, 0);
  });
});
