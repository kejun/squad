import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import fc from 'fast-check';
import { it } from 'vitest';
import { readFinalizationReason } from '../src/task/read-progress.js';
import { requestPageOperation, settlePageOperation } from './evidence-pagination-model-fixture.js';
import { LocalModel } from './local-model-fixture.js';

const numRuns = process.env.SQUAD_PROPERTY_PROFILE === 'smoke' ? 32 : 1_000;

it('[BT_L135, BT_L137] 同内容变体在恢复后只允许一次收尾，停止后不能补交', async () => {
  const scenario = fc.record({
    routes: fc.shuffledSubarray(['tail', 'awk', 'python3'], { minLength: 3 }),
    noise: fc.tuple(fc.array(fc.boolean(), { maxLength: 3 }), fc.array(fc.boolean(), { maxLength: 3 })),
    stderrOnly: fc.boolean(), recoverAfter: fc.integer({ min: 0, max: 1 }),
    delay: fc.integer({ min: 1, max: 4 }), copies: fc.integer({ min: 1, max: 5 }),
  });
  await fc.assert(fc.asyncProperty(scenario, async ({ routes, noise, stderrOnly, recoverAfter, delay, copies }) => {
    await setImmediate();
    const model = new LocalModel(input => {
      Object.assign(input.config.limits, { ordinary: Number.MAX_SAFE_INTEGER, workTimeoutMs: 600_000 });
    });
    assert(model.send({ type: 'HELP', workId: model.work.id, fence: model.work, caller: 'A', target: 'B', requestId: 'read-help',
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
      const id = `op-${++operationId}`;
      const action = { type: 'runCli', executable, args: [`window-${operationId}`] } as const;
      assert(requestPageOperation(model, { ...action, args: [...action.args] }, id).ok);
      settlePageOperation(model, id, { ok: true, code: 'succeeded', data: { stdout, stderr, truncated: false } });
      model.at += delay;
    };
    const body = `相同内容 🛰\n`.repeat(copies);
    const stdout = !stderrOnly ? body : '', stderr = !stderrOnly ? '' : body;
    for (let index = 0; index < 3; index++) {
      capture(routes[index]!, stdout, stderr);
      if (index < 2) {
        assert.equal(current().readProgress?.duplicateOutputs ?? 0, index);
        assert.equal(readFinalizationReason(current(), model.at), undefined);
        for (const [position, empty] of noise[index]!.entries()) {
          capture('wc', empty ? '' : `opaque-${index}-${position}`, '');
          assert.equal(current().readProgress?.duplicateOutputs ?? 0, index);
        }
        if (index === recoverAfter) recover();
      }
    }
    assert.equal(readFinalizationReason(current(), model.at), 'duplicateRead');
    assert(model.send({ type: 'BEGIN_READ_FINALIZATION', intentId: helperId, attempt: current().attempt, fence: current() }).ok);
    const reserve = () => model.send({ type: 'CONSUME', intentId: helperId, attempt: current().attempt, fence: current(), readFinalization: true });
    const before = model.c.usage.ordinary;
    assert(reserve().ok);
    assert.equal(model.c.usage.ordinary, before + 1);
    assert.equal(reserve().code, 'READ_FINALIZATION_UNAVAILABLE');
    assert.equal(model.c.usage.ordinary, before + 1);
    recover();
    assert.equal(reserve().code, 'READ_FINALIZATION_UNAVAILABLE');
    assert.equal(model.c.usage.ordinary, before + 1);
    assert(model.send({ type: 'STOP' }).ok);
    assert(!model.send({ type: 'RECORD_RESULT', workId: helperId, attempt: current().attempt, fence: current(), requestId: 'read-help',
      resultId: 'late', status: 'partial', answer: '迟到的收尾' }).ok);
    assert.equal(model.c.results.length, 0);
  }), { seed: 0x135137, numRuns });
}, 240_000);
