import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { CliCatalogEntry } from '../../src/cli-catalog.js';
import { LocalRuntime } from '../../src/local-runtime.js';
import { OpenAICompatibleAdapter } from '../../src/model-adapter.js';
import type { PlanningDiscovery } from '../../src/planning-tool-discovery.js';
import type { TaskContext } from '../../src/types.js';
import { WebService } from '../../src/web/service.js';
import { fixtureCheck, fixtureWorkInput } from '../delivery-protocol-fixture.js';
import { hostUntil } from '../host-approval-fixture.js';
import { parsedIntent } from '../input-intent-fixture.js';
import { localConfig, removeFixture, writeSkill } from '../local-tools-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

const goal = '读取网页档案并从扫描件提取文字';
const skill = 'scan-workflow';
const catalog: CliCatalogEntry[] = [
  { command: 'read-web', execution: 'sandbox', description: '在沙箱中读取网页档案的本地副本', helpArgs: ['--fixture-help-only'] },
  { command: 'unknown-bin', execution: 'host', description: '已在有效 PATH 发现可执行命令；用途资料未知。' },
  { command: 'z-ocr', execution: 'host', description: '从扫描件中提取文字' },
  { command: 'a-unrelated', execution: 'host', description: '用于文书档案存档的实用工具，整理目录格式并维护备份，其中包括从文本提取流水编号' },
  { command: 'yuque', description: '读取知识库文档', domains: ['yuque.example'],
    discovery: [{ execution: 'sandbox', path: '/private/sandbox/yuque' }, { execution: 'host', path: '/private/host/yuque' }] },
];
interface Request { messages: { role: string; content: string }[] }
interface Fixture {
  root: string; runtime: LocalRuntime; service: WebService; room: string; task?: string;
  requests: Request[]; status: { executions: number }; disabledSkills?: boolean;
  firstRequestAt: Promise<number>;
  waitForSkill?: Promise<void>; releaseSkill?: () => void;
}

const fixtures = new WeakMap<SpecWorld, Fixture>();
const fixture = (world: SpecWorld) => fixtures.get(world)!;
const context = (f: Fixture) => f.service.engine.view(f.room, f.task!)!.context;
const blocks = (request: Request) => request.messages.filter(message => message.role === 'user').map(message => JSON.parse(message.content));
const kind = (request: Request) => /executing (\w+) work/.exec(request.messages[0]!.content)?.[1];
const planning = (request: Request): (PlanningDiscovery & { type: string; untrusted: boolean }) | undefined =>
  blocks(request).find(block => block.type === 'planning_discovery');

async function setup(world: SpecWorld, entries = catalog, sandbox = true, analysis = true, localTools = true): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'squad-intent-discovery-'));
  const requests: Request[] = [];
  let recordFirstRequest!: (at: number) => void;
  const firstRequestAt = new Promise<number>(resolve => { recordFirstRequest = resolve; });
  const status = { executions: 0 };
  try {
    const skills = join(root, 'skills');
    await writeSkill(skills, skill, '读取网页档案并从扫描件提取文字的流程');
    const runtime = await LocalRuntime.create({ dataRoot: join(root, 'runtime'), skillRoots: [skills], cliCatalog: entries,
      catalogRefreshIntervalMs: 0, backend: { available: sandbox, async execute() {
        status.executions++;
        throw new Error('自动工具发现不应启动命令');
      } } });
    try {
      const config = localConfig();
      config.inputAnalysis = { enabled: analysis };
      config.localTools = { enabled: localTools };
      const adapter = new OpenAICompatibleAdapter(config, { transport: async (_url, init) => {
        const request = JSON.parse(String(init?.body)) as Request;
        requests.push(request);
        if (requests.length === 1) recordFirstRequest(performance.now());
        const data = fixtureWorkInput(request).context;
        const output = kind(request) === 'interpretation'
          ? { type: 'interpretation', spec: parsedIntent('request', { objective: (data.input as { rawText: string }).rawText,
            constraints: [], expectedOutputs: [], acceptanceCriteria: [] }) }
          : { type: 'answer', text: '已提交档案处理方案' };
        return modelResponse(output);
      } });
      const service = new WebService(config, join(root, 'team.sqlite'), {
        execute: (work, signal, scope) => work.kind === 'check' ? Promise.resolve(fixtureCheck(work.payload.candidate)) : adapter.execute(work, signal, scope),
      }, undefined, false, runtime);
      try {
        await service.ready();
        const f: Fixture = { root, runtime, service, room: service.createRoom().id, requests, status, firstRequestAt };
        fixtures.set(world, f);
        return f;
      } catch (error) { await service.close(); throw error; }
    } catch(error) { await runtime.close(); throw error; }
  } catch (error) { await rm(root, { recursive: true, force: true }); throw error; }
}

function submit(f: Fixture, text = goal, useDirectGoal = false) {
  const result = f.service.submit(f.room, { id: 'discovery-input', text,
    ...(useDirectGoal ? { goal: { text, constraints: [], criteria: [], requiredArtifacts: 0 } } : {}) });
  assert(result.ok && result.taskId);
  f.task = result.taskId;
}

function waitFor(f: Fixture, predicate: (data: TaskContext) => boolean) {
  return hostUntil(() => context(f), predicate);
}
function complete(f: Fixture) { return waitFor(f, data => data.outcome !== null); }
function firstThree(request: Request) {
  const plan = planning(request);
  assert(plan, 'The first model request should carry the planned tool observations');
  assert.equal(plan.untrusted, true);
  assert.equal(plan.metadataOnly, true);
  assert.equal(plan.executionAuthority, false);
  assert.equal(plan.sandbox.candidates[0]?.command, 'read-web');
  assert.equal(plan.hostSkills.candidates[0]?.name, skill);
  assert.equal(plan.hostCli.candidates[0]?.command, 'z-ocr');
  return plan;
}
function holdCatalog(f: Fixture) {
  const read = f.runtime.skillCatalog.bind(f.runtime);
  let started!: () => void;
  f.waitForSkill = new Promise(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { f.releaseSkill = resolve; });
  f.runtime.skillCatalog = async id => { started(); await gate; return read(id); };
}

Given('沙箱和宿主安装了不同用途的工具且全局技能与目标相关', async function (this: SpecWorld) { await setup(this); });
When('用户要求读取网页档案并从扫描件提取文字', async function (this: SpecWorld) {
  const f = fixture(this);
  submit(f);
  await complete(f);
});
Then('首次输入理解请求应同时获得适用的沙箱工具宿主技能和宿主命令', function (this: SpecWorld) {
  const first = fixture(this).requests[0]!;
  assert.equal(kind(first), 'interpretation');
  firstThree(first);
});
Then('该次发现不得增加模型轮次、本地执行意图或审批', function (this: SpecWorld) {
  const f = fixture(this), snapshot = context(f);
  assert.deepEqual(f.requests.map(kind), ['interpretation', 'owner']);
  assert.deepEqual(snapshot.intents.flatMap(work => work.localOperations ?? []), []);
  assert.equal(snapshot.usage.ordinary, 2);
  assert.equal(f.service.snapshot(f.room).hostApprovals?.length ?? 0, 0);
  assert.equal(f.status.executions, 0);
});
When('用户用「{word}」提出读取网页档案并从扫描件提取文字', async function (this: SpecWorld, mode: string) {
  const f = fixture(this);
  submit(f, goal, mode === '简单任务直接规划');
  await complete(f);
});
Then('负责人首次请求应收到三路候选且技能目录保持原前缀', function (this: SpecWorld) {
  const f = fixture(this), owner = f.requests.find(r => kind(r) === 'owner')!;
  firstThree(owner);
  assert(owner.messages[1]!.content.startsWith('{"skillCatalog":'));
  assert.deepEqual(blocks(owner)[0]!.skillCatalog.skills, [[skill, '读取网页档案并从扫描件提取文字的流程']]);
  const interpretation = f.requests.find(r => kind(r) === 'interpretation');
  if (interpretation) {
    assert.deepEqual(blocks(interpretation)[0]!.skillCatalog, blocks(owner)[0]!.skillCatalog);
    assert.equal(context(f).inputAnalyses?.[0]?.spec?.objective, goal);
  }
});
Given('宿主目录有中文扫描件工具、相关度较低的工具和用途未知的命令', async function (this: SpecWorld) { await setup(this); });
When('用户点名已登记命令并要求从扫描件提取文字', async function (this: SpecWorld) {
  const f = fixture(this);
  submit(f, '使用 unknown-bin 检查安装，并从扫描件提取文字。');
  await complete(f);
});
Then('宿主候选应优先展示点名命令且保留正确的 BM25 相关性顺序', function (this: SpecWorld) {
  const host = planning(fixture(this).requests[0]!)!.hostCli;
  assert.deepEqual(host.candidates.map(candidate => candidate.command), ['unknown-bin', 'z-ocr', 'a-unrelated']);
  assert(host.candidates.every(candidate => candidate.installation === 'unknown'));
});
Given('三路可用工具中「{word}」无法提供候选', async function (this: SpecWorld, lane: string) {
  const f = await setup(this, catalog, lane !== '沙箱不可用');
  if (lane === '宿主技能超时') { f.disabledSkills = true; holdCatalog(f); }
});
When('用户提交档案处理请求并等待首轮召回结束', { timeout: 15_000 }, async function (this: SpecWorld) {
  const f = fixture(this), submittedAt = performance.now();
  submit(f);
  if (f.disabledSkills) {
    const elapsed = await f.firstRequestAt - submittedAt;
    assert(elapsed >= 9_950, `Tool discovery ended before its 10-second budget: ${Math.round(elapsed)} ms`);
    f.releaseSkill?.();
  }
  await complete(f);
});
Then('该路应标明不可用且其他两路候选仍出现在首轮', function (this: SpecWorld) {
  const f = fixture(this), plan = planning(f.requests[0]!)!;
  assert.equal(plan.hostCli.candidates[0]?.command, 'z-ocr');
  if (f.disabledSkills) {
    assert.deepEqual(plan.hostSkills, { status: 'unavailable', candidates: [] });
    assert.equal(plan.sandbox.candidates[0]?.command, 'read-web');
  } else {
    assert.deepEqual(plan.sandbox, { status: 'unavailable', candidates: [] });
    assert.equal(plan.hostSkills.candidates[0]?.name, skill);
  }
});
When('本地能力未授权时用户要求读取网页档案并从扫描件提取文字', async function (this: SpecWorld) {
  // Make the same request on a separate service configuration that denies local tools.
  const previous = fixture(this);
  await previous.service.close(); await previous.runtime.close(); await removeFixture(previous.root);
  fixtures.delete(this);
  const f = await setup(this, catalog, true, true, false);
  submit(f);
  await complete(f);
});
Then('输入理解应继续且模型不获得工具候选或宿主技能目录', function (this: SpecWorld) {
  const f = fixture(this);
  assert.deepEqual(f.requests.map(kind), ['interpretation', 'owner']);
  assert(f.requests.every(r => !planning(r) && !blocks(r).some(block => block.skillCatalog)));
});
Given('沙箱与宿主各有同名命令但登记的用途不同', async function (this: SpecWorld) {
  await setup(this, [{ command: 'reports', description: '整理本地扫描件',
    discovery: [{ execution: 'sandbox', path: '/private/sandbox/reports' },
      { execution: 'host', path: '/private/host/reports', usage: { description: '汇总团队账簿' } }],
    helpArgs: ['--fixture-help-only'],
  }, ...catalog]);
});
When('用户要求读取两种环境各自的目标资料', async function (this: SpecWorld) {
  const f = fixture(this);
  submit(f, '通过 reports 整理本地扫描件，并汇总团队账簿与 https://yuque.example/doc/page 的内容。');
  await complete(f);
});
Then('两路候选应分别提供命令所属环境的用途并隐藏定义和路径', function (this: SpecWorld) {
  const f = fixture(this), first = f.requests[0]!, plan = planning(first)!;
  assert.deepEqual(plan.sandbox.candidates[0], { command: 'reports', description: '整理本地扫描件', installation: 'found' });
  assert.deepEqual(plan.hostCli.candidates[0], { command: 'reports', description: '汇总团队账簿', installation: 'found' });
  assert(plan.hostCli.candidates.some(candidate => candidate.command === 'yuque'));
  assert(!plan.sandbox.candidates.some(candidate => candidate.command === 'yuque'));
  const bytes = Buffer.byteLength(JSON.stringify(plan));
  assert(bytes <= 2048);
  for (const excluded of ['/private/', '--fixture-help-only', 'helpArgs', 'scripts/run.mjs']) assert(!JSON.stringify(plan).includes(excluded));
});
Given('三路可用工具中宿主技能暂未返回', async function (this: SpecWorld) { holdCatalog(await setup(this)); });
When('宿主技能在首轮召回开始一秒后返回', async function (this: SpecWorld) {
  const f = fixture(this);
  submit(f);
  await f.waitForSkill;
  await delay(1_000);
  f.releaseSkill?.();
  await complete(f);
});
When('用户在工具发现完成前停止任务', async function (this: SpecWorld) {
  const f = fixture(this);
  submit(f);
  await f.waitForSkill;
  f.service.stop(f.room, f.task!, 'stop-before-discovery');
  f.releaseSkill?.();
  await waitFor(f, data => data.stopped);
});
Then('系统不得发送该次意图分析的模型请求', async function (this: SpecWorld) {
  const f = fixture(this);
  await waitFor(f, data => data.intents.every(work => work.status !== 'inflight'));
  assert.deepEqual(f.requests, []);
  assert.equal(f.status.executions, 0);
});

After(async function (this: SpecWorld) {
  const f = fixtures.get(this);
  if (!f) return;
  f.releaseSkill?.();
  try { await f.service.close(); } finally {
    try { await f.runtime.close(); } finally { await removeFixture(f.root); }
  }
});
