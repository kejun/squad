import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Given, Then, When } from '@cucumber/cucumber';
import type { ToolReceipt, ToolReceiptKey } from '../../src/pi-reconciliation.js';
import { WorkFailure } from '../../src/runner.js';
import { piFixture } from '../pi-fixture.js';
import type { SpecWorld } from './steps.js';

interface ToolCase {
  calls: ToolReceiptKey[];
  queries: ToolReceiptKey[];
  receipts: Map<string, ToolReceipt>;
  external: string;
  key: ToolReceiptKey;
}
const cases = new WeakMap<SpecWorld, ToolCase>();
const operation = ({ roomId, taskId, intentId }: ToolReceiptKey) => JSON.stringify([roomId, taskId, intentId]);

function prepare(world: SpecWorld, fault: 'network' | 'denied' | 'timeout') {
  const f = piFixture(world);
  const write = fault === 'timeout';
  const tool = write ? 'writeArtifact' : 'read';
  const text = '核对月报资料';
  assert.equal(f.engine.submit(f.room, { id: 'M1', text,
    goal: { text, constraints: [], criteria: ['资料完整'], requiredArtifacts: 0 } }).taskId, f.task);
  assert(f.engine.send(f.room, f.task, { type: 'TOOL', id: 'tool-request', at: f.now,
    tool, replay: write ? 'unsafe' : 'safe', payload: { name: 'monthly.md' } }).ok);
  const intent = f.engine.pending(f.room, f.task).find(work => work.kind === 'tool');
  assert(intent);
  const state: ToolCase = {
    key: { roomId: f.room, taskId: f.task, intentId: intent.id, attempt: 1 },
    external: join(f.directory, 'external-ledger.jsonl'), receipts: new Map(), calls: [], queries: [],
  };
  cases.set(world, state);
  f.adapter = {
    async execute(work) {
      assert.equal(work.kind, 'tool');
      assert.equal(work.payload.tool, tool);
      const key = { roomId: f.room, taskId: f.task, intentId: work.id, attempt: work.attempt };
      state.calls.push(key);
      if (write) {
        // This append is deliberately non-idempotent. Only the provider retains evidence.
        const record = { ...key, status: 'succeeded' as const, resultId: 'monthly.md#1' };
        appendFileSync(state.external, JSON.stringify(record) + '\n');
        state.receipts.set(operation(key), { ...record, source: 'idempotency' });
        throw new WorkFailure('write receipt timeout', true, true);
      }
      if (fault === 'denied') throw new WorkFailure('permission denied');
      if (state.calls.length === 1) throw new WorkFailure('network', true);
      return { type: 'settled' };
    },
  };
  return state;
}

function view(world: SpecWorld) {
  const f = piFixture(world);
  return f.engine.view(f.room, f.task)!;
}

function toolStatus(world: SpecWorld) {
  const { key } = cases.get(world)!;
  return view(world).context.intents.find(work => work.id === key.intentId)!.status;
}

function assertNotReplayed(world: SpecWorld) {
  const f = piFixture(world), state = cases.get(world)!;
  assert.deepEqual(state.calls, [state.key]);
  assert.deepEqual(state.queries, [state.key]);
  assert.equal(readFileSync(state.external, 'utf8').trim().split('\n').length, 1);
  assert.equal(view(world).context.usage.retries, 0);
  assert.deepEqual(f.engine.pending(f.room, f.task), []);
}

Given('外部动作可能已经发生但本地没有完成回执', async function (this: SpecWorld) {
  const f = piFixture(this), state = prepare(this, 'timeout');
  assert(await f.host.runOne(f.room, f.task, state.key.intentId));
  assert.equal(toolStatus(this), 'uncertain');
  assert.deepEqual(state.calls, [state.key]);
  assert(!view(this).context.trace.some(entry => entry.event === 'RECONCILED'));
});

When('恢复处理得到{string}', async function (this: SpecWorld, condition: string) {
  const f = piFixture(this), state = cases.get(this)!;
  assert(['外部幂等身份确认操作已成功', '可查询实际结果并确认已经成功', '既不能去重也不能确认是否已经执行'].includes(condition));
  await f.reopen();
  await f.recover(async key => {
    state.queries.push(key);
    if (condition === '外部幂等身份确认操作已成功') return state.receipts.get(operation(key)) ?? null;
    if (condition === '可查询实际结果并确认已经成功') {
      const result = JSON.parse(readFileSync(state.external, 'utf8'));
      return { ...result, source: 'lookup' };
    }
    // A receipt from another room with the same task and intent IDs is not proof.
    const unrelated = state.receipts.get(operation(key))!;
    return { ...unrelated, roomId: 'another-room' };
  });
  // Redelivering the original ticket must not call the provider a second time.
  assert.equal(await f.host.runOne(f.room, f.task, state.key.intentId), false);
  await f.reopen(); // Read the durable confirmation, not the query's in-memory response.
});

Then('不应盲目重复外部动作', function (this: SpecWorld) { assertNotReplayed(this); });

Given('工具具有{string}且本次出现{string}', function (this: SpecWorld, safety: string, failure: string) {
  if (safety === '可安全重复的读取') {
    assert(['瞬态网络错误', '权限被拒绝'].includes(failure));
    prepare(this, failure === '瞬态网络错误' ? 'network' : 'denied');
  } else {
    assert.equal(safety, '无法确认结果的写操作');
    assert.equal(failure, '超时且回执不确定');
    prepare(this, 'timeout');
  }
});

Given('瞬态补试额度尚未用尽', function (this: SpecWorld) {
  const { usage, config } = view(this).context;
  assert.equal(config.limits.retries - usage.retries, 1);
});

When('系统处理工具错误', async function (this: SpecWorld) {
  const f = piFixture(this), state = cases.get(this)!;
  assert(await f.host.runOne(f.room, f.task, state.key.intentId));
  if (toolStatus(this) === 'uncertain') {
    await f.reopen();
    await f.recover(async key => { state.queries.push(key); return null; });
  } else if (toolStatus(this) === 'pending') {
    assert(await f.host.runOne(f.room, f.task, state.key.intentId));
  }
});

Then('应采取{string}', function (this: SpecWorld, action: string) {
  const f = piFixture(this), state = cases.get(this)!;
  const { phase, context } = view(this);
  const receipts = context.trace.filter(entry => entry.event === 'RECONCILED');
  if (action === '补记已有结果' || action === '关联查询到的结果') {
    assert.equal(toolStatus(this), 'done');
    const source = action === '补记已有结果' ? 'idempotency' : 'lookup';
    assert.deepEqual(receipts.map(entry => entry.detail), [
      state.key.intentId + ':confirmed:' + JSON.stringify({ source, resultId: 'monthly.md#1' }),
    ]);
  } else if (action === '在额度内补试一次') {
    assert.deepEqual(state.calls, [state.key, { ...state.key, attempt: 2 }]);
    assert.equal(context.usage.retries, 1);
    assert.equal(context.usage.ordinary, 2);
    assert.equal(toolStatus(this), 'done');
    assert.equal(phase, 'running');
  } else if (action === '返回明确缺口而不反复补试') {
    assert.equal(phase, 'waitingHuman');
    assert.match(context.reason, /permission denied/);
    assert.deepEqual(state.calls, [state.key]);
    assert.equal(context.usage.retries, 0);
    assert.deepEqual(f.engine.pending(f.room, f.task), []);
  } else {
    assert(['等待人类并说明结果不确定', '先核对而不盲目重复'].includes(action));
    assert.equal(phase, 'waitingHuman');
    assert.match(context.reason, /uncertain/i);
    assert.equal(toolStatus(this), 'uncertain');
    assert.equal(receipts.length, 0);
    assert.equal(f.engine.send(f.room, f.task, { type: 'CONTINUE', id: 'resume', at: f.now }).code, 'UNRESOLVED_WORK');
    if (action === '先核对而不盲目重复') assertNotReplayed(this);
  }
});
