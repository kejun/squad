import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, When, Then } from '@cucumber/cucumber';
import { createTeamConfig } from '../../team.config.js';
import { MemoryStore, SqliteStore, resolveModel, type InputAnalysis, type InputIntentSpec, type InputReference, type Intent } from '../../src/index.js';
import { WebService } from '../../src/web/service.js';
import { phaseLabel } from '../../web/src/ui.js';
import { buildDetailDocument } from '../../web/src/detail-document.js';
import { complexInput, InputIntentFixture, intentConfig, parsedIntent } from '../input-intent-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';
import { acceptanceCriteria, currentDeliveryIssues, type AcceptanceCriterion, type CheckMaterials } from '../../src/delivery-acceptance.js';
import type { ExecutionObservation } from '../../src/measurement.js';

interface IntentState {
  f: InputIntentFixture; command?: string; expected?: string; kind?: Intent['kind']; stage?: string;
  refs?: InputReference[]; old?: Intent; baseline?: string; usage?: number; failure?: unknown;
  web?: WebService; directory?: string; room?: string; observations?: ExecutionObservation[];
}
const states = new WeakMap<SpecWorld, IntentState>();
const state = (w: SpecWorld) => { const s = states.get(w); assert(s); return s; };
function setup(w: SpecWorld, config = intentConfig(), sqlite = false) {
  const s: IntentState = { f: new InputIntentFixture(config, sqlite) }; states.set(w, s); return s.f;
}
After(async function(this: SpecWorld) {
  const s = states.get(this); if (!s) return;
  await s.web?.close(); s.f.close(); if (s.directory) rmSync(s.directory, { recursive: true, force: true }); states.delete(this);
});

Given('已配置模型且准备处理意图指令{string}', function(this: SpecWorld, command: string) {
  const f = setup(this); state(this).command = command === '等待回复时停止' ? '停止' : command === '等待回复时继续' ? '继续' : command;
  if (command.startsWith('@')) return;
  assert(f.submit('写一份计划', { mentions: ['A'] }).ok);
  if (command.startsWith('等待回复时')) { f.event({ type: 'WAIT_USER', question: '请提供必要材料' }); state(this).stage = 'decision'; }
  if (command === '继续') assert(f.event({ type: 'STOP' }).ok);
  if (command === 'B 重试') {
    f.prepare('assistance'); const work = f.context().intents.find(i => i.kind === 'assistance')!;
    assert(f.event({ type: 'WORK_FAILED', intentId: work.id, reason: '受控失败', transient: false }).ok);
  }
});
When('用户提交该意图指令', function(this: SpecWorld) { const s = state(this); assert(s.f.submit(s.command!, { id: 'control-input', ...(s.stage === 'decision' ? { intent: 'decision' as const } : {}) }).ok); });
Then('应按{string}处理且不创建模型解析工作', function(this: SpecWorld, behavior: string) {
  const f = state(this).f, c = f.context();
  assert(!c.intents.some(i => i.kind === 'interpretation')); assert.equal(f.requests.length, 0);
  if (behavior === '点名负责人') assert.equal(c.owner, 'B');
  if (behavior === '停止当前任务') assert(c.stopped);
  if (behavior === '明确继续原任务') { assert.equal(c.epoch, 2); assert.equal(c.outcome, null); }
  if (behavior === '重试原协助') { assert.equal(c.assists.length, 2); assert.equal(c.assists[1]!.retryOf, c.assists[0]!.id); }
});
Then('明确控制消息应保留原文和回执', function(this: SpecWorld) {
  const s = state(this); assert(s.f.context().messages.some(message => message.kind === 'user' && message.text === s.command));
  assert(s.f.store.transact(s.f.room, tx => tx.receipt('control-input')));
});

Given('用户提交包含目标约束和交付要求的复杂输入', function(this: SpecWorld) { assert(setup(this).submit().ok); });
Then('解析前应只保存原始消息和待领取的解析工作', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.view().phase, 'interpreting'); assert.equal(f.requests.length, 0);
  assert.equal(f.context().messages[0]!.text, complexInput); assert.equal(f.context().inputAnalyses?.[0]?.rawText, complexInput);
  assert.deepEqual(f.engine.pending(f.room, f.task).map(i => i.kind), ['interpretation']); assert.equal(f.work.status, 'pending');
});
When('执行合法意图解析', async function(this: SpecWorld) { await state(this).f.run(); });
Then('应保存结构化目标约束交付要求和解析回执再安排负责人', function(this: SpecWorld) {
  const f = state(this).f, c = f.context(); assert.equal(f.view().phase, 'running');
  assert.deepEqual(c.inputAnalyses?.[0]?.spec, parsedIntent()); assert.equal(c.inputAnalyses?.[0]?.status, 'resolved');
  assert.equal(f.work.status, 'done'); assert.equal(c.trace.filter(t => t.event === 'INTERPRETATION_RESULT').length, 1);
  const pending = f.engine.pending(f.room, f.task); assert.equal(pending.length, 1); assert.equal(pending[0]!.kind, 'owner');
  assert.deepEqual(pending[0]!.payload.inputIntents, c.inputAnalyses);
});
Then('解析应消耗一次普通额度', function(this: SpecWorld) { const f = state(this).f; assert.equal(f.context().usage.ordinary, 1); assert.equal(f.context().usage.checks, 0); assert.equal(f.work.requestCount, 1); });

Given('复杂输入已解析且准备启动{string}', async function(this: SpecWorld, kind: string) {
  const f = setup(this); await f.parse(); state(this).kind = kind as Intent['kind']; f.prepare(kind as Intent['kind']);
});
When('执行该角色并捕获模型请求', async function(this: SpecWorld) { await state(this).f.run(); });
Then('模型上下文应包含原始输入和该角色所需的校验后要求', function(this: SpecWorld) {
  const s = state(this), request = s.f.requests.at(-1)!; assert.equal(request.kind, s.kind);
  if (s.kind === 'check') {
    assert((request.context.rawInputs as CheckMaterials['rawInputs']).some(input => input.text === complexInput));
    assert.deepEqual(request.context.requirements, acceptanceCriteria(s.f.context()));
    assert(request.messages[0]!.content.includes('trusted raw user inputs'));
    return;
  }
  assert.deepEqual(request.context.inputIntents, s.f.context().inputAnalyses);
  assert(JSON.stringify(request.context.messages).includes(complexInput));
  assert(request.messages[0]!.content.includes('Interpretations supplement the original goal'));
  if (s.kind === 'assistance') { assert.equal(request.context.question, '核对恢复风险'); assert.equal(request.context.expected, '出处与限制'); }
});

Given('意图模型返回{string}且无格式修正额度', function(this: SpecWorld, reference: string) {
  const f = setup(this, intentConfig({ retries: 0 }));
  assert(f.submit('历史方案', { id: 'history', mentions: ['A'] }).ok); const oldTask = f.task;
  assert(f.event({ type: 'ARTIFACT', artifact: { id: 'historical-plan', name: 'plan.md', content: '先验证恢复再发布。' } }).ok);
  assert(f.event({ type: 'ARTIFACT', artifact: { id: 'unrelated', name: 'unrelated.md', content: '无关的群内材料。' } }).ok);
  f.prepare('check'); assert(f.checkResult(f.claimCheck(), 'old-check').ok);
  const foreign = f.engine.submit('another-room', { id: 'foreign-history', text: '另一群资料' }); assert(foreign.ok && foreign.taskId);
  assert(f.engine.send('another-room', foreign.taskId, { type: 'ARTIFACT', id: 'foreign-artifact-event', at: f.now,
    artifact: { id: 'foreign-artifact', name: 'foreign.md', content: '另一群不能使用的材料。' } }).ok);
  assert(f.submit().ok); const refs = f.work.payload.references as InputReference[];
  const real = refs.filter(ref => ref.taskId === oldTask && (ref.kind === 'message' && ref.id === 'history' || ref.kind === 'artifact' && ref.id === 'historical-plan'));
  assert.equal(real.length, 2);
  state(this).refs = real;
  f.replies = [{ type: 'interpretation', spec: parsedIntent('request', { references: reference === '真实历史消息和产物' ? real
    : reference === '不存在的产物' ? [{ kind: 'artifact', id: 'invented', taskId: oldTask }]
    : reference === '另一群的产物' ? [{ kind: 'artifact', id: 'foreign-artifact', taskId: foreign.taskId }]
    : [{ ...real[0]!, taskId: f.task }] }) }];
});
When('执行该引用的意图解析', async function(this: SpecWorld) { await state(this).f.run(); });
Then('引用应被{string}且不把历史产物变成本轮交付', function(this: SpecWorld, verdict: string) {
  const s = state(this), c = s.f.context(); assert.equal(c.artifacts.length, 0);
  if (verdict === '接受') { assert.equal(s.f.view().phase, 'running'); assert.deepEqual(c.inputAnalyses?.[0]?.spec?.references, s.refs); }
  else { assert.equal(s.f.view().phase, 'waitingHuman'); assert.equal(c.inputAnalyses?.[0]?.status, 'failed'); assert(!c.inputAnalyses?.[0]?.spec); }
});
Then('只有获准的本群历史引用可以作为固定检查材料', async function(this: SpecWorld) {
  const { f, refs } = state(this);
  if (f.view().phase === 'waitingHuman') {
    assert(!f.context().intents.some(work => work.kind === 'check'));
    return;
  }
  f.prepare('check');
  f.response = request => {
    assert.equal(request.kind, 'check');
    const references = request.context.sourceIndex as { id: string; kind: string }[];
    assert.deepEqual(references, refs!.map(({ kind, taskId, id }) => ({ kind, id: `history:${JSON.stringify([kind, taskId, id])}` })));
    assert.deepEqual(request.context.artifacts, []);
    const last = JSON.parse(request.messages.at(-1)!.content);
    if (last.type !== 'check_source_result') return modelResponse({ type: 'readCheckSource', sourceId: references[1]!.id });
    assert.equal(last.data.text, '先验证恢复再发布。');
    return modelResponse({ type: 'check', criteriaResults: (request.context.requirements as AcceptanceCriterion[]).map((criterion, index) => ({
      criterionId: criterion.id, status: 'passed', ...(index ? {} : { source: { id: references[1]!.id, quote: '先验证恢复' } }),
    })) });
  };
  await f.run();
  assert.equal(f.context().outcome, 'complete');
  assert.deepEqual(f.context().publishedDelivery?.artifactIds, []);
});

Given('意图模型认为指代不足并返回具体澄清问题', function(this: SpecWorld) {
  const f = setup(this); assert(f.submit('修改上面那个方案，保留公开来源').ok);
  f.replies = [{ type: 'interpretation', spec: parsedIntent('request', { confidence: 0.4, clarification: '你指的是成本方案还是恢复方案？' }) }];
});
When('执行该歧义输入的解析', async function(this: SpecWorld) { await state(this).f.run(); });
Then('应等待用户且不得启动规划或其他成员', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.view().phase, 'waitingHuman'); assert.equal(f.engine.pending(f.room, f.task).length, 0);
  assert.equal(f.context().inputAnalyses?.[0]?.status, 'clarification'); assert(f.context().reason.includes('成本方案')); assert.equal(f.requests.length, 1);
});
When('用户补充明确的引用并完成解析', async function(this: SpecWorld) {
  const f = state(this).f; assert(f.submit('采用成本方案，仍然只用公开资料', { id: 'clarify', intent: 'decision', replyToTaskId: f.task }).ok);
  f.replies = [{ type: 'interpretation', spec: parsedIntent('supplement', { objective: '修改成本方案，保留公开来源' }) }];
  assert.equal(f.view().phase, 'interpreting'); await f.run();
});
Then('应携带原始约束和澄清结果继续原任务', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.view().phase, 'running'); assert.equal(f.context().inputAnalyses?.length, 2);
  const [owner] = f.engine.pending(f.room, f.task);
  assert(owner?.kind === 'owner');
  assert.equal((owner.payload.goal as { text: string }).text, '修改上面那个方案，保留公开来源');
  assert.partialDeepStrictEqual((owner.payload.inputIntents as InputAnalysis[]).at(-1), {
    rawText: '采用成本方案，仍然只用公开资料', status: 'resolved',
    spec: { objective: '修改成本方案，保留公开来源', constraints: ['仅使用公开资料并保留出处'] },
  });
  assert.equal(f.requests.filter(r => r.kind === 'interpretation').length, 2);
});

Given('意图服务依次返回{string}和合法意图', function(this: SpecWorld, failure: string) {
  const f = setup(this); assert(f.submit().ok); state(this).expected = failure;
  const bad = { type: 'interpretation', spec: { objective: '遗漏必要字段' } };
  if (failure === '持续Schema错误') f.response = () => modelResponse(bad);
  else f.replies = [failure === 'Schema错误' ? bad : new Response('private-provider-body', { status: failure === 'HTTP503' ? 503 : 401 })];
});
When('执行意图故障恢复流程', async function(this: SpecWorld) {
  const s = state(this);
  await s.f.run();
  if (s.expected === 'HTTP503') {
    const retryAt = s.f.work.modelRetry?.retryAt;
    assert(retryAt !== undefined && retryAt > s.f.now);
    assert.equal(s.f.context().usage.retries, 0);
    await s.f.run();
    assert.equal(s.f.requests.length, 1);
    s.f.now = retryAt;
    await s.f.run();
  }
});
Then('应按{string}结算且不应用无效解析', function(this: SpecWorld, outcome: string) {
  const f = state(this).f, success = ['格式修正成功', '有限重试成功'].includes(outcome);
  assert.equal(f.view().phase, success ? 'running' : 'waitingHuman'); assert.equal(f.requests.length, outcome === '等待用户' ? 1 : 2);
  assert.equal(f.context().trace.filter(t => t.event === 'INPUT_INTERPRETED').length, success ? 1 : 0);
  assert.equal(f.context().usage.retries, outcome === '等待用户' ? 0 : 1);
  assert(!JSON.stringify(f.store.read(f.room)).includes('private-provider-body'));
});
Given('模型解析转换本地 Markdown 的请求时遗漏预期输出字段', function(this: SpecWorld) {
  const f = setup(this);
  assert(f.submit('请把本地分享稿转成 HTML；必须保留标题和目录；完成后在群聊附上网页。').ok);
  const parsed = parsedIntent('request', { objective: '把分享稿转换为网页', expectedOutputs: ['HTML 网页'] });
  const { expectedOutputs: _missing, ...incomplete } = parsed;
  f.replies = [{ type: 'interpretation', spec: incomplete }, { type: 'interpretation', spec: parsed }];
});
When('系统请求修正输入解释', async function(this: SpecWorld) {
  const s = state(this);
  const observed: ExecutionObservation[] = [];
  s.observations = observed;
  s.f.observe = (_context, record) => observed.push(record);
  await s.f.run();
});
Then('修正请求和执行记录应指明预期输出字段且保留原始请求', function(this: SpecWorld) {
  const { f, observations } = state(this);
  assert.equal(f.requests.length, 2);
  const feedback = JSON.parse(f.requests[1]!.messages.at(-1)!.content);
  assert.deepEqual(feedback.invalidFields, ['expectedOutputs']);
  assert.deepEqual(f.requests[1]!.context.input, f.requests[0]!.context.input);
  const invalid = observations?.find(event => event.phase === 'model.protocol' && !event.valid);
  assert.partialDeepStrictEqual(invalid, { code: 'invalid_input_intent', invalidFields: ['expectedOutputs'] });
  assert.deepEqual(f.context().inputAnalyses?.[0]?.spec?.expectedOutputs, ['HTML 网页']);
  assert.equal(f.context().usage.retries, 1);
});
Given('复杂输入的普通执行额度为0', function(this: SpecWorld) { assert(setup(this, intentConfig({ ordinary: 0 })).submit().ok); });
When('尝试运行意图解析', async function(this: SpecWorld) { await state(this).f.run(); });
Then('不应调用模型且应保留额度耗尽原因', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.requests.length, 0); assert.equal(f.view().phase, 'ended'); assert.equal(f.context().outcome, 'failed'); assert(f.context().reason.includes('budget exhausted'));
});

Given('解析工作已领取后发生{string}', function(this: SpecWorld, change: string) {
  const f = setup(this); assert(f.submit().ok); const old = f.claim(); state(this).old = old;
  if (change === '用户停止' || change === '开始新轮次') assert(f.event({ type: 'STOP' }).ok);
  if (change === '开始新轮次') { assert(f.event({ type: 'SETTLE', intentId: old.id }).ok); assert(f.event({ type: 'CONTINUE' }).ok); }
  if (change === '目标版本更新') assert(f.event({ type: 'USER_INPUT', text: '必须改成新目标', goal: { text: '新目标', constraints: ['新约束'], criteria: [], requiredArtifacts: 0 } }).ok);
  if (change === '工作超时') { f.now = old.deadline!; f.engine.tick(f.room); }
});
When('旧解析结果尝试提交', function(this: SpecWorld) { const s = state(this); assert.equal(s.f.result(s.old!).ok, false); });
Then('不得使用该结果启动任何成员', function(this: SpecWorld) {
  const f = state(this).f; assert(!f.context().inputAnalyses?.some(i => i.status === 'resolved')); assert.equal(f.context().outcome === 'complete', false);
  assert(f.engine.pending(f.room, f.task).every(i => ['interpretation', 'cancel'].includes(i.kind)));
});

Given('{string}保存了{string}的意图解析', async function(this: SpecWorld, storage: string, stage: string) {
  const f = setup(this, intentConfig(), storage === 'SQLite'); assert(f.submit().ok); state(this).stage = stage;
  if (stage === '执行中') f.claim(); if (stage === '已解析') await f.run();
  state(this).usage = f.context().usage.ordinary; state(this).baseline = JSON.stringify(f.context().inputAnalyses);
});
When('重新打开存储并恢复意图任务', function(this: SpecWorld) { state(this).f.reopen(); });
Then('应保留输入解析和已用额度并仅接续未完成工作', async function(this: SpecWorld) {
  const s = state(this), f = s.f; assert.equal(f.context().usage.ordinary, s.usage); assert.equal(f.context().inputAnalyses?.[0]?.rawText, complexInput);
  if (s.stage === '已解析') { assert.equal(JSON.stringify(f.context().inputAnalyses), s.baseline); assert.equal(f.engine.pending(f.room, f.task)[0]?.kind, 'owner'); assert.equal(f.requests.length, 1); }
  else { assert.equal(f.engine.pending(f.room, f.task)[0]?.kind, 'interpretation'); await f.run(); assert.equal(f.requests.length, 1); assert.equal(f.context().usage.ordinary, s.usage! + 1); }
});

Given('{string}将在意图{string}时提交失败', function(this: SpecWorld, storage: string, stage: string) {
  const f = setup(this, intentConfig(), storage === 'SQLite'); state(this).stage = stage;
  if (stage === '结果') { assert(f.submit().ok); state(this).old = f.claim(); }
  state(this).baseline = JSON.stringify(f.store.read(f.room)); (f.store as MemoryStore | SqliteStore).failNextCommit = true;
});
When('尝试保存该意图事务', function(this: SpecWorld) {
  const s = state(this); try { if (s.stage === '输入') s.f.submit(); else s.f.result(s.old!); } catch (e) { s.failure = e; }
});
Then('消息解析结果后继工作和回执应共同回滚且禁止继续调用', function(this: SpecWorld) {
  const s = state(this); assert(s.failure instanceof Error); assert.equal(JSON.stringify(s.f.store.read(s.f.room)), s.baseline); assert.equal(s.f.requests.length, 0);
  assert.throws(() => s.f.engine.submit('another-room', { id: 'after-failure', text: '请求' }), /Storage fault/);
  const receipt = s.f.store.transact(s.f.room, tx => tx.receipt(s.stage === '输入' ? 'input-1' : `result:${s.old!.id}`)); assert.equal(receipt, undefined);
});

Given('{string}正在执行且用户提交新的复杂约束', async function(this: SpecWorld, kind: string) {
  const f = setup(this); await f.parse(); f.prepare(kind as Intent['kind']); const work = f.engine.pending(f.room, f.task)[0]!;
  state(this).old = work.kind === 'check' ? f.claimCheck() : f.engine.claim(f.room, f.task, work.id)!;
  assert(f.submit('必须保留所有原有出处；增加失败恢复步骤；同时给出验收清单', { id: 'supplement' }).ok);
});
Then('不应并行运行解析工作或让旧检查发布最终结果', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.requests.length, 1); assert.equal(f.engine.pending(f.room, f.task).length, 0); assert.equal(f.context().outcome, null);
});
When('原工作结算并解析这次补充', async function(this: SpecWorld) {
  const s = state(this), f = s.f, work = s.old!;
  if (work.kind === 'check') assert(f.checkResult(work, 'old-check-result').ok);
  else if (work.kind === 'facilitator') assert(f.event({ type: 'COORDINATE', workId: work.id, decision: { action: 'continue', reason: '继续原工作' } }).ok);
  else if (work.kind === 'assistance') {
    assert(f.event({ type: 'RECORD_RESULT', workId: work.id, requestId: 'intent-help', resultId: 'old-help-result', answer: '已有协助结果', status: 'success' }).ok);
    assert(f.engine.flushResults(f.room, f.task));
  } else assert(f.event({ type: 'DELIVER', workId: work.id, text: '旧目标结果', artifactIds: [] }).ok);
  assert.equal(f.view().phase, 'interpreting'); assert(f.engine.pending(f.room, f.task).every(i => i.kind === 'interpretation'));
  await f.run();
  if (f.view().phase === 'coordinating') await f.run();
});
Then('后继负责人应同时收到两次输入的意图和完整约束', function(this: SpecWorld) {
  const f = state(this).f, next = f.engine.pending(f.room, f.task)[0]!; assert.equal(next.kind, 'owner'); assert.equal(f.context().inputAnalyses?.length, 2);
  assert.deepEqual(next.payload.inputIntents, f.context().inputAnalyses); assert(JSON.stringify(next.payload.messages).includes('增加失败恢复步骤'));
  assert.equal(f.context().outcome, null); assert.equal(f.requests.filter(r => r.kind === 'interpretation').length, 2);
});

Given('已领取的解析工作直接提交包含伪造引用的结果', function(this: SpecWorld) {
  const f = setup(this); assert(f.submit().ok); const work = f.claim();
  const spec = parsedIntent('request', { references: [{ kind: 'artifact', id: 'invented', taskId: f.task }] });
  assert.equal(f.result(work, spec).code, 'INVALID_INPUT_INTENT');
});
Then('状态机应拒绝该结果并等待用户且保留失败原因', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.view().phase, 'waitingHuman'); assert.equal(f.context().inputAnalyses?.[0]?.status, 'failed');
  assert(f.context().reason.includes('INVALID_INPUT_INTENT')); assert.equal(f.engine.pending(f.room, f.task).length, 0); assert.equal(f.work.status, 'done');
});
Given('意图解析尚未解决而用户明确继续任务', async function(this: SpecWorld) {
  const f = setup(this); assert(f.submit().ok); f.replies = [{ type: 'interpretation', spec: parsedIntent('request', { clarification: '需要指定方案', confidence: 0.3 }) }];
  await f.run(); assert.equal(f.view().phase, 'waitingHuman'); assert(f.event({ type: 'CONTINUE' }).ok);
});
Then('应先创建新的解析工作而不能直接开始负责人工作', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.view().phase, 'interpreting'); assert.equal(f.context().epoch, 2);
  assert.deepEqual(f.engine.pending(f.room, f.task).map(i => i.kind), ['interpretation']); assert.equal(f.context().usage.ordinary, 1);
});
Given('第一条解析正在执行时又收到第二条复杂输入', function(this: SpecWorld) {
  const f = setup(this); assert(f.submit().ok); state(this).old = f.claim();
  assert(f.submit('必须同时提供另一份验收报告', { id: 'second-complex' }).ok); assert.equal(f.engine.pending(f.room, f.task).length, 0);
});
When('第一条解析正常返回', function(this: SpecWorld) { const s = state(this); assert(s.f.result(s.old!).ok); });
Then('应先解析第二条输入再把完整意图交给负责人', async function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.view().phase, 'interpreting'); assert.deepEqual(f.engine.pending(f.room, f.task).map(i => i.kind), ['interpretation']);
  await f.run(); assert.equal(f.view().phase, 'running'); const next = f.engine.pending(f.room, f.task)[0]!;
  assert.equal(next.kind, 'owner'); assert.equal((next.payload.inputIntents as unknown[]).length, 2); assert.equal(f.context().inputAnalyses?.filter(i => i.status === 'resolved').length, 2);
});

Given('已解析任务的检查执行中收到一条规则即可理解的补充', async function(this: SpecWorld) {
  const f = setup(this); await f.parse(); f.prepare('check');
  state(this).old = f.claimCheck();
  assert(f.submit('补充一段结论', { id: 'simple-supplement' }).ok);
  assert.equal(f.context().inputAnalyses!.at(-1)!.source, 'rule');
});
When('原检查返回通过', function(this: SpecWorld) {
  const s = state(this); assert(s.f.checkResult(s.old!, 'old-check').ok);
});
Then('应先把补充交给负责人而不能直接发布完成', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.context().outcome, null); assert.equal(f.view().phase, 'running');
  const next = f.engine.pending(f.room, f.task)[0]!; assert.equal(next.kind, 'owner');
  assert(JSON.stringify(next.payload.inputIntents).includes('补充一段结论'));
});

Given('意图模型尝试返回{string}且没有格式修正额度', function(this: SpecWorld, attempt: string) {
  const f = setup(this, intentConfig({ retries: 0 })); assert(f.submit().ok);
  const spec: Record<string, unknown> = { ...parsedIntent() };
  if (attempt === '新负责人字段') spec.owner = 'B';
  else if (attempt === '低置信度却不澄清') spec.confidence = 0.2;
  else spec.action = attempt === 'stop动作' ? 'stop' : 'review';
  f.replies = [{ type: 'interpretation', spec }];
});
When('执行该越权意图解析', async function(this: SpecWorld) { await state(this).f.run(); });
Then('应拒绝越权结果并保持原负责人和控制状态', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.view().phase, 'waitingHuman'); assert.equal(f.context().owner, 'A'); assert.equal(f.context().stopped, false);
  assert.equal(f.context().review, undefined); assert(!f.context().inputAnalyses?.[0]?.spec); assert.equal(f.engine.pending(f.room, f.task).length, 0);
});

Given('同一复杂输入和合法解析结果各被提交两次', function(this: SpecWorld) {
  const f = setup(this); assert(f.submit().ok); assert(f.submit().duplicate); const work = f.claim(); assert(f.result(work).ok); assert(f.result(work).duplicate);
});
Then('应只保存一份输入和解析并安排一次负责人工作', function(this: SpecWorld) {
  const f = state(this).f; assert.equal(f.context().inputAnalyses?.length, 1); assert.equal(f.context().messages.filter(m => m.kind === 'user').length, 1);
  assert.equal(f.context().intents.filter(i => i.kind === 'owner' && i.status === 'pending').length, 1); assert.equal(f.context().usage.ordinary, 1);
});
Then('同一输入身份携带不同文本应被拒绝', function(this: SpecWorld) { assert.equal(state(this).f.submit('不同文本').code, 'REQUEST_ID_CONFLICT'); });

Given('用户输入包含{string}', function(this: SpecWorld, content: string) {
  const f = setup(this); assert(f.submit('写计划', { mentions: ['A'] }).ok); f.prepare('assistance'); const work = f.context().intents.find(i => i.kind === 'assistance')!;
  assert(f.event({ type: 'WORK_FAILED', intentId: work.id, transient: false, reason: '原协助失败' }).ok);
  const command = ({ 引用中的停止: '> 停止', 代码中的继续: '```text\n继续\n```', 否定的重试: '不要 B 重试', 普通句子中的停止: '解释停止机制的原理' })[content];
  assert(command); state(this).command = command;
});
When('提交含引用命令的消息', function(this: SpecWorld) { const s = state(this); assert(s.f.submit(s.command!, { id: 'quoted' }).ok); });
Then('不应停止继续重试或扩大评审范围', function(this: SpecWorld) {
  const c = state(this).f.context(); assert.equal(c.stopped, false); assert.equal(c.epoch, 1); assert.equal(c.assists.length, 1); assert.equal(c.review, undefined);
});

Given('配置了独立意图模型或关闭深度解析并持有旧版快照', function(this: SpecWorld) { setup(this); });
Then('意图模型应遵守配置继承密钥隔离和恢复绑定', function(this: SpecWorld) {
  const defaults = { MODEL_BASE_URL: 'https://default.example/v1', MODEL_NAME: 'base', MODEL_API_KEY: 'secret', FACILITATOR_MODEL_NAME: 'coordinator' };
  const inherited = createTeamConfig(defaults); assert.equal(resolveModel(inherited, 'interpretation', 'facilitator')?.service.model, 'coordinator');
  const independent = createTeamConfig({ ...defaults, INTENT_MODEL_NAME: 'parser', INTENT_MODEL_BASE_URL: 'https://parse.example/v1' });
  assert.equal(resolveModel(independent, 'interpretation', 'facilitator')?.service.apiKeyEnv, 'INTENT_MODEL_API_KEY');
  assert(!JSON.stringify(independent).includes('secret'));
  const f = state(this).f; assert(f.submit().ok); const changed = structuredClone(f.config); changed.models!.services.test!.model = 'changed';
  f.reopen(changed); assert.equal(f.view().phase, 'waitingHuman'); assert.equal(f.context().reason, 'Model configuration changed'); assert.equal(f.engine.pending(f.room, f.task).length, 0);
});
Then('关闭深度解析或读取旧快照仍能执行既有流程', function(this: SpecWorld) {
  const config = intentConfig(); config.inputAnalysis = { enabled: false }; const disabled = new InputIntentFixture(config);
  try { assert(disabled.submit().ok); assert.equal(disabled.view().phase, 'running'); assert.equal(disabled.context().inputAnalyses?.[0]?.source, 'rule'); }
  finally { disabled.close(); }
  const legacy = new InputIntentFixture();
  try {
    assert(legacy.submit('旧版任务', { id: 'legacy', mentions: ['A'] }).ok);
    legacy.store.transact(legacy.room, tx => { const stored = tx.room.tasks[legacy.task] as { snapshot: { context: { inputAnalyses?: unknown } } }; delete stored.snapshot.context.inputAnalyses; });
    legacy.reopen(); assert.equal(legacy.view().phase, 'running'); assert.equal(legacy.engine.pending(legacy.room, legacy.task)[0]?.kind, 'owner');
  } finally { legacy.close(); }
});

const privateKeyResult = '内部目标：关键风险可追溯到对应决策';
Given('网页收到复杂输入并使用受控意图服务', function(this: SpecWorld) {
  const f = setup(this), s = state(this); s.directory = mkdtempSync(join(tmpdir(), 'squad-intent-web-'));
  f.replies.push({ type: 'interpretation', spec: parsedIntent('request', { okr: { keyResults: [{ text: privateKeyResult, status: 'pending' }] } }) });
  s.web = new WebService(f.config, join(s.directory, 'team.sqlite'), f.adapter); s.room = s.web.createRoom().id;
});
When('网页执行器完成解析及交付', async function(this: SpecWorld) {
  const s = state(this); s.web!.submit(s.room!, { id: 'web-input', text: complexInput });
  const initial = s.web!.snapshot(s.room!); assert.equal(initial.tasks[0]?.phase, 'interpreting'); assert.equal(phaseLabel(initial.tasks[0]), '正在理解输入');
  for (let i = 0; i < 100; i++) { if (s.web!.snapshot(s.room!).tasks[0]?.phase === 'ended') return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail('网页意图解析未在有限时间内结算');
});
Then('快照应包含原始输入意图状态和解析调用记录', function(this: SpecWorld) {
  const s = state(this), snapshot = s.web!.snapshot(s.room!); assert.equal(snapshot.tasks[0]?.outcome, 'complete');
  assert.equal(snapshot.tasks[0]?.inputAnalyses?.[0]?.rawText, complexInput); assert.equal(snapshot.tasks[0]?.inputAnalyses?.[0]?.status, 'resolved');
  assert(snapshot.events.some(e => e.title === '开始理解输入')); assert(snapshot.events.some(e => e.title === '输入理解完成'));
  assert.equal(snapshot.works.filter(w => w.kind === 'interpretation').length, 1);
  const exported = buildDetailDocument(snapshot, { target: { taskId: snapshot.tasks[0]!.id } }); assert(exported?.content.includes(complexInput)); assert(exported?.content.includes('expectedOutputs'));
});

Then('普通网页快照和详情导出应省略内部关键结果', function(this: SpecWorld) {
  const { f, web, room } = state(this), snapshot = web!.snapshot(room!);
  const owner = f.requests.find(request => request.kind === 'owner');
  assert(JSON.stringify(owner?.context.inputIntents).includes(privateKeyResult));
  assert.equal(snapshot.tasks[0]?.inputAnalyses?.[0]?.spec?.okr, undefined);
  assert(!JSON.stringify(snapshot.events).includes(privateKeyResult));
  const exported = buildDetailDocument(snapshot, { target: { taskId: snapshot.tasks[0]!.id } });
  assert(exported && !exported.content.includes(privateKeyResult));
});

Given('用户直接指定目标硬约束且解析模型遗漏它们', async function(this: SpecWorld) {
  const f = setup(this); assert(f.submit(complexInput, { goal: { text: '必须交付可下载报告', constraints: ['不得改用私有资料'], criteria: ['包含恢复风险'], requiredArtifacts: 1 } }).ok);
  f.replies = [{ type: 'interpretation', spec: parsedIntent('request', { constraints: [], expectedOutputs: [], acceptanceCriteria: [] }) }]; await f.run();
});
When('解析完成并进行交付检查', async function(this: SpecWorld) {
  const f = state(this).f;
  const criteria = acceptanceCriteria(f.context());
  f.replies = [
    { type: 'deliver', text: '已提供可下载报告。', artifactIds: [], artifacts: [{ name: '报告.md', content: '依据仅限内部资料，未列恢复风险。' }] },
    { type: 'check', criteriaResults: criteria.map(criterion => ({
      criterionId: criterion.id, ...(criterion.text === '不得改用私有资料' || criterion.text === '包含恢复风险'
        ? { status: 'failed', reason: '报告内容与原始硬约束不符' } : { status: 'passed' }),
    })) },
  ];
  await f.run();
  await f.run();
});
Then('全部角色仍应收到原始目标硬约束并据此检查交付', function(this: SpecWorld) {
  const f = state(this).f, request = f.requests.at(-1)!; assert.equal(request.kind, 'check');
  assert.deepEqual(f.requests.find(request => request.kind === 'owner')?.context.goal, f.context().goal);
  const requirements = (request.context.requirements as AcceptanceCriterion[]).map(criterion => criterion.text);
  assert(requirements.includes('不得改用私有资料')); assert(requirements.includes('包含恢复风险'));
  assert.equal(f.context().goal.requiredArtifacts, 1); assert.equal(f.context().outcome, 'complete'); assert.equal(f.view().phase, 'ended');
  assert.equal(currentDeliveryIssues(f.context()).length, 2);
  const check = f.context().intents.find(work => work.kind === 'check')!;
  assert.deepEqual(check.criteriaResults?.filter(result => result.status === 'failed').map(result => result.criterionId),
    (request.context.requirements as AcceptanceCriterion[]).filter(criterion => criterion.text === '不得改用私有资料' || criterion.text === '包含恢复风险').map(criterion => criterion.id));
  assert(f.context().candidate!.text.includes('未完成或未核实事项：\n- 报告内容与原始硬约束不符'));
  assert.equal(f.context().messages.filter(message => message.kind === 'final').at(-1)?.text, f.context().candidate!.text);
  assert(f.context().messages.at(-1)?.text.includes('报告内容与原始硬约束不符'));
  assert.deepEqual(f.engine.pending(f.room, f.task), []);
});

const libraryConditions = ['三层建筑', '每天开放 10 小时', '日均 800 人', '预算上限 50 万'];
const libraryPlan = {
  kind: 'mapReduce' as const,
  sharedInputs: libraryConditions,
  partitions: [
    { id: 'movement', objective: '按人流口径核查各楼层读者动线', expectedOutput: '入口、楼梯和服务台的容量及依据' },
    { id: 'staffing', objective: '按开放时段测算轮班和人力成本', expectedOutput: '所需工时、费用区间及依据' },
    { id: 'migration', objective: '核查旧馆借阅目录迁移与验收', expectedOutput: '迁移范围、验收步骤及依据' },
  ],
  synthesis: '由负责人统一复核预算、处理冲突并给出一项整体上线建议。',
};
const calculationActions = [
  { action: '筛出', target: '给定数值中不低于 15 的数' },
  { action: '计算平均值', target: '筛选后剩余数值' },
  { action: '按条件判断是否合格', target: '根据平均值与 20 的比较结果' },
];
const conditionalOutput = '展示计算链，并标明合格方向未确认，仅给出条件性判断。';

Given('用户要求按已知人流和总预算评估图书馆新馆开放并给出一个整体建议', function(this: SpecWorld) {
  const f = setup(this);
  assert(f.submit('为虚构市立图书馆的新馆开放写可行性评估。大楼三层、每天开放 10 小时、日均 800 人，预算上限 50 万。评估读者动线、轮班与人力成本、旧馆借阅目录迁移与验收，最后给出一项整体上线建议。').ok);
  f.replies.push({ type: 'interpretation', spec: parsedIntent('request', {
    objective: '评估新馆开放并给出一项整体上线建议', constraints: libraryConditions,
    expectedOutputs: ['开馆可行性报告与一项整体建议'], acceptanceCriteria: ['按共享条件核对三项评估并统一复核预算'],
    collaboration: { mode: 'parallel', reason: '各方向可先核验数据和依据，再统一取舍。' }, decomposition: libraryPlan,
  }) });
});
Given('用户要求筛选数值后计算平均值并据此判断是否合格且未给出合格规则', function(this: SpecWorld) {
  const f = setup(this);
  assert(f.submit('用 23、16、19、10 四个数，先剔除低于 15 的值，再用剩余值求平均，最后用平均数判断 20 是否合格。只展示这条计算链。').ok);
  f.replies.push({ type: 'interpretation', spec: parsedIntent('request', {
    objective: '计算筛选后的平均值，并据此判断 20 是否合格', constraints: ['只展示用户要求的计算链'],
    expectedOutputs: [conditionalOutput], acceptanceCriteria: ['按顺序保留筛选和平均值结果', '明确尚缺合格方向，结论随合格规则而定'],
    intentDetails: { participants: [], actions: calculationActions, confirmedConditions: ['剔除低于 15 的数值'] },
    collaboration: { mode: 'singleOwner', reason: '后一步需要前一步的筛选或计算结果。' }, decomposition: null,
  }) });
});
When('系统仅执行该任务的输入理解', async function(this: SpecWorld) {
  const f = state(this).f;
  assert.deepEqual(f.engine.pending(f.room, f.task).map(work => work.kind), ['interpretation']);
  assert(await f.run());
  assert.deepEqual(f.requests.map(request => request.kind), ['interpretation']);
});
function interpretationPrompt(world: SpecWorld): string {
  const system = state(world).f.requests[0]?.messages.find(message => message.role === 'system');
  assert(system, '模型请求应携带输入理解指引');
  return system.content;
}

Given('用户请求一份三人欧洲攻略并且「{word}」', function(this: SpecWorld, request: string) {
  const f = setup(this);
  const comparison = request === '要求两档预算';
  const text = '制定一份三人 14 天的欧洲自由行攻略';
  assert(f.submit(comparison ? `${text}，按经济和舒适两档列预算。` : text).ok);
  const budget = comparison ? '两档预算估算' : '一份预算估算';
  f.replies.push({ type: 'interpretation', spec: parsedIntent('request', {
    objective: text, constraints: ['三人，14 天'], expectedOutputs: ['一份欧洲自由行攻略', budget],
    acceptanceCriteria: ['覆盖 14 天的行程', `含${budget}`],
  }) });
});

Then('解析应按原始要求交付「{word}」，可调整的偏好作为规划假设', function(this: SpecWorld, budget: string) {
  const f = state(this).f;
  const spec = f.context().inputAnalyses?.at(-1)?.spec;
  assert.deepEqual(spec?.expectedOutputs, ['一份欧洲自由行攻略', budget]);
  assert.deepEqual(spec?.constraints, ['三人，14 天']);
  const prompt = interpretationPrompt(this);
  assert.match(prompt, /treat an unspecified preference as a flexible planning assumption/i);
  assert.match(prompt, /one practical budget estimate/i);
  assert.match(prompt, /preserve comparisons explicitly requested by the user/i);
  assert.match(prompt, /recheck earlier inferred requirements against the actual user inputs/i);
});

Then('意图解析应将可选建议留在必需输出和验收之外', function(this: SpecWorld) {
  assert.match(interpretationPrompt(this), /expectedOutputs and acceptanceCriteria contain required items only/);
  assert.match(interpretationPrompt(this), /omit items labeled optional or 可选/i);
});

Then('模型应收到各项取证单独归属且依赖其他分片的最终决定由主笔归并的指引', function(this: SpecWorld) {
  const prompt = interpretationPrompt(this);
  assert(/each start now from common facts.*?independently checkable evidence/i.test(prompt), '取证能独立开始的判据未传给模型');
  assert(/keep dependent tasks with the owner/i.test(prompt), '最终取舍的归并职责未传给模型');
  assert(/earlier concrete output.*?before it can start/i.test(prompt), '作为真正前置依赖的产物未在指引中明确');
  assert.match(prompt, /assign each evidence item to one partition unless independent cross-checking is required/i);
  assert.match(prompt, /shared assumption or provide conditional or per-unit inputs/i);
});
Then('解析应保存共同条件和可以独立核验的分片范围并把整体建议留给负责人', function(this: SpecWorld) {
  const f = state(this).f, parsed = f.context().inputAnalyses?.at(-1)?.spec;
  assert.equal(parsed?.collaboration?.mode, 'parallel');
  assert.deepEqual(parsed?.decomposition, libraryPlan);
  assert.equal(f.context().discussion?.mapReduce?.synthesis, libraryPlan.synthesis);
  const pending = f.engine.pending(f.room, f.task);
  assert.deepEqual(pending.map(work => work.kind), ['assistance', 'assistance', 'assistance']);
  assert.deepEqual(pending.map(work => work.payload.partition), libraryPlan.partitions);
});
Then('模型应收到保留实际动作依赖和未确认判据的指引', function(this: SpecWorld) {
  const prompt = interpretationPrompt(this);
  assert(/ordered operation as a separate action in the requested order/i.test(prompt), '保留实际动作顺序的要求未传给模型');
  assert(/step consumes an earlier result, name that input in its target/i.test(prompt), '引用前一步结果的要求未传给模型');
  assert(/missing decision rule.*?record the gap.*?conditional conclusion/i.test(prompt), '以条件性输出保留未知判据的要求未传给模型');
  assert(/do not invent a criterion.*?assume a comparison direction.*?decide the outcome/i.test(prompt), '不得编造判据或直接下结论的要求未传给模型');
});
Then('解析应记录有序步骤并保留条件性输出且不得擅自补充合格规则或拆分相互依赖的动作', function(this: SpecWorld) {
  const f = state(this).f, parsed = f.context().inputAnalyses?.at(-1)?.spec;
  assert.equal(parsed?.collaboration?.mode, 'singleOwner');
  assert.deepEqual(parsed?.intentDetails?.actions, calculationActions);
  assert.deepEqual(parsed?.intentDetails?.confirmedConditions, ['剔除低于 15 的数值']);
  assert.deepEqual(parsed?.acceptanceCriteria, ['按顺序保留筛选和平均值结果', '明确尚缺合格方向，结论随合格规则而定']);
  assert.deepEqual(parsed?.expectedOutputs, [conditionalOutput]);
  assert.equal(parsed?.decomposition, null);
  const pending = f.engine.pending(f.room, f.task);
  assert.deepEqual(pending.map(work => work.kind), ['owner']);
  assert.deepEqual(pending[0]?.payload.inputIntents, f.context().inputAnalyses);
});

const soleAssignment = '只由方案师独自完成，不转交其他成员。';
const participantCases = new Map([
  ['普通称谓直接指派', {
    prompt: `我需要一页风险摘要。${soleAssignment}文档中引用了「请核查员评估调度」，这只是原文。`,
    spec: parsedIntent('request', {
      objective: '撰写一页风险摘要', constraints: [soleAssignment], expectedOutputs: ['一页风险摘要'], acceptanceCriteria: [],
      intentDetails: { participants: ['方案师'], actions: [{ action: '撰写', target: '一页风险摘要' }], confirmedConditions: [soleAssignment] },
      collaboration: { mode: 'singleOwner', reason: '用户明确限制由方案师独自完成。' },
    }),
  }],
  ['仅有发话者和引文', {
    prompt: '我需要改写一段引语。请保留原意，把「请核查员一起来审一遍」改成正式语气。',
    spec: parsedIntent('request', {
      objective: '以正式语气改写引语', constraints: ['保留引语原意'], expectedOutputs: ['改写后的引语'], acceptanceCriteria: [],
      intentDetails: { participants: [], actions: [{ action: '改写', target: '引语' }], confirmedConditions: [] },
      collaboration: { mode: 'singleOwner', reason: '一段引语改写可由负责人直接处理。' },
    }),
  }],
]);
Given('用户提交「{word}」的请求', function(this: SpecWorld, source: string) {
  const example = participantCases.get(source);
  assert(example, `未知的参与者来源 ${source}`);
  const f = setup(this);
  assert(f.submit(example.prompt).ok);
  f.replies.push({ type: 'interpretation', spec: example.spec });
});
Then('解析应保存参与者「{word}」并保留明确的指派限制', function(this: SpecWorld, participant: string) {
  const parsed = state(this).f.context().inputAnalyses?.at(-1)?.spec;
  assert.deepEqual(parsed?.intentDetails?.participants, participant === '无' ? [] : [participant]);
  assert.deepEqual(parsed?.constraints, participant === '无' ? ['保留引语原意'] : [soleAssignment]);
});
Then('模型应收到保留直接指派且将意图明细与分工结论分别填写的指引', function(this: SpecWorld) {
  const prompt = interpretationPrompt(this);
  assert(/in participants, copy every explicitly assigned.*?role title/i.test(prompt), '直接指派中的角色称谓未明确纳入结构化参与者');
  assert(/untagged role title counts even if it is the default owner/i.test(prompt), '未指示保留没有点名符号的默认负责人称谓');
  assert(/named no-delegation restriction/i.test(prompt), '未要求保留指派中的禁止转交限制');
  assert(/implied author.*?quoted actors.*?not (?:direct|explicit) assignments/i.test(prompt), '发话者和引文中的人物未明确排除');
  assert.match(prompt, /spec\.collaboration contains only mode and reason.*sibling of spec\.intentDetails/i);
  assert(/no participant.*?participants as \[\]/i.test(prompt), '没有直接指派时未要求参与者为空');
});
