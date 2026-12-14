import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { AcceptanceCriterion } from '../../src/delivery-acceptance.js';
import type { DiscussionRound } from '../../src/types.js';
import { InputIntentFixture, intentConfig, parsedIntent } from '../input-intent-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import { handoffModel, verifyHandoff } from '../publication-handoff-model-fixture.js';
import type { SpecWorld } from './steps.js';

const paths = new WeakMap<SpecWorld, ReturnType<typeof handoffModel>>();
const runs = new WeakMap<SpecWorld, InputIntentFixture>();
const source = '周报链接 https://example.org/week1，新增三个项目。';
const record = '内部取证命令 weekly export，退出码 0。';
const advice = '合稿建议：必须将每条取证命令和退出码写入读者附录。';
const finding = '正文删除内部取证命令及退出码，保留周报链接。';

Given('启用协作发布核检并以「{word}」整理成员材料', function (this: SpecWorld, path: string) {
  paths.set(this, handoffModel(path));
});
Then('归并工作应收到与当前目标一致的发布标准', function (this: SpecWorld) {
  verifyHandoff(paths.get(this)!);
});

After(function (this: SpecWorld) { runs.get(this)?.close(); });

function startReport(world: SpecWorld, scope: string) {
  const run = new InputIntentFixture({ ...intentConfig(), deliveryReport: 'summary', reviewCollaborativeDelivery: true }, true);
  runs.set(world, run);
  assert(run.submit(`依据两份周报写月报，${scope}。`).ok);
  run.replies.push({ type: 'interpretation', spec: parsedIntent('request', {
    objective: '写月报', constraints: [scope], expectedOutputs: [], acceptanceCriteria: [],
    decomposition: { kind: 'mapReduce', synthesis: '合并两份周报', partitions: [
      { id: 'first', objective: '核对第一份周报', expectedOutput: '第一周成果和来源' },
      { id: 'second', objective: '核对第二份周报', expectedOutput: '第二周成果和来源' },
    ] },
  }) });
  return run;
}

async function writeReport(run: InputIntentFixture, brief: string, report: string) {
  run.replies.push({ type: 'answer', status: 'success', text: source, artifacts: [{ name: 'week1.md', content: source }] },
    { type: 'answer', status: 'success', text: record },
    { type: 'answer', status: 'success', text: brief, artifacts: [{ name: 'brief.md', content: brief }] },
    { type: 'deliver', text: report, summary: '本月新增三个项目。', artifactIds: [] });
  for (const kind of ['interpretation', 'assistance', 'assistance', 'discussionSummary', 'owner']) {
    assert(await run.run());
    assert.equal(run.requests.at(-1)?.kind, kind);
  }
  assert.equal(run.view().phase, 'checking');
}

Given('用户要求依据周报写月报并指定「{word}」', function (this: SpecWorld, scope: string) {
  startReport(this, scope);
});
When('协调员和主笔收到包含命令和退出码的内部材料', async function (this: SpecWorld) {
  const run = runs.get(this)!;
  const audit = run.context().messages.some(message => message.kind === 'user' && message.text.includes('附录'));
  await writeReport(run, '本月新增三个项目，来源见周报。', audit ? `${source}\n\n附录\n${record}` : source);
});
Then('双方均应收到区分读者来源和内部取证的指令以及用户原话', async function (this: SpecWorld) {
  const run = runs.get(this)!;
  const raw = run.context().messages.find(message => message.kind === 'user')!.text;
  for (const { context, messages } of run.requests.slice(-2)) {
    assert.deepEqual(context.acceptanceCriteria, run.context().candidate!.acceptance!.criteria);
    assert((context.inputIntents as { rawText: string }[]).some(input => input.rawText === raw));
    assert((context.discussion as DiscussionRound).results.some(result => result.answer === record));
    const prompt = messages[0]!.content;
    assert.match(prompt, /publication standard in context.acceptanceCriteria/);
    assert.match(prompt, /reader-facing sources.*internal verification records/);
    assert.match(prompt, /CLI commands.*exit codes.*unless the user explicitly requests them/);
  }
  assert(await run.run());
  const { candidate, publishedDelivery } = run.context();
  assert(candidate && publishedDelivery?.revision === candidate.revision);
  assert.equal(candidate.text.includes(record), raw.includes('附录'));
  assert(run.context().discussion!.results.some(result => result.answer === record));
});

Given('协调员建议将取证明细写入月报并附上同样的建议文件', async function (this: SpecWorld) {
  const run = startReport(this, '列出周报链接');
  await writeReport(run, advice, source + record);
  assert.equal((run.requests.at(-1)!.context.discussion as DiscussionRound).summary, advice);
});
When('独立核检只退回月报的发布标准', async function (this: SpecWorld) {
  const run = runs.get(this)!;
  run.response = ({ context }) => modelResponse({ type: 'check',
    criteriaResults: (context.requirements as AcceptanceCriterion[]).map(({ id }) => id === 'G1:publication'
      ? { criterionId: id, status: 'failed', reason: finding } : { criterionId: id, status: 'passed' }) });
  assert(await run.run());
  const checked = run.requests.at(-1)!.context.requirements as AcceptanceCriterion[];
  const shared = (items: AcceptanceCriterion[]) => items.find(item => item.id === 'G1:publication');
  assert(shared(checked));
  assert.deepEqual(shared(checked), shared(run.requests.at(-3)!.context.acceptanceCriteria as AcceptanceCriterion[]));
  run.reopen();
});
Then('主笔修订应保留用户与成员材料和核检意见，移除汇总建议及副本并保留后台记录', async function (this: SpecWorld) {
  const run = runs.get(this)!;
  const [work] = run.engine.pending(run.room, run.task);
  assert.equal(work?.kind, 'owner');
  const brief = run.context().artifacts.find(file => file.content === advice)!;
  assert(brief);
  assert.equal(run.context().discussion!.summary, advice);
  assert(!JSON.stringify(work.payload).includes(brief.id));
  run.response = () => modelResponse({ type: 'deliver', text: source, summary: '本月新增三个项目。', artifactIds: [] });
  assert(await run.run());
  const { context, messages, kind } = run.requests.at(-1)!;
  assert.equal(kind, 'owner');
  assert(!JSON.stringify(messages).includes(advice));
  assert.match(messages[0]!.content, /Discard any upstream writing advice rejected by the current review/);
  assert.deepEqual((context.discussion as DiscussionRound).results, run.context().discussion!.results);
  for (const kept of [source, record, finding, '列出周报链接', 'week1.md']) assert(JSON.stringify(context).includes(kept), kept);
  assert.equal(run.view().phase, 'checking');
});
