import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { SpecWorld } from './steps.js';
import { RuntimeStageFixture, stageSave, stageSplit } from '../runtime-stage-acceptance.js';
import { stageSources } from '../../src/task/stages.js';
import { RuntimeStageBrowserCase } from '../runtime-stage-browser-case.mjs';

const states = new WeakMap<SpecWorld, { fixture: RuntimeStageFixture; cities: string; stageInputs?: string[] }>();
const timeout = { timeout: 25_000 };
const state = (world: SpecWorld) => states.get(world)!;
const fixture = (world: SpecWorld) => state(world).fixture;

async function prepare(world: SpecWorld, start: boolean, helpers = 2, ordinary = 40) {
  const f = await RuntimeStageFixture.open(helpers, ordinary);
  const current = { fixture: f, cities: '' };
  states.set(world, current);
  current.cities = await f.start(start);
  return f;
}

After(async function (this: SpecWorld) { await states.get(this)?.fixture.close(); });

Given('负责人执行后已保存这次旅行的候选城市', timeout, async function (this: SpecWorld) { await prepare(this, false); });
When('负责人基于候选城市提出交通住宿及景点三个分片', timeout, async function (this: SpecWorld) {
  await fixture(this).runOwner(stageSplit('路线候选', [state(this).cities]));
  await fixture(this).twoInFlight();
});
Then('在任一分片返回前应已发出两个分片请求且第三片排队', function (this: SpecWorld) {
  assert.equal(fixture(this).requests.filter(request => request.context.partition).length, 3);
});
Then('空闲成员领取第三片并以冻结的候选城市版本执行', function (this: SpecWorld) {
  const third = fixture(this).requests.filter(request => request.context.partition).at(-1)!;
  assert.equal((third.context.stage as { inputs: { id: string }[] }).inputs[0]!.id, state(this).cities);
  assert.equal(fixture(this).context().stages!.handoffs.length, 1);
});

Given('负责人尝试用原始输入编号保存候选城市', timeout, async function (this: SpecWorld) {
  const f = await RuntimeStageFixture.open();
  states.set(this, { fixture: f, cities: '' });
  await f.runOwner(stageSave('候选城市', '巴黎、罗马', ['travel']));
  assert.equal(f.context().stages!.results.length, 0);
});
When('宿主提示使用适用成果版次或空输入后负责人重新保存', timeout, async function (this: SpecWorld) {
  const current = state(this);
  const f = current.fixture;
  await f.run(f.pending('owner')[0]!, ({ context }) => {
    const fallback = context.stageFallback as { reason: string };
    assert.match(fallback.reason, /travel.*已保存的适用成果.*空的 inputs 数组/);
    const response = stageSave('候选城市', '巴黎、罗马');
    return { ...response, step: { ...response.step, replaces: '' } };
  });
  const saved = f.context().stages!.results[0];
  assert(saved, '修正后的结果应成功保存');
  assert.equal(saved.replaces, undefined);
  current.cities = saved.id;
});
Then('负责人可以引用保存的候选城市发起分片', timeout, async function (this: SpecWorld) {
  const current = state(this);
  const f = current.fixture;
  await f.runOwner(stageSplit('路线候选', [current.cities]));
  assert.deepEqual(f.context().discussion?.stage?.inputs.交通, [{ id: current.cities }]);
  assert.equal(f.pending('assistance').length, 2);
});

Given('旅行的三个分片均已返回{string}', timeout, async function (this: SpecWorld, material: string) {
  const f = await prepare(this, true);
  await f.settle(material === '大量材料' ? 8500 : 0);
});
When('系统归并路线且负责人依此继续逐日行程', timeout, async function (this: SpecWorld) {
  const f = fixture(this);
  for (const group of f.pending('assistance')) {
    await f.run(group, ({ context }) => {
      assert.equal(context.resultAggregation, 'group');
      assert((context.sources as unknown[]).length);
      return { type: 'answer', text: '已归并本组且保留原证据。' };
    });
  }
  await f.nextStage(f.context().stages!.results.filter(result => result.partition).map(result => result.id));
});
Then('应采用{string}且仅交回负责人一次', function (this: SpecWorld, mode: string) {
  const f = fixture(this);
  const handoff = f.context().stages!.handoffs[0]!;
  const request = f.requests.find(item => item.workId === handoff.ownerWorkId)!;
  assert.equal(request.context.resultAggregation === 'owner', mode === '分组归并');
  assert.equal(f.context().stages!.handoffs.filter(item => item.roundId === handoff.roundId).length, 1);
});
Then('后续阶段已使用这条路线的版本且交付能回查原分片', function (this: SpecWorld) {
  assert.equal(fixture(this).context().outcome, 'complete');
  assert.equal(fixture(this).context().stages!.handoffs.length, 2);
});

Given('负责人已基于候选城市安排两个成员处理三个独立分片', timeout, async function (this: SpecWorld) { await prepare(this, true); });
When('住宿和景点完成且交通来源确定失败后服务重启', timeout, async function (this: SpecWorld) {
  const f = fixture(this);
  await f.twoInFlight(true);
  f.reopen();
  assert.equal(f.context().stages!.handoffs.length, 1);
});
When('负责人用已获准的等价来源补查并继续路线和逐日行程', timeout, async function (this: SpecWorld) {
  const current = state(this);
  current.stageInputs = await current.fixture.repair(current.cities);
  await current.fixture.nextStage(current.stageInputs);
});
Then('应保留两份原成果且仅为交通建立后续工作', function (this: SpecWorld) {
  const f = fixture(this);
  assert(f.context().stages!.results.find(result => result.partition?.id === '交通' && result.replaces));
  const travel = f.requests.filter(request => ['交通', '住宿', '景点'].includes((request.context.partition as { id?: string } | undefined)?.id ?? ''));
  assert.equal(travel.length, 3);
});
Then('行程依赖的路线应使用已补齐的交通成果', function (this: SpecWorld) {
  const f = fixture(this);
  const route = f.context().stages!.results.find(result => result.name === '已选路线')!;
  assert.deepEqual(route.inputs.map(ref => ref.id), state(this).stageInputs);
  assert.equal(f.context().outcome, 'complete');
});

Given('交通引用了原交通条件且住宿和景点引用了独立事实', timeout, async function (this: SpecWorld) {
  const f = await prepare(this, false);
  await f.runOwner(stageSave('原交通路线', '按原交通条件的路线', [state(this).cities]));
  await f.runOwner(stageSave('独立住宿与景点', '这份材料不依赖交通条件'));
});
When('负责人保存新交通条件并尝试沿用原来的结果', timeout, async function (this: SpecWorld) {
  const f = fixture(this);
  await f.runOwner({ type: 'stage', step: { ...stageSave('新交通条件', '更新了路线的候选城市').step, replaces: state(this).cities } });
  const oldRoute = f.context().stages!.results.find(result => result.name === '原交通路线')!.id;
  await f.runOwner(stageSplit('旧路线的逐日行程', [oldRoute]));
  assert.match(f.context().stages!.reason!, /必需阶段输入/);
  const lodging = f.context().stages!.results.find(result => result.name === '独立住宿与景点')!.id;
  await f.runOwner({ type: 'stage', step: { ...stageSave('住宿安排', '可提供独立的住宿安排').step,
    inputs: [{ id: lodging }, { id: oldRoute, optional: true }] } });
});
Then('交通及依赖它的路线应提示版本失效而其他成果继续可用', function (this: SpecWorld) {
  const { results, usable } = stageSources(fixture(this).context());
  assert(!usable.has(results.find(result => result.name === '原交通路线')!.id));
  assert(usable.has(results.find(result => result.name === '独立住宿与景点')!.id));
});
Then('缺必要输入的阶段不能开始且可选缺口可随成果保留', function (this: SpecWorld) {
  const f = fixture(this);
  assert.equal(f.pending('assistance').length, 0);
  assert(f.context().stages!.results.at(-1)!.inputs.some(ref => ref.optional));
});

Given('负责人已有部分旅行成果而{string}', timeout, async function (this: SpecWorld, situation: string) {
  await prepare(this, false, situation.includes('成员') ? 0 : 2, situation.includes('额度已经') ? 2 : 40);
});
When('系统处理下一阶段的分派', timeout, async function (this: SpecWorld) {
  await fixture(this).runOwner(stageSplit('下一阶段', [state(this).cities]));
});
Then('应{string}并保留已验证成果', function (this: SpecWorld, result: string) {
  const f = fixture(this);
  assert.equal(f.context().usage.assists, 0);
  assert(f.context().stages!.results.some(item => item.id === state(this).cities));
  if (result.includes('直做')) assert.equal(f.pending('owner').length, 1);
  else {
    assert.equal(f.context().outcome, 'partial');
    assert.match(f.context().reason, /额度/);
  }
});

Given('一片已经发起的操作效果仍待核对且其他分片可以继续', timeout, async function (this: SpecWorld) {
  const f = await prepare(this, true);
  f.claimResult(f.pending('assistance')[0]!, 'uncertain');
});
When('该片超时并恢复执行现场', timeout, async function (this: SpecWorld) {
  const f = fixture(this);
  f.reopen();
  await f.run(f.pending('assistance')[0]!, () => ({ type: 'answer', text: '已取得独立材料' }));
});
Then('系统应保留原尝试待核对且不派发它的替代工作', function (this: SpecWorld) {
  const plan = fixture(this).context().discussion!.mapReduce!;
  assert(plan.queue!.some(part => part.status === 'uncertain'));
  assert.equal(plan.queue![0]!.attempt, 1);
});
Then('其他独立结果仍可保存', function (this: SpecWorld) {
  assert(fixture(this).context().discussion!.results.some(result => result.answer === '已取得独立材料'));
});

Given('有一个阶段已完成分片且下一阶段需要它的成果', timeout, async function (this: SpecWorld) {
  const f = await prepare(this, true);
  for (let i = 0; i < 2; i++) await f.run(f.pending('assistance')[0]!, () => ({ type: 'answer', text: '已取得独立材料' }));
});
When('在交接{string}中断服务并重开同一任务', timeout, async function (this: SpecWorld, boundary: string) {
  const f = fixture(this);
  const event = f.claimResult(f.pending('assistance')[0]!);
  if (boundary === '持久化前') {
    f.store.failNextCommit = true;
    assert.throws(() => f.send(event), /Injected commit failure/);
    assert.equal(f.context().stages!.handoffs.length, 0);
    f.reopen();
    assert.equal(f.pending('assistance').length, 1);
    await f.run(f.pending('assistance')[0]!, () => ({ type: 'answer', text: '恢复后按原范围完成' }));
    assert(!f.send(event).ok);
  } else {
    assert(f.send(event).ok);
    f.reopen();
    assert.equal(f.send(event).duplicate, true);
  }
  const usage = { ...f.context().usage };
  assert(!f.send({ ...event, id: event.id + ':other' }).ok);
  assert.deepEqual(f.context().usage, usage);
});
Then('应继续已保存的任务且只有一次归并交接和续跑', function (this: SpecWorld) {
  const f = fixture(this);
  assert.equal(f.context().stages!.handoffs.length, 1);
  assert.equal(f.pending('owner').length, 1);
});
Then('重复结果不增加用量或覆盖原证据', function (this: SpecWorld) {
  const f = fixture(this);
  assert.equal(f.context().stages!.results.filter(result => result.partition).length, 3);
  assert(f.context().stages!.results.filter(result => result.partition).every(result => result.artifactIds.length));
});

Given('当前阶段有一个已领取的分片', timeout, async function (this: SpecWorld) { await prepare(this, true); });
When('{string}后旧尝试才回传', function (this: SpecWorld, change: string) {
  const f = fixture(this);
  const event = f.claimResult(f.pending('assistance')[0]!);
  assert(f.send(change === '停止任务' ? { id: 'stop', at: event.at, type: 'STOP' }
    : { id: 'new-goal', at: event.at, type: 'USER_INPUT', text: '改去亚洲',
      goal: { text: '亚洲行程', constraints: [], criteria: [], requiredArtifacts: 0 } }).ok);
  assert(!f.send(event).ok);
});
Then('旧轮次不能派发续跑或污染当前目标的来源', function (this: SpecWorld) {
  const f = fixture(this);
  assert.equal(f.context().stages!.handoffs.length, 0);
  assert(!f.context().stages!.results.some(result => result.partition));
});

const browsers = new WeakMap<SpecWorld, RuntimeStageBrowserCase>();
After({ timeout: 30_000 }, async function (this: SpecWorld, { result }) {
  const browser = browsers.get(this);
  if (result?.status !== 'PASSED') browser?.markFailed(result?.message);
  await browser?.close();
});
Given('任务已保存阶段成果且仍有独立分片待执行', { timeout: 45_000 }, async function (this: SpecWorld) {
  const browser = new RuntimeStageBrowserCase();
  browsers.set(this, browser);
  await browser.open();
});
When('用户查看任务详情', timeout, async function (this: SpecWorld) { await browsers.get(this)!.act(); });
Then('应显示当前阶段和分片进度并保留可打开的成果来源', timeout, async function (this: SpecWorld) { await browsers.get(this)!.verify(); });
