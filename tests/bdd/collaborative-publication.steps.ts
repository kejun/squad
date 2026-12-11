import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AcceptanceCriterion } from '../../src/delivery-acceptance.js';
import { deliveryCheckMaterials } from '../../src/delivery-check-delta.js';
import { checkModelInput } from '../../src/check-model-input.js';
import type { Candidate } from '../../src/types.js';
import { publicationIds } from '../../src/task/delivery.js';
import { OpenAICompatibleAdapter, WorkRunner } from '../../src/index.js';
import { WebService } from '../../src/web/service.js';
import { AssistanceRetry, assistanceRetrySubmission } from '../../web/src/AssistanceRetry.js';
import { advancePastPublicationFinding, assertPublicationFindingIsolated, CollaborativePublicationModel, firstPublicationFinding } from '../collaborative-publication-model-fixture.js';
import { createPublicationContinuationHost } from '../publication-technical-continuation-fixture.js';
import { InputIntentFixture, intentConfig } from '../input-intent-fixture.js';
import { mapIntent } from '../map-reduce-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

const privateNotes = '后台分工与内部执行日志。';
const combined = '用甲乙来源的实际发现整理的成稿。';
const guide = { name: 'guide.md', content: combined };
const fixtures = new WeakMap<SpecWorld, InputIntentFixture>();
const models = new WeakMap<SpecWorld, CollaborativePublicationModel>();
const priorFindings = new WeakMap<SpecWorld, ReturnType<typeof firstPublicationFinding>>();
type PublicationHost = Awaited<ReturnType<typeof createPublicationContinuationHost>>;
const technicalCases = new WeakMap<SpecWorld, { host: PublicationHost; response?: Awaited<ReturnType<PublicationHost['continueTask']>> }>();
const retryRooms = new WeakMap<SpecWorld, { service: WebService; room: string; task: string }>();
const fixture = (world: SpecWorld) => fixtures.get(world)!;
const model = (world: SpecWorld) => models.get(world)!;
const monthlyRequest = '给负责人一份本月业务进展月报，附来源清单和统计口径。';
const monthlySummary = '本月计划上线的 4 个接口已验收 3 个，结算接口顺延至下月。';
const monthlyBody = ['# 业务进展月报', monthlySummary, '## 验收范围', '以平台验收台账为准。',
  '## 本月完成', '订单、库存和配送接口完成验收。', '## 剩余工作', '结算接口待清算对账完成后验收。',
  '## 下月安排', '周三完成清算对账。', '## 负责人决定', '按当前计划保留月底验收窗口。'].join('\n');
const monthlyFiles = [{ name: '来源清单.md', content: '平台验收台账，月末归档版。' },
  { name: '统计口径.md', content: '上线完成率为月末已验收接口数除以计划接口数。' }];
const monthlyFinding = '摘要写了主笔如何回应核检，正文和两个附件均合格。请只在摘要给出本月业务进展。';
const monthlyRevisionNote = '月报已按核检意见完成修订：删除了文末「取数说明」中关于取数命令、退出码与登录重定向的记述。';
const monthlyOriginal = new WeakMap<SpecWorld, Candidate>();
const auditRequest = '请综合两名成员的意见，并在成稿附录列出两位成员的分工。';
const auditContent = '核对结论\n\n## 分工\n\n- B 核对甲资料\n- 审查员核对乙资料';
const supportAnswers = ['甲资料中的日期已经确认。', '乙资料中的金额已经确认。'];
const travelRequest = '制定一份三人 14 天的欧洲自由行攻略';
const travelTransfer = '| D5 | 巴黎→布鲁塞尔，火车约 2 小时 | 布鲁塞尔 |';
const travelDraft = `## 逐日行程\n${travelTransfer}\n` + '每天安排一项主要活动，并按所列地点办理入住。\n'.repeat(220) + '\n## 夜数自检\n晚数已复算。';
const travelEdit = `## 逐日行程\n按所列地点安排三人的 14 天行程。\n${travelTransfer}`;
const itineraryFixtureTable = [
  '| 日次 | 安排 | 住宿 |', '| --- | --- | --- |',
  ...Array.from({ length: 14 }, (_, index) => index === 4 ? travelTransfer : `| D${index + 1} | 上午参观景点，下午安排步行 | 当地住宿 |`),
].join('\n');
const travelDraftWithTable = travelDraft.replace(travelTransfer, itineraryFixtureTable);
const travelDraftWithOverview = `## 转场概览\n| 日期 | 用时 |\n| --- | --- |\n| D5 | 火车约 2 小时 |\n\n${travelDraftWithTable}`;
const numericItineraryTable = itineraryFixtureTable.replace('| 日次 |', '| 天 |').replace(/^\| D(\d+) /gm, '| $1 ');
const shortNumericDraft = `## 逐日行程\n${numericItineraryTable}\n` + '按所列时段安排活动。\n'.repeat(75);
const estimatedItineraryTable = itineraryFixtureTable.replace('约 2 小时', '约 2 小时（估算）')
  .replace('上午参观景点', '上午参观景点（入场方式待核实）');
const estimatedTravelDraft = travelDraftWithTable.replace(itineraryFixtureTable, estimatedItineraryTable);
const timetableWithoutTravelTime = itineraryFixtureTable.replace('，火车约 2 小时', '，火车 10:00 发车，12:00 到站');
const separateTransitDraft = travelDraftWithTable.replace(itineraryFixtureTable, timetableWithoutTravelTime)
  + '\n\n| 段 | 区间 | 车上耗时 | 订票 |\n| --- | --- | --- | --- |\n| Day 5 | 巴黎→布鲁塞尔 | 2 小时 | 提前买票 |';
const allEstimates = '所有交通时刻、价格及开放时间均为规划估算，出发前按官网核实。';
const itineraryEdit = {
  text: '三人行程', summary: '同一条路线。', title: '三人攻略',
  headings: ['路线', '逐日行程', '住宿与预算', '行前准备'], route: '巴黎进，布鲁塞尔出。', assumptions: '价格随出行日期确认。',
  lodging: { columns: ['城市', '住宿'], rows: [['巴黎', '三人房']] },
  budget: { columns: ['项目', '三人合计', '依据'], rows: [['火车', '€180', '三张二等座']] },
  total: '三人 €180，人均 €60。',
  preparation: [{ when: '确认日期后', action: '预订三张车票。', anchors: [{ day: 5, item: '布鲁塞尔' }] }],
};
const renderedItinerary = [
  '# 三人攻略', '## 路线', itineraryEdit.route, itineraryEdit.assumptions, '## 逐日行程', itineraryFixtureTable,
  '## 住宿与预算', '| 城市 | 住宿 |\n| --- | --- |\n| 巴黎 | 三人房 |',
  '| 项目 | 三人合计 | 依据 |\n| --- | --- | --- |\n| 火车 | €180 | 三张二等座 |', itineraryEdit.total,
  '## 行前准备', '- **确认日期后** 预订三张车票。〔D5〕',
].join('\n\n');

Given('启用协作成稿核检且主笔尚未提交候选稿', function (this: SpecWorld) {
  models.set(this, new CollaborativePublicationModel());
});

When('该协作任务停止', function (this: SpecWorld) {
  assert(model(this).send({ type: 'STOP' }).ok);
});

Then('群聊应提示尚无成稿且后台仍保留执行记录', function (this: SpecWorld) {
  model(this).assertStoppedWithoutDraft();
});

Given('启用协作成稿核检的群聊正在处理普通协助', function (this: SpecWorld) {
  const service = new WebService({ ...intentConfig(), inputAnalysis: { enabled: false }, reviewCollaborativeDelivery: true }, ':memory:');
  const room = service.createRoom().id;
  const result = service.engine.submit(room, { id: 'private-task', text: '制定核对方案' });
  assert(result.taskId);
  retryRooms.set(this, { service, room, task: result.taskId });
  assert(service.engine.send(room, result.taskId, { type: 'HELP', id: 'help', at: Date.now(), requestId: 'private-help',
    caller: 'A', target: 'B', question: privateNotes, expected: '核对结果' }).ok);
});

When('普通协助已提交但执行失败', function (this: SpecWorld) {
  const { service, room, task } = retryRooms.get(this)!;
  const work = service.engine.pending(room, task).find(work => work.kind === 'assistance');
  assert(work && service.engine.claim(room, task, work.id));
  assert(service.engine.send(room, task, { type: 'WORK_FAILED', id: 'failure', at: Date.now(),
    intentId: work.id, reason: privateNotes, transient: false }).ok);
});

Then('群聊应显示请求状态和原重试入口，后台应保留实际分工与失败原因', function (this: SpecWorld) {
  const { service, room, task } = retryRooms.get(this)!;
  const snapshot = service.snapshot(room);
  const help = snapshot.tasks.find(item => item.id === task)?.assists?.find(item => item.id === 'private-help');
  assert(help?.retryable);
  assert(snapshot.messages.some(message => message.requestId === help.id && message.text === '协作未完成。'));
  assert(!snapshot.messages.some(message => message.text.includes(privateNotes)));
  const control = renderToStaticMarkup(createElement(AssistanceRetry, { help, connected: true, sending: false, onRetry() {} }));
  assert.match(control, /重试 B 的这次协助/);
  assert.doesNotMatch(control, /disabled/);
  assert.deepEqual(assistanceRetrySubmission(help, 'retry'), { id: 'retry', text: '重试 B 的这次协助',
    intent: 'retry', replyToTaskId: task, retryAssistanceId: 'private-help' });
  const saved = service.engine.view(room, task)?.context.assists.find(item => item.id === help.id);
  assert.partialDeepStrictEqual(saved, { question: privateNotes, reason: privateNotes });
});

After(async function (this: SpecWorld) {
  fixtures.get(this)?.close();
  await retryRooms.get(this)?.service.close();
  await technicalCases.get(this)?.host.close();
});

Given('某份协作稿曾因一项实质问题退回主笔', function (this: SpecWorld) {
  priorFindings.set(this, firstPublicationFinding());
});

When('工作推进到「{word}」且旧稿的核检意见迟到', function (this: SpecWorld, progress: string) {
  assert(['已提交新候选', '已换目标'].includes(progress));
  const { run, check } = priorFindings.get(this)!;
  advancePastPublicationFinding(run, check, progress === '已换目标');
});

Then('应拒绝旧意见并「{word}」', function (this: SpecWorld, outcome: string) {
  assert(['继续核检新候选', '按新目标处理且不沿用旧意见'].includes(outcome));
  const { run, check } = priorFindings.get(this)!;
  assertPublicationFindingIsolated(run, check, outcome === '按新目标处理且不沿用旧意见');
});

Given('当前协作发布核检仅留下已记录的技术故障且「{word}」', async function (this: SpecWorld, budget: string) {
  assert(['检查额度充足', '检查额度耗尽'].includes(budget));
  const host = await createPublicationContinuationHost(budget === '检查额度充足' ? 3 : 1);
  technicalCases.set(this, { host });
  const review = host.before.intents.filter(work => work.kind === 'check').at(-1)!;
  assert.equal(review.payload.publicationReview, true);
  assert.equal(review.criteriaResults, undefined);
  assert.equal(host.before.candidate!.deliveryIssue?.code, 'INVALID_TOOL_REQUEST');
});

When('用户点击继续这份尚无判定的协作稿', async function (this: SpecWorld) {
  const test = technicalCases.get(this)!;
  test.response = await test.host.continueTask();
});

Then('系统应「{word}」并保留原候选和文件', async function (this: SpecWorld, result: string) {
  const { host, response } = technicalCases.get(this)!;
  if (result === '同版本重新核检') {
    assert.equal(response?.status, 200);
    const end = await host.waitForOutcome('complete');
    assert.equal(end.publishedDelivery?.revision, host.before.candidate!.revision);
    assert.deepEqual(end.publishedDelivery?.artifactIds, host.before.candidate!.artifactIds);
    assert.equal(end.intents.filter(work => work.kind === 'check').length, 2);
  } else {
    assert.equal(result, '说明缺少检查额度');
    assert.equal(response?.data.code, 'CHECK_BUDGET_EXHAUSTED');
    assert.equal(host.state().outcome, 'partial');
    assert.deepEqual(host.state().intents, host.before.intents);
    assert.deepEqual(host.state().usage, host.before.usage);
  }
  const context = host.state();
  assert.equal(context.candidate?.text, host.before.candidate!.text);
  assert.equal(context.candidate?.revision, host.before.candidate!.revision);
  assert.deepEqual(context.artifacts, host.before.artifacts);
  assert.equal(context.intents.filter(work => work.kind === 'owner').length, host.before.intents.filter(work => work.kind === 'owner').length);
});

Given('启用协作成稿核检且用户明确要求随成稿提供成员分工说明', function (this: SpecWorld) {
  const config = { ...intentConfig(), deliveryReport: 'summary' as const, reviewCollaborativeDelivery: true, inputAnalysis: { enabled: false } };
  config.bots.push({ id: 'review-c', name: '审查员', instructions: '', tools: [] });
  const run = new InputIntentFixture(config, true);
  fixtures.set(this, run);
  assert(run.submit(auditRequest, { goal: { text: auditRequest, constraints: [], criteria: [auditRequest], requiredArtifacts: 1 } }).ok);
});

When('主笔先后获得两名成员的普通协助答复', async function (this: SpecWorld) {
  const run = fixture(this);
  for (const [index, target] of ['B', 'review-c'].entries()) {
    run.replies.push({ type: 'help', target, question: `核对资料 ${index + 1}`, expected: '可确认事实' },
      { type: 'answer', status: 'success', text: supportAnswers[index] });
    assert(await run.run());
    assert(await run.run());
    run.engine.flushResults(run.room, run.task);
    assert.equal(run.context().assists.at(-1)?.answer, supportAnswers[index]);
  }
});

Then('主笔应收到两份有效答复，群聊只显示简短协助状态', function (this: SpecWorld) {
  const run = fixture(this);
  const owner = run.engine.pending(run.room, run.task).find(work => work.kind === 'owner');
  const [first] = run.context().assists;
  assert(first);
  assert.deepEqual(owner?.payload.priorAssistance, [{ requestId: first.id, target: 'B', status: 'success', answer: supportAnswers[0], artifactIds: [] }]);
  assert.equal(owner?.payload.answer, supportAnswers[1]);
  const publicText = run.context().messages.map(message => message.text).join('\n');
  assert(publicText.includes('协作结果已保存在任务详情。'));
  assert(supportAnswers.every(answer => !publicText.includes(answer)));
});

When('主笔提交按要求撰写的审计附录且核检确认当前成稿通过', async function (this: SpecWorld) {
  const run = fixture(this);
  run.response = request => {
    const prompt = request.messages[0]!.content;
    assert.match(prompt, /audit evidence.*explicitly requested/i);
    if (request.kind === 'owner') {
      assert.deepEqual((request.context.priorAssistance as { answer: string }[]).map(item => item.answer), supportAnswers.slice(0, 1));
      assert.equal(request.context.answer, supportAnswers[1]);
      return modelResponse({ type: 'deliver', text: '核对完成', artifactIds: [], artifacts: [{ name: 'audit.md', content: auditContent }] });
    }
    assert.equal(request.kind, 'check');
    const requirements = request.context.requirements as { id: string; text: string }[];
    assert.match(requirements.find(item => item.id.endsWith(':publication'))!.text, /明确要求.*审计/);
    assert((request.context.rawInputs as { text: string }[]).some(input => input.text === auditRequest));
    assert.deepEqual((request.context.artifacts as { name: string; content: string }[]).map(item => item.content), [auditContent]);
    return modelResponse({ type: 'check', criteriaResults: requirements.map(({ id }) => ({ criterionId: id, status: 'passed' })) });
  };
  assert(await run.run());
  assert(await run.run());
});

Then('发布应保留指定的分工说明，成员原始答复仍可在后台查阅', function (this: SpecWorld) {
  const context = fixture(this).context();
  assert.equal(context.outcome, 'complete');
  assert.deepEqual(context.artifacts.filter(item => publicationIds(context)?.includes(item.id)).map(item => item.content), [auditContent]);
  assert.deepEqual(context.assists.map(item => item.answer), supportAnswers);
});

async function prepareContributions(world: SpecWorld, userInput: string, objective = mapIntent().objective, emptyMetadata = false) {
  const run = new InputIntentFixture({ ...intentConfig(), deliveryReport: 'summary', reviewCollaborativeDelivery: true }, true);
  fixtures.set(world, run);
  run.response = ({ kind, messages }) => {
    if (kind === 'interpretation') return modelResponse({ type: 'interpretation', spec: { ...mapIntent(), objective } });
    if (kind === 'discussionSummary') assert.match(messages[0]!.content, /leave comparisons of discarded options in the original materials/i);
    const unused = !emptyMetadata ? {} : kind === 'discussionSummary' ? { replacesArtifactId: null } : { sourceItems: [] };
    return modelResponse({ type: 'answer', text: privateNotes, status: 'success', artifacts: [{ name: 'notes.md', content: privateNotes, ...unused }] });
  };
  assert(run.submit(userInput).ok);
  for (const kind of ['interpretation', 'assistance', 'assistance', 'discussionSummary']) {
    assert(await run.run());
    assert.equal(run.requests.at(-1)?.kind, kind);
  }
}

Given('启用协作成稿核检且两个成员已交回实际材料', async function (this: SpecWorld) {
  await prepareContributions(this, '分别核对甲乙两份公开资料并汇总成稿');
});

Given('三人旅行攻略已收到两名成员的实际材料', async function (this: SpecWorld) {
  await prepareContributions(this, travelRequest, travelRequest);
});

Given('分片和汇总的新附件带有空出处列表或空替换标识', async function (this: SpecWorld) {
  await prepareContributions(this, travelRequest, travelRequest, true);
});

Then('应保存实际附件，并直接将成果交给主笔', function (this: SpecWorld) {
  const run = fixture(this);
  assert.deepEqual(run.requests.map(request => request.kind), ['interpretation', 'assistance', 'assistance', 'discussionSummary']);
  const context = run.context();
  assert.deepEqual(context.artifacts.map(item => [item.name, item.content]), Array.from({ length: 3 }, () => ['notes.md', privateNotes]));
  assert(context.artifacts.every(item => !Object.hasOwn(item, 'sourceItems') && !Object.hasOwn(item, 'replacesArtifactId')));
  assert(run.engine.pending(run.room, run.task).some(work => work.kind === 'owner' && JSON.stringify(work.payload).includes(privateNotes)));
});

async function rejectPublication(run: InputIntentFixture, reason: string) {
  run.response = request => {
    assert.equal(request.kind, 'check');
    return modelResponse({ type: 'check', criteriaResults: (request.context.requirements as { id: string }[])
      .map(({ id }) => id.endsWith(':publication')
        ? { criterionId: id, status: 'failed', reason }
        : { criterionId: id, status: 'passed' }) });
  };
  assert(await run.run());
  assert.equal(run.view().phase, 'running');
}

Given('月报正文、来源清单和统计口径附件已符合要求且核检仅退回交付摘要', async function (this: SpecWorld) {
  await prepareContributions(this, monthlyRequest, monthlyRequest);
  const run = fixture(this);
  run.response = () => modelResponse({ type: 'deliver', text: monthlyBody, summary: '已修正两处笔误并更新事实底稿。',
    artifacts: monthlyFiles, artifactIds: [] });
  assert(await run.run());
  const original = run.context().candidate!;
  assert.deepEqual(run.context().artifacts.filter(file => original.artifactIds.includes(file.id)).map(({ name, content }) => ({ name, content })), monthlyFiles);
  monthlyOriginal.set(this, original);
  await rejectPublication(run, monthlyFinding);
});

When('主笔提交业务摘要并私下说明已处理的核检意见', async function (this: SpecWorld) {
  const run = fixture(this);
  run.response = ({ context }) => modelResponse({ type: 'deliver', text: monthlyBody, summary: monthlySummary,
    artifactIds: (context.candidate as Candidate).artifactIds, reviewNotes: monthlyRevisionNote });
  assert(await run.run());
  assert.equal(run.view().phase, 'checking');
  run.reopen();
});

Then('本版检查员应收到独立于公开稿的说明及对应的前版意见', function (this: SpecWorld) {
  const run = fixture(this);
  const context = run.context();
  const pending = run.engine.pending(run.room, run.task).find(work => work.kind === 'check');
  assert(pending);
  const materials = deliveryCheckMaterials(context, pending);
  assert(materials);
  const projected = checkModelInput(materials, true);
  const previous = context.intents.find(work => work.kind === 'check' && work.criteriaResults)!;
  const revision = context.candidate!.revision;
  assert.notEqual(revision, monthlyOriginal.get(this)!.revision);
  assert.deepEqual(projected.candidate, { revision, text: monthlyBody, summary: monthlySummary });
  assert.partialDeepStrictEqual(projected, { reviewHandoff: { candidateRevision: revision, notes: monthlyRevisionNote,
    previousRevision: monthlyOriginal.get(this)!.revision, previousFindings: previous.criteriaResults!.filter(item => item.status !== 'passed') } });
  assert.deepEqual(publicationIds(context), []);
});

When('独立核检通过这版月报', async function (this: SpecWorld) {
  const run = fixture(this);
  run.response = request => {
    assert.equal(request.kind, 'check');
    assert.partialDeepStrictEqual(request.context.reviewHandoff, { notes: monthlyRevisionNote,
      candidateRevision: run.context().candidate!.revision, previousRevision: monthlyOriginal.get(this)!.revision });
    assert.deepEqual((request.context.artifacts as typeof monthlyFiles).map(({ name, content }) => ({ name, content })), monthlyFiles);
    return modelResponse({ type: 'check', criteriaResults: (request.context.requirements as AcceptanceCriterion[])
      .map(({ id }) => ({ criterionId: id, status: 'passed' })) });
  };
  assert(await run.run());
});

Then('群聊应显示业务摘要并交付原正文及两个原附件', async function (this: SpecWorld) {
  const run = fixture(this);
  const context = run.context();
  assert.equal(context.outcome, 'complete');
  const original = monthlyOriginal.get(this)!;
  assert.deepEqual(publicationIds(context), original.artifactIds);
  const service = new WebService(run.config, run.path!, run.adapter);
  const db = new DatabaseSync(run.path!);
  try {
    // Restore an older host's output event, saved before private review fields were removed from the room projection.
    db.prepare('INSERT INTO web_rooms(id,title,createdAt) VALUES(?,?,?)').run(run.room, '月报验收', run.now);
    const output = { type: 'deliver', text: monthlyBody, summary: monthlySummary, artifactIds: original.artifactIds, reviewNotes: monthlyRevisionNote };
    db.prepare('INSERT INTO web_events(roomId,taskId,workId,agentId,at,kind,title,detail) VALUES(?,?,?,?,?,?,?,?)')
      .run(run.room, run.task, context.candidate!.workId!, context.owner, run.now, 'output', '返回执行结果', JSON.stringify(output));
    const room = service.snapshot(run.room);
    const final = room.messages.filter(message => message.kind === 'final');
    assert.equal(final.length, 1);
    assert.partialDeepStrictEqual(final[0], { text: monthlySummary, detailText: monthlyBody, artifactIds: original.artifactIds });
    const log = room.events.find(event => event.kind === 'output' && event.workId === context.candidate!.workId);
    assert(log);
    assert.equal(JSON.parse(log.detail).summary, monthlySummary);
    assert(!JSON.stringify(room).includes(monthlyRevisionNote));
  } finally {
    db.close();
    await service.close();
  }
});

async function rewriteMonthlySummary(world: SpecWorld, summary: string, editorResponse: object) {
  const run = fixture(world);
  run.response = ({ context }) => {
    if (context.draft) return editorResponse instanceof Response ? editorResponse : modelResponse(editorResponse);
    return modelResponse({ type: 'deliver', text: monthlyBody, summary, reviewNotes: '内部交接：原附件均可复用。',
      artifactIds: (context.candidate as Candidate).artifactIds });
  };
  assert(await run.run());
}

When('主笔在返工摘要的「{word}」写入月报的核检处理过程', async function (this: SpecWorld, position: string) {
  const summary = position === '开头' ? monthlyRevisionNote + monthlySummary : monthlySummary + monthlyRevisionNote;
  await rewriteMonthlySummary(this, summary, { summary: monthlySummary });
});

Then('本次摘要纠正应从公开稿件提炼业务结论并保留原正文和附件', function (this: SpecWorld) {
  const run = fixture(this);
  const edit = run.requests.at(-1)!;
  assert.deepEqual(Object.keys(edit.context).sort(), ['draft', 'userInputs']);
  assert.deepEqual(edit.context.userInputs, [monthlyRequest]);
  assert.equal(edit.messages.length, 2);
  const draft = JSON.stringify(edit.context.draft);
  assert(draft.includes(JSON.stringify(monthlyBody)));
  for (const file of monthlyFiles) assert(draft.includes(file.name) && draft.includes(file.content));
  for (const note of [monthlyRevisionNote, monthlyFinding, privateNotes, '内部交接：原附件均可复用。']) {
    assert(!JSON.stringify(edit.context).includes(note), '摘要纠正请求只包含定稿和用户要求');
  }
  assert.equal(run.context().usage.retries, 1);
  assert.equal(run.view().phase, 'checking');
  assert.deepEqual(publicationIds(run.context()), []);
  assert.partialDeepStrictEqual(run.context().candidate, { text: monthlyBody, summary: monthlySummary,
    artifactIds: monthlyOriginal.get(this)!.artifactIds });
});

When('摘要纠正返回「{word}」', async function (this: SpecWorld, result: string) {
  const replies: Record<string, object> = {
    夹带附件改写: { summary: monthlySummary, artifacts: [{ name: '统计口径.md', content: '未经确认的统计口径。' }] },
    要求调用工具: { type: 'invokeSkill', name: 'system.readArtifact', inputs: { artifactId: monthlyOriginal.get(this)!.artifactIds[0] } },
    编辑服务故障: new Response(null, { status: 503 }),
  };
  const reply = replies[result];
  assert(reply);
  await rewriteMonthlySummary(this, monthlyRevisionNote, reply);
  assert(fixture(this).requests.at(-1)!.context.draft, '纠正器应在隔离请求中返回该结果');
});

Then('检查员应收到未被改写的完整候选并可因原摘要退回', async function (this: SpecWorld) {
  const run = fixture(this);
  const candidate = run.context().candidate!;
  assert.equal(run.view().phase, 'checking');
  assert.deepEqual(candidate.artifactIds, monthlyOriginal.get(this)!.artifactIds);
  run.response = request => {
    assert.equal(request.kind, 'check');
    assert.deepEqual(request.context.candidate, { revision: candidate.revision, text: monthlyBody, summary: monthlyRevisionNote });
    assert.deepEqual((request.context.artifacts as typeof monthlyFiles).map(({ name, content }) => ({ name, content })), monthlyFiles);
    return modelResponse({ type: 'check', criteriaResults: (request.context.requirements as AcceptanceCriterion[]).map(({ id }) =>
      id.endsWith(':publication') ? { criterionId: id, status: 'failed', reason: monthlyFinding } : { criterionId: id, status: 'passed' }) });
  };
  assert(await run.run());
  const context = run.context();
  assert.equal(context.outcome, 'partial');
  assert.deepEqual(publicationIds(context), []);
  assert(!context.intents.some(work => work.localOperations?.length));
  assert(context.intents.filter(work => work.kind === 'check').at(-1)?.criteriaResults?.some(item => item.status === 'failed' && item.reason === monthlyFinding));
});

When('主笔写成长攻略且编辑请求返回「{word}」', async function (this: SpecWorld, reply: string) {
  const run = fixture(this);
  const draftBody = reply === '转场概览' ? travelDraftWithOverview : reply === '短数字日程表' ? shortNumericDraft
    : reply === '补齐独立转场时长' ? separateTransitDraft
    : ['集中时效提示', '保留时效标注'].includes(reply) ? estimatedTravelDraft
    : ['固定日程', '丢失日程', '行前错站'].includes(reply) ? travelDraftWithTable : travelDraft;
  if (reply === '修订替换') {
    run.response = () => modelResponse({ type: 'deliver', text: privateNotes, artifactIds: [], artifacts: [{ name: 'guide.md', content: privateNotes }] });
    assert(await run.run());
    await rejectPublication(run, '请用面向旅客的攻略替换内部草稿。');
  }
  const previous = run.context().candidate;
  run.response = ({ context }) => {
    if (!('draft' in context)) return modelResponse({ type: 'deliver', text: '三人行程', artifactIds: [], artifacts: [{ name: 'guide.md', content: draftBody,
      ...(previous ? { replacesArtifactId: previous.artifactIds[0] } : {}), ...(reply === '短数字日程表' ? { sourceItems: null } : {}) }] });
    assert.equal(run.context().candidate?.revision, previous?.revision);
    if (reply === '接口失败') return new Response('{"error":{"code":"service_unavailable"}}', { status: 503 });
    if (reply === '新增审计') return modelResponse({ text: '三人行程', summary: '行程已列出。', content: '## 公开审计\n汇总了成员工作。' });
    if (reply === '缺转场时间') return modelResponse({ text: '三人行程', summary: '同一条路线。', content: travelEdit.replace('约 2 小时', '') });
    if (['固定日程', '转场概览', '短数字日程表', '保留时效标注', '补齐独立转场时长'].includes(reply)) return modelResponse(itineraryEdit);
    if (reply === '集中时效提示') return modelResponse({ ...itineraryEdit, assumptions: allEstimates });
    if (reply === '行前错站') return modelResponse({ ...itineraryEdit, preparation: [{ ...itineraryEdit.preparation[0], anchors: [{ day: 5, item: '戴高乐机场' }] }] });
    if (reply === '丢失日程') return modelResponse({ text: '三人行程', summary: '同一条路线。', content: itineraryFixtureTable.replace('上午参观景点', '上午在酒店') });
    return modelResponse(reply === '编辑稿' || reply === '修订替换'
      ? { text: '三人行程', summary: '行程已列出。', content: travelEdit }
      : { type: 'invokeSkill', name: 'system.readArtifact', inputs: { artifactId: 'notes.md' } });
  };
  assert(await run.run());
});

Then('编辑请求只带原始要求和待编辑稿，系统提交「{word}」等待独立核检', function (this: SpecWorld, expected: string) {
  const run = fixture(this);
  const owners = run.requests.filter(request => request.kind === 'owner');
  const replacing = expected === '替换稿';
  assert.equal(owners.length, replacing ? 3 : 2);
  const edit = owners.at(-1)!;
  assert.equal(edit.messages.length, 2);
  assert.deepEqual(Object.keys(edit.context).sort(), ['draft', 'userInputs']);
  assert.deepEqual(edit.context.userInputs, [travelRequest]);
  assert.deepEqual((edit.context.draft as { transferDays: number[] }).transferDays, [5]);
  assert(!JSON.stringify(edit.messages).includes(privateNotes));
  assert.equal(run.view().phase, 'checking');
  assert(!run.context().intents.some(work => work.localOperations?.length));
  assert.deepEqual(publicationIds(run.context()), []);
  const candidate = run.context().candidate!;
  const selected = run.context().artifacts.filter(a => candidate.artifactIds.includes(a.id));
  const expectedContent: Record<string, string> = {
    原稿: travelDraft, 编辑稿: travelEdit, 替换稿: travelEdit,
    固定稿: renderedItinerary, 保留日程稿: travelDraftWithTable, 数字日程稿: renderedItinerary.replace(itineraryFixtureTable, numericItineraryTable),
    保留时效稿: renderedItinerary.replace(itineraryFixtureTable, estimatedItineraryTable),
    合并时效稿: renderedItinerary.replace(itineraryEdit.assumptions, allEstimates)
      .replace(itineraryFixtureTable, estimatedItineraryTable.replace('约 2 小时（估算）', '约 2 小时')),
    带用时稿: renderedItinerary.replace(itineraryFixtureTable, `${timetableWithoutTravelTime}\n\n**车上耗时** D5 2 小时`),
  };
  assert.deepEqual(selected.map(a => a.content), [expectedContent[expected]]);
  if (['固定稿', '保留日程稿', '数字日程稿', '保留时效稿', '合并时效稿', '带用时稿'].includes(expected)) {
    const draft = edit.context.draft as { content: string; dailySchedule: string };
    const expectedTable = expected === '数字日程稿' ? numericItineraryTable : expected === '带用时稿' ? timetableWithoutTravelTime
      : ['保留时效稿', '合并时效稿'].includes(expected) ? estimatedItineraryTable : itineraryFixtureTable;
    assert.equal(draft.dailySchedule, expectedTable);
    assert(draft.content.includes('[[SQUAD_DAILY_SCHEDULE]]'));
  }
  if (replacing) assert.equal(run.context().artifacts.find(a => a.id === selected[0]!.replacesArtifactId)?.content, privateNotes);
});

When('主笔提交带有中间材料引用的合成稿', async function (this: SpecWorld) {
  const run = fixture(this);
  const artifactIds = run.context().discussion!.results.flatMap(result => result.artifactIds);
  run.response = request => {
    assert.match(request.messages[0]!.content, /lead with what accomplishes the actual user goal/i);
    return modelResponse({ type: 'deliver', text: combined, summary: '已整理甲乙发现。', artifactIds, artifacts: [guide] });
  };
  assert(await run.run());
});

Then('群聊应等待独立核检，核检可查读后台成员材料', function (this: SpecWorld) {
  const run = fixture(this);
  const work = run.engine.pending(run.room, run.task).find(item => item.kind === 'check')!;
  assert.equal(run.view().phase, 'checking');
  assert.deepEqual(publicationIds(run.context()), []);
  assert.equal((work.payload.reviewRecords as unknown[]).length, 2);
});

When('核检员放弃错误调用并在收尾时再次要求使用工具', async function (this: SpecWorld) {
  const run = fixture(this);
  const replies = [{ type: 'invokeSkill', name: '', inputs: {} }, { type: 'unrepairable' },
    { type: 'web_search', query: '继续搜索' }];
  const adapter = new OpenAICompatibleAdapter(run.config, { clock: () => run.now, transport: async () => {
    assert(replies.length, '核检不应发出更多请求');
    return modelResponse(replies.shift());
  } });
  assert(await new WorkRunner(run.engine, adapter, () => run.now).runOne(run.room, run.task));
  assert.equal(replies.length, 0);
});

Then('应为当前成稿保存未核实判定并在后台保留同一版本和文件', function (this: SpecWorld) {
  const context = fixture(this).context();
  const work = context.intents.find(item => item.kind === 'check')!;
  const candidate = context.candidate!;
  assert.equal((work.payload.candidate as { revision: string }).revision, candidate.revision);
  assert.deepEqual(work.criteriaResults?.map(item => item.criterionId), candidate.acceptance!.criteria.map(item => item.id));
  assert(work.criteriaResults!.every(item => item.status === 'unverified' && item.reason.includes('invokeSkill')));
  assert.deepEqual(publicationIds(context), []);
  assert.equal(candidate.text, combined);
  assert(context.artifacts.some(item => candidate.artifactIds.includes(item.id) && item.content === guide.content));
});

When('独立核检确认当前成稿通过', async function (this: SpecWorld) {
  const run = fixture(this);
  run.response = request => {
    assert.equal(request.kind, 'check');
    assert.equal((request.context.candidate as { summary: string }).summary, '已整理甲乙发现。');
    assert.deepEqual((request.context.artifacts as { name: string }[]).map(item => item.name), [guide.name]);
    assert.match(request.messages[0]!.content, /checking the exact candidate before publication/);
    return modelResponse({ type: 'check', criteriaResults: (request.context.requirements as { id: string }[])
      .map(({ id }) => ({ criterionId: id, status: 'passed' })) });
  };
  assert(await run.run());
});

Then('核检应确认成员成果、方向和关键交付，次要问题不阻止发布', function (this: SpecWorld) {
  const run = fixture(this);
  const request = run.requests.find(entry => entry.kind === 'check');
  assert(request);
  const prompt = request.messages[0]!.content;
  assert.match(prompt, /check the actual user goal and every key deliverable/i);
  assert.match(prompt, /intended source and version/i);
  assert.match(prompt, /inspect individual figures, values, or excerpts only if explicitly requested/i);
  assert.match(prompt, /if the candidate and source index establish these essentials, return the judgment directly/i);
  assert.match(prompt, /let minor wording, layout and repetition pass/i);
  assert.match(prompt, /require public attribution only when the raw user inputs explicitly request/i);
  assert.doesNotMatch(prompt, /recompute nights and disclosed budget totals/i);
  const sources = request.context.sourceIndex as { kind: string; contribution?: { member: string; usable: boolean } }[];
  assert.deepEqual(sources.filter(source => source.kind === 'review').map(source => source.contribution),
    run.context().discussion!.results.map(result => ({ member: result.target, usable: true })));
  assert(!JSON.stringify(request.context).includes(privateNotes), '核检先收到可确认成员的索引');
});

Then('核检应依据原始输入和宿主判据复核，保留原判据标识', function (this: SpecWorld) {
  const run = fixture(this);
  const check = run.requests.find(entry => entry.kind === 'check');
  assert(check);
  const requirements = check.context.requirements as AcceptanceCriterion[];
  const saved = run.context().candidate!.acceptance!.criteria;
  assert.deepEqual(requirements.map(item => item.id), saved.map(item => item.id));
  const generated = saved.find(item => item.text === mapIntent().acceptanceCriteria[0]);
  const user = (check.context.rawInputs as { id: string; text: string }[]).find(item => item.text === '分别核对甲乙两份公开资料并汇总成稿');
  assert(generated && user);
  const projected = requirements.find(item => item.id === generated.id)!;
  assert.equal(projected.text, '', '核检请求不带解析器自行添加的成本和风险判据文字');
  assert(projected.sources.some(source => source.id === user.id));
  assert.deepEqual(requirements.find(item => item.id.endsWith(':publication')), saved.find(item => item.id.endsWith(':publication')));
});

Then('群聊只发布该版本的合成稿，原始成员材料与执行过程仍可追溯', function (this: SpecWorld) {
  const run = fixture(this);
  const context = run.context();
  assert.equal(context.outcome, 'complete');
  const selected = new Set(publicationIds(context));
  assert.deepEqual(context.artifacts.filter(item => selected.has(item.id)).map(({ name, content }) => ({ name, content })), [guide]);
  assert(context.discussion!.results.every(result => result.answer === privateNotes));
  assert(!context.messages.some(message => (message.detailText ?? message.text).includes(privateNotes)));
});

When('首稿被核检退回且主笔以「{word}」在正文和摘要写入处理过程', async function (this: SpecWorld, prefix: string) {
  const run = fixture(this);
  const deliver = { type: 'deliver', text: combined, summary: '已整理甲乙发现。', artifactIds: [], artifacts: [guide] };
  run.response = () => modelResponse({ ...deliver, artifacts: [{ ...guide, content: `${privateNotes}\n\n${guide.content}` }] });
  assert(await run.run());
  await rejectPublication(run, '附件开头含有内部执行过程。');
  run.response = request => {
    assert.equal(request.context.publicationRevision, true);
    const repair = request.messages.some(message => message.role === 'user' && message.content.includes('"type":"model_output_validation_error"'));
    const publicFields = prefix === '核检回复'
      ? { text: '已按核检意见修订并重新提交攻略。', summary: '已删除开头那句合稿过程记录。' }
      : { text: '修订稿已按发布核检意见改好。', summary: '内部执行记录已从正文和摘要中删除。' };
    return modelResponse(repair ? deliver : { ...deliver, ...publicFields });
  };
  assert(await run.run());
});

Then('主笔应按字段重写公开正文和摘要，改好的完整稿仍待核检', function (this: SpecWorld) {
  const run = fixture(this);
  const last = run.requests.at(-1)!;
  const repair = last.messages.find(message => message.role === 'user' && message.content.includes('"type":"model_output_validation_error"'));
  assert(repair, '重新生成请求应包含出错字段');
  assert.deepEqual(JSON.parse(repair.content).invalidFields, ['text', 'summary']);
  assert.equal(run.view().phase, 'checking');
  assert.deepEqual(publicationIds(run.context()), []);
  assert.equal(run.context().candidate?.text, combined);
  assert.equal(run.context().candidate?.summary, '已整理甲乙发现。');
  assert.equal(run.context().usage.retries, 1);
});

Given('启用协作成稿核检且当前候选正文含成员分工和执行记录', function (this: SpecWorld) {
  const run = new CollaborativePublicationModel();
  models.set(this, run);
  run.submit(privateNotes);
});

When('核检指出当前稿件包含内部执行过程', function (this: SpecWorld) {
  const run = model(this);
  assert(run.review(run.claimCheck(), false).ok);
});

Then('原稿和核检意见应保留在后台并安排主笔修订', function (this: SpecWorld) {
  const run = model(this);
  run.assertPrivate();
  assert.match(String(run.pending('owner')[0]!.payload.previousBlocker), /删除后台执行记录/);
});

Then('修订请求应包含当前候选和已保存的成员原件', function (this: SpecWorld) {
  model(this).assertRevisionHasMaterials();
});

When('主笔交回修订稿且旧核检结果迟到', function (this: SpecWorld) {
  const run = model(this);
  const old = run.context.intents.find(item => item.kind === 'check')!;
  run.submit(combined);
  assert(!run.review(old, true).ok);
  run.assertPrivate();
});

Then('只有针对新版本的通过结果能够发布修订稿', function (this: SpecWorld) {
  const run = model(this);
  assert(run.review(run.claimCheck(), true).ok);
  run.assertFinal(combined);
});

When('核检在「{word}」下结束', function (this: SpecWorld, result: string) {
  const run = model(this);
  const work = run.claimCheck();
  if (result === '核检工作丢失') assert(run.send({ type: 'SETTLE', intentId: work.id, attempt: work.attempt }).ok);
  else if (result === '用户停止') assert(run.send({ type: 'STOP' }).ok);
  else {
    assert.equal(result, '修订后仍未通过');
    assert(run.review(work, false).ok);
    run.submit(privateNotes);
    assert(run.review(run.claimCheck(), false).ok);
  }
});

Then('前台应说明核检尚未通过，后台应保留候选和记录', function (this: SpecWorld) {
  const run = model(this);
  run.assertPrivate();
  assert.notEqual(run.context.outcome, 'complete');
  assert.match(run.context.messages.at(-1)!.text, /尚未通过发布核检/);
  assert(run.context.candidate && run.context.resilience?.frozen);
});

Given('协作成稿需要核检且用户所要求的实际验证还未完成', function (this: SpecWorld) {
  const run = new CollaborativePublicationModel(true);
  models.set(this, run);
  run.submit(combined);
});

When('核检员称所有判据通过', function (this: SpecWorld) {
  const run = model(this);
  assert(run.review(run.claimCheck(), true).ok);
});

Then('群聊应提示尚未通过发布核检，保留后台候选和记录', function (this: SpecWorld) {
  const run = model(this);
  run.assertPrivate();
  assert.equal(run.context.candidate?.deliveryIssue?.code, 'CHECK_VERIFICATION_UNCONFIRMED');
  assert.match(run.context.messages.at(-1)!.text, /尚未通过发布核检/);
});
