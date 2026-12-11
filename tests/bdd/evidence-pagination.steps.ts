import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { readSavedEvidence } from '../../src/evidence-reader.js';
import { readCheckSource } from '../../src/check-model-input.js';
import { deliveryCheckMaterials } from '../../src/delivery-check-delta.js';
import { evidenceIndex } from '../../src/task/evidence.js';
import { runPageSequence, assertPages } from '../evidence-pagination-acceptance.js';
import { delegatedEvidence } from '../evidence-pagination-model-fixture.js';
import { cachedFraction } from '../prompt-cache-acceptance.js';
import { LocalFixture } from '../local-tools-fixture.js';
import { acquireEvidence, fixtureBody } from '../task-evidence-fixture.js';
import { outputSchemas, readRequestSchema, userMessages } from '../model-request-schema-fixture.js';
import { directHostInventoryAcceptance, hostInventoryEntry } from '../unified-tool-context-acceptance.js';
import type { CliCatalogEntry } from '../../src/cli-catalog.js';
import type { SpecWorld } from './steps.js';

const helpers = new WeakMap<SpecWorld, ReturnType<typeof delegatedEvidence>>();
const reads = new WeakMap<SpecWorld, ReturnType<typeof readSavedEvidence>[]>();
const runs = new WeakMap<SpecWorld, LocalFixture>();
const hostEntries = new WeakMap<SpecWorld, CliCatalogEntry>();
const hostRuns = new WeakMap<SpecWorld, Awaited<ReturnType<typeof directHostInventoryAcceptance>>>();
const coordinatedSources = new WeakMap<SpecWorld, string>();
const coordinatedBody = '协调员交接的已保存正文';
const splitCases = {
  标准输出: { script: "process.stdout.write('A'.repeat(17000)); process.stderr.write('diagnostic')", flags: [true, false, false] },
  标准错误: { script: "process.stdout.write('complete'); process.stderr.write('E'.repeat(17000))", flags: [false, true, false] },
  日志和诊断: { script: "process.stdout.write('complete'); process.stderr.write('E'.repeat(150000))", flags: [false, true, true] },
  回执紧凑化: { script: "process.stdout.write(String.fromCharCode(0).repeat(16000)); process.stderr.write('diagnostic')",
    flags: [true, false, false] },
} as const;
const splitCasesByWorld = new WeakMap<SpecWorld, keyof typeof splitCases>();
After(async function(this: SpecWorld) { await runs.get(this)?.close(); });

Given('两名成员各有已结算的命令回执而协助者未获分配对方回执', function(this: SpecWorld) {
  helpers.set(this, delegatedEvidence(false));
});
When('协助者查询目录并分别请求两个来源', function(this: SpecWorld) {
  const m = helpers.get(this)!;
  assert.deepEqual(evidenceIndex(m.c, m.work).map(item => item.evidenceId), ['own-source']);
  reads.set(this, ['own-source', 'owner-source'].map(sourceOperationId => readSavedEvidence(m.c, m.work,
    { type: 'readEvidence', sourceOperationId, stream: 'stdout' })));
});
Then('自己的正文应可见且可读，对方的正文应不可见且不可读', function(this: SpecWorld) {
  const [own, other] = reads.get(this)!;
  assert.equal(own?.data.text, 'own-source');
  assert.deepEqual(other, { ok: false, code: 'EVIDENCE_UNAVAILABLE', data: {} });
});

Given('负责人已取得一份正文并请求协调补查', async function(this: SpecWorld) {
  const f = await LocalFixture.create('方案师', true);
  runs.set(this, f);
  f.replies.push({ type: 'runCli', executable: 'node', args: ['-e', `process.stdout.write(${JSON.stringify(coordinatedBody)})`] },
    { type: 'blocked', reason: '需要其他成员核对已取得的正文' });
  const owner = f.h.engine.pending(f.h.room, f.h.task).find(work => work.kind === 'owner');
  assert(owner);
  assert(await f.runner().runOne(f.h.room, f.h.task, owner.id));
  const capture = f.h.context().intents.find(work => work.id === owner.id)?.localOperations?.find(op => op.action.type === 'runCli');
  assert.equal(capture?.result?.data.stdout, coordinatedBody);
  coordinatedSources.set(this, capture!.id);
});

When('协调员将已保存回执选为协助材料且成员按分配读取', async function(this: SpecWorld) {
  const f = runs.get(this)!, source = coordinatedSources.get(this)!;
  const facilitator = f.h.engine.pending(f.h.room, f.h.task).find(work => work.kind === 'facilitator');
  assert(facilitator);
  f.replies.push({ type: 'decision', decision: { action: 'assist', target: 'B',
    question: '核对分配的来源', expected: '提供正文依据', reason: '需要独立核对', refs: [source] } });
  const coordinatorRequest = f.requests.length;
  assert(await f.runner().runOne(f.h.room, f.h.task, facilitator.id));
  const captured = f.requests[coordinatorRequest]!;
  assert.equal(outputSchemas(readRequestSchema(captured)).decision?.properties?.decision?.properties?.refs?.type, 'array');
  assert.partialDeepStrictEqual(userMessages(captured).find(message => message.context)?.context, {
    evidenceIndex: [{ evidenceId: source }],
  });
  const helper = f.h.engine.pending(f.h.room, f.h.task).find(work => work.kind === 'assistance');
  assert(helper);
  f.replies.push({ type: 'readEvidence', sourceOperationId: source, stream: 'stdout' },
    { type: 'answer', text: '已核对分配的正文' });
  assert(await f.runner().runOne(f.h.room, f.h.task, helper.id));
});

Then('成员应在协助中看到该回执并读到原正文', function(this: SpecWorld) {
  const f = runs.get(this)!, source = coordinatedSources.get(this)!;
  const request = f.requests.find(item => item.messages[0]?.content.includes('executing assistance work'));
  assert(request);
  const { refs, evidenceIndex: index } = userMessages(request).find(message => message.context)?.context as {
    refs: string[]; evidenceIndex: { evidenceId: string }[];
  };
  assert.deepEqual(refs, [source]);
  assert.deepEqual(index.map(entry => entry.evidenceId), [source]);
  const results = f.requests.flatMap(userMessages).filter(message => message.code === 'EVIDENCE_PAGE');
  assert.partialDeepStrictEqual(results, [{ data: { text: coordinatedBody } }]);
});

Then('应直接使用已保存正文且无需重新采集', function(this: SpecWorld) {
  const f = runs.get(this)!;
  assert.equal(f.backend.calls.length, 1);
  assert.equal(f.h.context().usage.retries, 0);
});

Given('已准备会使「{word}」截断的命令输出', async function(this: SpecWorld, channel: keyof typeof splitCases) {
  runs.set(this, await LocalFixture.create('方案师', true));
  splitCasesByWorld.set(this, channel);
});

When('成员运行命令并查读保存的两个输出流', async function(this: SpecWorld) {
  const f = runs.get(this)!, testCase = splitCases[splitCasesByWorld.get(this)!];
  const owner = f.h.engine.pending(f.h.room, f.h.task).find(work => work.kind === 'owner');
  assert(owner);
  f.beforeModelResponse = async (_request, turn) => {
    if (turn === 0) {
      f.replies.push({ type: 'runCli', executable: 'node', args: ['-e', testCase.script] });
    } else if (turn < 3) {
      const source = f.h.context().intents.find(work => work.id === owner.id)?.localOperations?.[0];
      assert(source);
      f.replies.push({ type: 'readEvidence', sourceOperationId: source.id, stream: turn === 1 ? 'stdout' : 'stderr' });
    } else {
      f.replies.push({ type: 'answer', text: '已核对保存输出及各通道截断。' });
    }
  };
  assert(await f.runner().runOne(f.h.room, f.h.task, owner.id));
});

Then('应分别报告每个通道的截断并保留完整流的正文和输出末尾', function(this: SpecWorld) {
  const f = runs.get(this)!, channel = splitCasesByWorld.get(this)!;
  const work = f.h.context().intents.find(item => item.kind === 'owner')!;
  const [command, stdout, stderr] = work.localOperations!;
  assert(command?.result?.ok && stdout?.result?.ok && stderr?.result?.ok);
  const flags = (data: Record<string, unknown>) => [data.stdoutTruncated, data.stderrTruncated, data.logTruncated];
  const expected = splitCases[channel].flags;
  assert.equal(command.result.data.truncated, true);
  assert.deepEqual(flags(command.result.data), expected);
  const latest = userMessages(f.requests[1]!).find(message => message.operationId === command.id);
  assert.deepEqual(flags(latest?.data as Record<string, unknown>), expected);
  const card = userMessages(f.requests[2]!).find(message => message.operationId === command.id);
  assert.equal(card?.bodyIncluded, false);
  assert.deepEqual(flags(card!), expected);
  assert.equal((stdout.result.data.evidence as { completeness: string }).completeness, expected[0] ? 'truncated' : 'complete');
  assert.equal((stderr.result.data.evidence as { completeness: string }).completeness, expected[1] ? 'truncated' : 'complete');
  assert.equal(stdout.result.data.sourceComplete, false);
  assert.equal(stderr.result.data.sourceComplete, false);
  assert.equal(stdout.result.data.atOutputEnd, !expected[0]);
  assert.equal(stderr.result.data.atOutputEnd, !expected[1]);
  if (expected[0]) assert.equal(stderr.result.data.text, 'diagnostic');
  else assert.equal(stdout.result.data.text, 'complete');
  if (channel === '回执紧凑化') assert.equal(String(command.result.data.stdout).length, 6000);
  assert.equal(f.backend.calls.length, 1);
});

Then('独立核检应报告所读流的完整性，并在流截断时只提示同一来源的完整流', function(this: SpecWorld) {
  const f = runs.get(this)!, channel = splitCasesByWorld.get(this)!;
  const context = f.h.context();
  const owner = context.intents.find(work => work.kind === 'owner');
  const source = owner?.localOperations?.[0];
  const check = context.intents.find(work => work.kind === 'check');
  assert(source && check);
  const materials = deliveryCheckMaterials(context, check);
  assert(materials);
  const [stdoutTruncated, stderrTruncated, logTruncated] = splitCases[channel].flags;
  const stdout = readCheckSource(materials, { sourceId: source.id, stream: 'stdout' });
  const stderr = readCheckSource(materials, { sourceId: source.id, stream: 'stderr' });
  assert.equal(stdout.code, stdoutTruncated ? 'CHECK_SOURCE_UNAVAILABLE' : 'CHECK_SOURCE_PAGE');
  assert.equal(stderr.code, stderrTruncated ? 'CHECK_SOURCE_UNAVAILABLE' : 'CHECK_SOURCE_PAGE');
  assert.deepEqual(stdout.data.availableStreams, stdoutTruncated ? ['stderr'] : undefined);
  assert.deepEqual(stderr.data.availableStreams, stderrTruncated ? ['stdout'] : undefined);
  assert.partialDeepStrictEqual(stdout.data.evidence, { completeness: stdoutTruncated ? 'truncated' : 'complete' });
  assert.partialDeepStrictEqual(stderr.data.evidence, {
    completeness: stderrTruncated ? 'truncated' : 'complete', stdoutTruncated, stderrTruncated, logTruncated,
  });
});

Given('候选的命令回执已保存正文及空的标准错误', async function(this: SpecWorld) {
  const fixture = await LocalFixture.create('方案师', true);
  runs.set(this, fixture);
  const operation = await acquireEvidence(fixture);
  assert.equal(operation.result?.data.stderr, '');
});

When('核检员请求命令回执的内容流并按提示改读标准输出', async function(this: SpecWorld) {
  const fixture = runs.get(this)!;
  const source = fixture.h.context().deliveryCycle!.evidence![0]!.id;
  const read = (sourceId: string, stream?: string) => ({ type: 'invokeSkill', name: 'system.readCheckSource', inputs: { sourceId, stream } });
  fixture.replies.push(read(source, 'content'));
  fixture.beforeModelResponse = async request => {
    if (fixture.replies.length) return;
    const receipt = JSON.parse(request.messages.at(-1)!.content);
    assert.equal(receipt.code, 'CHECK_SOURCE_UNAVAILABLE');
    const suggested = receipt.data.availableStreams ?? [];
    fixture.replies.push(...suggested.map((stream: string) => read(source, stream)), read('unbound-source'),
      { type: 'check', passed: true, gaps: [] });
  };
  const check = fixture.h.engine.pending(fixture.h.room, fixture.h.task).find(work => work.kind === 'check');
  assert(check && await fixture.runner().runOne(fixture.h.room, fixture.h.task, check.id));
});

Then('失败回执应列出标准输出和空的标准错误，改读后应取得原文', function(this: SpecWorld) {
  const requests = runs.get(this)!.requests;
  const receipts = requests.map(request => JSON.parse(request.messages.at(-1)!.content)).filter(message => message.type === 'check_source_result');
  assert.deepEqual(receipts[0]?.data.availableStreams, ['stdout', 'stderr']);
  const pages = receipts.filter(receipt => receipt.ok);
  assert.deepEqual(pages.map(page => [page.code, page.data.stream, page.data.text, page.data.availableStreams]),
    [['CHECK_SOURCE_PAGE', 'stdout', fixtureBody, undefined], ['CHECK_SOURCE_PAGE', 'stderr', '', undefined]]);
});

Then('查读未绑定来源应得到空的可读流列表', function(this: SpecWorld) {
  const request = runs.get(this)!.requests.at(-1)!;
  const receipt = JSON.parse(request.messages.at(-1)!.content);
  assert.equal(receipt.code, 'CHECK_SOURCE_UNAVAILABLE');
  assert.deepEqual(receipt.data, { sourceId: 'unbound-source', stream: 'content', availableStreams: [] });
});

Given('负责人有一份超过两页的已保存正文', async function(this: SpecWorld) {
  runs.set(this, await LocalFixture.create('方案师', true, false, { ordinaryLimit: 40, retriesLimit: 1 }));
});
Given('负责人有一份超过两页的已保存正文且修正额度已耗尽', async function(this: SpecWorld) {
  runs.set(this, await LocalFixture.create('方案师', true, false, { ordinaryLimit: 40, retriesLimit: 0 }));
});
Given('制定行程的负责人有一份超过两页的已保存正文且修正额度已耗尽', async function(this: SpecWorld) {
  runs.set(this, await LocalFixture.create('方案师', true, false, {
    ordinaryLimit: 40, retriesLimit: 0, goalText: '制定一份三人 14 天的欧洲自由行攻略',
  }));
});
When('模型在阅读中误传偏移、重读首页并在末页回传空游标', async function(this: SpecWorld) {
  await runPageSequence(runs.get(this)!, false, 4000);
});
When('模型在末页后持续索取相同正文并忽略收尾指令', async function(this: SpecWorld) {
  await runPageSequence(runs.get(this)!, true);
});
Then('应明确指出无效的偏移字段并修正，每个不同页只扣一次读取额度', function(this: SpecWorld) {
  const f = runs.get(this)!; assertPages(f, 1);
  assert.equal(f.requests.length, 9);
  const feedback = JSON.parse(f.requests[3]!.messages[1]!.content);
  assert.deepEqual(feedback.invalidFields, ['readEvidence.cursor']);
  assert.match(feedback.fieldRequirements['readEvidence.cursor'], /copy an exact saved nextCursor/);
  assert.equal(f.h.context().candidate?.text, '已核对三页，最后一页为尾。');
});
Then('工作应有界地报告阻塞，保留已读证据且不再执行命令', function(this: SpecWorld) {
  const f = runs.get(this)!; assertPages(f);
  assert.equal(f.requests.length, 9);
  assert.equal(JSON.parse(f.requests.at(-1)!.messages.at(-1)!.content).type, 'evidence_read_limit');
  const context = f.h.context();
  assert.match(context.reason, /仍待核验/);
  assert.equal(context.candidate, null);
  assert.equal(context.outcome, null);
  assert.equal(f.h.view().phase, 'coordinating');
  assert.equal(context.intents.filter(work => work.kind === 'facilitator' && work.status === 'pending').length, 1);
});
Then('主笔的最后收尾请求应提供交付口径和适用条件核对指引', function(this: SpecWorld) {
  const f = runs.get(this)!;
  const system = f.requests[0]!.messages[0]!.content;
  const closeout = JSON.parse(f.requests.at(-1)!.messages.at(-1)!.content);
  for (const prompt of [system, String(closeout.instruction)]) {
    assert.match(prompt, /show the country-by-country night totals/i);
    assert.match(prompt, /add the nights from every city in each country/i);
    assert.match(prompt, /distinguish tickets included in a pass from fares that only receive a discount/i);
    assert.match(prompt, /official lookup step when traveler details or currently applicable evidence are missing/i);
  }
});

Then('行程交付和收尾指引均应优先呈现关键决策并核对路线、住宿和预算，正文不包含内部过程记录', function(this: SpecWorld) {
  const { requests } = runs.get(this)!;
  const closeout = JSON.parse(requests.at(-1)!.messages.at(-1)!.content);
  for (const prompt of [requests[0]!.messages[0]!.content, String(closeout.instruction)]) {
    assert.match(prompt, /put the route, group budget and time-sensitive booking decisions first/i);
    assert.match(prompt, /one compact daily table/i);
    assert.match(prompt, /keep agent work logs and tool receipts out of the traveler-facing artifact/i);
    assert.match(prompt, /check the city order and night counts against the daily rows/i);
    assert.match(prompt, /sum the low and high budget rows separately/i);
  }
});

Then('单篇攻略的交付指引应只发布合成稿并给无法确定开放的景点提供同日替代', function(this: SpecWorld) {
  const { requests } = runs.get(this)!;
  const closeout = JSON.parse(requests.at(-1)!.messages.at(-1)!.content);
  for (const prompt of [requests[0]!.messages[0]!.content, String(closeout.instruction)]) {
    assert.match(prompt, /publish a single integrated guide/i);
    assert.match(prompt, /same-day fallback in the same city/i);
    assert.match(prompt, /work backward from the flight/i);
  }
});

Then('行动提醒只在一处完整说明，其他位置可指向对应日次或章节', function(this: SpecWorld) {
  const { requests } = runs.get(this)!;
  const closeout = JSON.parse(requests.at(-1)!.messages.at(-1)!.content);
  for (const prompt of [requests[0]!.messages[0]!.content, String(closeout.instruction)]) {
    assert.match(prompt, /give each actionable reminder a single location/i);
    assert.match(prompt, /point to the relevant day or section/i);
  }
});

Then('初版攻略只在确有需要时提供改线或预算档次，预订和核实合用一条时间线', function(this: SpecWorld) {
  const { requests } = runs.get(this)!;
  const closeout = JSON.parse(requests.at(-1)!.messages.at(-1)!.content);
  for (const prompt of [requests[0]!.messages[0]!.content, String(closeout.instruction)]) {
    assert.match(prompt, /add an alternative route or budget tier only when the user requests it or an established constraint requires it/i);
    assert.match(prompt, /use one chronological preparation list for booking and verification steps/i);
    assert.match(prompt, /keep generic price and availability caveats in one short assumptions note/i);
    assert.match(prompt, /omit empty sourceItems and null replacesArtifactId/i);
  }
});

Then('初版攻略保留旅客所需的结论与行动，费用依据放在对应表格行', function(this: SpecWorld) {
  const { requests } = runs.get(this)!;
  const closeout = JSON.parse(requests.at(-1)!.messages.at(-1)!.content);
  for (const prompt of [requests[0]!.messages[0]!.content, String(closeout.instruction)]) {
    assert.match(prompt, /write follow-up actions for the traveler, never directions to edit the guide/i);
    assert.match(prompt, /keep self-check notes private/i);
    assert.match(prompt, /put each useful unit price or estimate basis in its budget row/i);
    assert.match(prompt, /show the country-by-country night totals when they help a visa or entry decision/i);
  }
});

Then('已选定的方案直接交付，准备步骤内消化待确认事项并按依赖和时序排列', function(this: SpecWorld) {
  const { requests } = runs.get(this)!;
  const closeout = JSON.parse(requests.at(-1)!.messages.at(-1)!.content);
  for (const prompt of [requests[0]!.messages[0]!.content, String(closeout.instruction)]) {
    assert.match(prompt, /leave discarded options in the source material/i);
    assert.match(prompt, /put each outstanding confirmation at the first preparation step that needs it/i);
    assert.match(prompt, /order independent steps by when to start/i);
  }
});

Then('普通成稿只收到一套行程编排指引，预算使用一张表和同口径的正文摘要', function(this: SpecWorld) {
  const { requests } = runs.get(this)!;
  const system = requests[0]!.messages[0]!.content;
  const closeout = JSON.parse(requests.at(-1)!.messages.at(-1)!.content);
  for (const prompt of [system, String(closeout.instruction)]) {
    assert.match(prompt, /one budget table with item, group range and basis/i);
    assert.match(prompt, /copy any budget figures in text and summary from the final artifact/i);
    assert.equal(prompt.match(/one compact daily table/gi)?.length, 1);
  }
  assert.doesNotMatch(system, /before delivering, reconcile schedules, prerequisites and totals across the draft and its summary/i);
});

Then('普通游览日应有简短时段和必要衔接，每段用时只出现一次，预约事项对应实际安排日', function(this: SpecWorld) {
  const { requests } = runs.get(this)!;
  const closeout = JSON.parse(requests.at(-1)!.messages.at(-1)!.content);
  for (const prompt of [requests[0]!.messages[0]!.content, String(closeout.instruction)]) {
    assert.match(prompt, /use a short morning and afternoon sequence on full sightseeing days/i);
    assert.match(prompt, /give each journey time once, and omit routine service frequencies/i);
    assert.match(prompt, /on a long transfer day, keep arrival activities to one nearby option/i);
    assert.match(prompt, /tie each specific reservation to its day in the schedule/i);
  }
});

Given('目录已确认某个命令属于宿主环境', function(this: SpecWorld) { hostEntries.set(this, { ...hostInventoryEntry }); });
When('模型以「{word}」申请该命令且用户「{word}」', { timeout: 15000 }, async function(this: SpecWorld, selection: string, decision: string) {
  hostRuns.set(this, await directHostInventoryAcceptance(decision === '批准' ? '明确批准' : '明确拒绝', selection === '省略环境' ? 'omitted' : 'sandbox', hostEntries.get(this)!));
});
Then('首次请求应保存原参数并进入宿主审批，沙箱尝试为零且实际启动符合用户决定', function(this: SpecWorld) {
  assert.equal(hostRuns.get(this)?.sandboxCalls, 0);
});

Given('「{word}」持有一项待采集的证据工作', async function(this: SpecWorld, role: string) {
  const f = await LocalFixture.create('方案师', false, false, { retriesLimit: 1 }); runs.set(this, f);
  if (role === '协助者') {
    const owner = f.h.claim('owner');
    assert(f.h.event({ type: 'HELP', workId: owner.id, fence: owner, caller: owner.target, target: 'B', requestId: 'help-evidence',
      question: '读取并归纳已取得的资料', expected: '来源和结论' }).ok);
  }
});
When('证据工具修正遇到「{word}」而模型提交已取得的资料', async function(this: SpecWorld, fault: string) {
  const f = runs.get(this)!;
  const [work] = f.h.engine.pending(f.h.room, f.h.task).filter(w => w.kind === 'owner' || w.kind === 'assistance');
  assert(work);
  let source = '';
  f.beforeModelResponse = async (request, turn) => {
    const last = JSON.parse(request.messages.at(-1)!.content);
    if (turn === 1) source = last.operationId;
    const read = (stream: string) => ({ type: 'readEvidence', sourceOperationId: source, stream });
    const answer = { type: 'answer', text: '原回执已核对，保留已取得的资料。' };
    const reply = [ { type: 'runCli', executable: 'node', args: ['-e', "console.log('已取得的资料')"] }, read('stdout'), read('bad'),
      fault === '修正时改变动作' ? { type: 'web_search', query: '不应执行' } : read('stderr'),
      fault === '修正时改变动作' ? answer : read('bad'), answer ][turn];
    assert(reply); f.replies.push(reply);
  };
  assert(await f.runner().runOne(f.h.room, f.h.task, work.id));
});
Then('应保留本轮交付且坏动作始终未执行', function(this: SpecWorld) {
  const f = runs.get(this)!, c = f.h.context();
  assert.equal(c.usage.retries, 1);
  assert.equal(JSON.parse(f.requests.at(-1)!.messages.at(-1)!.content).type, 'evidence_read_limit');
  assert.equal(f.backend.calls.length, 1);
  assert(c.intents.flatMap(w => w.localOperations ?? []).every(op => op.action.type !== 'readEvidence' || op.result?.code === 'EVIDENCE_PAGE'));
  assert.equal(c.candidate?.text ?? c.results.at(-1)?.answer, '原回执已核对，保留已取得的资料。');
});

Then('每次续办在受控缓存下复用至少百分之八十的输入且完整命令正文可见', function(this: SpecWorld) {
  const f = runs.get(this)!;
  const saved = f.h.context().intents.find(work => work.kind === 'owner')!.localOperations![0]!;
  const current = JSON.parse(f.requests[1]!.messages.at(-1)!.content);
  assert.equal(current.operationId, saved.id);
  assert.equal(current.data.stdout, saved.result!.data.stdout);
  assert.equal(current.data.stderr, saved.result!.data.stderr);
  assert.equal(current.data.execution, saved.result!.data.execution);
  assert(saved.result!.data.invocation && saved.result!.data.logId && saved.result!.data.capturedEvidence);
  for (const key of ['logId', 'sessionId', 'processRecorded', 'capturedEvidence', 'invocation']) assert(!Object.hasOwn(current.data, key), key);
  for (let i = 1; i < f.requests.length; i++) {
    const rate = cachedFraction(f.requests[i - 1]!, f.requests[i]!);
    assert(rate >= 0.8, `续办 ${i} 可复用比例 ${rate}`);
  }
});

const hostValidations = new WeakMap<SpecWorld, { approvals: number; starts: number }>();
Given('核检要求运行一个已确定属于宿主环境的工程命令', async function(this: SpecWorld) {
  runs.set(this, await LocalFixture.create('最终检查', true, false, { runtimeOptions: {
    cliCatalog: [{ command: 'npm', description: '工程构建', execution: 'host' }],
  } }));
  hostValidations.set(this, { approvals: 0, starts: 0 });
});
When('用户对该命令的宿主调用选择「{word}」且核检重试一次结论', { timeout: 20_000 }, async function(this: SpecWorld, decision: string) {
  const fixture = runs.get(this)!, counts = hostValidations.get(this)!;
  const work = fixture.h.context().intents.find(item => item.kind === 'check')!;
  fixture.replies.push({ type: 'answer', text: '需要补试检查结论' });
  const runner = fixture.runner({ type: 'check', passed: true, gaps: [] }, (_context, event) => {
    if (event.phase === 'local.processStarted') counts.starts++;
    if (event.phase !== 'local.approvalRequired') return;
    const approved = fixture.h.engine.decideHostApproval(fixture.h.room, fixture.h.task, work.id, event.operationId,
      event.approvalId, decision === '批准' ? 'approve' : 'deny', 'host-validation-decision-' + ++counts.approvals);
    assert(approved.ok);
    fixture.runtime.notifyWorkspace('approval:' + event.operationId);
  });
  await runner.runOne(fixture.h.room, fixture.h.task, work.id);
  assert.equal(fixture.h.context().intents.find(item => item.id === work.id)?.status, 'pending');
  await runner.runOne(fixture.h.room, fixture.h.task, work.id);
});
Then('沙箱尝试应为零且宿主命令「{word}」，核检应「{word}」', function(this: SpecWorld, execution: string, expected: string) {
  const fixture = runs.get(this)!, counts = hostValidations.get(this)!;
  const context = fixture.h.context(), check = context.intents.find(work => work.kind === 'check')!;
  const operations = check.localOperations!;
  assert.equal(fixture.backend.calls.length, 0);
  assert.equal(counts.approvals, 1);
  assert.equal(counts.starts, execution === '执行一次' ? 1 : 0);
  assert.equal(context.outcome, 'complete');
  assert.equal(context.publishedDelivery?.revision, context.candidate?.revision);
  if (expected === '采用隔离副本回执并核对最终版本') {
    assert.deepEqual(operations.map(op => op.action.type), ['runCli', 'verifyWorkspace']);
    assert.equal(operations[0]?.result?.data.execution, 'host');
    assert.equal(operations[0]?.isolated, true);
    assert(operations.every(op => op.result?.ok));
    assert.equal(context.candidate?.deliveryIssue, undefined);
  } else {
    assert.equal(expected, '说明宿主批准被拒并保留候选');
    assert.equal(operations.length, 1);
    assert.equal(operations[0]?.result?.code, 'HOST_APPROVAL_DENIED');
    assert.match(context.candidate?.deliveryIssue?.detail ?? '', /HOST_APPROVAL_DENIED/);
  }
});
