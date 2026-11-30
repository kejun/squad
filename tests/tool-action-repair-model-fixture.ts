import assert from 'node:assert/strict';
import { claimHandoff, reportHandoff, submitHandoff } from './downstream-handoff-model-fixture.js';
import { LocalModel } from './local-model-fixture.js';
import { CapacityModel } from './map-capacity-model-fixture.js';

const setup = (checks: number) => {
  const model = new LocalModel(input => { input.config.limits.checks = checks; });
  submitHandoff(model);
  const work = claimHandoff(model, 'check');
  const repair = (issue = 'invalid_tool_request') => model.send({
    type: 'REGENERATE_MODEL_OUTPUT', intentId: work.id, fence: work, issue,
  });
  return { model, work, repair };
};

const allowed = setup(3);
assert.equal(allowed.repair('invalid_json').code, 'OUTPUT_REPAIR_NOT_ALLOWED');
assert(allowed.repair().ok);
assert(allowed.model.send({ type: 'CONSUME', intentId: allowed.work.id, fence: allowed.work }).ok);
assert(allowed.repair().ok);
assert(allowed.model.send({ type: 'CONSUME', intentId: allowed.work.id, fence: allowed.work }).ok);
assert.equal(allowed.repair().code, 'CHECK_BUDGET_EXHAUSTED');
assert(reportHandoff(allowed.model, allowed.work).ok);
assert.equal(allowed.model.c.outcome, 'complete');
assert.equal(allowed.model.c.usage.checks, 3);
assert.equal(allowed.model.c.usage.retries, 2);
assert.equal(allowed.model.c.deliveryCycle?.retry, undefined);

const exhausted = setup(1);
assert.equal(exhausted.repair().code, 'CHECK_BUDGET_EXHAUSTED');
assert.equal(exhausted.model.c.usage.retries, 0);

const stopped = setup(3);
assert(stopped.model.send({ type: 'STOP' }).ok);
assert(!stopped.repair().ok);
assert.equal(stopped.model.c.usage.checks, 1);
assert.equal(stopped.model.c.usage.retries, 0);

function failedResponse(model: LocalModel, work: ReturnType<typeof claimHandoff>, field?: string) {
  return model.send({ type: 'WORK_FAILED', intentId: work.id, attempt: work.attempt, fence: work, transient: true,
    reason: field ? '无效结构' : '临时不能连接供应商',
    ...(field ? { checkDiagnostic: { code: 'CHECK_INVALID_RESULT', outputIssue: 'invalid_work_output', invalidFields: [field] } } : {}) });
}

function manualCheckModel() {
  const { model, work } = setup(4);
  const results = model.c.candidate!.acceptance!.criteria.map(criterion => ({ criterionId: criterion.id, status: 'failed' as const, reason: '尚未核查' }));
  assert(reportHandoff(model, work, results).ok);
  assert(model.send({ type: 'CONTINUE', retryCheck: true }).ok);
  return model;
}

function assertStructuredRewrite(manual: boolean) {
  const { model, work } = manual ? (() => { const model = manualCheckModel(); return { model, work: claimHandoff(model, 'check') }; })() : setup(4);
  const revision = model.c.candidate!.revision;
  assert(failedResponse(model, work, 'type').ok);
  assert.deepEqual(model.c.deliveryCycle?.retry, { workId: work.id, status: 'reserved' });
  const second = claimHandoff(model, 'check');
  assert.equal(second.id, work.id);
  assert(failedResponse(model, second, 'criteriaResults').ok);
  assert.deepEqual(model.c.deliveryCycle?.retry, { workId: work.id, status: 'reserved' });
  assert(model.send({ type: 'RECOVER', config: model.c.config }).ok);
  const third = claimHandoff(model, 'check');
  assert.equal(third.id, work.id);
  assert.equal(third.deadline, work.deadline);
  assert.equal(model.c.candidate!.revision, revision);
  assert.deepEqual(third.checkDiagnostics?.map(item => item.diagnostic.invalidFields), [['type'], ['criteriaResults']]);
  assert(reportHandoff(model, third).ok);
  assert.equal(model.c.outcome, 'complete');
  assert.equal(model.c.usage.checks, manual ? 4 : 3);
  assert.equal(model.c.usage.retries, 2);
}

assertStructuredRewrite(false);
assertStructuredRewrite(true);
const manualTransport = manualCheckModel();
assert(failedResponse(manualTransport, claimHandoff(manualTransport, 'check')).ok);
assert.equal(manualTransport.c.outcome, 'complete');
assert.equal(manualTransport.c.usage.retries, 0);
assert.equal(manualTransport.c.deliveryCycle?.retry, undefined);

console.log('Structured check and tool repairs: two rewrites, original scope and deadline, persisted permit, budget and stop protected.');

const map = new CapacityModel(input => { input.config.limits.retries = 1; });
map.claim(); map.consume(); assert(map.interpret().ok);
const partition = map.pending('assistance')[0]!;
assert(map.send({ type: 'CLAIM', intentId: partition.id }).ok);
const claimed = map.context.intents.find(work => work.id === partition.id)!;
const consume = () => map.send({ type: 'CONSUME', intentId: claimed.id, fence: claimed, attempt: claimed.attempt });
assert(consume().ok);
assert(map.send({ type: 'REGENERATE_MODEL_OUTPUT', intentId: claimed.id, fence: claimed, issue: 'invalid_tool_request' }).ok);
assert(consume().ok);
assert(consume().ok);
assert.equal(map.context.usage.retries, 1);
const partial = { type: 'DISCUSSION_RESULT', discussionId: claimed.discussionId!, workId: claimed.id, fence: claimed,
  text: '保留已取得的一条证据，补充资料待确认', status: 'partial', artifacts: [{ name: '已获取.md', content: '已获取证据' }] } as const;
assert(map.send({ ...partial, artifacts: [...partial.artifacts] }).ok);
const result = map.context.discussion!.results.find(item => item.target === claimed.target)!;
assert.equal(result.status, 'partial');
assert.equal(result.answer, partial.text);
assert.equal(result.artifactIds.length, 1);
assert.equal(map.context.artifacts.find(item => item.id === result.artifactIds[0])?.content, '已获取证据');
assert(!map.send({ ...partial, artifacts: [...partial.artifacts] }).ok);
