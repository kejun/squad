import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { readFinalizationReason } from '../src/task/read-progress.js';
import { nextToolCallId } from '../src/task/tool-loop.js';
import { toolLoopOutput } from '../src/tool-loop-fingerprint.js';
import { LocalModel } from './local-model-fixture.js';

const report = '材料已整理并保存，核查记录包含所用来源。'.repeat(96);
const padding = JSON.stringify(report);
const substantiveChanges: Array<[name: string, before: string, after: string]> = [
  ['结构化布尔值', `{"note":${padding},"approved":true}`, `{"note":${padding},"approved":false}`],
  ['超出 JavaScript 精确整数范围的编号', `{"note":${padding},"id":9007199254740992}`, `{"note":${padding},"id":9007199254740993}`],
  ['结构化数组顺序', `{"note":${padding},"steps":["核准","发布"]}`, `{"note":${padding},"steps":["发布","核准"]}`],
  ['CSV 金额', `note,amount\n${padding},96121`, `note,amount\n${padding},96122`],
  ['文本金额的正负号', `${report}\n核查结论为净额 +100.30 元。`, `${report}\n核查结论为净额 -100.30 元。`],
  ['文本授权和否定', `${report}\n已获得发布授权，可以继续执行。`, `${report}\n未获得发布授权，禁止继续执行。`],
  ['有顺序含义的段落', `核准新版配置。\n清理旧版副本。\n${report}`, `清理旧版副本。\n核准新版配置。\n${report}`],
  ['前段文本字段', `首选承接方是蓝色队。\n${report}`, `首选承接方是绿色队。\n${report}`],
  ['实质性的新末尾', `${report}\n仍待确认最终期限。`, `${report}\n最终期限确定为下周三。`],
];

/** Prime the generic limit using equal results from distinct actions, then observe one consequential change. */
function observeChange(before: string, after: string) {
  const model = new LocalModel();
  const current = () => model.c.intents.find(work => work.id === model.work.id)!;
  const admission = (sequence: number) => {
    const work = current();
    const callId = nextToolCallId(work);
    const event = { intentId: work.id, attempt: work.attempt, callId, fence: work };
    const reply = model.send({ ...event, type: 'ADMIT_TOOL_CALL',
      call: { fingerprint: sequence.toString(16).padStart(64, '0'), readOnly: true } });
    return { event, reply };
  };
  const observe = (sequence: number, stdout: string) => {
    const { event, reply } = admission(sequence);
    assert.equal(reply.ok, true, reply.code);
    const observation = toolLoopOutput({ ok: true, code: 'succeeded', data: { stdout, stderr: '', truncated: false } },
      { kind: 'local', useful: true });
    const settled = model.send({ ...event, type: 'OBSERVE_TOOL_CALL', observation });
    assert.equal(settled.ok, true, settled.code);
  };
  for (let sequence = 1; sequence <= 8; sequence++) observe(sequence, before);
  assert.equal(current().toolLoop?.noProgress, 7);
  observe(9, after);
  return { noProgress: current().toolLoop?.noProgress,
    finalization: readFinalizationReason(current(), model.at), nextAllowed: admission(10).reply.ok };
}

describe('[BT_L144–BT_L145] 近似工具回执保留关键差异', () => {
  it.each(substantiveChanges)('%s 变化在八次边界前形成进展', (_name, before, after) => {
    assert.deepEqual(observeChange(before, after), { noProgress: 0, finalization: undefined, nextAllowed: true });
  });
});
