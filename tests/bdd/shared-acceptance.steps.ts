import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { AcceptanceCriterion } from '../../src/delivery-acceptance.js';
import type { Candidate } from '../../src/types.js';
import { fixtureJudgments } from '../delivery-protocol-fixture.js';
import { InputIntentFixture, intentConfig, parsedIntent } from '../input-intent-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import { sharedCriteriaAfterGoalChange } from '../shared-acceptance-model-fixture.js';
import type { SpecWorld } from './steps.js';

const countRule = '正文列出本月验收数量';
const sourceRule = '附上验收台账来源';
const rawRequest = `请两位同事分别核对验收数量和来源，汇总成业务月报。${countRule}。${sourceRule}。`;
const count = '本月验收 3 个接口。';
const source = '平台验收台账第 12 期。';
const report = `# 业务月报\n\n${count} 来源见附表。`;
const attachment = { name: '验收来源.md', content: source };
const runs = new WeakMap<SpecWorld, InputIntentFixture>();
const goalChanges = new WeakMap<SpecWorld, ReturnType<typeof sharedCriteriaAfterGoalChange>>();
const runFor = (world: SpecWorld) => runs.get(world)!;

async function planMonthlyReport(world: SpecWorld, mapped: boolean) {
  const run = new InputIntentFixture({ ...intentConfig(), deliveryReport: 'summary', reviewCollaborativeDelivery: true }, true);
  runs.set(world, run);
  const partition = (id: string, objective: string, expectedOutput: string, criterion: string) =>
    ({ id, objective, expectedOutput, ...(mapped ? { criterionRefs: [criterion] } : {}) });
  const spec = parsedIntent('request', {
    objective: '汇总业务月报', constraints: [], expectedOutputs: [], acceptanceCriteria: [countRule, sourceRule],
    decomposition: { kind: 'mapReduce', synthesis: '按验收数量和出处归并', partitions: [
      partition('count', '核对本月验收台账的数量', '已验收的接口数量', countRule),
      partition('source', '核对台账的出处', '台账名称与期数', sourceRule),
    ] },
  });
  run.response = () => modelResponse({ type: 'interpretation', spec });
  assert(run.submit(rawRequest).ok);
  assert(await run.run());
  assert.equal(run.requests.at(-1)?.kind, 'interpretation');
  assert.deepEqual(run.engine.pending(run.room, run.task).map(work => work.kind), ['assistance', 'assistance']);
  return run;
}

async function finishPartitions(run: InputIntentFixture) {
  run.response = ({ context }) => modelResponse({ type: 'answer', status: 'success',
    text: (context.partition as { id: string }).id === 'count' ? count : source });
  assert(await run.run());
  assert(await run.run());
  assert.deepEqual(run.engine.pending(run.room, run.task).map(work => work.kind), ['discussionSummary']);
  run.response = () => modelResponse({ type: 'answer', status: 'success', text: count + source });
  assert(await run.run());
}

async function submitMonthlyReport(run: InputIntentFixture, summary: string) {
  run.response = () => modelResponse({ type: 'deliver', text: report, summary, artifactIds: [], artifacts: [attachment] });
  assert(await run.run());
  assert.equal(run.requests.at(-1)?.kind, 'owner');
  assert.equal(run.view().phase, 'checking');
}

After(function (this: SpecWorld) { runs.get(this)?.close(); });

Given('用户要求月报核对验收数量和来源，分别交给两个分片', async function (this: SpecWorld) {
  await planMonthlyReport(this, true);
});

When('两个成员领取各自的分片并交回材料', async function (this: SpecWorld) {
  await finishPartitions(runFor(this));
});

Then('每个分片应收到自己负责的标准和预期产物并直接交给汇总', function (this: SpecWorld) {
  const run = runFor(this);
  const pending = run.engine.pending(run.room, run.task);
  assert.deepEqual(pending.map(work => work.kind), ['owner']);
  const full = pending[0]!.payload.acceptanceCriteria as AcceptanceCriterion[];
  const counts = full.find(item => item.text === countRule);
  const sources = full.find(item => item.text === sourceRule);
  assert(counts && sources);
  const members = run.requests.filter(request => request.kind === 'assistance');
  assert.equal(members.length, 2);
  for (const member of members) {
    const part = member.context.partition as { id: string; expectedOutput: string };
    const countsOnly = part.id === 'count';
    assert.equal(part.expectedOutput, countsOnly ? '已验收的接口数量' : '台账名称与期数');
    assert.deepEqual(member.context.acceptanceCriteria, [countsOnly ? counts : sources]);
    const context = JSON.stringify(member.context);
    assert(context.includes(rawRequest), '分片应保留直接用户原文');
    const peer = countsOnly ? sources : counts;
    assert(!context.includes(peer.id) && !context.includes(JSON.stringify(peer.text)), '其他分片的判据不能从另一处结构化字段再次进入请求');
    assert(!context.includes(countsOnly ? '台账名称与期数' : '已验收的接口数量'), '本片不能收到另一片的完整分工计划');
  }
  assert.deepEqual(run.context().discussion!.results.map(item => item.answer), [count, source]);
  assert.equal(run.context().usage.checks, 0);
});

When('主笔用汇总结果提交月报', async function (this: SpecWorld) {
  await submitMonthlyReport(runFor(this), count);
});

Then('独立检查员应按主笔执行前收到的标准和用户原话核检本版月报', async function (this: SpecWorld) {
  const run = runFor(this);
  const owner = run.requests.at(-1)!;
  const criteria = owner.context.acceptanceCriteria as AcceptanceCriterion[];
  const directInput = (owner.context.inputIntents as { id: string; rawText: string }[]).find(input => input.rawText === rawRequest);
  assert(directInput);
  const candidate = run.context().candidate!;
  assert.deepEqual(criteria, candidate.acceptance!.criteria);
  run.reopen();
  run.response = ({ context }) => modelResponse(fixtureJudgments(context.requirements as AcceptanceCriterion[]));
  assert(await run.run());
  const check = run.requests.at(-1)!;
  assert.equal(check.kind, 'check');
  const raw = (check.context.rawInputs as { id: string; text: string }[]).find(input => input.text === rawRequest);
  assert.deepEqual(raw, { id: directInput.id, text: directInput.rawText });
  const checked = check.context.requirements as AcceptanceCriterion[];
  assert.deepEqual(checked.map(item => item.id), criteria.map(item => item.id));
  for (const text of [countRule, sourceRule]) {
    const before = criteria.find(item => item.text === text);
    assert(before && before.sources.some(input => input.id === directInput.id));
    assert.deepEqual(checked.find(item => item.id === before.id), before);
  }
  assert.equal((check.context.candidate as Candidate).revision, candidate.revision);
  assert.equal(run.context().publishedDelivery?.revision, candidate.revision);
  assert.equal(run.context().usage.checks, 1);
});

Given('旧目标的主笔工作已经保存了本次验收标准', function (this: SpecWorld) {
  const scenario = sharedCriteriaAfterGoalChange();
  goalChanges.set(this, scenario);
  assert.equal(scenario.next().value, 'prepared');
});
When('用户更换目标并由新主笔交稿', function (this: SpecWorld) {
  assert.equal(goalChanges.get(this)!.next().value, 'submitted');
});
Then('新主笔和候选应共用新标准且旧工作不能交付', function (this: SpecWorld) {
  assert.equal(goalChanges.get(this)!.next().value, 'verified');
});

Given('既有计划只指定两个分片的目标和预期产物', async function (this: SpecWorld) {
  await planMonthlyReport(this, false);
});
When('成员完成这份计划的分片', async function (this: SpecWorld) {
  await finishPartitions(runFor(this));
});
Then('各片按原范围汇总且不产生逐片内容核检', function (this: SpecWorld) {
  const run = runFor(this);
  const members = run.requests.filter(request => request.kind === 'assistance');
  assert.deepEqual(members.map(({ context }) => (context.partition as { expectedOutput: string }).expectedOutput),
    ['已验收的接口数量', '台账名称与期数']);
  for (const { context } of members) assert.deepEqual(context.acceptanceCriteria ?? [], []);
  assert.deepEqual(run.context().discussion!.results.map(item => [item.status, item.answer]), [['success', count], ['success', source]]);
  assert.deepEqual(run.engine.pending(run.room, run.task).map(work => work.kind), ['owner']);
  assert.equal(run.context().usage.checks, 0);
});

Given('月报核检指出摘要与正文的验收数量不一致', async function (this: SpecWorld) {
  const run = await planMonthlyReport(this, true);
  await finishPartitions(run);
  await submitMonthlyReport(run, '本月验收 5 个接口。');
  run.response = request => modelResponse({ type: 'check',
    criteriaResults: (request.context.requirements as AcceptanceCriterion[]).map(({ id, text }) => text === countRule
      ? { criterionId: id, status: 'failed', reason: '摘要写了 5 个，正文及台账记录为 3 个。' }
      : { criterionId: id, status: 'passed' }) });
  assert(await run.run());
  assert.deepEqual(run.engine.pending(run.room, run.task).map(work => work.kind), ['owner']);
});
When('主笔按「{word}」提交当前候选', async function (this: SpecWorld, change: string) {
  const run = runFor(this);
  const candidate = run.context().candidate!;
  run.response = () => modelResponse({ type: 'deliver', text: report, summary: count,
    ...(change === '仅更新摘要' ? { artifactIds: candidate.artifactIds }
      : { artifactIds: [], artifacts: [{ ...attachment, content: `${source} 归档于月末。`, replacesArtifactId: candidate.artifactIds[0] }] }) });
  assert(await run.run());
  assert.equal(run.view().phase, 'checking');
});
Then('检查员应「{word}」并对新版全部标准给出结论', async function (this: SpecWorld, focus: string) {
  const run = runFor(this);
  const before = run.requests.filter(request => request.kind === 'check')[0]!.context.candidate as Candidate;
  const candidate = run.context().candidate!;
  assert.notEqual(candidate.revision, before.revision);
  run.response = ({ context }) => modelResponse(fixtureJudgments(context.requirements as AcceptanceCriterion[]));
  assert(await run.run());
  const check = run.requests.at(-1)!;
  assert.equal(check.kind, 'check');
  const summaryOnly = focus === '优先对照摘要与原正文';
  assert.equal(check.context.summaryChangedFrom, summaryOnly ? before.revision : undefined);
  assert.match(check.messages[0]!.content, summaryOnly ? /start by checking.*unchanged text and files/i : /read the entire visible text, summary and each deliverable file/i);
  assert.deepEqual(check.context.candidate, { revision: candidate.revision, text: report, summary: count });
  const criteria = check.context.requirements as AcceptanceCriterion[];
  assert.deepEqual(criteria.map(item => item.id), candidate.acceptance!.criteria.map(item => item.id));
  assert.equal(run.context().publishedDelivery?.revision, candidate.revision);
  assert.equal(run.context().usage.checks, 2);
});
