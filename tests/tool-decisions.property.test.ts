import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { readFinalizationReason } from '../src/task/read-progress.js';
import { nextToolCallId, type ToolLoopObservation } from '../src/task/tool-loop.js';
import type { Intent } from '../src/types.js';
import { LocalModel } from './local-model-fixture.js';

const digest = (key: number) => key.toString(16).padStart(64, '0');

function searchHistory() {
  const model = new LocalModel();
  const id = model.work.id;
  const current = () => model.c.intents.find(work => work.id === id)!;
  const scope = () => ({ intentId: id, attempt: current().attempt, fence: current() });
  const admit = (key: number, search: boolean) => {
    const event = { ...scope(), callId: nextToolCallId(current()) };
    const reply = model.send({ ...event, type: 'ADMIT_TOOL_CALL',
      call: { fingerprint: digest(key), readOnly: true, ...(search ? { exploratory: true } : {}) } });
    return { event, reply };
  };
  const settle = (key: number, observation: ToolLoopObservation, search: boolean) => {
    const { reply, event } = admit(key, search);
    assert(reply.ok, reply.code);
    assert(model.send({ ...event, type: 'OBSERVE_TOOL_CALL', observation }).ok);
    return event;
  };
  const recover = () => {
    assert(model.send({ type: 'RECOVER', config: model.c.config }).ok);
    assert(model.send({ type: 'CLAIM', intentId: id }).ok);
  };
  return { model, current, scope, admit, settle, recover };
}

const restartPositions = [1, 2, 4, 7];

describe('[BT_L171] 搜索探索跨恢复仍有界', () => {
  it.each(restartPositions)('第 %i 次搜索后重启仍只允许一次收尾', restartAt => {
    const history = searchHistory();
    const { model, current, scope, admit, settle, recover } = history;
    for (let count = 1; count <= 8; count++) {
      // Alternate the query identities, but return genuinely new source candidates.
      const observation = { digest: digest(100 + count), useful: true };
      const previous = settle(count % 2, observation, true);
      if (count === restartAt) {
        recover();
        assert.equal(model.send({ ...previous, type: 'OBSERVE_TOOL_CALL', observation }).code, 'STALE_ATTEMPT');
      }
      assert.equal(current().toolLoop?.noProgress, count);
      assert.equal(readFinalizationReason(current(), model.at), count === 8 ? 'toolCallStalled' : undefined);
    }
    assert.equal(admit(9, false).reply.code, 'READ_FINALIZATION_REQUIRED');
    assert(model.send({ ...scope(), type: 'BEGIN_READ_FINALIZATION' }).ok);
    const reserve = () => model.send({ ...scope(), type: 'CONSUME', readFinalization: true });
    assert(reserve().ok);
    const usage = model.c.usage.ordinary;
    recover();
    assert.equal(reserve().code, 'READ_FINALIZATION_UNAVAILABLE');
    assert.equal(model.c.usage.ordinary, usage);
  });

  it.each(restartPositions)('第 %i 次搜索后重启，真实新证据使预算内工具继续推进', restartAt => {
    const { model, current, admit, settle, recover } = searchHistory();
    const usage = model.c.usage.ordinary;
    for (let count = 1; count <= 7; count++) {
      settle(count % 2, { digest: digest(100 + count), useful: true }, true);
      if (count === restartAt) recover();
    }
    settle(9, { digest: digest(200), useful: true, progress: true }, false);
    // A verified acquisition can start a new search sequence, even for an earlier query.
    settle(1, { digest: digest(101), useful: true }, true);
    assert.equal(current().toolLoop?.noProgress, 1);
    assert.equal(readFinalizationReason(current(), model.at), undefined);
    assert(admit(10, false).reply.ok);
    assert.equal(model.c.usage.ordinary, usage + 1, 'Recovery reclaims the work once without charging at tool admission or observation');
  });
});

const partialDraft = { name: '已核对的目录.md', content: '可交接的真实材料。' };

function incompleteReply(model: LocalModel, owner: Intent, incomplete: 'partial' | 'failed', text: string, first = false) {
  return model.send({ type: 'DELIVER', workId: owner.id, fence: owner, attempt: owner.attempt, text,
    artifactIds: [], ...(first ? { artifacts: [partialDraft] } : {}), incomplete });
}

describe('[BT_L172] 重新规划机会和阶段材料跨恢复保持', () => {
  it.each([
    ['continue', 'partial'],
    ['continue', 'failed'],
    ['replan', 'partial'],
    ['replan', 'failed'],
  ] as const)('%s 续办重启后收到迟到结果，当前工作返回 %s', (action, status) => {
    const model = new LocalModel(input => { input.config.deliveryReport = 'summary'; });
    assert(incompleteReply(model, model.work, 'partial', '还缺一份原文。', true).ok);
    const savedCandidate = structuredClone(model.c.candidate);
    const recover = () => assert(model.send({ type: 'RECOVER', config: model.c.config }).ok);
    const claim = (id: string) => {
      assert(model.send({ type: 'CLAIM', intentId: id }).ok);
      return model.c.intents.find(work => work.id === id)!;
    };
    recover();
    assert.equal(incompleteReply(model, model.work, 'failed', '旧回复覆盖已有材料。').ok, false);
    assert.deepEqual(model.c.candidate, savedCandidate);
    const facilitator = claim(model.c.intents.find(work => work.kind === 'facilitator')!.id);
    assert(model.send({ type: 'COORDINATE', workId: facilitator.id, attempt: facilitator.attempt, fence: facilitator,
      decision: { action, reason: '已有阶段材料可复用。', ...(action === 'replan' ? { plan: '改用授权读取工具。' } : {}) } }).ok);
    const priorAttempt = claim(model.c.intents.find(work => work.kind === 'owner' && work.status === 'pending')!.id);
    recover();
    const current = claim(priorAttempt.id);
    assert.equal(incompleteReply(model, priorAttempt, 'failed', '上一次执行迟到。').code, 'STALE_ATTEMPT');
    assert.equal(model.c.outcome, null);
    assert(incompleteReply(model, current, status, '授权渠道仍未取得原文。').ok);
    assert.equal(model.c.outcome, 'partial');
    assert.equal(model.c.intents.filter(work => work.kind === 'facilitator').length, 1);
    const preserved = model.c.artifacts.find(artifact => artifact.content === partialDraft.content);
    assert(preserved && model.c.resilience?.frozen?.artifactIds.includes(preserved.id));
    assert.equal(model.c.reason, '授权渠道仍未取得原文。');
  });
});
