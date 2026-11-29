import { fixtureCheck } from '../delivery-protocol-fixture.js';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, When, Then } from '@cucumber/cucumber';
import { TeamEngine, MemoryStore, SqliteStore, WorkFailure, WorkRunner, initialTask, persistTask, type Intent, type WorkAdapter, type Store } from '../../src/index.js';
import { Harness, configuration, passFixtureCheck } from '../helpers.js';
import { processingWindow } from '../../src/task/resilience.js';
import { resilienceReviewReplyGate } from '../task-resilience-model-fixture.js';
import { approvalModel, hostAction } from '../host-approval-model-fixture.js';
import type { SpecWorld } from './steps.js';

const proposal = 'ESP32 同步方案：缓存文档增量并在联网后同步，墨水屏按区域刷新。';
const reviewers = ['B', 'builder-1', 'builder-2', 'builder-3'];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
interface MemberRun { started: ReturnType<typeof deferred>; release: ReturnType<typeof deferred>; job?: Promise<boolean> }
interface State { oldTask: string; before: number; calls: Intent[]; seq: number; selected?: string; fail?: string; modelFailure?: boolean; decision?: string; work?: Intent; second?: Intent; directory?: string; store: Store; members?: Map<string, MemberRun>; budgetCode?: string }
const states = new WeakMap<SpecWorld, State>();
const s = (w: SpecWorld) => { const value = states.get(w); assert(value); return value; };
function fresh(w: SpecWorld, seeded = true, sqlite = false) {
  const directory = sqlite ? mkdtempSync(join(tmpdir(), 'gherkin-review-')) : undefined;
  const store = directory ? new SqliteStore(join(directory, 'team.sqlite')) : new MemoryStore();
  w.h = new Harness(configuration(), store); w.h.room = 'review-room';
  const state: State = { oldTask: 'task:plan', before: 0, calls: [], seq: 0, store, ...(directory ? { directory } : {}) }; states.set(w, state);
  if (seeded) {
    const task = w.h.engine.submit(w.h.room, { id: 'plan', text: '制定同步方案' }); w.h.task = task.taskId!;
    w.h.event({ type: 'ARTIFACT', artifact: { id: 'old-plan', name: '原方案', content: proposal } });
    w.h.event({ type: 'DELIVER', text: proposal, artifactIds: ['old-plan'] });
    w.h.event({ type: 'CHECK_RESULT', resultId: 'plan-check', passed: true, gaps: [] });
    state.before = w.h.engine.timeline(w.h.room).length;
  }
}
function request(w: SpecWorld, text = '大家都提提意见', mentions: string[] = []) {
  const result = w.h.engine.submit(w.h.room, { id: `review-${++s(w).seq}`, text, mentions }); assert(result.ok); w.h.task = result.taskId!;
}
function adapter(w: SpecWorld): WorkAdapter {
  return { execute: async work => {
    const state = s(w); state.calls.push(work);
    if (work.kind === 'facilitator') {
      if (state.decision === 'askUser') return { type: 'decision', decision: { action: 'askUser', question: '请补充待评审方案', reason: '确实没有材料' } };
      if (state.decision && state.decision !== 'review') return { type: 'decision', decision: { action: state.decision, target: 'B', question: '评审', expected: '意见', plan: '跳过评审', reason: '尝试跳过' } as never };
      return { type: 'decision', decision: { action: 'review', question: '评审已有同步方案的风险与改进', expected: '带依据的具体意见', reason: '用户要求成员评审' } };
    }
    if (work.kind === 'assistance') {
      const member = state.members?.get(work.target);
      if (member) { member.started.resolve(); await member.release.promise; }
      if (work.target === state.fail) {
        if (state.modelFailure) throw new WorkFailure('模型服务上下文超限', false, false, undefined, 'MODEL_CONTEXT_LIMIT');
        throw new Error('核查服务不可用');
      }
      return { type: 'answer', text: `${work.target}：建议验证离线恢复。` };
    }
    if (work.kind === 'check') return fixtureCheck(work.payload.candidate);
    assert.equal(work.kind, 'owner'); return { type: 'deliver', text: '共识为增量同步；分歧与失败成员已列入缺口；下一步验证离线恢复。', artifactIds: [] };
  } };
}
async function startParallelMembers(w: SpecWorld, pending: Intent[]) {
  const members = new Map<string, MemberRun>(pending.map(work => [work.target, { started: deferred(), release: deferred() }]));
  s(w).members = members;
  const runner = new WorkRunner(w.h.engine, adapter(w), () => 0);
  for (const work of pending) {
    const member = members.get(work.target)!;
    member.job = runner.runOne(w.h.room, w.h.task, work.id);
    await Promise.race([member.started.promise, member.job.then(() => assert.fail(`成员未开始：${work.target}`))]);
  }
}
async function drain(w: SpecWorld) { const runner = new WorkRunner(w.h.engine, adapter(w), () => 0); for (let n = 0; n < 30; n++) if (!(await runner.runOne(w.h.room, w.h.task))) return; assert.fail('评审没有在有限步骤内结束'); }
async function startMember(w: SpecWorld) { request(w); await new WorkRunner(w.h.engine, adapter(w), () => 0).runOne(w.h.room, w.h.task); const work = w.h.engine.pending(w.h.room, w.h.task)[0]!; s(w).work = w.h.engine.claim(w.h.room, w.h.task, work.id)!; assert.equal(s(w).work!.kind, 'assistance'); }
After(async function (this: SpecWorld) {
  const state = states.get(this);
  const members = [...(state?.members?.values() ?? [])];
  for (const member of members) member.release.resolve();
  await Promise.allSettled(members.map(member => member.job));
  if (state?.directory) { (state.store as SqliteStore).close(); rmSync(state.directory, { recursive: true, force: true }); }
});

Given('同群已经交付一份方案且另一群有私有资料', function (this: SpecWorld) { fresh(this); this.h.engine.submit('private-room', { id: 'secret', text: '不可外泄的其他群资料' }); });
When('用户在原群提出关于上述方案的后续问题', function (this: SpecWorld) { request(this, '请说明上述方案的边界'); });
Then('新任务输入应包含有来源身份的原方案且不包含另一群资料', function (this: SpecWorld) { const payload = this.h.engine.pending(this.h.room, this.h.task)[0]!.payload; assert(JSON.stringify(payload).includes(proposal)); assert(JSON.stringify(payload).includes(s(this).oldTask)); assert(!JSON.stringify(payload).includes('不可外泄的其他群资料')); });
Then('原任务应保持结束且时间线不应复制历史发言', function (this: SpecWorld) { assert.equal(this.h.engine.view(this.h.room, s(this).oldTask)?.phase, 'ended'); assert.equal(this.h.engine.timeline(this.h.room).length, s(this).before + 1); });
Given('同群已有方案且一个旧等待任务没有历史上下文', function (this: SpecWorld) {
  fresh(this); const taskId = 'task:legacy';
  const snapshot = initialTask({ taskId, owner: 'A', config: this.h.config, goal: { text: '评审方案', constraints: [], criteria: ['给出意见'], requiredArtifacts: 0 }, at: 0, message: { id: 'legacy', taskId, author: 'user', at: 0, text: '看看方案', kind: 'user' } });
  s(this).store.transact(this.h.room, tx => { tx.room.tasks[taskId] = { version: 1, snapshot: persistTask(snapshot) }; tx.room.activeTaskId = taskId; });
  this.h.task = taskId; this.h.event({ type: 'WAIT_USER', question: '此前未提供方案' }); assert.equal(this.h.context().history, undefined);
});
When('用户要求大家评审上述方案', function (this: SpecWorld) { request(this); });
Then('促进者输入应包含原方案且不应要求重复提交已有材料', function (this: SpecWorld) { const work = this.h.engine.pending(this.h.room, this.h.task)[0]!; assert.equal(work.kind, 'facilitator'); assert(JSON.stringify(work.payload.messages).includes(proposal)); assert.equal(this.h.view().phase, 'coordinating'); });
Then('无在途主工作时本次直接评审请求应回应原材料询问并保留原窗口', function (this: SpecWorld) { resilienceReviewReplyGate(); assert(this.h.context().resilience!.gates.some(gate => gate.kind === 'decision' && gate.status === 'answered' && gate.response === '大家都提提意见')); assert.equal(processingWindow(this.h.context()).hardDeadline, 10_800_000); });
Given('同群历史超过消息或文本上限且包含旧任务产物', function (this: SpecWorld) { fresh(this); const task = this.h.engine.submit(this.h.room, { id: 'large', text: '历史长文本'.repeat(25000) }); const id = task.taskId!; this.h.engine.send(this.h.room, id, { type: 'DELIVER', id: 'large-deliver', at: 0, text: '大任务已交付', artifactIds: [] }); passFixtureCheck(this.h.engine, this.h.room, id, 'large-check'); });
When('准备一个要求新交付物的后续任务', function (this: SpecWorld) { const result = this.h.engine.submit(this.h.room, { id: 'new-delivery', text: '参考旧方案，交付新文件', goal: { text: '交付新文件', constraints: [], criteria: ['文件存在'], requiredArtifacts: 1 } }); this.h.task = result.taskId!; });
When('尝试将旧产物作为本轮交付', function (this: SpecWorld) { this.h.event({ type: 'DELIVER', text: '声称复用文件', artifactIds: ['old-plan'] }); this.h.event({ type: 'CHECK_RESULT', resultId: 'new-check', passed: true, gaps: [] }); });
Then('历史输入应有界并说明发生截断', function (this: SpecWorld) { const history = this.h.context().history!; assert(history.truncated); assert(history.messages.length <= 100); assert(history.messages.reduce((n, message) => n + message.text.length, 0) <= 96000); });
Then('旧产物只应作为参考且不能通过本轮产物检查', function (this: SpecWorld) { assert(this.h.context().history?.artifacts.some(artifact => artifact.id === 'old-plan')); assert(!this.h.context().candidate!.artifactIds.includes('old-plan')); assert.equal(this.h.context().outcome, 'complete'); assert(this.h.context().candidate!.text.includes('交付时尚缺少')); });
Given('群内已有待评审方案与五位有效成员', function (this: SpecWorld) { fresh(this); assert.equal(this.h.config.bots.length, 5); });
When('用户要求大家对现有方案分别提意见', async function (this: SpecWorld) {
  request(this, '大家对现有方案分别提意见');
  await new WorkRunner(this.h.engine, adapter(this), () => 0).runOne(this.h.room, this.h.task);
});
Then('促进者完成组织后所有评审成员应在首份意见返回前开始', async function (this: SpecWorld) {
  const state = s(this);
  assert.deepEqual(state.calls.map(work => work.kind), ['facilitator']);
  const pending = this.h.engine.pending(this.h.room, this.h.task);
  assert.deepEqual(pending.map(work => work.target), reviewers);
  await startParallelMembers(this, pending);
  assert.equal(this.h.context().results.length, 0);
  assert.equal(this.h.context().intents.filter(work => work.kind === 'assistance' && work.status === 'inflight').length, reviewers.length);
  const reviewWork = state.calls.filter(work => work.kind === 'assistance');
  assert(reviewWork.every(work => work.goalVersion === reviewWork[0]!.goalVersion));
  assert(reviewWork.every(work => JSON.stringify(work.payload.conversation).includes(proposal)));
});
When('成员按与派发相反的顺序返回意见', async function (this: SpecWorld) {
  for (const target of [...reviewers].reverse()) {
    const member = s(this).members!.get(target)!;
    assert(!this.h.engine.pending(this.h.room, this.h.task).some(work => work.kind === 'owner'));
    member.release.resolve();
    assert(await member.job);
  }
  assert.deepEqual(this.h.context().results.map(result => this.h.context().assists.find(help => help.id === result.requestId)?.target), [...reviewers].reverse());
  await drain(this);
});
When('用户直接说{string}', async function (this: SpecWorld, text: string) { request(this, text); await drain(this); });
Then('应先由促进者组织评审且依次收集其余四位成员意见', function (this: SpecWorld) { assert.deepEqual(s(this).calls.map(work => `${work.kind}:${work.target}`), ['facilitator:facilitator', ...reviewers.map(id => `assistance:${id}`), 'owner:A', 'check:facilitator']); });
Then('后续评审成员应收到已经结算的前序意见', function (this: SpecWorld) {
  const reviews = s(this).calls.filter(work => work.kind === 'assistance');
  for (const [index, work] of reviews.entries()) {
    const previous = (work.payload.review as { results: { target: string; answer?: string }[] }).results.filter(result => result.answer);
    assert.deepEqual(previous.map(result => result.target), reviewers.slice(0, index));
  }
});
Then('负责人应在所有成员结算后汇总一次并接受完成检查', function (this: SpecWorld) { const owner = s(this).calls.filter(work => work.kind === 'owner'); assert.equal(owner.length, 1); assert.deepEqual([...(owner[0]!.payload.review as { completed: string[] }).completed].sort(), [...reviewers].sort()); assert.equal(this.h.context().outcome, 'complete'); });
Given('本轮额度仅够组织、两位成员和负责人汇总', function (this: SpecWorld) { this.h.config.limits.ordinary = 4; });
When('两位成员已派发且首位成员尝试额外请求', async function (this: SpecWorld) {
  request(this);
  assert(await new WorkRunner(this.h.engine, adapter(this), () => 0).runOne(this.h.room, this.h.task));
  assert.deepEqual(this.h.engine.pending(this.h.room, this.h.task).map(work => work.target), reviewers.slice(0, 2));
  const first = this.h.claim('assistance'); s(this).work = first;
  const event = { type: 'CONSUME' as const, intentId: first.id, attempt: first.attempt, fence: first };
  assert(this.h.event(event).ok);
  s(this).budgetCode = this.h.event(event).code;
});
Then('应拒绝占用其他成员或负责人预留的额度', function (this: SpecWorld) {
  assert.equal(s(this).budgetCode, 'REVIEW_SYNTHESIS_RESERVED');
  assert.equal(this.h.context().usage.ordinary, 2);
  assert.deepEqual(this.h.engine.pending(this.h.room, this.h.task).map(work => work.target), reviewers.slice(1, 2));
});
When('首位成员失败且另一位正常返回', async function (this: SpecWorld) {
  const first = s(this).work!, second = this.h.claim('assistance');
  assert(this.h.event({ type: 'WORK_FAILED', intentId: first.id, attempt: first.attempt, fence: first, transient: false, reason: '首位成员无法完成' }).ok);
  assert.equal(this.h.view().phase, 'waitingAssistance');
  assert(!this.h.engine.pending(this.h.room, this.h.task).some(work => work.kind === 'owner'));
  assert(this.h.event({ type: 'CONSUME', intentId: second.id, attempt: second.attempt, fence: second }).ok);
  assert(this.h.event({ type: 'RECORD_RESULT', workId: second.id, requestId: String(second.payload.requestId), resultId: 'second-opinion',
    attempt: second.attempt, fence: second, status: 'success', answer: '第二位成员的独立意见' }).ok);
  await drain(this);
});
Then('负责人应收到已取得的意见和未完成项并汇总一次', function (this: SpecWorld) {
  const followup = s(this).calls.filter(work => work.kind === 'owner');
  assert.equal(followup.length, 1);
  const review = followup[0]!.payload.review as { incomplete: string; results: { status: string; answer?: string }[] };
  assert(review.results.some(result => result.status === 'success' && result.answer === '第二位成员的独立意见'));
  for (const target of ['B', 'builder-2', 'builder-3']) assert(review.incomplete.includes(target));
  assert.equal(this.h.context().usage.ordinary, 4);
  assert.equal(this.h.context().outcome, 'complete');
});
Given('有一位独立评审成员需要宿主授权才能继续', async function (this: SpecWorld) {
  request(this);
  assert(await new WorkRunner(this.h.engine, adapter(this), () => 0).runOne(this.h.room, this.h.task));
  const work = this.h.claim('assistance'); s(this).work = work;
  const operationId = 'review-host-operation', sessionId = 'review-host-session';
  const approval = approvalModel().op!.approval!;
  const identity = { intentId: work.id, operationId, fence: work };
  assert(this.h.event({ type: 'LOCAL_REQUEST', ...identity, namespace: 'c'.repeat(64), requestHash: '1'.repeat(64),
    action: hostAction, parentAttempt: work.attempt, workspaceId: 'project', messages: [] }).ok);
  assert(this.h.event({ type: 'LOCAL_CLAIM', ...identity, sessionId, parentAttempt: work.attempt, leaseAvailable: true }).ok);
  assert(this.h.event({ type: 'LOCAL_APPROVAL_REQUIRED', ...identity, sessionId, approval }).ok);
});
When('用户明确跳过该成员尚未启动的宿主操作', function (this: SpecWorld) {
  const gate = this.h.context().resilience!.gates.find(candidate => candidate.workId === s(this).work!.id && candidate.approvalId);
  assert(gate);
  assert(this.h.event({ type: 'HUMAN_GATE_DECISION', gateId: gate.id, decision: 'skip' }).ok);
});
Then('该操作不应启动且其余成员可以继续评审', function (this: SpecWorld) {
  const work = this.h.context().intents.find(candidate => candidate.id === s(this).work!.id)!;
  assert.equal(work.localOperations![0]!.startedAt, undefined);
  assert.equal(work.localOperations![0]!.status, 'cancelled');
  const pending = this.h.engine.pending(this.h.room, this.h.task).filter(item => item.kind !== 'cancel');
  assert(pending.every(item => item.kind === 'assistance'));
  assert.deepEqual(pending.map(item => item.target), reviewers.slice(1));
});
When('其余成员意见全部返回', async function (this: SpecWorld) { await drain(this); });
Then('负责人应汇总其余意见并保留已跳过的成员缺口', function (this: SpecWorld) {
  const followup = s(this).calls.filter(work => work.kind === 'owner');
  assert.equal(followup.length, 1);
  const review = followup[0]!.payload.review as { incomplete: string; results: { target: string; status: string }[] };
  assert.deepEqual(review.results.filter(result => result.status === 'success').map(result => result.target), reviewers.slice(1));
  assert(review.incomplete.includes(reviewers[0]!));
  assert.equal(this.h.context().outcome, 'complete');
});
Given('已有两位独立评审成员在执行', async function (this: SpecWorld) {
  request(this);
  assert(await new WorkRunner(this.h.engine, adapter(this), () => 0).runOne(this.h.room, this.h.task));
  s(this).work = this.h.claim('assistance');
  s(this).second = this.h.claim('assistance');
});
When('用户改为要求依次评审', function (this: SpecWorld) {
  assert(this.h.engine.submit(this.h.room, { id: 'replacement-review', intent: 'supplement', text: '大家依次评审，并基于上一位的意见提出补充' }).ok);
});
When('已开始的两位成员先后报告一项失败和一份可用意见', function (this: SpecWorld) {
  const first = s(this).work!, second = s(this).second!;
  assert(this.h.event({ type: 'WORK_FAILED', intentId: first.id, attempt: first.attempt, fence: first, transient: false, reason: '旧轮首位成员失败' }).ok);
  assert(this.h.event({ type: 'RECORD_RESULT', workId: second.id, requestId: String(second.payload.requestId), resultId: 'useful-prior-review',
    attempt: second.attempt, fence: second, status: 'success', answer: '已开始成员的可用意见' }).ok);
  assert(this.h.engine.flushResults(this.h.room, this.h.task));
});
Then('应保存已有可用意见并用当前要求重新组织评审', function (this: SpecWorld) {
  assert(this.h.context().results.some(result => result.resultId === 'useful-prior-review' && result.consumed));
  const pending = this.h.engine.pending(this.h.room, this.h.task);
  assert.deepEqual(pending.map(work => work.kind), ['facilitator']);
  assert(JSON.stringify(pending[0]!.payload.messages).includes('已开始成员的可用意见'));
  assert.equal(this.h.context().review?.parallel, undefined);
});
Then('不应派发尚未开始的旧轮成员', function (this: SpecWorld) {
  assert(this.h.context().intents.filter(work => work.kind === 'assistance' && reviewers.slice(2).includes(work.target))
    .every(work => work.status === 'cancelled' && work.attempt === 0));
});
Given('两位独立评审成员已分配但尚未领取', async function (this: SpecWorld) {
  fresh(this);
  this.h.config.limits.ordinary = 4;
  request(this);
  assert(await new WorkRunner(this.h.engine, adapter(this), () => 0).runOne(this.h.room, this.h.task));
  const pending = this.h.engine.pending(this.h.room, this.h.task);
  assert.deepEqual(pending.map(work => [work.kind, work.attempt]), [['assistance', 0], ['assistance', 0]]);
});
Given('有两位独立评审成员的模型请求正在执行', async function (this: SpecWorld) {
  fresh(this, true, true);
  this.h.config.limits.ordinary = 4;
  request(this);
  assert(await new WorkRunner(this.h.engine, adapter(this), () => 0).runOne(this.h.room, this.h.task));
  const pending = this.h.engine.pending(this.h.room, this.h.task);
  assert.deepEqual(pending.map(work => work.target), reviewers.slice(0, 2));
  s(this).fail = reviewers[0]!;
  s(this).modelFailure = true;
  await startParallelMembers(this, pending);
});
When('一位成员的模型服务需要人工处理且另一位报告可用意见，顺序为{string}', async function (this: SpecWorld, order: string) {
  const targets = reviewers.slice(0, 2);
  if (order === '先返回意见后失败') targets.reverse();
  for (const target of targets) {
    const member = s(this).members!.get(target)!;
    member.release.resolve();
    assert(await member.job);
  }
});
Then('应保存可用意见并等待人工决定才安排汇总', function (this: SpecWorld) {
  this.h.reopen();
  assert.equal(this.h.view().phase, 'waitingHuman');
  const context = this.h.context();
  assert.equal(context.results.length, 1);
  assert.equal(context.results[0]!.answer, `${reviewers[1]}：建议验证离线恢复。`);
  assert.equal(context.results[0]!.consumed, false);
  assert.equal(this.h.engine.flushResults(this.h.room, this.h.task), false);
  assert(!context.intents.some(work => work.kind === 'owner'));
});
When('用户明确跳过模型服务失败的成员', function (this: SpecWorld) {
  const gate = this.h.context().resilience!.gates.find(candidate => candidate.status === 'open' && candidate.code === 'MODEL_CONTEXT_LIMIT');
  assert(gate);
  assert(this.h.event({ type: 'HUMAN_GATE_DECISION', gateId: gate.id, decision: 'skip' }).ok);
});
Then('负责人应汇总已保存意见一次并记录失败成员的缺口', async function (this: SpecWorld) {
  await drain(this);
  const work = s(this).calls.filter(item => item.kind === 'owner');
  assert.equal(work.length, 1);
  const review = work[0]!.payload.review as { incomplete: string; results: { target: string; answer?: string }[] };
  assert(review.incomplete.includes(`成员 ${reviewers[0]}`));
  assert.equal(review.results.find(result => result.target === reviewers[1])?.answer, `${reviewers[1]}：建议验证离线恢复。`);
  assert.equal(this.h.context().results[0]?.consumed, true);
  assert.equal(this.h.engine.flushResults(this.h.room, this.h.task), false);
});
Then('应按新要求组织评审并携带旧轮已保存的意见', function (this: SpecWorld) {
  assert(this.h.engine.flushResults(this.h.room, this.h.task));
  assert.equal(this.h.view().phase, 'coordinating');
  const pending = this.h.engine.pending(this.h.room, this.h.task);
  assert.deepEqual(pending.map(work => work.kind), ['facilitator']);
  assert(JSON.stringify(pending[0]!.payload.messages).includes(`${reviewers[1]}：建议验证离线恢复。`));
  assert.equal(this.h.context().review?.parallel, undefined);
});
Then('应立即按当前顺序要求重新组织且不启动或重试旧评审', function (this: SpecWorld) {
  assert.equal(this.h.view().phase, 'coordinating');
  const pending = this.h.engine.pending(this.h.room, this.h.task);
  assert.deepEqual(pending.map(work => work.kind), ['facilitator']);
  const context = this.h.context();
  assert.equal(context.review?.parallel, undefined);
  assert.match(context.review!.request, /依次评审/);
  assert(context.intents.filter(work => work.kind === 'assistance').every(work => work.status === 'cancelled' && work.attempt === 0));
  assert.equal(context.usage.ordinary, 1);
  assert.equal(context.usage.retries, 0);
});
Given('当前任务由{string}负责且尚未结束', function (this: SpecWorld, owner: string) { request(this, '请处理上述方案'); assert.equal(this.h.context().owner, owner); assert.equal(this.h.context().outcome, null); });
When('用户仅选择{string}评审方案', async function (this: SpecWorld, id: string) { request(this, `@${id} 评审方案`, [id]); s(this).selected = id; await drain(this); });
Then('只应收集该成员意见并由原负责人汇总', function (this: SpecWorld) { assert.deepEqual(s(this).calls.filter(work => work.kind === 'assistance').map(work => work.target), [s(this).selected]); assert.equal(s(this).calls.filter(work => work.kind === 'owner').length, 1); assert.equal(this.h.context().owner, 'A'); });
When('评审邀请来自{string}', function (this: SpecWorld, source: string) { if (source === 'Bot 发言') { request(this, '请继续处理方案'); this.h.event({ type: 'DELIVER', text: '大家都提提意见', artifactIds: [] }); } else request(this, source === '引用' ? '> 大家都提提意见' : source === '代码' ? '```text\n大家都提提意见\n```' : '大家不用提意见，先等我补充'); });
Then('不应创建全员评审队列', function (this: SpecWorld) { assert.equal(this.h.context().review, undefined); assert.equal(this.h.context().assists.length, 0); });
Given('群内没有待评审方案', function (this: SpecWorld) { fresh(this, false); });
When('用户要求全员评审且促进者请求补充方案', async function (this: SpecWorld) { s(this).decision = 'askUser'; request(this); await drain(this); });
Then('应等待用户且仅保留固定窗口到期观察而不反复询问', function (this: SpecWorld) { this.h.now = processingWindow(this.h.context()).hardDeadline - 1; this.h.engine.tick(this.h.room); assert.equal(this.h.view().phase, 'waitingHuman'); assert.equal(s(this).calls.length, 1); assert.equal(this.h.engine.nextWake(this.h.room), processingWindow(this.h.context()).hardDeadline); assert.equal(this.h.engine.pending(this.h.room, this.h.task).length, 0); });
When('用户提交缺失方案', function (this: SpecWorld) { s(this).decision = 'review'; this.h.engine.submit(this.h.room, { id: 'material', text: proposal, intent: 'decision' }); });
Then('应重新组织评审并向促进者提供该方案', function (this: SpecWorld) { const work = this.h.engine.pending(this.h.room, this.h.task)[0]!; assert.equal(work.kind, 'facilitator'); assert(JSON.stringify(work.payload).includes(proposal)); });
When('用户要求全员评审但促进者返回{string}', async function (this: SpecWorld, decision: string) { s(this).decision = decision; request(this); await drain(this); });
Then('应拒绝跳过评审并等待用户处理', function (this: SpecWorld) { assert.equal(this.h.view().phase, 'waitingHuman'); assert.equal(this.h.context().assists.length, 0); assert(this.h.context().trace.some(trace => trace.detail.includes('REVIEW_PLAN_REQUIRED'))); });
When('首位评审成员失败且其余成员正常返回', async function (this: SpecWorld) { s(this).fail = 'B'; request(this); await drain(this); });
Then('应继续收集剩余意见并由负责人汇总', function (this: SpecWorld) { assert.deepEqual(s(this).calls.filter(work => work.kind === 'assistance').map(work => work.target), reviewers); assert.equal(s(this).calls.filter(work => work.kind === 'owner').length, 1); });
Then('最终交付应完成且正文保留失败事项', function (this: SpecWorld) { assert.equal(this.h.context().outcome, 'complete'); assert(this.h.context().messages.some(message => message.author === 'B' && message.text.includes('核查服务不可用'))); });
Given('首位成员评审正在执行', async function (this: SpecWorld) { fresh(this); await startMember(this); });
When('用户停止且关联工作结算', function (this: SpecWorld) { this.h.event({ type: 'STOP' }); this.h.event({ type: 'SETTLE', intentId: s(this).work!.id }); });
Then('本轮评审队列应取消且不再派发成员', function (this: SpecWorld) { assert.equal(this.h.context().review?.status, 'cancelled'); assert.equal(this.h.context().outcome, 'stopped'); assert(this.h.engine.pending(this.h.room, this.h.task).every(work => work.kind === 'cancel')); });
When('用户明确继续评审', function (this: SpecWorld) { assert(this.h.event({ type: 'CONTINUE' }).ok); });
Then('应以新轮次重新组织且旧结果不能推进新队列', function (this: SpecWorld) { assert.equal(this.h.context().epoch, 2); const result = this.h.event({ type: 'HELP_RESULT', requestId: String(s(this).work!.payload.requestId), resultId: 'late', status: 'success', answer: '旧评审', fence: { epoch: 1, goalVersion: 1 } }); assert.equal(result.ok, false); assert.deepEqual(this.h.context().review?.completed, []); assert.equal(this.h.engine.pending(this.h.room, this.h.task)[0]?.kind, 'facilitator'); });
When('用户补充新的评审重点', function (this: SpecWorld) { this.h.engine.submit(this.h.room, { id: 'focus', text: '重点检查离线恢复' }); });
Then('应先记录输入且不并发改写正在执行的成员', function (this: SpecWorld) { assert.equal(this.h.context().inputs.at(-1)?.applied, false); assert.equal(this.h.context().intents.find(work => work.id === s(this).work!.id)?.status, 'inflight'); assert.equal(this.h.engine.pending(this.h.room, this.h.task).length, 0); });
When('当前成员结果保存并消费', function (this: SpecWorld) { const work = s(this).work!; this.h.event({ type: 'RECORD_RESULT', workId: work.id, requestId: String(work.payload.requestId), resultId: 'member-result', status: 'success', answer: '原重点意见', fence: { epoch: 1, goalVersion: 1 } }); assert(this.h.engine.flushResults(this.h.room, this.h.task)); });
Then('应先应用补充并重新组织评审再派发剩余工作', function (this: SpecWorld) { assert(this.h.context().inputs.every(input => input.applied)); const work = this.h.engine.pending(this.h.room, this.h.task)[0]!; assert.equal(work.kind, 'facilitator'); assert(JSON.stringify(work.payload).includes('重点检查离线恢复')); assert(JSON.stringify(work.payload).includes('原重点意见')); assert.equal(this.h.context().review?.status, 'pending'); });
Given('评审结果已在 SQLite 保存但尚未消费', async function (this: SpecWorld) { fresh(this, true, true); await startMember(this); const work = s(this).work!; this.h.event({ type: 'RECORD_RESULT', workId: work.id, requestId: String(work.payload.requestId), resultId: 'saved', status: 'success', answer: 'B 的已保存评审' }); assert.equal(this.h.context().results[0]?.consumed, false); });
When('重新打开存储并恢复两次', function (this: SpecWorld) { const state = s(this); (state.store as SqliteStore).close(); state.store = new SqliteStore(join(state.directory!, 'team.sqlite')); this.h.engine = new TeamEngine(state.store, this.h.config, () => 0); this.h.engine.recover(this.h.room); this.h.engine.recover(this.h.room); });
Then('该成员意见应只发布一次且只完成一次队列推进', function (this: SpecWorld) { assert.equal(this.h.context().messages.filter(message => message.text === 'B 的已保存评审').length, 1); assert.deepEqual(this.h.context().review?.completed, ['B']); });
Then('剩余成员应继续执行并最终汇总', async function (this: SpecWorld) { await drain(this); assert.equal(this.h.context().outcome, 'complete'); assert.deepEqual(s(this).calls.filter(work => work.kind === 'assistance').map(work => work.target), reviewers.slice(1)); });
When('用户修改硬约束且旧成员结果随后到达', function (this: SpecWorld) { this.h.engine.submit(this.h.room, { id: 'constraint', text: '预算不超过 500 元', goal: { ...this.h.context().goal, constraints: ['预算不超过 500 元'] } }); const work = s(this).work!; this.result = this.h.event({ type: 'RECORD_RESULT', workId: work.id, requestId: String(work.payload.requestId), resultId: 'old', status: 'success', answer: '旧硬约束评审', fence: { epoch: 1, goalVersion: 1 } }); });
Then('应保留旧结果历史但不能计入新版本评审', function (this: SpecWorld) { assert.equal(this.result.ok, false); assert(this.h.context().lateResults.length); assert.equal(this.h.context().goalVersion, 2); assert.deepEqual(this.h.context().review?.completed, []); assert(!this.h.context().messages.some(message => message.text === '旧硬约束评审')); });
Given('已组织评审但尚未派发的成员从当前配置移除', async function (this: SpecWorld) { fresh(this); request(this); await new WorkRunner(this.h.engine, adapter(this), () => 0).runOne(this.h.room, this.h.task); });
When('任务恢复', function (this: SpecWorld) { const config = configuration(); config.bots = config.bots.filter(bot => bot.id !== 'builder-3'); this.h.engine = new TeamEngine(s(this).store, config, () => 0); this.h.engine.recover(this.h.room); });
Then('应暂停并说明成员不可用且不派发剩余评审', function (this: SpecWorld) { assert.equal(this.h.view().phase, 'waitingHuman'); assert(this.h.context().reason.includes('member unavailable')); assert.equal(this.h.engine.pending(this.h.room, this.h.task).length, 0); });
