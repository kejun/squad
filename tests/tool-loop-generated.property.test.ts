import assert from 'node:assert/strict';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { applyToolLoopEvent, nextToolCallId, type ToolLoopObservation } from '../src/task/tool-loop.js';
import { toolLoopInputKey, toolLoopOutput } from '../src/tool-loop-fingerprint.js';
import type { Intent } from '../src/types.js';

const reproducible = { seed: 0x5132, numRuns: 64 };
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

function consecutiveReceipts(first: ToolLoopObservation, second: ToolLoopObservation) {
  const work: Intent = {
    id: 'read-work', kind: 'owner', target: 'reader', payload: {}, status: 'inflight', replay: 'safe',
    attempt: 1, deadline: null, bucket: 'ordinary', requestCount: 0, epoch: 1, goalVersion: 1,
  };
  const observe = (offset: number, observation: ToolLoopObservation) => {
    const callId = nextToolCallId(work);
    const event = { at: offset, intentId: work.id, attempt: work.attempt, callId };
    applyToolLoopEvent(work, { ...event, id: callId + ':admit', type: 'ADMIT_TOOL_CALL',
      call: { fingerprint: inputKey({ offset }), readOnly: true } });
    applyToolLoopEvent(work, { ...event, id: callId + ':observe', type: 'OBSERVE_TOOL_CALL', observation });
  };
  observe(0, first);
  observe(1, second);
  return work.toolLoop?.noProgress;
}

describe('工具调用的参数等价关系', () => {
  it('[BT_L141] 深层对象键顺序变化保持同一参数指纹', () => {
    fc.assert(fc.property(layers, orderedSteps, (filters, steps) => {
      const original = nestedInput(filters, { steps, mode: 'read' });
      const reordered = nestedInput(filters, { mode: 'read', steps }, true);

      assert.equal(inputKey(reordered), inputKey(original));
    }), reproducible);
  });

  it('[BT_L141] 反转互异的数组元素顺序改变参数指纹', () => {
    fc.assert(fc.property(layers, orderedSteps, (filters, steps) => {
      const original = nestedInput(filters, { steps });
      const reordered = nestedInput(filters, { steps: [...steps].reverse() });

      assert.notEqual(inputKey(reordered), inputKey(original));
    }), reproducible);
  });

  it('[BT_L141] 改变嵌套事实区分同一结构的参数', () => {
    fc.assert(fc.property(layers, count, (filters, revision) => {
      const original = nestedInput(filters, { document: { revision } });
      const changed = nestedInput(filters, { document: { revision: revision + 1 } });

      assert.notEqual(inputKey(changed), inputKey(original));
    }), reproducible);
  });

  it('[BT_L141] 改变调用范围区分相同参数的请求', () => {
    fc.assert(fc.property(layers, identifier, count, (filters, workspace, revision) => {
      const input = nestedInput(filters, { mode: 'read' });
      const original = { workspace: { id: workspace, revision } };
      const changed = { workspace: { id: workspace, revision: revision + 1 } };

      assert.notEqual(inputKey(input, changed), inputKey(input, original));
    }), reproducible);
  });
});

describe('工具回执的语义相似度', () => {
  it('[BT_L144] 仅变更普通段落的格式空白仍计无进展', () => {
    fc.assert(fc.property(identifier, count, fc.constantFrom('  ', '\n', '\t', '\n  '), (source, total, spacing) => {
      const original = receipt(`the reviewed record lists ${total} documents from ${source} with matching release metadata.`);
      const reformatted = receipt(`the reviewed record lists ${total} documents${spacing}from ${source} with matching release metadata.`);

      assert.equal(consecutiveReceipts(original, reformatted), 1);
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
