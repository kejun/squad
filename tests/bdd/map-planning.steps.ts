import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { SpecWorld } from './steps.js';
import { InputIntentFixture, parsedIntent } from '../input-intent-fixture.js';
import { documentUrls, groupedIntent } from '../map-capacity-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';

const website = parsedIntent('request', {
  objective: '创建单页个人网站',
  constraints: ['仅交付单个 HTML 文件'],
  expectedOutputs: ['index.html'],
  acceptanceCriteria: ['包含简介与联系方式', '支持键盘操作'],
});
const batch = groupedIntent(2);
const shortMaterials = parsedIntent('request', {
  objective: '逐份核对八条简短公告的发布日期',
  constraints: ['对八条公告使用同一日期核对口径'],
  expectedOutputs: ['逐项日期与出处'],
  acceptanceCriteria: ['每条公告有单独结果和出处'],
  decomposition: {
    ...batch.decomposition!,
    synthesis: '汇总八条公告的逐项日期与出处。',
    partitions: batch.decomposition!.partitions.map(part => ({
      ...part,
      objective: part.objective.replace('研究以下来源', '按同一日期规则核对以下短公告'),
      expectedOutput: '为每条公告分别回交日期和原始出处。',
    })),
  },
});
const collaborativeTrip = parsedIntent('request', {
  objective: '制定一份三人 14 天的欧洲自由行攻略',
  constraints: ['由多名成员实际贡献并汇总'],
  expectedOutputs: ['行程与三人预算'],
  acceptanceCriteria: ['覆盖 14 天并采用两项成员成果'],
  collaboration: { mode: 'parallel', reason: '路线可行性和预算可以用同一假设独立完成' },
  decomposition: {
    kind: 'mapReduce',
    sharedInputs: ['三人 14 天，暂定巴黎至罗马路线，日期留待确认'],
    synthesis: '用路线与预算材料形成一份三人行程。',
    partitions: [
      { id: 'route', objective: '评估停留顺序和转场', expectedOutput: '按城市的晚数与各段转场耗时' },
      { id: 'budget', objective: '按共同路线估算三人费用', expectedOutput: '三人住宿、餐饮和活动的区间估算' },
    ],
  },
});
const tasks = new Map([
  ['单页网站', '创建单页个人网站；仅交付单个 HTML 文件 index.html；包含简介与联系方式，支持键盘操作。'],
  ['八份同类短材料', `逐份核对以下八条简短公告的发布日期；使用同一日期核对口径；每条保留独立结果和出处。\n${documentUrls.join('\n')}`],
  ['多人完成欧洲旅行攻略', '制定一份三人 14 天的欧洲自由行攻略。请多名成员一起完成，由负责人汇总各自实际产出。'],
]);
const plans = new Map([['主笔直达', website], ['组合轻量核对', shortMaterials], ['独立攻略分工', collaborativeTrip]]);
const fixtures = new WeakMap<SpecWorld, InputIntentFixture>();
const fixture = (world: SpecWorld) => fixtures.get(world)!;

After(function (this: SpecWorld) { fixtures.get(this)?.close(); });

Given('用户提交需要理解的「{word}」且分片资源充足', function (this: SpecWorld, task: string) {
  const request = tasks.get(task);
  assert(request, `未知任务样例 ${task}`);
  const run = new InputIntentFixture();
  fixtures.set(this, run);
  assert(run.submit(request).ok);
});

When('宿主在一次理解请求中取得「{word}」', async function (this: SpecWorld, plan: string) {
  const run = fixture(this);
  const spec = plans.get(plan);
  assert(spec, `未知计划样例 ${plan}`);
  run.response = () => modelResponse({ type: 'interpretation', spec });
  assert(await run.run());
  assert.deepEqual(run.requests.map(request => request.kind), ['interpretation']);
  assert.deepEqual(run.context().inputAnalyses?.at(-1)?.spec, spec);
});

Then('模型应收到比较分工开销、识别可直做草案并优先保留显式协作要求的指引', function (this: SpecWorld) {
  const [request] = fixture(this).requests;
  assert.equal(request!.context.maxPartitions, 8);
  assert.equal(request!.context.maxConcurrentPartitions, 4);
  const prompt = request!.messages[0]!.content;
  assert.match(prompt, /compare.+workload.+available concurrency.+repeated context.+synthesis/i);
  assert(/choose singleOwner for a short/i.test(prompt), '简单任务应交给负责人');
  assert(/omit decomposition in clarify and singleOwner/i.test(prompt), '负责人直做不应提供分片');
  assert.match(prompt, /group.+same short check.+each source separately traceable/i);
  assert.match(prompt, /use singleOwner when stated assumptions and a few focused checks can produce a useful first draft/i);
  assert.match(prompt, /explicit verification.*fixed sources.*still apply/i);
  assert.match(prompt, /explicitly requires multiple members.*preserve.*constraint/i);
  assert.match(prompt, /choose parallel even if an owner could draft alone/i);
});

Then('多人旅行草案的分工指引应共享候选路线与各城市晚数，并集中分配同一交通事实', function (this: SpecWorld) {
  const request = fixture(this).requests.at(-1)!;
  assert.match(request.messages[0]!.content, /set one workable provisional route and the nights per overnight city in sharedInputs/i);
  assert.match(request.messages[0]!.content, /give one partition responsibility for every transfer's duration and ticket checks/i);
});

Then('宿主应保留全部要求并按计划派发「一次主笔工作」', function (this: SpecWorld) {
  const run = fixture(this);
  const [work, ...extra] = run.engine.pending(run.room, run.task);
  assert.deepEqual([work?.kind, work?.target, extra.length], ['owner', 'A', 0]);
  assert.deepEqual((work!.payload.inputIntents as { spec: unknown }[]).at(-1)?.spec, website);
});

Then('宿主应保留全部要求并按计划派发「两个逐份保留出处的分片」', function (this: SpecWorld) {
  const run = fixture(this);
  const pending = run.engine.pending(run.room, run.task);
  assert.deepEqual(pending.map(work => work.kind), ['assistance', 'assistance']);
  assert.equal(new Set(pending.map(work => work.target)).size, 2);
  const partitions = pending.map(work => work.payload.partition as { objective: string; expectedOutput: string });
  const sources = partitions.flatMap(part => part.objective.match(/https:\/\/docs\.fixture\.example\/doc-\d\.md/g) ?? []);
  assert.deepEqual(sources.sort(), [...documentUrls].sort());
  assert.deepEqual(partitions, shortMaterials.decomposition!.partitions);
  assert.deepEqual((pending[0]!.payload.inputIntents as { spec: unknown }[]).at(-1)?.spec, shortMaterials);
});

Then('宿主应保留全部要求并按计划派发「两名成员按共同口径提供不同攻略材料」', async function (this: SpecWorld) {
  const run = fixture(this);
  const pending = run.engine.pending(run.room, run.task);
  assert.deepEqual(pending.map(work => work.kind), ['assistance', 'assistance']);
  assert.equal(new Set(pending.map(work => work.target)).size, 2);
  assert.deepEqual(pending.map(work => work.payload.partition), collaborativeTrip.decomposition!.partitions);
  assert.deepEqual(pending.map(work => (work.payload.inputIntents as { spec: unknown }[]).at(-1)?.spec), [collaborativeTrip, collaborativeTrip]);
  assert.match(run.requests[0]!.messages[0]!.content, /first-pass advisory plan.*two distinct contributions/i);
  run.response = request => modelResponse({ type: 'answer', status: 'success', text: `按共同假设整理${(request.context.partition as { id: string }).id}` });
  assert(await run.run());
  assert(await run.run());
  const workers = run.requests.slice(1);
  assert.deepEqual(workers.map(request => request.kind), ['assistance', 'assistance']);
  for (const request of workers) {
    assert.deepEqual((request.context.discussion as { mapReduce: { sharedInputs: string[] } }).mapReduce.sharedInputs, collaborativeTrip.decomposition!.sharedInputs);
    const prompt = request.messages[0]!.content;
    assert.match(prompt, /use the shared assumptions.*labeled estimates/i);
    assert.match(prompt, /skip optional lookups/i);
    assert.match(prompt, /explicitly required sources.*material feasibility/i);
  }
});
