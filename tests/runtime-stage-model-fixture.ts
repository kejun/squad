import assert from 'node:assert/strict';
import { checkReviewSources } from '../src/delivery-acceptance.js';
import { stageSources, type StageStep } from '../src/task/stages.js';
import { deliveryVersionProblem } from '../src/task/delivery.js';
import { taskPhase } from '../src/task.machine.js';
import type { Intent } from '../src/types.js';
import { LocalModel } from './local-model-fixture.js';

const stageInput = (id: string) => ({ id });
const partition = (id: string) => ({ id, objective: `调研${id}`, expectedOutput: `${id}证据` });
const split = (name: string, inputId: string): StageStep => ({
  action: 'split', name, inputs: [stageInput(inputId)], synthesis: '比较分片证据', partitions: ['交通', '住宿', '景点'].map(partition),
});
const save = (name: string, text = name, depends: string[] = []): StageStep => ({
  action: 'save', name, inputs: depends.map(stageInput), text,
});

function model(options: { helpers?: number; ordinary?: number } = {}) {
  return new LocalModel(input => {
    input.config.bots = input.config.bots.slice(0, 1);
    for (const id of ['B', 'C'].slice(0, options.helpers ?? 2)) input.config.bots.push({ id, name: id, instructions: '', tools: [] });
    input.config.limits.ordinary = options.ordinary ?? 30;
    input.config.limits.assists = 12;
  });
}

function pending(m: LocalModel, kind: Intent['kind']) {
  return m.c.intents.filter(work => work.kind === kind && work.status === 'pending');
}

function claim(m: LocalModel, work = pending(m, 'owner')[0]!) {
  assert(work);
  assert(m.send({ type: 'CLAIM', intentId: work.id, fence: work }).ok);
  const claimed = m.c.intents.find(item => item.id === work.id)!;
  assert(m.send({ type: 'CONSUME', intentId: work.id, attempt: claimed.attempt, fence: claimed }).ok);
  return claimed;
}

function stage(m: LocalModel, work: Intent, step: StageStep) {
  const reply = m.send({ type: 'STAGE_RESULT', workId: work.id, attempt: work.attempt, fence: work, step });
  assert(reply.ok, JSON.stringify(reply));
}

function start(m: LocalModel) {
  assert(m.send({ type: 'CONSUME', intentId: m.work.id, attempt: m.work.attempt, fence: m.work }).ok);
  stage(m, m.work, save('候选城市', '巴黎、罗马'));
  return m.c.stages!.results[0]!.id;
}

function sendResult(m: LocalModel, work: Intent, status = 'success', text = `来源 ${work.payload.question}`) {
  return m.send({ type: 'DISCUSSION_RESULT', workId: work.id, discussionId: work.discussionId, attempt: work.attempt,
    fence: work, text: status === 'success' ? text : '原交通来源已确认不可用', status });
}

const trip = model();
const cities = start(trip);
const planner = claim(trip);
const criterion = planner.payload.acceptanceCriteria!.find(item => item.text === '测试通过')!;
assert(criterion);
const routePlan = split('路线候选', cities);
assert(routePlan.action === 'split');
routePlan.partitions[0]!.criterionRefs = [criterion.id, criterion.id];
routePlan.partitions[1]!.criterionRefs = ['G0:old:criterion', criterion.text];
stage(trip, planner, routePlan);
const firstRound = trip.c.discussion!.id;
const initial = pending(trip, 'assistance').map(work => claim(trip, work));
assert.equal(initial.length, 2);
assert.deepEqual(initial[0]!.payload.acceptanceCriteria, [criterion]);
assert.deepEqual(initial[1]!.payload.acceptanceCriteria, [], '阶段分片只接受发起主笔的判据 ID');
assert(!JSON.stringify(initial[1]!.payload).includes('G0:old:criterion'));
assert.equal(trip.c.discussion!.mapReduce!.queue!.filter(part => part.status === 'queued').length, 1);
assert(initial.every(work => (work.payload.stage as { inputs: { id: string }[] }).inputs[0]!.id === cities));
assert(sendResult(trip, initial[1]!).ok);
assert.equal(pending(trip, 'assistance').length, 1);
assert(sendResult(trip, initial[0]!, 'failed').ok);
assert(sendResult(trip, claim(trip, pending(trip, 'assistance')[0]!)).ok);
assert.equal(trip.c.stages!.handoffs.length, 1);
const afterHandoff = trip.c.usage.assists;
assert(!sendResult(trip, initial[0]!).ok);
assert(trip.send({ type: 'RECOVER', config: trip.c.config }).ok);
assert.equal(trip.c.usage.assists, afterHandoff);
assert.equal(pending(trip, 'owner').length, 1);
const original = trip.c.stages!.results.filter(result => result.roundId === firstRound);
assert.equal(original.length, 3);
const failed = original.find(result => result.status === 'failed')!;
const successes = original.filter(result => result.status === 'success');
const repair = { ...save('补查交通', '已改用公开铁路时刻表', [cities]), replaces: failed.id } as StageStep;
stage(trip, claim(trip), repair);
const repaired = trip.c.stages!.results.at(-1)!;
stage(trip, claim(trip), save('已选路线', '确认巴黎至罗马路线', [repaired.id, ...successes.map(result => result.id)]));
const route = trip.c.stages!.results.at(-1)!.id;
stage(trip, claim(trip), split('逐日行程', route));
for (let i = 0; i < 3; i++) assert(sendResult(trip, claim(trip, pending(trip, 'assistance')[0]!)).ok);
assert.equal(trip.c.stages!.handoffs.length, 2);
assert.equal(pending(trip, 'owner').length, 1);
assert(successes.every(result => stageSources(trip.c).usable.has(result.id)));
assert(checkReviewSources(trip.c).some(source => source.id === successes[0]!.id && source.stdout?.includes('来源')));
assert(!sendResult(trip, initial[0]!).ok);

const revisions = model();
const oldSource = start(revisions);
stage(revisions, claim(revisions), save('独立住宿资料'));
const lodging = revisions.c.stages!.results.at(-1)!.id;
stage(revisions, claim(revisions), save('旧交通路线', '旧路线', [oldSource]));
const oldRoute = revisions.c.stages!.results.at(-1)!.id;
stage(revisions, claim(revisions), { ...save('更新城市', '巴黎、米兰'), replaces: oldSource } as StageStep);
assert(!stageSources(revisions.c).usable.has(oldRoute));
assert(stageSources(revisions.c).usable.has(lodging));
const oldRouteArtifact = revisions.c.stages!.results.find(result => result.id === oldRoute)!.artifactIds[0]!;
assert.equal(deliveryVersionProblem(revisions.c, { type: 'DELIVER', id: 'stale-artifact', at: revisions.at,
  text: '不能把旧路线当作当前交付', artifactIds: [oldRouteArtifact] }), `ARTIFACT_REVISION_CONFLICT:${oldRouteArtifact}`);
stage(revisions, claim(revisions), split('必须引用当前路线', oldRoute));
assert.match(revisions.c.stages!.reason!, /失效/);
assert.equal(pending(revisions, 'assistance').length, 0);
stage(revisions, claim(revisions), { ...save('有可选缺口的住宿', '可用住宿'),
  inputs: [{ id: oldRoute, optional: true }, { id: lodging }] } as StageStep);
assert(stageSources(revisions.c).usable.has(revisions.c.stages!.results.at(-1)!.id));

const solo = model({ helpers: 0 });
const soloSource = start(solo);
stage(solo, claim(solo), split('单人任务', soloSource));
assert.equal(solo.c.usage.assists, 0);
assert.match(solo.c.stages!.reason!, /直|继续处理/);
assert.equal(pending(solo, 'owner').length, 1);

const exhausted = model({ ordinary: 2 });
const limitedSource = start(exhausted);
stage(exhausted, claim(exhausted), split('额度耗尽', limitedSource));
assert.equal(taskPhase(exhausted.snapshot), 'ended');
assert.equal(exhausted.c.outcome, 'partial');
assert(exhausted.c.stages!.results.some(result => result.id === limitedSource));

const grouped = model();
const groupSource = start(grouped);
stage(grouped, claim(grouped), split('大材料路线', groupSource));
for (let i = 0; i < 3; i++) {
  const member = claim(grouped, pending(grouped, 'assistance')[0]!);
  assert(sendResult(grouped, member, 'success', `原始资料${i} ` + 'x'.repeat(8500)).ok);
}
const groups = pending(grouped, 'assistance');
assert.equal(groups.length, 2);
assert(groups.every(work => work.payload.resultAggregation === 'group'));
for (const group of groups) assert(sendResult(grouped, claim(grouped, group), 'success', '保留本组的结果和缺口').ok);
assert.equal(grouped.c.stages!.handoffs.length, 1);
assert.equal(pending(grouped, 'owner')[0]!.payload.resultAggregation, 'owner');
assert(grouped.c.stages!.results.some(result => result.partition?.id === '交通'));

const uncertain = model();
const uncertainSource = start(uncertain);
stage(uncertain, claim(uncertain), split('核对原操作', uncertainSource));
const [unconfirmed, other] = pending(uncertain, 'assistance').map(work => claim(uncertain, work));
uncertain.work = unconfirmed!;
assert(uncertain.request().ok);
assert(uncertain.claim().ok);
assert(uncertain.started().ok);
assert(uncertain.result({ effectsKnown: false }).ok);
assert(uncertain.send({ type: 'RECOVER', config: uncertain.c.config }).ok);
assert.equal(uncertain.c.discussion!.mapReduce!.queue!.find(part => part.workId === unconfirmed!.id)?.status, 'uncertain');
const restoredOther = pending(uncertain, 'assistance').find(work => work.id === other!.id) ?? pending(uncertain, 'assistance')[0]!;
assert(sendResult(uncertain, claim(uncertain, restoredOther)).ok);
assert(!uncertain.c.stages!.handoffs.length);
assert.equal(uncertain.c.discussion!.results.filter(result => result.status === 'success').length, 1);
assert.equal(uncertain.c.intents.find(work => work.id === unconfirmed!.id)?.localOperations?.length, 1);

const retry = model();
const retryInput = start(retry);
stage(retry, claim(retry), split('只有失败片需要重规划', retryInput));
for (let i = 0; i < 3; i++) {
  const work = claim(retry, pending(retry, 'assistance')[0]!);
  const isLodging = (work.payload.partition as { id: string }).id === '住宿';
  assert(sendResult(retry, work, isLodging ? 'success' : 'failed').ok);
}
const failures = retry.c.stages!.results.filter(result => result.status === 'failed');
const retained = retry.c.stages!.results.find(result => result.partition?.id === '住宿')!;
const step: StageStep = { action: 'split', name: '修复阶段缺口', inputs: [stageInput(retryInput)],
  synthesis: '保留原住宿结果并补齐其他缺口',
  partitions: failures.map(result => ({ ...partition(result.partition!.id), objective: '核对替代来源', replaces: result.id })) };
stage(retry, claim(retry), step);
assert.equal(retry.c.usage.replans, 1);
assert.deepEqual(retry.c.discussion!.mapReduce!.partitions.map(part => part.id).sort(), ['交通', '景点'].sort());
for (const work of pending(retry, 'assistance')) assert(sendResult(retry, claim(retry, work)).ok);
assert(stageSources(retry.c).usable.has(retained.id));
assert.equal(retry.c.stages!.handoffs.length, 2);

for (const changed of [false, true]) {
  const stale = model();
  const source = start(stale);
  stage(stale, claim(stale), split('版本隔离', source));
  const member = claim(stale, pending(stale, 'assistance')[0]!);
  assert(stale.send(changed ? { type: 'USER_INPUT', text: '改去亚洲',
    goal: { text: '亚洲行程', constraints: [], criteria: [], requiredArtifacts: 0 } } : { type: 'STOP' }).ok);
  assert(!sendResult(stale, member).ok);
  assert.equal(stale.c.stages!.handoffs.length, 0);
  if (changed) assert(!stageSources(stale.c).usable.has(stale.c.stages!.results[0]!.id));
}

console.log(JSON.stringify({ scenarios: 'BT_Q72–BT_Q79', rounds: trip.c.stages!.handoffs.length,
  restored: 'real XState snapshot after each event', checked: 'queue, grouped handoff, targeted repair, versions, budget, unknown effects, restart and stale results' }));
