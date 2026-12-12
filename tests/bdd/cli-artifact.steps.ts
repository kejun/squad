import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { artifactDocument } from '../../web/src/detail-document.js';
import { assertFileConclusion, CliArtifactContinuation, fileConclusion, page, pageHash, pageName } from '../cli-artifact-model-fixture.js';
import { InputIntentFixture, intentConfig, parsedIntent } from '../input-intent-fixture.js';
import { LocalFixture } from '../local-tools-fixture.js';
import type { SpecWorld } from './steps.js';

const fixtures = new WeakMap<SpecWorld, LocalFixture>();
const fileRequests = new WeakMap<SpecWorld, { fixture: InputIntentFixture; files: string[]; text: string }>();
const continuations = new WeakMap<SpecWorld, CliArtifactContinuation>();
const pathCorrections = new WeakMap<SpecWorld, { path: string; started: number; artifacts: number }>();
const copyReport = { executable: 'node', args: ['-e', 'require("node:fs").copyFileSync(".tmp/source.md","report.md")'] };
const script = `const fs = require('node:fs');
const heading = fs.readFileSync('share.md', 'utf8').trim().slice(2);
fs.writeFileSync(process.argv[1], '<!DOCTYPE html>\\n<html lang="zh"><title>' + heading + '</title><h1 id="team">' + heading + '</h1></html>\\n');`;
const convert = (body = script) => ({ type: 'runCli', executable: 'node', args: ['-e', body, pageName], artifactPath: pageName });

After(async function (this: SpecWorld) {
  await fixtures.get(this)?.close();
  fixtures.delete(this);
  fileRequests.get(this)?.fixture.close();
  fileRequests.delete(this);
});

Given('负责人请求将本地 Markdown 转为一个声明的网页交付文件', async function (this: SpecWorld) {
  const fixture = await LocalFixture.create('方案师', true);
  fixtures.set(this, fixture);
  await writeFile(join(fixture.source, 'share.md'), '# 团队\n');
  assert(fixture.h.event({ type: 'USER_INPUT', text: `将 share.md 转为 ${pageName}` }).ok);
});

Given('负责人有一个临时输入文件并要把结果写入普通工作区文件', async function (this: SpecWorld) {
  const f = await LocalFixture.create('方案师', true, false, { goalText: '将临时输入保存为 report.md 并附上文件' });
  fixtures.set(this, f);
  await mkdir(join(f.source, '.tmp'), { recursive: true });
  await writeFile(join(f.source, '.tmp', 'source.md'), '# 可交付的正文\n');
});

When('它将「{word}」声明为交付文件，再根据反馈改为实际输出路径', async function (this: SpecWorld, path: string) {
  const f = fixtures.get(this)!;
  f.replies.push({ type: 'invokeSkill', name: 'system.runCli', inputs: { ...copyReport, artifactPath: path } },
    { type: 'runCli', ...copyReport, artifactPath: 'report.md' }, { type: 'answer', text: '请查看文件。' });
  f.beforeModelResponse = async (_request, index) => {
    if (index === 1) pathCorrections.set(this, { path, started: f.backend.calls.length, artifacts: f.h.context().artifacts.length });
  };
  assert(await f.runner().runOne(f.h.room, f.h.task));
});

Then('在发出纠错提示前不应启动命令或登记文件', function (this: SpecWorld) {
  const f = fixtures.get(this)!;
  const observed = pathCorrections.get(this);
  assert(observed);
  assert.equal(observed.started, 0);
  assert.equal(observed.artifacts, 0);
  const feedback = JSON.parse(f.requests[1]!.messages.at(-1)!.content);
  assert.deepEqual(feedback.editableFields, ['artifactPath']);
  assert.deepEqual(feedback.currentFields, copyReport);
  assert.match(feedback.fieldRequirements['runCli.artifactPath'], /ordinary workspace-relative path/i);
  assert.match(feedback.fieldRequirements['runCli.artifactPath'], /omit/i);
  const prefix = 'Tool action input JSON Schemas: ';
  const schemas = f.requests[0]!.messages[0]!.content.split('\n').find(line => line.startsWith(prefix));
  assert(schemas);
  const field = JSON.parse(schemas.slice(prefix.length))['system.runCli'].properties.artifactPath;
  assert(new RegExp(field.not.pattern).test(observed.path));
  assert(!new RegExp(field.not.pattern).test('report.md'));
});

Then('应只运行一次原命令并交付由临时输入生成的普通文件', function (this: SpecWorld) {
  const f = fixtures.get(this)!;
  assert.equal(f.backend.calls.length, 1);
  const [saved] = f.h.context().artifacts;
  assert(saved);
  assert.equal(saved.name, 'report.md');
  assert.equal(saved.content, '# 可交付的正文\n');
  assert.deepEqual(f.h.context().candidate?.artifactIds, [saved.id]);
});

Given('负责人需要交付一份先写入临时目录的报告', async function (this: SpecWorld) {
  const f = await LocalFixture.create('方案师', true, false, { goalText: '请附上 report.md 文件' });
  fixtures.set(this, f);
});

When('它按纠错提示保留原命令参数、省略临时文件的交付声明，再将文件复制到普通路径并声明交付', async function (this: SpecWorld) {
  const f = fixtures.get(this)!;
  const generate = { type: 'runCli', executable: 'node', args: ['-e',
    'require("node:fs").writeFileSync(process.argv[1],"temporary result"); console.log("generated")', '.tmp/source.md'] };
  f.replies.push({ ...generate, artifactPath: '.tmp/source.md' }, generate,
    { type: 'runCli', ...copyReport, artifactPath: 'report.md' }, { type: 'answer', text: '报告已附上。' });
  assert(await f.runner().runOne(f.h.room, f.h.task));
});

Then('生成命令和复制命令应各运行一次，只有普通路径的文件取得产物标识并随候选稿交付', function (this: SpecWorld) {
  const f = fixtures.get(this)!;
  const feedback = JSON.parse(f.requests[1]!.messages.at(-1)!.content);
  assert.deepEqual(feedback.editableFields, ['artifactPath']);
  assert.match(feedback.fieldRequirements['runCli.artifactPath'], /separate.*copy/i);
  const [generator, copier] = f.h.context().intents.flatMap(work => work.localOperations ?? []);
  assert.equal(f.backend.calls.length, 2);
  assert.deepEqual(generator?.action, { type: 'runCli', ...feedback.currentFields });
  assert.equal(generator?.result?.data.stdout, 'generated\n');
  assert.equal(generator?.result?.data.artifact, undefined);
  const { artifacts, candidate } = f.h.context();
  assert.equal(artifacts.length, 1);
  const [file] = artifacts;
  assert.equal(file!.name, 'report.md');
  assert.equal(file!.content, 'temporary result');
  assert.equal((copier?.result?.data.artifact as { id?: string })?.id, file!.id);
  assert.deepEqual(candidate?.artifactIds, [file!.id]);
});

When('转换命令生成网页而后续模型工具请求修正仍失败', async function (this: SpecWorld) {
  const fixture = fixtures.get(this)!;
  const malformed = { type: 'runCli', executable: 'node', args: 'bad arguments' };
  fixture.replies.push(convert(), { type: 'discoverHost', commands: ['node'] }, malformed, { type: 'unrepairable' });
  assert(await fixture.runner().runOne(fixture.h.room, fixture.h.task));
});

Then('群消息应引用一个可按原文件名下载的完整网页', async function (this: SpecWorld) {
  const fixture = fixtures.get(this)!;
  const context = fixture.h.context();
  const stored = context.artifacts.find(item => item.name === pageName);
  assert(stored, 'the generated workspace file must survive the failed model request');
  const failure = context.messages.find(message => message.artifactIds?.includes(stored.id));
  assert.match(failure?.detailText ?? failure?.text ?? '', /INVALID_TOOL_REQUEST/);
  const document = artifactDocument(stored, failure!.taskId);
  assert.equal(document.name, pageName);
  assert.equal(document.content, page);
  const generated = await readFile(join(fixture.source, pageName));
  assert.equal(createHash('sha256').update(generated).digest('hex'), pageHash);
  const receipt = context.intents.flatMap(work => work.localOperations ?? []).find(op => op.action.type === 'runCli');
  assert.deepEqual(receipt?.result?.data.artifact, { id: stored.id, name: pageName, sha256: pageHash });
  const resultMessage = fixture.requests[1]?.messages.find(message => message.content.includes('local_tool_result'));
  assert.deepEqual(JSON.parse(resultMessage!.content).data.artifact, receipt?.result?.data.artifact);
  const compactReceipt = fixture.requests[2]?.messages.find(message => message.content.includes(receipt!.id));
  assert.deepEqual(JSON.parse(compactReceipt!.content).artifact, receipt?.result?.data.artifact);
});

Then('任务不应标为验收通过且转换只运行一次', function (this: SpecWorld) {
  const fixture = fixtures.get(this)!;
  assert.notEqual(fixture.h.context().outcome, 'complete');
  assert.equal(fixture.backend.calls.length, 1);
});

When('转换命令生成网页且负责人用简短结论提交交付', async function (this: SpecWorld) {
  const fixture = fixtures.get(this)!;
  fixture.replies.push(convert(), { type: 'answer', text: '网页已生成' });
  assert(await fixture.runner().runOne(fixture.h.room, fixture.h.task));
});

Then('独立检查应收到命令结算时保存的同一网页', function (this: SpecWorld) {
  const fixture = fixtures.get(this)!;
  const context = fixture.h.context();
  const stored = context.artifacts.find(item => item.name === pageName);
  assert(stored);
  assert.equal(stored.content, page);
  assert.deepEqual(context.candidate?.artifactIds, [stored.id]);
  const check = context.intents.find(work => work.kind === 'check');
  assert.deepEqual(check?.payload.artifacts, [stored]);
  assert.equal(fixture.backend.calls.length, 1);
});

const invalidEffects = {
  文件未写入: '',
  路径为链接: `require('node:fs').symlinkSync('share.md', process.argv[1]);`,
  '内容不是有效 UTF-8': `require('node:fs').writeFileSync(process.argv[1], Buffer.from([0xff]));`,
};

When('该命令遇到{string}', async function (this: SpecWorld, cause: string) {
  const fixture = fixtures.get(this)!;
  if (cause === '任务停止后收到结果') {
    const execute = fixture.backend.execute.bind(fixture.backend);
    fixture.backend.execute = async (...args) => {
      const result = await execute(...args);
      assert(fixture.h.event({ type: 'STOP' }).ok);
      return result;
    };
    fixture.replies.push(convert());
    assert(await fixture.runner().runOne(fixture.h.room, fixture.h.task));
    assert.equal(await readFile(join(fixture.source, pageName), 'utf8'), page);
    assert.equal(fixture.h.context().outcome, 'stopped');
    return;
  }
  assert(Object.hasOwn(invalidEffects, cause));
  if (cause === '文件未写入') await writeFile(join(fixture.source, pageName), '上一次的旧文件');
  fixture.replies.push(convert(invalidEffects[cause as keyof typeof invalidEffects]), { type: 'blocked', reason: '未生成可用网页' });
  assert(await fixture.runner().runOne(fixture.h.room, fixture.h.task));
  const operations = fixture.h.context().intents.flatMap(work => work.localOperations ?? []);
  assert.equal(operations[0]?.result?.code, 'CLI_ARTIFACT_UNAVAILABLE');
});

Then('群内不应出现该网页的产物入口', function (this: SpecWorld) {
  const context = fixtures.get(this)!.h.context();
  assert(!context.artifacts.some(item => item.name === pageName));
});

Given('负责人安排协助者在共享工作区处理材料', async function (this: SpecWorld) {
  const fixture = await LocalFixture.create('方案师', true);
  fixtures.set(this, fixture);
  await writeFile(join(fixture.source, 'share.md'), '# 团队\n');
  fixture.replies.push({ type: 'help', requestId: 'process-source', target: 'B',
    question: '处理项目材料', expected: '可用结果', refs: [] });
  assert(await fixture.runner().runOne(fixture.h.room, fixture.h.task));
  assert(fixture.h.engine.pending(fixture.h.room, fixture.h.task).some(work => work.kind === 'assistance' && work.target === 'B'));
});

When('协助者的获准命令生成声明的文件并提交答复', async function (this: SpecWorld) {
  const fixture = fixtures.get(this)!;
  fixture.replies.push(convert(), { type: 'answer', text: '网页已生成' });
  assert(await fixture.runner().runOne(fixture.h.room, fixture.h.task));
  assert(fixture.h.engine.flushResults(fixture.h.room, fixture.h.task));
});

Then('负责人应取得协助者原样保存的文件并可将其提交独立检查', async function (this: SpecWorld) {
  const fixture = fixtures.get(this)!;
  const context = fixture.h.context();
  const saved = context.artifacts.find(item => item.name === pageName);
  assert(saved);
  assert.equal(saved.author, 'B');
  assert.equal(saved.content, page);
  assert.deepEqual(context.assists[0]!.artifactIds, [saved.id]);
  const helper = context.intents.find(work => work.kind === 'assistance');
  const receipt = helper?.localOperations?.[0]?.result;
  assert.deepEqual(receipt?.data.artifact, { id: saved.id, name: pageName, sha256: pageHash });
  const owner = fixture.h.engine.pending(fixture.h.room, fixture.h.task).find(work => work.kind === 'owner');
  assert(owner);
  fixture.beforeModelResponse = async request => {
    const input = JSON.parse(request.messages[1]!.content);
    assert.deepEqual(input.context.artifactIds, [saved.id]);
    fixture.replies.push({ type: 'deliver', text: '网页已生成', artifactIds: input.context.artifactIds });
  };
  assert(await fixture.runner().runOne(fixture.h.room, fixture.h.task, owner.id));
  assert.deepEqual(fixture.h.context().intents.find(work => work.kind === 'check')?.payload.artifacts, [saved]);
  assert.equal(fixture.backend.calls.length, 1);
});

When('协助者的获准命令只返回正文而未写入声明的文件', async function (this: SpecWorld) {
  const fixture = fixtures.get(this)!;
  fixture.replies.push(convert("process.stdout.write(require('node:fs').readFileSync('share.md', 'utf8'));"));
  fixture.beforeModelResponse = async request => {
    const receipt = request.messages.filter(message => message.role === 'user').map(message => JSON.parse(message.content))
      .find(message => message.type === 'local_tool_result');
    if (!receipt) return;
    assert.equal(receipt.ok, true);
    assert.equal(receipt.data.artifactStatus, 'CLI_ARTIFACT_UNAVAILABLE');
    assert.equal(receipt.data.stdout, '# 团队\n');
    fixture.replies.push({ type: 'answer', text: receipt.data.stdout.trim() });
  };
  assert(await fixture.runner().runOne(fixture.h.room, fixture.h.task));
  assert(fixture.h.engine.flushResults(fixture.h.room, fixture.h.task));
});

Then('负责人应取得基于该正文的协助答复且没有虚假附件', function (this: SpecWorld) {
  const fixture = fixtures.get(this)!;
  const context = fixture.h.context();
  const owner = context.intents.find(work => work.kind === 'owner' && work.status === 'pending');
  assert.equal(owner?.payload.answer, '# 团队');
  assert.deepEqual(owner?.payload.artifactIds, []);
  assert.equal(context.assists[0]?.status, 'success');
  assert.deepEqual(context.artifacts, []);
  assert.equal(fixture.backend.calls.length, 1);
});

Given('用户直接提出{string}且主笔已准备好结论', async function (this: SpecWorld, text: string) {
  const fixture = new InputIntentFixture({ ...intentConfig(), deliveryReport: 'summary' });
  fileRequests.set(this, { fixture, files: [], text: fileConclusion });
  assert(fixture.submit(text).ok);
  assert.equal(fixture.view().phase, 'interpreting');
  fixture.replies.push({ type: 'interpretation', spec: parsedIntent('request', {
    objective: text, constraints: [], expectedOutputs: [text], acceptanceCriteria: [],
  }) });
  assert(await fixture.run());
  assert.equal(fixture.view().phase, 'running');
});

When('主笔交付结论及{string}', async function (this: SpecWorld, name: string) {
  const request = fileRequests.get(this)!;
  const automatic = name === '自动保存的长结果';
  request.files = automatic ? ['result.md'] : name === '无' ? [] : name.split('、');
  if (automatic) request.text = fileConclusion.repeat(100);
  request.fixture.replies.push({ type: 'answer', text: request.text, ...(automatic ? {} : {
    artifacts: request.files.map(file => ({ name: file, content: file.endsWith('.html') ? page : '# 可用文件' })),
  }) });
  assert(await request.fixture.run());
});

Then('群聊应以对应状态保留原结果和有效文件并{string}', function (this: SpecWorld, notice: string) {
  const { fixture, files, text } = fileRequests.get(this)!;
  assert.equal(fixture.view().phase, 'ended');
  assertFileConclusion(fixture.context(), files, notice.startsWith('说明缺少') ? notice.slice('说明缺少'.length) : undefined, text);
  assert.deepEqual(fixture.requests.map(request => request.kind), ['interpretation', 'owner']);
});

When('用户在交付前{string}', async function (this: SpecWorld, update: string) {
  const { fixture } = fileRequests.get(this)!;
  const submit = async (text: string, intent: 'decision' | 'supplement' = 'supplement', replace = false) => {
    assert(fixture.engine.submit(fixture.room, { id: `files:${++fixture.seq}`, replyToTaskId: fixture.task, intent, text,
      ...(replace ? { goal: { text, constraints: [], criteria: [], requiredArtifacts: 0 } } : {}) }).ok);
    if (fixture.view().phase === 'interpreting') {
      const input = fixture.context().inputAnalyses!.at(-1)!;
      fixture.replies.push({ type: 'interpretation', spec: parsedIntent(input.action, { objective: text, expectedOutputs: [] }) });
      assert(await fixture.run());
    }
  };
  if (update === '先指定文件名再澄清受众') await submit('请另存为 定稿.html。');
  if (update.includes('澄清')) {
    fixture.replies.push({ type: 'askUser', question: '结论是给谁看的？' });
    assert(await fixture.run());
    assert.equal(fixture.view().phase, 'waitingHuman');
    await submit('给项目组。', 'decision');
  }
  if (update === '澄清后明确改为只发正文' || update === '取消附件后要求另存为定稿.html') await submit('改为只发正文，不用附件。');
  if (update === '再说请不要附上附件') await submit('请不要附上附件。');
  if (update === '取消附件后要求另存为定稿.html') await submit('请另存为 定稿.html。');
  if (update === '取消后在同一句重新指定两份文件') await submit('保存为旧稿.md，改为只发正文，再保存为a.md和b.html。');
  if (update === '以无需文件的新目标替换旧目标') await submit('改为解释执行计划。', 'supplement', true);
});

Then('群聊应按最新要求保留正文并{string}', function (this: SpecWorld, notice: string) {
  const { fixture, text } = fileRequests.get(this)!;
  assert.equal(fixture.view().phase, 'ended');
  assertFileConclusion(fixture.context(), [], notice.startsWith('说明缺少') ? notice.slice('说明缺少'.length) : undefined, text);
});

Given('首次主笔的获准命令已保存本轮网页', function (this: SpecWorld) {
  continuations.set(this, new CliArtifactContinuation());
});

When('后继主笔在{string}下提交结论', function (this: SpecWorld, continuation: string) {
  continuations.get(this)!.submit(continuation);
});

Then('群聊应按{string}发布结论和附件且不重跑转换', function (this: SpecWorld, result: string) {
  continuations.get(this)!.verify(result);
});
