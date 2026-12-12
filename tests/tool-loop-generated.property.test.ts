import assert from 'node:assert/strict';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { applyToolLoopEvent, nextToolCallId, type ToolLoopObservation } from '../src/task/tool-loop.js';
import { toolLoopInputKey, toolLoopOutput } from '../src/tool-loop-fingerprint.js';
import type { Intent } from '../src/types.js';

const reproducible = { seed: 0x5132, numRuns: 1_000 };
const identifier = fc.stringMatching(/^[a-z]{1,12}$/);
const count = fc.integer({ min: 1, max: 100_000 });
const layers = fc.array(fc.record({ field: identifier, required: fc.boolean() }), { minLength: 2, maxLength: 6 });
const orderedSteps = fc.uniqueArray(identifier, { minLength: 2, maxLength: 6 });

type Filter = { field: string; required: boolean };

function nestedInput(filters: Filter[], leaf: Record<string, unknown>, reversed = false) {
  return filters.reduce((inner, { field, required }) => reversed
    ? { required, children: [inner], field }
    : { field, children: [inner], required }, leaf);
}

function inputKey(input: unknown, scope?: unknown) {
  const key = toolLoopInputKey('externalTool', input, scope);
  assert.ok(key, 'A bounded JSON request must have a fingerprint');
  return key;
}

function receipt(stdout: string, source?: { id: string; revision: number }) {
  const observation = toolLoopOutput({ ok: true, code: 'succeeded', data: { stdout, stderr: '', truncated: false, ...(source ? { source } : {}) } },
    { kind: 'local' });
  assert.ok(observation, 'A bounded successful tool receipt must produce an observation');
  return observation;
}

function toolHistory() {
  const work: Intent = {
    id: 'read-work', kind: 'owner', target: 'reader', payload: {}, status: 'inflight', replay: 'safe',
    attempt: 1, deadline: null, bucket: 'ordinary', requestCount: 0, epoch: 1, goalVersion: 1,
  };
  const observe = (fingerprint: string, observation: ToolLoopObservation) => {
    const callId = nextToolCallId(work);
    const event = { at: work.toolLoop?.sequence ?? 0, intentId: work.id, attempt: work.attempt, callId };
    applyToolLoopEvent(work, { ...event, id: callId + ':admit', type: 'ADMIT_TOOL_CALL',
      call: { fingerprint, readOnly: true } });
    applyToolLoopEvent(work, { ...event, id: callId + ':observe', type: 'OBSERVE_TOOL_CALL', observation });
  };
  return { work, observe };
}

function consecutiveReceipts(first: ToolLoopObservation, second: ToolLoopObservation) {
  const { work, observe } = toolHistory();
  observe(inputKey({ offset: 0 }), first);
  observe(inputKey({ offset: 1 }), first);
  assert.equal(work.toolLoop?.noProgress, 1);
  observe(inputKey({ offset: 2 }), second);
  return work.toolLoop?.noProgress;
}

it('[BT_L141] 仅重排键的只读请求第二次即收尾，步骤、版本或工作区变化仍可继续', () => {
  const result = receipt('已取得当前版本的原始记录。');
  fc.assert(fc.property(layers, orderedSteps, identifier, count, (filters, steps, workspace, revision) => {
    const scope = { workspace: { id: workspace, revision } };
    const input = nestedInput(filters, { steps, revision });
    const original = inputKey(input, scope);
    const after = (next: string) => {
      const { work, observe } = toolHistory();
      observe(original, result);
      assert.equal(work.toolLoop?.stopReason, undefined);
      observe(next, result);
      return work.toolLoop?.stopReason;
    };
    assert.equal(after(inputKey(nestedInput(filters, { revision, steps }, true), scope)), 'toolCallRepeated');
    assert.equal(after(inputKey(nestedInput(filters, { steps: [...steps].reverse(), revision }), scope)), undefined);
    assert.equal(after(inputKey(nestedInput(filters, { steps, revision: revision + 1 }), scope)), undefined);
    assert.equal(after(inputKey(input, { workspace: { id: workspace, revision: revision + 1 } })), undefined);
  }), reproducible);
});

describe('工具回执的语义相似度', () => {
  it('[BT_L144] 仅变更普通段落的格式空白仍计无进展', () => {
    fc.assert(fc.property(identifier, count, fc.constantFrom('  ', '\n', '\t', '\n  '), (source, total, spacing) => {
      const original = receipt(`the reviewed record lists ${total} documents from ${source} with matching release metadata.`);
      const reformatted = receipt(`the reviewed record lists ${total} documents${spacing}from ${source} with matching release metadata.`);

      const { work, observe } = toolHistory();
      observe(inputKey({ offset: 0 }), original);
      for (let offset = 1; offset <= 8; offset++) {
        observe(inputKey({ offset }), reformatted);
        assert.equal(work.toolLoop?.noProgress, offset);
        assert.equal(work.toolLoop?.stopReason, offset === 8 ? 'toolCallStalled' : undefined);
      }
    }), reproducible);
  });

  it('[BT_L145] 正文金额变化让高度相似的回执形成可区分结果', () => {
    fc.assert(fc.property(count, fc.integer({ min: 2, max: 5 }), (amount, repetitions) => {
      const shared = 'the original record contains the same review details and supporting materials. '.repeat(repetitions);
      const original = receipt(`${shared}the current balance is +${amount} units.`);
      const changed = receipt(`${shared}the current balance is -${amount} units.`);

      assert.equal(consecutiveReceipts(original, changed), 0);
    }), reproducible);
  });

  it('[BT_L145] 独立否定回答的句读改变后续命题的含义', () => {
    const negation = fc.constantFrom('No', 'no', 'NO');
    const boundary = fc.constantFrom(',', '.');
    fc.assert(fc.property(identifier, count, negation, boundary, (source, total, negative, punctuation) => {
      const context = `The review lists ${total} records from ${source}. Can the work be closed now? `;
      const actionRequired = receipt(`${context}${negative}${punctuation} further action is required.`);
      const noActionRequired = receipt(`${context}${negative} further action is required.`);

      assert.equal(consecutiveReceipts(actionRequired, noActionRequired), 0);
    }), reproducible);
  });

  it('[BT_L145] 相同正文但不同来源版本仍形成可区分结果', () => {
    fc.assert(fc.property(identifier, count, (id, revision) => {
      const prose = 'the original record contains the same review details and supporting materials.';
      const original = receipt(prose, { id, revision });
      const changed = receipt(prose, { id, revision: revision + 1 });

      assert.equal(consecutiveReceipts(original, changed), 0);
    }), reproducible);
  });
});
