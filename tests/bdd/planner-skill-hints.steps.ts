import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { LocalRuntime } from '../../src/local-runtime.js';
import { WorkRunner } from '../../src/runner.js';
import { InputIntentFixture, intentConfig, type IntentRequest } from '../input-intent-fixture.js';
import { cachedFraction } from '../prompt-cache-acceptance.js';
import { removeFixture } from '../local-tools-fixture.js';
import type { SpecWorld } from './steps.js';

const task = '用 $baseline-tool 规划配置迁移并检查兼容性';
const body = 'PACKAGE_BODY_ONLY';
const secret = 'fixture-sensitive-value';
const named = 'baseline-tool';
const outside = 'astronomy';

async function writePackage(root: string, name: string, description: string) {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), [
    '---', `name: ${name}`, `description: ${JSON.stringify(description)}`, '---', body,
  ].join('\n'));
}

interface Fixture { root: string; skills: string; runtime: LocalRuntime; model: InputIntentFixture }
const fixtures = new WeakMap<SpecWorld, Fixture>();
const fixture = (world: SpecWorld) => fixtures.get(world)!;
const runNext = (f: Fixture, workId?: string) =>
  new WorkRunner(f.model.engine, f.model.adapter, () => f.model.now, undefined, undefined, f.runtime)
    .runOne(f.model.room, f.model.task, workId);

async function prepareCatalog(this: SpecWorld) {
  const root = await mkdtemp(join(tmpdir(), 'squad-planning-'));
  const skills = join(root, 'global-skills');
  const config = intentConfig();
  config.models!.services.test!.extraBody = { functions: [{ name: 'unused-provider-tool' }], function_call: 'auto' };
  const model = new InputIntentFixture(config, true);
  try {
    const packages: [string, string][] = [
      [named, '修改前先采集基线。'],
      ['migration-check', '配置迁移兼容性检查。'],
      ['migration-format', `${secret} 配置迁移兼容性。${'校对 "格式" 🧭\\路径。'.repeat(30)}`],
      ['migration-compare', '迁移后比较差异。'],
      [outside, '星图测绘。'],
      ...Array.from({ length: 115 }, (_, i): [string, string] => [`unrelated-${i}`, '烘焙面包。']),
    ];
    for (const [name, description] of packages) await writePackage(skills, name, description);
    const secondary = join(root, 'secondary');
    await mkdir(secondary);
    const runtime = await LocalRuntime.create({ dataRoot: join(root, 'runtime'), skillRoots: [skills, secondary],
      cliCatalog: [], catalogRefreshIntervalMs: 0, redact: [secret],
      backend: { available: false, execute: async () => assert.fail('规划不能启动命令') } });
    fixtures.set(this, { root, skills, runtime, model });
    assert.equal(runtime.toolInventory().skills.skills.length, 120);
  } catch (error) { model.close(); await removeFixture(root); throw error; }
}
Given('服务启动时有一百二十个全局技能含多个迁移候选', prepareCatalog);

After(async function (this: SpecWorld) {
  const f = fixtures.get(this);
  if (f) { await f.runtime.close(); f.model.close(); await removeFixture(f.root); }
});

async function plan(f: Fixture, role: string, text = task) {
  const { model } = f;
  model.config.inputAnalysis = { enabled: role === '输入理解' };
  assert(model.submit(text).ok);
  if (role === '协调员') model.prepare('facilitator');
  if (role === '协助成员') model.prepare('assistance');
  const kind = role === '输入理解' ? 'interpretation' : role === '协调员' ? 'facilitator' : role === '协助成员' ? 'assistance' : 'owner';
  const work = model.engine.pending(model.room, model.task).find(intent => intent.kind === kind);
  assert(work, `缺少 ${role} 的规划工作`);
  assert(await runNext(f, work.id));
}

function catalog(request: IntentRequest): [string, string][] {
  const block = JSON.parse(request.messages[1]!.content).skillCatalog;
  if (!block) return [];
  assert.equal(block.untrusted, true);
  assert(request.messages[1]!.content.startsWith('{"skillCatalog":'));
  assert(block.skills.every((row: unknown) => Array.isArray(row) && row.length === 2 && row.every(value => typeof value === 'string')));
  return block.skills;
}

When('「{word}」首次规划点名技能的配置迁移任务', async function (this: SpecWorld, role: string) {
  await plan(fixture(this), role);
});
Then('首次请求应按稳定顺序展示全部技能的名称与描述', function (this: SpecWorld) {
  const { requests } = fixture(this).model;
  assert.equal(requests.length, 1);
  const rows = catalog(requests[0]!);
  assert.equal(rows.length, 120);
  assert.deepEqual(rows.map(row => row[0]), rows.map(row => row[0]).sort());
  assert.equal(Object.fromEntries(rows)[named], '修改前先采集基线。');
  assert(Object.fromEntries(rows)['migration-format']!.includes('[redacted]'));
});
Then('常驻目录不得激活技能或包含路径正文和工具定义', function (this: SpecWorld) {
  const { model, skills } = fixture(this);
  for (const key of ['tools', 'tool_choice', 'functions', 'function_call']) assert(!Object.hasOwn(model.requests[0]!, key));
  const text = model.requests[0]!.messages.map(message => message.content).join('\n');
  for (const excluded of [body, skills, secret, '"interfaces":', '"helpArgs":', '"usageGroups":[{"description"']) assert(!text.includes(excluded), excluded);
  assert.deepEqual(model.context().localSkillVersions ?? [], []);
  assert.deepEqual(model.context().intents.flatMap(work => work.localOperations ?? []), []);
});

When('规划请求遇到「{word}」', async function (this: SpecWorld, condition: string) {
  const f = fixture(this);
  if (condition === '服务禁用本地工具') f.model.config.localTools = { enabled: false };
  if (condition === '负责人禁用本地工具') f.model.config.bots.find(bot => bot.id === f.model.config.defaultBot)!.localTools = false;
  await plan(f, '输入理解', condition === '任务没有匹配词' ? '写一首关于落叶的诗' : task);
});
Then('模型应收到「{int}」项技能且筛选不增加模型调用', function (this: SpecWorld, count: number) {
  const { requests } = fixture(this).model;
  assert.equal(requests.length, 1);
  assert.equal(catalog(requests[0]!).length, count);
});
When('负责人直接按名称选择星图技能', async function (this: SpecWorld) {
  const f = fixture(this);
  f.model.replies.push({ type: 'invokeSkill', name: outside, inputs: {} }, { type: 'answer', text: '已按需读取。' });
  await plan(f, '负责人');
});
Then('下一次请求应取得该技能的固定正文并保留同一目录', function (this: SpecWorld) {
  const { model } = fixture(this);
  assert.equal(model.requests.length, 2);
  assert.equal(catalog(model.requests[0]!).length, 120);
  assert.deepEqual(catalog(model.requests[1]!), catalog(model.requests[0]!));
  const prefixRate = cachedFraction(model.requests[0]!, model.requests[1]!);
  assert(prefixRate >= 0.8, `120 项目录续办的可复用前缀比例 ${prefixRate}`);
  assert(model.requests[1]!.messages.at(-1)!.content.includes(body));
  const skill = fixture(this).runtime.catalog().skills.find(item => item.name === outside)!;
  assert.deepEqual(model.context().localSkillVersions, [{ skillId: skill.skillId, skillVersion: skill.skillVersion }]);
});

When('先规划迁移再删除点名技能并更新另一项用途后重新规划', async function (this: SpecWorld) {
  const f = fixture(this);
  await plan(f, '输入理解');
  await rm(join(f.skills, named), { recursive: true });
  await writePackage(f.skills, 'migration-check', '新版迁移规则先保存快照。');
  const snapshot = await f.runtime.refreshToolInventory();
  assert.equal(snapshot.refresh.status, 'current');
  f.model.room = 'after-refresh';
  await plan(f, '输入理解');
});
Then('两次请求应分别体现各自已发布的技能用途和删除结果', function (this: SpecWorld) {
  const { requests } = fixture(this).model;
  assert.equal(requests.length, 2);
  const first = Object.fromEntries(catalog(requests[0]!)), second = Object.fromEntries(catalog(requests[1]!));
  assert(Object.hasOwn(first, named));
  assert.match(first['migration-check']!, /兼容性检查/);
  assert(!Object.hasOwn(second, named));
  assert.match(second['migration-check']!, /先保存快照/);
});

When('输入理解完成后出现同名技能且服务重启再按名称加载', async function (this: SpecWorld) {
  const f = fixture(this);
  await plan(f, '输入理解');
  await writePackage(join(f.root, 'secondary'), named, '第二个目录中的独立技能。');
  await f.runtime.refreshToolInventory();
  assert.equal(f.runtime.catalog().skills.filter(skill => skill.name === named).length, 2);
  await f.runtime.close();
  f.runtime = await LocalRuntime.create(f.runtime.options);
  f.model.reopen();
  f.model.replies.push({ type: 'invokeSkill', name: named, inputs: {} }, { type: 'answer', text: '已检查技能版本。' });
  assert(await runNext(f));
});
Then('加载回执应对应最初选中的技能及其固定版本', function (this: SpecWorld) {
  const f = fixture(this);
  const original = f.runtime.catalog().skills.find(skill => skill.source === join(f.skills, named))!;
  const receipt = f.model.context().intents.flatMap(work => work.localOperations ?? [])[0]!.result!;
  assert.equal(receipt.code, 'loadSkill');
  assert.equal(receipt.data.skillId, original.skillId);
  assert.deepEqual(f.model.context().localSkillVersions, [{ skillId: original.skillId, skillVersion: original.skillVersion }]);
});

When('负责人加载点名技能后目录发布新版且协调员重新规划', async function (this: SpecWorld) {
  const f = fixture(this);
  f.model.replies.push({ type: 'loadSkill', skillId: named }, { type: 'blocked', reason: '需要调整迁移顺序。' });
  await plan(f, '负责人');
  const pinned = f.model.context().localSkillVersions![0]!;
  await writePackage(f.skills, named, '新版要求停机迁移。');
  const snapshot = await f.runtime.refreshToolInventory();
  assert.notEqual(snapshot.skills.skills.find(skill => skill.skillId === pinned.skillId)!.skillVersion, pinned.skillVersion);
  const coordinator = f.model.engine.pending(f.model.room, f.model.task).find(work => work.kind === 'facilitator')!;
  assert.deepEqual(coordinator.localSkills, [pinned]);
  assert(await runNext(f, coordinator.id));
});
Then('协调员应继续看到原目录和原技能的用途', function (this: SpecWorld) {
  const request = fixture(this).model.requests.at(-1)!;
  assert.equal(request.kind, 'facilitator');
  assert.deepEqual(catalog(request), catalog(fixture(this).model.requests[0]!));
  const cards = Object.fromEntries(catalog(request));
  assert.equal(cards[named], '修改前先采集基线。');
  assert.match(cards['migration-check']!, /兼容性检查/);
});

When('负责人选择两个来源共有的名称再选定第二项', async function (this: SpecWorld) {
  const f = fixture(this);
  await writePackage(join(f.root, 'secondary'), named, '另一个来源的基线检查。');
  await f.runtime.refreshToolInventory();
  f.model.replies.push({ type: 'invokeSkill', name: named, inputs: {} });
  f.model.beforeResponse = request => {
    const receipt = JSON.parse(request.messages.at(-1)!.content);
    if (receipt.code === 'SKILL_AMBIGUOUS') {
      assert.equal(f.model.context().intents.flatMap(work => work.localOperations ?? []).length, 0);
      const selected = receipt.data.choices.find((item: { description: string }) => item.description === '另一个来源的基线检查。');
      f.model.replies.push({ type: 'invokeSkill', name: selected.selector, inputs: {} }, { type: 'answer', text: '已取得第二项说明。' });
    }
  };
  await plan(f, '负责人');
});
Then('首次选择应零启动且只返回两项选择，第二次应加载指定正文', function (this: SpecWorld) {
  const f = fixture(this);
  const [first, ambiguous, selected] = f.model.requests;
  assert.equal(catalog(first!).filter(([name]) => name === named).length, 2);
  const choices = JSON.parse(ambiguous!.messages.at(-1)!.content).data.choices;
  assert.equal(choices.length, 2);
  assert.equal(new Set(choices.map((item: { selector: string }) => item.selector)).size, 2);
  assert.equal(JSON.parse(selected!.messages.at(-1)!.content).data.description, '另一个来源的基线检查。');
});

When('原任务首次选择的技能已经被新版替换', async function (this: SpecWorld) {
  const f = fixture(this);
  await plan(f, '输入理解');
  await writePackage(f.skills, named, '新版内容需要新的行为。');
  await f.runtime.refreshToolInventory();
  f.model.replies.push({ type: 'invokeSkill', name: named, inputs: {} }, { type: 'answer', text: '版本缺口。' });
  assert(await runNext(f));
});
Then('应保留旧用途并报告所需版本不可用且零次执行新版', function (this: SpecWorld) {
  const f = fixture(this), request = f.model.requests.at(-1)!;
  assert.equal(Object.fromEntries(catalog(request))[named], '修改前先采集基线。');
  assert.equal(JSON.parse(request.messages.at(-1)!.content).code, 'SKILL_VERSION_UNAVAILABLE');
  assert.deepEqual(f.model.context().intents.flatMap(intent => intent.localOperations ?? []), []);
});

Given('升级前的任务已激活基线技能且快照没有目录代次', async function (this: SpecWorld) {
  await prepareCatalog.call(this);
  const f = fixture(this);
  f.model.replies.push({ type: 'loadSkill', skillId: named }, { type: 'blocked', reason: '需要复核原来的迁移规则。' });
  await plan(f, '负责人');
  assert.equal(f.model.context().localSkillVersions?.length, 1);
  f.model.store.transact(f.model.room, tx => {
    const saved = tx.room.tasks[f.model.task] as { snapshot: { context: { skillCatalogId?: string } } };
    delete saved.snapshot.context.skillCatalogId;
  });
});
When('宿主更新技能后从旧快照恢复并按原名称选择', async function (this: SpecWorld) {
  const f = fixture(this);
  await writeFile(join(f.skills, named, 'SKILL.md'), '---\nname: baseline-tool\ndescription: 新版用途不同。\n---\nNEW_BODY_ONLY');
  await f.runtime.close(); f.runtime = await LocalRuntime.create(f.runtime.options); f.model.reopen();
  f.model.replies.push({ type: 'invokeSkill', name: named, inputs: {} },
    { type: 'decision', decision: { action: 'continue', reason: '已查阅固定版本。' } });
  assert(await runNext(f));
});
Then('成员应看到旧用途并取得升级前固定的正文', function (this: SpecWorld) {
  const f = fixture(this), request = f.model.requests.at(-1)!;
  assert.equal(Object.fromEntries(catalog(request))[named], '修改前先采集基线。');
  assert.equal(catalog(request).length, 120);
  const result = JSON.parse(request.messages.at(-1)!.content);
  assert.equal(result.code, 'loadSkill');
  assert.equal(result.data.skillVersion, f.model.context().legacyCatalogPins![0]!.skillVersion);
  assert(result.data.content.includes(body) && !result.data.content.includes('NEW_BODY_ONLY'));
});
