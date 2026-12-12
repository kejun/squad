import assert from 'node:assert/strict';
import fc from 'fast-check';
import { it } from 'vitest';
import { TeamEngine } from '../src/engine.js';
import { MemoryStore } from '../src/store.js';
import { localModelInput } from './local-model-fixture.js';

// Host-side idempotency only. This does not exercise the Pi Durable integration in BT_D01.
it('[BT_K05] 重放和恢复只登记一次，同一提交身份可在不同群聊独立使用', () => {
  const action = fc.constantFrom('replay', 'conflict', 'recover', 'otherRoom');
  fc.assert(fc.property(fc.nat(999_999), fc.array(action, { maxLength: 8 }), (batch, actions) => {
    const store = new MemoryStore();
    const config = localModelInput().config;
    const open = () => new TeamEngine(store, config, () => 1);
    let engine = open();
    const id = `batch-${batch}`, text = `汇总第${batch}批订单`;
    const original = engine.submit('orders', { id, text });
    assert(original.ok && original.taskId);
    for (const step of [...actions, 'conflict', 'replay']) {
      if (step === 'recover') {
        engine = open();
        engine.recover('orders');
      } else if (step === 'otherRoom') {
        const other = engine.submit('returns', { id, text: '汇总退款' });
        assert(other.ok && other.taskId);
        assert.equal(engine.view('returns', other.taskId)!.context.goal.text, '汇总退款');
      } else if (step === 'conflict') {
        assert.equal(engine.submit('orders', { id, text: text + '及退款' }).code, 'REQUEST_ID_CONFLICT');
      } else {
        assert.deepEqual(engine.submit('orders', { text, id }), { ...original, duplicate: true });
      }
    }
    assert.deepEqual(Object.keys(store.read('orders').tasks), [original.taskId]);
    const context = engine.view('orders', original.taskId)!.context;
    assert.deepEqual(context.messages.filter(message => message.author === 'user').map(message => message.text), [text]);
    assert.equal(engine.pending('orders', original.taskId).length, 1);
    assert.equal(context.usage.ordinary, 0);
  }), { seed: 0xd01, numRuns: 1_000 });
}, 60_000);
