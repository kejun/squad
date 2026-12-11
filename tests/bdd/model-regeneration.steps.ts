import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, When, Then } from '@cucumber/cucumber';
import { OpenAICompatibleAdapter, type MemoryStore, type SqliteStore } from '../../src/index.js';
import { WebService } from '../../src/web/service.js';
import { badModelOutput, goodModelOutput, modelResponse, RegenerationFixture, regenerationConfig, type ModelKind } from '../model-regeneration-fixture.js';
import { candidateJudgments, type EventBody } from '../helpers.js';
import type { SpecWorld } from './steps.js';
import { fixtureWorkInput, withFixtureAcceptance } from '../delivery-protocol-fixture.js';
import { outputSchemas, readRequestSchema } from '../model-request-schema-fixture.js';

interface RepairState { fixture: RegenerationFixture; directory?: string; web?: WebService; room?: string; failure?: unknown; expectFailure?: boolean; failureEvent?: Extract<EventBody, { type: 'WORK_FAILED' }>; expectedRequests?: number;
  providerFault?: string; originalCandidate?: { text: string; artifactIds: string[]; revision: string | undefined; artifacts: { id: string; content: string }[] } }
const states = new WeakMap<SpecWorld, RepairState>();
const state = (world: SpecWorld) => { const s = states.get(world); assert(s); return s; };
function setup(world: SpecWorld, kind: ModelKind = 'check', limits: Parameters<typeof regenerationConfig>[0] = {}, sqlite = false, sources: string[] = []) {
  const fixture = new RegenerationFixture(kind, limits, sqlite, sources); states.set(world, { fixture }); return fixture;
}
After(async function (this: SpecWorld) {
  const s = states.get(this); if (!s) return;
  await s.web?.close(); s.fixture.close(); if (s.directory) rmSync(s.directory, { recursive: true, force: true }); states.delete(this);
});

Given('检查模型先返回{string}再返回合法检查结果', function (this: SpecWorld, issue: string) {
  const f = setup(this, 'check', {}, false, issue === '引文来源字段为空' ? ['原始资料的短引文'] : []);
  const results = candidateJudgments(f.h.context().candidate);
  if (issue === 'type缺失') f.replies = [{ criteriaResults: results }, goodModelOutput('check')];
  else if (issue === '验收项ID重复') f.replies = [{ type: 'check', criteriaResults: [...results, results[0]] }, goodModelOutput('check')];
  else if (issue === '验收项ID未知') f.replies = [{ type: 'check', criteriaResults: [{ criterionId: 'foreign', status: 'passed' }, ...results] }, goodModelOutput('check')];
  else if (issue === '引文来源字段为空') f.replies = [{ type: 'check', criteriaResults: [
    { ...results[0], status: 'failed', reason: '内容争议', source: { id: '', quote: '原始资料的短引文' } }, ...results.slice(1),
  ] }, goodModelOutput('check')];
  else f.replies = [badModelOutput(issue), goodModelOutput('check')];
});
When('执行这次模型检查', async function (this: SpecWorld) {
  const s = state(this);
  try {
    await s.fixture.run();
    for (let remaining = s.fixture.h.config.limits.checks; remaining > 0; remaining--) {
      if (!s.fixture.h.engine.pending(s.fixture.h.room, s.fixture.h.task).some(work => work.kind === 'check')) break;
      assert(await s.fixture.run());
    }
  } catch (error) { if (!s.expectFailure) throw error; s.failure = error; }
});
Then('应重新请求一次并只提交合法检查结果', function (this: SpecWorld) {
  const f = state(this).fixture, c = f.h.context();
  assert.equal(f.requests.length, 2); assert.equal(c.outcome, 'complete');
  assert.equal(c.trace.filter(t => t.event === 'CHECK_RESULT').length, 1);
  assert.equal(c.lateResults.length, 0);
  assert.equal(c.deliveryCycle?.retry?.status, 'used');
  assert(JSON.stringify(f.requests[1]!.messages).includes('criteriaResults'));
});
Then('修正应消耗一次重试和一次检查额度', function (this: SpecWorld) {
  const f = state(this).fixture, c = f.h.context(); assert.equal(c.usage.retries, 1); assert.equal(c.usage.checks, 2);
  assert.equal(c.deliveryCycle?.requests, 2);
});

Then('首检与补试的协议应明确要求检查标识和逐项结果两个顶层字段', function (this: SpecWorld) {
  const requests = state(this).fixture.requests;
  assert.equal(requests.length, 2);
  for (const request of requests) {
    const variants = outputSchemas(readRequestSchema(request));
    assert.deepEqual(Object.keys(variants), ['check']);
    const check = variants.check!;
    assert.equal(check.properties?.criteriaResults?.type, 'array');
    assert(check.required?.includes('criteriaResults'));
  }
  const original = fixtureWorkInput(requests[0]);
  const retried = fixtureWorkInput(requests[1]);
  const { retryDiagnostic, ...materials } = retried.context;
  assert.equal(retried.workId, original.workId);
  assert.partialDeepStrictEqual(retryDiagnostic, { code: 'CHECK_INVALID_RESULT', outputIssue: 'invalid_type', invalidFields: ['type'] });
  assert.deepEqual(materials, original.context);
});

Given('{string}模型先返回{string}再返回该角色合法结果', function (this: SpecWorld, kind: string, issue: string) {
  assert(['owner', 'assistance', 'facilitator'].includes(kind)); const f = setup(this, kind as ModelKind);
  f.replies = [badModelOutput(issue), goodModelOutput(kind as ModelKind)];
});
When('执行该角色的模型工作', async function (this: SpecWorld) {
  const f = state(this).fixture; await f.run();
  if (f.kind === 'assistance') await f.run(); // Consume the saved result without starting the next owner's model call.
});
Then('应带校验反馈重新生成且只应用合法动作', function (this: SpecWorld) {
  const f = state(this).fixture, c = f.h.context(); assert.equal(f.requests.length, 2); assert.equal(f.repairs.length, 1);
  assert.equal(c.usage.retries, 1); assert.equal(c.usage.ordinary, 2);
  assert(JSON.stringify(f.requests[1]!.messages).includes('model_output_validation_error'));
  if (f.kind === 'owner') { assert.equal(f.h.view().phase, 'checking'); assert(c.candidate?.text.includes('合法完整结果')); }
  else if (f.kind === 'assistance') { assert.equal(f.h.view().phase, 'running'); assert(c.assists[0]!.answer?.includes('合法完整结果')); }
  else { assert.equal(f.h.view().phase, 'running'); assert.equal(c.trace.filter(t => t.event === 'COORDINATE').length, 1); }
});

const savedCheckReceipt = '已保存的命令回执：已导出方案。';
const invalidCheckTool = { type: 'invokeSkill', name: '', inputs: {} };
const declineCheckTool = { type: 'unrepairable' };
const nextCheckTool = { type: 'web_search', query: '再次读取外部资料' };

Given('当前核检已有候选和一份命令回执且可用检查请求为{int}次', function (this: SpecWorld, checks: number) {
  const f = setup(this, 'check', { checks }, false, [savedCheckReceipt]);
  assert.equal(f.h.view().phase, 'checking');
  assert.equal(f.sources.length, 1);
});

When('核检请求的「{word}」无效并收到纠错提示', async function (this: SpecWorld, field: string) {
  const f = state(this).fixture;
  const badRequest = {
    工具名: invalidCheckTool,
    拼错的系统工具名: { type: 'invokeSkill', name: 'system.readChekSource', inputs: {} },
    参数: { type: 'invokeSkill', name: 'system.readCheckSource', inputs: null },
  }[field];
  assert(badRequest);
  f.replies = [badRequest, declineCheckTool, goodModelOutput('check')];
  assert(await f.run());
});

function assertNoRejectedToolExecuted(f: RegenerationFixture) {
  assert.equal(f.webCalls, 0);
  assert.equal(f.searches, 0);
  assert.equal(f.work.localOperations?.length ?? 0, 0);
}

Then('纠错应「{word}」且不执行被拒动作', function (this: SpecWorld, result: string) {
  const f = state(this).fixture;
  const feedback = JSON.parse(f.requests[1]!.messages.at(-1)!.content);
  if (result === '列出本轮可选工具名') {
    assert(Array.isArray(feedback.availableToolNames), '纠错提示应列出当前可选工具名');
    assert.deepEqual(feedback.editableFields, ['name']);
    assert(feedback.availableToolNames.includes('system.readCheckSource'));
    assert(!feedback.availableToolNames.includes('system.findSkills'));
  } else {
    assert.equal(result, '固定原工具名');
    assert.equal(feedback.currentFields.name, 'system.readCheckSource');
    assert.deepEqual(feedback.editableFields, ['inputs']);
    assert.equal(feedback.availableToolNames, undefined);
  }
  assertNoRejectedToolExecuted(f);
});

When('核检员明确放弃错误调用并依据已有材料提交逐项判定', async function (this: SpecWorld) {
  const f = state(this).fixture;
  const results = candidateJudgments(f.h.context().candidate, { index: 1, status: 'unverified', reason: '出处尚未给出。' });
  results[0]!.source = { id: f.sources[0]!, quote: savedCheckReceipt };
  f.replies = [{ type: 'readCheckSource', sourceId: f.sources[0] }, invalidCheckTool, declineCheckTool,
    { type: 'check', criteriaResults: results }];
  assert(await f.run());
});

function assertCandidateRetained(f: RegenerationFixture) {
  const original = fixtureWorkInput(f.requests[0]).context.candidate as { revision: string; text: string };
  assert.equal(f.h.context().candidate?.revision, original.revision);
  assert(f.h.context().messages.some(message => message.kind === 'final' && (message.detailText ?? message.text).includes(original.text)));
  assert.equal(f.h.context().outcome, 'complete');
}

Then('应仅再请求一次核检并保留通过项、未核实项及原候选', function (this: SpecWorld) {
  const f = state(this).fixture;
  assert.equal(f.requests.length, 4);
  assert.equal(f.h.context().usage.retries, 1);
  const final = f.requests[3]!;
  assert.deepEqual(fixtureWorkInput(final), fixtureWorkInput(f.requests[0]));
  assert(final.messages.some(message => message.role === 'user' && message.content.includes(savedCheckReceipt)));
  const results = f.work.criteriaResults;
  assert(results, '末次核检应留下逐项判定');
  assert.deepEqual(results.map(item => item.status), ['passed', 'unverified', 'passed']);
  assert.deepEqual(results[0]!.source, { id: f.sources[0], quote: savedCheckReceipt });
  assert.equal(results[1]!.reason, '出处尚未给出。');
  assertCandidateRetained(f);
});

Then('应保留最初的工具问题且不执行被拒动作', function (this: SpecWorld) {
  const f = state(this).fixture;
  const final = f.requests.at(-1)!;
  const diagnostic = final.messages.filter(message => message.role === 'user').map(message => JSON.parse(message.content))
    .find(item => item.type === 'tool_request_rejected');
  assert.deepEqual(diagnostic?.invalidFields, ['invokeSkill.name']);
  assertNoRejectedToolExecuted(f);
});

When('放弃错误调用后的核检遇到「{word}」', async function (this: SpecWorld, condition: string) {
  const f = state(this).fixture;
  const closeouts: Record<string, unknown[]> = { 再次请求工具: [nextCheckTool], 结论缺少判据: [{ type: 'check', criteriaResults: [] }], 检查额度已尽: [] };
  assert(Object.hasOwn(closeouts, condition));
  f.replies = [invalidCheckTool, declineCheckTool, ...closeouts[condition]!];
  assert(await f.run());
});

Then('应逐项注明未核实原因并保留候选，收尾模型请求共{int}次', function (this: SpecWorld, closeoutRequests: number) {
  const f = state(this).fixture;
  assert.equal(f.requests.length, 2 + closeoutRequests);
  assert.equal(f.h.context().usage.checks, f.requests.length);
  if (closeoutRequests) assert(f.requests.at(-1)!.messages.some(message => message.role === 'user' && message.content.includes(savedCheckReceipt)));
  const results = f.work.criteriaResults;
  assert(results, '无有效模型结论时应留下未核实判定');
  assert.deepEqual(results.map(item => item.criterionId), f.h.context().candidate!.acceptance!.criteria.map(item => item.id));
  assert(results.every(item => item.status === 'unverified' && item.reason.includes('invokeSkill')));
  assertNoRejectedToolExecuted(f);
  assertCandidateRetained(f);
});

const rejectedMarker = 'private-invalid-model-output';
Given('模型首先返回{string}且重写后提供合法结果', function (this: SpecWorld, issue: string) {
  if (issue === '协调员返回不存在的成员且漏写问题') {
    const f = setup(this, 'facilitator');
    f.replies = [{ type: 'decision', decision: { action: 'assist', target: rejectedMarker, expected: '返回核对结果', reason: '需要协助' } }, f.fallback];
    return;
  }
  const f = setup(this, 'owner');
  if (issue === '负责人返回多个错误字段') f.replies = [{ type: 'answer', text: { rejectedMarker }, status: rejectedMarker }, f.fallback];
  else if (issue === '负责人返回额外字段') f.replies = [{ type: 'answer', text: '普通答复', invalidFields: [rejectedMarker] }, f.fallback];
  else if (issue === '负责人请求自己协助') f.replies = [{ type: 'help', target: f.work.target, expected: '确认结果', question: '请协助' }, f.fallback];
  else if (issue === '负责人返回损坏的 JSON') f.replies = [`{"type":"answer","text":"${rejectedMarker}`, f.fallback];
  else if (issue === '负责人返回不受支持的原生调用') f.responseFactory = index => index === 0
    ? Response.json({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ function: { name: rejectedMarker } }] } }] })
    : modelResponse(f.fallback);
  else if (issue === '负责人返回空的完成消息') f.responseFactory = index => index === 0
    ? Response.json({ choices: [{ finish_reason: 'stop', message: { content: null } }] }) : modelResponse(f.fallback);
  else assert.fail(issue);
});
const expectedFieldExplanations: Record<string, RegExp> = {
  'decision.target': /configured member other than the current owner/,
  'decision.question': /specific nonempty question/,
  text: /nonempty string/,
  status: /success, partial, or failed/,
  response: /one complete JSON object/,
  additionalProperties: /Remove keys outside/,
  target: /configured member other than the current owner/,
  type: /allowed response types.*check/,
  criteriaResults: /array with one judgment per supplied requirement/,
  'criteriaResults[].criterionId': /every exact ID/,
  'criteriaResults[0].source.id': /exact source ID/,
};
function assertFieldExplanations(value: { invalidFields: string[]; fieldRequirements: Record<string, string> }, fields: string) {
  assert.deepEqual(value.invalidFields, fields.split(','));
  for (const field of value.invalidFields) assert.match(value.fieldRequirements[field]!, expectedFieldExplanations[field]!, field);
}
Then('重写请求应指出{string}及具体要求且原错误内容不进入请求', function (this: SpecWorld, fields: string) {
  const f = state(this).fixture;
  assert.equal(f.requests.length, 2);
  const message = f.requests[1]!.messages.at(-1)!;
  const feedback = JSON.parse(message.content);
  assert.equal(feedback.type, 'model_output_validation_error');
  assert.match(feedback.instruction, /one complete JSON object for the same work and goal/);
  assertFieldExplanations(feedback, fields);
  assert(!JSON.stringify(f.requests[1]).includes(rejectedMarker));
  assert(!JSON.stringify(f.h.context().trace).includes(rejectedMarker));
});
Then('检查补试应明确说明{string}的问题以及原验收约束', function (this: SpecWorld, fields: string) {
  const f = state(this).fixture;
  const initial = fixtureWorkInput(f.requests[0]);
  const { retryDiagnostic, ...replayed } = fixtureWorkInput(f.requests[1]).context;
  assert.deepEqual(replayed, initial.context);
  assertFieldExplanations(retryDiagnostic as Parameters<typeof assertFieldExplanations>[0], fields);
  assert(!JSON.stringify(retryDiagnostic).includes('foreign'));
  assert.match(f.requests[1]!.messages[0]!.content, /rewrite one complete check object covering every requirement/);
});

Given('检查额度足够但只剩两次重试，模型持续返回不合规检查', function (this: SpecWorld) {
  setup(this, 'check', { retries: 2, checks: 5 }).fallback = badModelOutput('criteriaResults缺失');
});
Then('实际检查请求应为3次且耗尽两次重试额度', function (this: SpecWorld) {
  const f = state(this).fixture;
  assert.equal(f.requests.length, 3);
  assert.equal(f.h.context().usage.retries, 2);
  assert.equal(f.h.context().usage.checks, 3);
});
Given('负责人连续提交不同的格式错误结果再提交合法结果', function (this: SpecWorld) {
  const f = setup(this, 'owner', { retries: 2 });
  f.replies = [`{"type":"answer","text":"${rejectedMarker}`, { type: 'answer', text: 1, status: rejectedMarker }, f.fallback];
});
Then('两次重写应分别只有最新的校验反馈且只保存合法结果', function (this: SpecWorld) {
  const f = state(this).fixture;
  assert.equal(f.requests.length, 3);
  assert.equal(f.h.context().usage.retries, 2);
  const feedback = (index: number) => f.requests[index]!.messages.filter(message => message.content.includes('"type":"model_output_validation_error"'))
    .map(message => JSON.parse(message.content));
  assert.deepEqual(feedback(1).map(item => item.invalidFields), [['response']]);
  assert.deepEqual(feedback(2).map(item => item.invalidFields), [['text', 'status']]);
  assert(!JSON.stringify(f.requests.slice(1)).includes(rejectedMarker));
  assert.equal(f.h.context().trace.filter(event => event.event === 'DELIVER').length, 1);
  assert(f.h.context().candidate?.text.includes('合法完整结果'));
});
Given('核检员连续返回两个不同的格式错误再提交合法结果', function (this: SpecWorld) {
  const f = setup(this, 'check', { retries: 2 });
  f.replies = [{ type: 'check' }, { type: 'answer', text: rejectedMarker }, goodModelOutput('check')];
});
Then('每次补试携带最新字段并且最终只提交一次合法检查', function (this: SpecWorld) {
  const f = state(this).fixture;
  assert.equal(f.requests.length, 3);
  assert.equal(f.h.context().usage.retries, 2);
  const initial = fixtureWorkInput(f.requests[0]);
  const first = fixtureWorkInput(f.requests[1]);
  const second = fixtureWorkInput(f.requests[2]);
  const { retryDiagnostic: firstDiagnostic, ...firstContext } = first.context;
  const { retryDiagnostic: secondDiagnostic, ...secondContext } = second.context;
  assert.deepEqual(firstContext, initial.context);
  assert.deepEqual(secondContext, initial.context);
  assert.equal(first.workId, initial.workId);
  assert.equal(second.workId, initial.workId);
  assert.partialDeepStrictEqual(firstDiagnostic, { invalidFields: ['criteriaResults'] });
  assert.partialDeepStrictEqual(secondDiagnostic, { invalidFields: ['type'] });
  assert(!JSON.stringify(f.requests.slice(1)).includes(rejectedMarker));
  assert.equal(f.h.context().trace.filter(event => event.event === 'CHECK_RESULT').length, 1);
  assert.equal(f.h.context().outcome, 'complete');
});
Then('应完成交付并由核检员说明失败而不安排作者重写', function (this: SpecWorld) {
  const { h } = state(this).fixture;
  assert.equal(h.view().phase, 'ended');
  assert.equal(h.context().outcome, 'complete');
  assert(h.context().candidate?.deliveryIssue?.detail);
  assert.equal(h.context().publishedDelivery?.revision, h.context().candidate?.revision);
  assert(h.context().messages.at(-1)?.text.includes('是否重试'));
  assert.equal(h.engine.pending(h.room, h.task).length, 0);
});

Given('首次返回格式错误时{string}已耗尽', function (this: SpecWorld, limit: string) {
  const f = limit === '普通额度' ? setup(this, 'owner', { ordinary: 1 })
    : limit === '检查额度' ? setup(this, 'check', { checks: 1 }) : setup(this, 'check', { retries: 0 });
  f.fallback = f.kind === 'check' ? badModelOutput('criteriaResults缺失') : badModelOutput('空答案');
});
When('执行受限的模型工作', async function (this: SpecWorld) { await state(this).fixture.run(); });
Then('应只发出首次请求且不应用不合规输出', function (this: SpecWorld) {
  const f = state(this).fixture; assert.equal(f.requests.length, 1); assert.equal(f.repairs.length, 0);
  assert.equal(f.h.context().usage.retries, 0);
  assert.equal(f.h.view().phase, f.kind === 'check' ? 'ended' : 'waitingHuman');
  assert.equal(f.h.context().outcome, f.kind === 'check' ? 'complete' : null);
  assert.equal(f.h.context().publishedDelivery?.revision, f.kind === 'check' ? f.h.context().candidate?.revision : undefined);
  assert(!f.work.criteriaResults);
  if (f.kind === 'owner') assert.equal(f.h.context().candidate, null);
});

Given('首次不合规检查返回前发生{string}', function (this: SpecWorld, change: string) {
  const f = setup(this); f.fallback = badModelOutput('criteriaResults缺失'); f.beforeResponse = () => {
    if (change === '用户停止') assert(f.h.event({ type: 'STOP' }).ok);
    else if (change === '工作超时') f.h.now = f.work.deadline!;
    else assert(f.h.event({ type: 'USER_INPUT', text: '更新目标', goal: { text: '新目标', constraints: [], criteria: [], requiredArtifacts: 0 } }).ok);
  };
});
Then('不得发出第二次请求或提交检查通过', function (this: SpecWorld) {
  const f = state(this).fixture; assert.equal(f.requests.length, 1); assert.equal(f.repairs.length, 0);
  assert(!f.h.context().trace.some(t => t.event === 'CHECK_RESULT')); assert(!f.work.criteriaResults);
});

Given('模型请求返回{string}', function (this: SpecWorld, fault: string) {
  const f = setup(this);
  const c = f.h.context(); state(this).providerFault = fault;
  state(this).originalCandidate = { text: c.candidate!.text, artifactIds: [...c.candidate!.artifactIds], revision: c.candidate!.revision,
    artifacts: c.artifacts.map(artifact => ({ id: artifact.id, content: artifact.content })) };
  state(this).expectedRequests = fault === 'HTTP401' || fault === '输出截断' ? 1 : 2;
  f.responseFactory = () => fault === 'HTTP401' ? new Response('private-provider-body', { status: 401 })
    : fault === '输出截断' ? modelResponse(goodModelOutput('check'), 'length') : Response.json({ unrelated: 'not-a-completion' });
});
Then('不应保存格式修正记录且仅瞬时供应商故障可自动重试', function (this: SpecWorld) {
  const s = state(this), f = s.fixture;
  assert.equal(f.requests.length, s.expectedRequests);
  assert.equal(f.repairs.length, 0);
  const c = f.h.context();
  assert.equal(f.h.view().phase, 'ended'); assert.equal(c.outcome, 'complete');
  assert(!c.resilience?.gates.some(gate => gate.status === 'open'));
  assert(c.candidate?.deliveryIssue);
  assert.equal(f.h.context().usage.retries, s.expectedRequests! - 1);
});
Then('应发布原候选并保证供应商响应不进入交付正文', function (this: SpecWorld) {
  const s = state(this), c = s.fixture.h.context(), original = s.originalCandidate!;
  assert.equal(c.candidate!.text, original.text); assert.equal(c.candidate!.revision, original.revision);
  assert.deepEqual(c.candidate!.artifactIds, original.artifactIds);
  assert.equal(c.publishedDelivery?.revision, original.revision); assert(!c.trace.some(entry => entry.event === 'CHECK_RESULT'));
  assert(!JSON.stringify(c).includes('private-provider-body'));
  assert.deepEqual(c.artifacts.map(({ id, content }) => ({ id, content })), original.artifacts);
});

const secret = 'INVALID_RETURN_SECRET_DO_NOT_RETAIN';
Given('负责人已读到工具结果后返回含敏感回显的不合规输出', function (this: SpecWorld) {
  const f = setup(this, 'owner'); f.replies = [{ type: 'findSkills', query: 'review' }, { type: 'deliver', text: secret }, goodModelOutput('owner')];
});
When('在同一次工作内修正并继续', async function (this: SpecWorld) { await state(this).fixture.run(); });
Then('应保留工具结果且不重新执行工具', function (this: SpecWorld) {
  const f = state(this).fixture; assert.equal(f.requests.length, 3); assert.equal(f.searches, 1);
  assert(JSON.stringify(f.requests[2]!.messages).includes('已取得的工具资料'));
  assert.equal(f.h.context().usage.ordinary, 4); assert.equal(f.h.context().usage.retries, 1);
});
Then('修正反馈和持久化记录不得包含原始无效返回', function (this: SpecWorld) {
  const f = state(this).fixture;
  assert(!JSON.stringify(f.requests).includes(secret)); assert(!JSON.stringify(f.currentStore.read(f.h.room)).includes(secret));
});

Given('{string}中已为检查保存一次技术补试', function (this: SpecWorld, store: string) {
  const f = setup(this, 'check', {}, store === 'SQLite');
  const work = f.h.authorizeCheck();
  const event = { type: 'WORK_FAILED' as const, id: 'persisted-check-retry', intentId: work.id,
    attempt: work.attempt, fence: work, reason: '检查协议缺少逐项结果', transient: true };
  state(this).failureEvent = event;
  assert(f.h.event(event).ok);
});
When('重复提交相同失败回执并重新打开执行引擎', async function (this: SpecWorld) {
  const s = state(this), f = s.fixture;
  assert(f.h.event(s.failureEvent!).ok);
  await f.reopen();
  assert(await f.run());
});
Then('补试应只计一次且后续请求仍使用原候选和材料', function (this: SpecWorld) {
  const f = state(this).fixture;
  assert.equal(f.h.context().usage.retries, 1);
  assert.equal(f.h.context().usage.checks, 2);
  assert.equal(f.requests.length, 1);
  assert.equal(f.h.context().outcome, 'complete');
  const materials = JSON.parse(f.requests[0]!.messages[1]!.content).context;
  assert.equal(materials.candidate.revision, f.h.context().candidate?.revision);
  assert.deepEqual(materials.requirements.map((item: { id: string }) => item.id),
    f.h.context().candidate?.acceptance?.criteria.map(item => item.id));
});

Given('网页任务的模型检查先不合规再修正通过', function (this: SpecWorld) {
  setup(this); const s = state(this), config = regenerationConfig();
  s.directory = mkdtempSync(join(tmpdir(), 'squad-web-schema-')); let calls = 0;
  const adapter = new OpenAICompatibleAdapter(config, { transport: async (_url, request) =>
    modelResponse(withFixtureAcceptance(++calls === 1 ? goodModelOutput('owner') : calls === 2 ? badModelOutput('criteriaResults缺失') : goodModelOutput('check'), request?.body)) });
  s.web = new WebService(config, join(s.directory, 'team.sqlite'), adapter); s.room = s.web.createRoom().id;
});
When('通过网页执行器完成任务', async function (this: SpecWorld) {
  const s = state(this); s.web!.submit(s.room!, { id: 'web-schema', text: '请形成可检查方案', mentions: ['A'] });
  for (let n = 0; n < 100; n++) {
    if (s.web!.snapshot(s.room!).tasks[0]?.phase === 'ended') return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('网页任务没有在有限时间内完成');
});
Then('任务应完成且过程记录包含格式修正和后续请求', function (this: SpecWorld) {
  const s = state(this), snapshot = s.web!.snapshot(s.room!);
  assert.equal(snapshot.tasks[0]!.outcome, 'complete');
  assert.equal(snapshot.events.filter(event => event.title === '开始检查交付').length, 2);
  assert(snapshot.events.some(event => event.kind === 'error' && /CHECK_|检查协议/.test(event.detail)));
  assert.equal(s.web!.engine.view(s.room!, 'task:web-schema')!.context.usage.retries, 1);
});

Given('模型返回有效的逐项结果并给出有依据的内容错误', function (this: SpecWorld) {
  const f = setup(this);
  f.fallback = { type: 'check', criteriaResults: candidateJudgments(f.h.context().candidate,
    { index: 0, status: 'failed', reason: '报告正文将计划写成已完成' }) };
});
Then('应应用不通过判断且不消耗格式修正次数', function (this: SpecWorld) {
  const f = state(this).fixture; assert.equal(f.requests.length, 1); assert.equal(f.repairs.length, 0);
  assert.equal(f.h.context().usage.retries, 0); assert.equal(f.h.view().phase, 'ended');
  assert(f.h.context().trace.some(t => t.event === 'CHECK_RESULT')); assert.equal(f.h.context().outcome, 'complete');
  assert.deepEqual(f.work.criteriaResults, (f.fallback as { criteriaResults: unknown }).criteriaResults);
  assert(f.h.context().candidate?.text.includes('未完成或未核实事项：\n- 报告正文将计划写成已完成'));
  assert.deepEqual(f.h.engine.pending(f.h.room, f.h.task), []);
});

Given('{string}在保存模型输出修正时失败', function (this: SpecWorld, store: string) {
  const f = setup(this, 'check', {}, store === 'SQLite'); f.fallback = badModelOutput('criteriaResults缺失');
  state(this).expectFailure = true;
  f.beforeResponse = () => { (f.currentStore as MemoryStore | SqliteStore).failNextCommit = true; };
});
Then('不得发出第二次请求且修正计数不应提交', function (this: SpecWorld) {
  const s = state(this), f = s.fixture; assert(s.failure instanceof Error); assert.equal(f.requests.length, 1);
  assert.equal(f.h.context().usage.retries, 0); assert.equal(f.work.outputRepair, undefined);
});

Given('首检已在一次技术补试后返回合法的内容错误', async function (this: SpecWorld) {
  const f = setup(this, 'check', { retries: 5, checks: 5 });
  f.replies = [badModelOutput('criteriaResults缺失'), { type: 'check',
    criteriaResults: candidateJudgments(f.h.context().candidate, { index: 0, status: 'failed', reason: '计划尚未完成' }) }];
  assert(await f.run());
  assert(await f.run());
});
When('下游检查工作已结束后再次尝试派发工作', async function (this: SpecWorld) {
  const f = state(this).fixture;
  f.fallback = badModelOutput('criteriaResults为null');
  assert.equal(await f.run(), false);
});
Then('该周期应保留两次检查模型请求且不得安排作者修订或复核', function (this: SpecWorld) {
  const f = state(this).fixture;
  assert.equal(f.requests.length, 2);
  assert.equal(f.h.context().usage.checks, 2);
  assert.equal(f.h.context().usage.retries, 1);
  assert.equal(f.h.context().intents.filter(work => work.kind === 'owner').length, 1);
  assert.equal(f.h.context().intents.filter(work => work.kind === 'check').length, 1);
  assert.deepEqual(f.h.engine.pending(f.h.room, f.h.task), []);
});
Then('应正常交付已有成果并明确保留最终缺口', function (this: SpecWorld) {
  const { h } = state(this).fixture;
  assert.equal(h.view().phase, 'ended');
  assert.equal(h.context().outcome, 'complete');
  assert.equal(h.context().candidate?.text, '完整方案，依据 https://example.com\n\n未完成或未核实事项：\n- 计划尚未完成');
  assert.equal(h.context().messages.find(message => message.kind === 'final')?.text, h.context().candidate?.text);
  assert(h.context().messages.at(-1)?.text.includes('是否重试'));
  assert.equal(state(this).fixture.work.criteriaResults?.[0]?.status, 'failed');
  assert.equal(state(this).fixture.work.criteriaResults?.[0]?.reason, '计划尚未完成');
});
