import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { AcceptanceCriterion, CriterionJudgment } from '../../src/delivery-acceptance.js';
import type { Artifact, Candidate } from '../../src/types.js';
import { publicationIds } from '../../src/task/delivery.js';
import { InputIntentFixture, intentConfig, type IntentRequest } from '../input-intent-fixture.js';
import { mapIntent } from '../map-reduce-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

const goal = '请汇总两份班次通知，摘要说明生效日，附件说明末班车时刻。';
const changeRequest = '请在附录列出改动。';
const summaryChangeRequest = '请在摘要中列出本次改动。';
const scope = `只修摘要和时刻表中的说明，保留原来的票价。${changeRequest}`;
const continueButton = '继续执行当前任务';
const cancelAppendix = '这次取消原先要求的变更附录，其余要求照旧。';
const title = '夜间班次调整';
const fare = '票价维持 2 元。';
const date = '7 月 1 日生效（来源：运营公告第 12 号）。';
const changeSummary = `已按核检意见修订：补入生效日期和末班车时刻。${date}`;
const time = '末班车 22:40 发车（来源：夏季时刻表第 3 页）。';
const appendix = '\n\n## 附录：变更说明\n摘要补入生效日期，时刻表补入末班车发车时间。';
const file = '夜间时刻表.md';
const beforeSummary = '班次已有安排。已按原文核对修订：候选版仍待补入生效日。';
const fileLog = '本版更正：候选版没有时刻。本版补充：时刻需主笔下轮补齐。';
const beforeBody = `# ${title}\n\n${fare}\n\n${fileLog}`;
const afterBody = `# ${title}\n\n${fare}\n\n${time}`;
const firstIssue = '正文标题应写清夜间班次。';
const wrongDate = '7 月 2 日生效。';
const dateIssue = '摘要的生效日期与运营公告不符，请按公告原件改正。';
const summaryIssue = '摘要第二句写了主笔返工经过，应换成通告的生效日期和来源。';
const fileIssue = `${file} 末段没有给出可核对的末班时间，应据成员时刻表原件补实。`;
const summaryRequirement = '摘要说明生效日';
const fileRequirement = '附件说明末班车时刻';

type UserInput = { id: string; text: string };
type Handoff = { candidateRevision: string; criteriaResults: CriterionJudgment[]; userInputs?: UserInput[] };

function wantsAppendix(inputs: string[]) {
  const instruction = [...inputs].reverse().find(text => text.includes(changeRequest) || text === cancelAppendix);
  return instruction?.includes(changeRequest) === true;
}
const runs = new WeakMap<SpecWorld, InputIntentFixture>();
const runFor = (world: SpecWorld) => runs.get(world)!;
const lastOwner = (run: InputIntentFixture) => run.requests.filter(item => item.kind === 'owner').at(-1)!;
const lastCheck = (run: InputIntentFixture) => run.context().intents.filter(work => work.kind === 'check' && work.criteriaResults).at(-1)!;
const checkRequirements = (request: IntentRequest) => request.context.requirements as AcceptanceCriterion[];

async function draft(world: SpecWorld, additionalRequest = '') {
  const run = new InputIntentFixture({ ...intentConfig({ ordinary: 40, checks: 6 }), deliveryReport: 'summary', reviewCollaborativeDelivery: true }, true);
  runs.set(world, run);
  const text = goal + additionalRequest;
  assert(run.submit(text, { goal: { text, constraints: [], criteria: [summaryRequirement, fileRequirement], requiredArtifacts: 1 } }).ok);
  run.response = ({ kind, context }) => {
    if (kind === 'interpretation') return modelResponse({ type: 'interpretation', spec: { ...mapIntent(), objective: goal } });
    if (kind === 'owner') return modelResponse({ type: 'deliver', text: '班次安排', summary: beforeSummary,
      artifactIds: [], artifacts: [{ name: file, content: beforeBody }] });
    const partition = context.partition as { id: string } | undefined;
    const fact = partition?.id === 'alpha' ? date : time;
    return modelResponse({ type: 'answer', status: 'success', text: partition ? '详见随附原件。' : '已汇总两项材料。',
      ...(partition ? { artifacts: [{ name: `${partition.id}.md`, content: fact }] } : {}) });
  };
  for (const kind of ['interpretation', 'assistance', 'assistance', 'discussionSummary', 'owner']) {
    assert(await run.run());
    assert.equal(run.requests.at(-1)?.kind, kind);
  }
  assert.equal(run.view().phase, 'checking');
  return run;
}

async function reviewFields(run: InputIntentFixture) {
  run.response = request => {
    const source = (request.context.rawInputs as { id: string; text: string }[]).find(input => input.text.includes(goal))!;
    return modelResponse({ type: 'check', criteriaResults: checkRequirements(request).map(({ id, text }) =>
      text === summaryRequirement ? { criterionId: id, status: 'failed', reason: summaryIssue, source: { id: source.id, quote: summaryRequirement } }
        : text === fileRequirement ? { criterionId: id, status: 'unverified', reason: fileIssue, source: { id: source.id, quote: fileRequirement } }
          : { criterionId: id, status: 'passed' }) });
  };
  assert(await run.run());
  const findings = lastCheck(run).criteriaResults!;
  assert.deepEqual(findings.filter(item => item.status !== 'passed').map(item => item.reason), [summaryIssue, fileIssue]);
}

// Script only the provider. Each edit requires its own bound finding, verbatim citation and saved member source in the actual request.
function revisedDelivery(request: IntentRequest) {
  const { context } = request;
  const candidate = context.candidate as Candidate;
  const handoff = context.publicationReviewHandoff as Handoff | undefined;
  const artifacts = context.artifacts as Artifact[];
  const original = artifacts.find(item => candidate.artifactIds.includes(item.id))!;
  const supportedEdit = (requirement: string, problem: string, memberFile: string) => {
    const id = candidate.acceptance!.criteria.find(criterion => criterion.text === requirement)!.id;
    const boundFinding = handoff && handoff.candidateRevision === candidate.revision && handoff.criteriaResults.some(item =>
      item.criterionId === id && item.status !== 'passed' && item.reason === problem && item.source?.id && item.source.quote === requirement);
    return boundFinding ? artifacts.find(item => item.name === memberFile)?.content : undefined;
  };
  const summary = supportedEdit(summaryRequirement, candidate.summary === wrongDate ? dateIssue : summaryIssue, 'alpha.md') ?? candidate.summary;
  const departure = supportedEdit(fileRequirement, fileIssue, 'beta.md');
  const inputs = [...(context.inputIntents as { rawText: string }[]).map(input => input.rawText),
    ...(handoff?.userInputs ?? []).map(input => input.text)];
  const body = original.content.replace(appendix, '');
  const content = (departure ? body.replace(fileLog, departure) : body) + (wantsAppendix(inputs) ? appendix : '');
  return { type: 'deliver', text: title, summary: summary === date && inputs.some(input => input.includes(summaryChangeRequest)) ? changeSummary : summary,
    artifactIds: content === original.content ? [original.id] : [],
    ...(content === original.content ? {} : { artifacts: [{ name: original.name, replacesArtifactId: original.id, content }] }) };
}

function revise(request: IntentRequest) {
  return modelResponse(revisedDelivery(request));
}

async function acceptCorrected(run: InputIntentFixture) {
  const candidate = run.context().candidate!;
  const checked = (lastCheck(run).payload.candidate as Candidate).revision;
  assert.notEqual(candidate.revision, checked);
  assert.equal(run.view().phase, 'checking');
  assert.deepEqual(publicationIds(run.context()), []);
  run.response = request => {
    const reviewed = request.context.candidate as Candidate;
    const instructions = (request.context.rawInputs as UserInput[]).map(input => input.text);
    const reports = request.context.artifacts as Artifact[];
    const expectedSummary = instructions.some(input => input.includes(summaryChangeRequest)) ? changeSummary : date;
    const valid = reviewed.text === title && reviewed.summary === expectedSummary && reports.length === 1 && reports[0]!.name === file
      && reports[0]!.content === afterBody + (wantsAppendix(instructions) ? appendix : '');
    return modelResponse({ type: 'check', criteriaResults: checkRequirements(request).map(({ id }) =>
      valid ? { criterionId: id, status: 'passed' } : { criterionId: id, status: 'failed', reason: '摘要或正式附件中的问题尚未落实。' }) });
  };
  assert(await run.run());
  assert.equal((lastCheck(run).payload.candidate as Candidate).revision, candidate.revision);
  assert.equal(run.context().outcome, 'complete');
  assert.deepEqual(publicationIds(run.context()), candidate.artifactIds);
}

async function blockedAfterAutomaticRevision(world: SpecWorld) {
  const run = await draft(world);
  run.response = request => modelResponse({ type: 'check', criteriaResults: checkRequirements(request).map(({ id }) => id.endsWith(':publication')
    ? { criterionId: id, status: 'failed', reason: firstIssue } : { criterionId: id, status: 'passed' }) });
  assert(await run.run());
  run.response = ({ context }) => modelResponse({ type: 'deliver', text: title, summary: beforeSummary, artifactIds: (context.candidate as Candidate).artifactIds });
  assert(await run.run());
  assert.equal(lastOwner(run).context.publicationRevision, true);
  await reviewFields(run);
  assert.equal(run.context().outcome, 'partial');
  return run;
}

Given('同一协作稿已自动修订一次且最近核检仍指出正式稿有实质缺口', async function (this: SpecWorld) {
  await blockedAfterAutomaticRevision(this);
});

When('用户补充修订范围并继续这份协作稿', async function (this: SpecWorld) {
  const run = runFor(this);
  assert(run.event({ type: 'CONTINUE', text: scope }).ok);
  run.response = request => {
    const diagnostic = request.messages.find(message => message.role === 'user' && message.content.includes('"model_output_validation_error"'));
    if (diagnostic) return revise(request);
    return modelResponse({ type: 'deliver', text: '已按核检意见修订并重新提交。', summary: beforeSummary,
      artifactIds: (request.context.candidate as Candidate).artifactIds });
  };
  assert(await run.run());
});

Then('主笔应收到当前候选、最近实质意见、用户范围和同目标成员原件', function (this: SpecWorld) {
  const run = runFor(this);
  const owner = lastOwner(run);
  const check = lastCheck(run);
  const candidate = check.payload.candidate as Candidate;
  const diagnostic = owner.messages.find(message => message.role === 'user' && message.content.includes('"model_output_validation_error"'));
  assert(diagnostic, '人工继续后，主笔收到同一核检回复开头的纠正');
  assert.deepEqual(JSON.parse(diagnostic.content).invalidFields, ['text']);
  const message = run.context().messages.find(item => item.author === 'user' && item.text === scope)!;
  assert.partialDeepStrictEqual(owner.context.publicationReviewHandoff, { candidateRevision: candidate.revision,
    criteriaResults: check.criteriaResults, userInputs: [{ id: message.id, text: scope }] });
  assert.partialDeepStrictEqual(owner.context.candidate, candidate);
  const files = owner.context.artifacts as Artifact[];
  assert(files.some(item => candidate.artifactIds.includes(item.id) && item.name === file && item.content === beforeBody));
  assert(files.some(item => item.name === 'alpha.md' && item.content === date));
  assert(files.some(item => item.name === 'beta.md' && item.content === time));
  assert.match(owner.messages[0]!.content, /publicationReviewHandoff/);
});

Then('独立核检应收到用户的修订范围并确认新版本才可发布', async function (this: SpecWorld) {
  const run = runFor(this);
  await acceptCorrected(run);
  const message = run.context().messages.find(item => item.author === 'user' && item.text === scope);
  assert(message);
  const { rawInputs } = run.requests.at(-1)!.context;
  assert((rawInputs as { id: string; text: string }[]).some(input => input.id === message.id && input.text === scope));
});


Given('前次用户明确指定修订附录且该稿因另一项实质意见被退回', async function (this: SpecWorld) {
  const run = await blockedAfterAutomaticRevision(this);
  assert(run.event({ type: 'CONTINUE', text: scope }).ok);
  run.response = request => modelResponse({ ...revisedDelivery(request), summary: wrongDate });
  assert(await run.run());
  const candidate = run.context().candidate!;
  assert.equal(candidate.summary, wrongDate);
  assert.equal(run.context().artifacts.find(item => candidate.artifactIds.includes(item.id))?.content, afterBody + appendix);
  run.response = request => {
    const source = (request.context.rawInputs as UserInput[]).find(input => input.text.includes(goal))!;
    return modelResponse({ type: 'check', criteriaResults: checkRequirements(request).map(({ id, text }) => text === summaryRequirement
      ? { criterionId: id, status: 'failed', reason: dateIssue, source: { id: source.id, quote: summaryRequirement } }
      : { criterionId: id, status: 'passed' }) });
  };
  assert(await run.run());
  assert.equal(run.context().outcome, 'partial');
  assert.deepEqual(publicationIds(run.context()), []);
});

When('用户再次返工时「{word}」', async function (this: SpecWorld, action: string) {
  const run = runFor(this);
  assert(run.event({ type: 'CONTINUE', text: action === '只点击继续' ? continueButton : cancelAppendix }).ok);
  run.response = revise;
  assert(await run.run());
});

Then('本次主笔和核检均能按「{word}」核对修订范围并发布新稿', async function (this: SpecWorld, requirement: string) {
  const run = runFor(this);
  const keepAppendix = requirement === '上次明确的附录要求';
  const texts = [scope, keepAppendix ? continueButton : cancelAppendix];
  const receipts = run.context().messages.filter(item => item.author === 'user' && texts.includes(item.text)).map(({ id, text }) => ({ id, text }));
  assert.deepEqual(receipts.map(input => input.text), texts);
  const owner = lastOwner(run);
  assert(owner.messages[0]!.content.includes('publicationReviewHandoff.userInputs'), '主笔应按交接中真实用户消息的顺序修订');
  const handoff = owner.context.publicationReviewHandoff as Handoff;
  assert.deepEqual(handoff.userInputs, receipts);
  assert.deepEqual(handoff.criteriaResults.filter(item => item.status !== 'passed').map(item => item.reason), [dateIssue]);
  await acceptCorrected(run);
  const check = run.requests.at(-1)!;
  assert(/later explicit scope changes/i.test(check.messages[0]!.content), '独立核检应按用户最后明确修改的范围核对成稿');
  const inputs = check.context.rawInputs as UserInput[];
  assert.deepEqual(inputs.filter(input => texts.includes(input.text)), receipts);
  const context = run.context();
  const published = context.artifacts.filter(item => publicationIds(context)?.includes(item.id));
  assert.deepEqual(published.map(item => item.content), [afterBody + (keepAppendix ? appendix : '')]);
});

Given('主笔收到用户对修订记录的要求「{word}」', async function (this: SpecWorld, request: string) {
  const requests: Record<string, string> = { 未要求: '', 在附录列出改动: changeRequest, 在摘要列出改动: summaryChangeRequest };
  assert(Object.hasOwn(requests, request));
  await draft(this, requests[request]);
});

When('主笔按核检意见修订并提交成稿', async function (this: SpecWorld) {
  const run = runFor(this);
  await reviewFields(run);
  run.response = revise;
  assert(await run.run());
  await acceptCorrected(run);
});

Then('公开稿应「{word}」且保留事实和必要来源', function (this: SpecWorld, expected: string) {
  const run = runFor(this);
  const owners = run.requests.filter(item => item.kind === 'owner');
  for (const request of owners) assert(/explicitly requests?[^.]*change (?:log|list|notes)/i.test(request.messages[0]!.content),
    '首稿和修订请求都应允许用户明确要求的变更说明');
  assert.match(owners.at(-1)!.messages[0]!.content, /publicationReviewHandoff/);
  const check = run.requests.filter(item => item.kind === 'check').at(-1)!;
  const prompt = check.messages[0]!.content;
  assert(/file name|filename/i.test(prompt), '核检意见应定位附件和段落');
  assert(/change notes explicitly requested/i.test(prompt), '独立核检应认可用户明确要求的修订记录');
  const context = run.context();
  const published = context.artifacts.filter(item => publicationIds(context)?.includes(item.id));
  assert.equal(context.candidate?.text, title);
  const expectedSummary = expected === '在指定摘要保留修订记录' ? changeSummary : date;
  assert.equal(context.candidate?.summary, expectedSummary);
  assert.equal(context.messages.filter(message => message.kind === 'final').at(-1)?.text, expectedSummary);
  assert.deepEqual(published.map(item => [item.name, item.content]), [[file, afterBody + (expected === '在指定附录保留修订记录' ? appendix : '')]]);
  assert.equal(context.artifacts.find(item => item.id === published[0]?.replacesArtifactId)?.content, beforeBody);
});

After(function (this: SpecWorld) { runs.get(this)?.close(); });
