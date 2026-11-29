import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { LocalRuntime } from '../../src/local-runtime.js';
import { WorkRunner } from '../../src/runner.js';
import { InputIntentFixture, type IntentRequest } from '../input-intent-fixture.js';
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

Given('服务启动时有一百二十个全局技能含多个迁移候选', async function (this: SpecWorld) {
  const root = await mkdtemp(join(tmpdir(), 'squad-planning-'));
  const skills = join(root, 'global-skills');
  const model = new InputIntentFixture();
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
});

After(async function (this: SpecWorld) {
  const f = fixtures.get(this);
  if (f) { await f.runtime.close(); f.model.close(); await removeFixture(f.root); }
});

async function plan(f: Fixture, role: string, text = task) {
  const { model } = f;
  model.config.inputAnalysis = { enabled: role === '输入理解' };
  assert(model.submit(text).ok);
  if (role === '协调员') model.prepare('facilitator');
  const kind = role === '输入理解' ? 'interpretation' : role === '协调员' ? 'facilitator' : 'owner';
  const work = model.engine.pending(model.room, model.task).find(intent => intent.kind === kind);
  assert(work, `缺少 ${role} 的规划工作`);
  assert(await runNext(f, work.id));
}

function hintMessage(request: IntentRequest) {
  return request.messages.find(message => message.role === 'user' && JSON.parse(message.content).type === 'planning_skill_hints');
}

function hints(request: IntentRequest) {
  const message = hintMessage(request);
  assert(message, '首轮规划必须收到技能摘要');
  const block = JSON.parse(message.content);
  assert.equal(block.untrusted, true);
  return Object.fromEntries(Object.values(block.bySkillId)) as Record<string, string>;
}

When('「{word}」首次规划点名技能的配置迁移任务', async function (this: SpecWorld, role: string) {
  await plan(fixture(this), role);
});
Then('首轮请求应优先展示点名技能并包含迁移前的基线要求', function (this: SpecWorld) {
  const { requests } = fixture(this).model;
  assert.equal(requests.length, 1);
  const cards = hints(requests[0]!);
  assert.equal(Object.keys(cards)[0], named);
  assert.match(cards[named]!, /先采集基线/);
  assert(Object.hasOwn(cards, 'migration-check') && Object.hasOwn(cards, 'migration-format'));
});
Then('最多三条摘要连同序列化包装应在三百字节内', function (this: SpecWorld) {
  const request = fixture(this).model.requests[0]!;
  assert.equal(Object.keys(hints(request)).length, 3);
  const text = hintMessage(request)!.content;
  assert(Buffer.byteLength(text) <= 300);
  assert(text.includes('…') && text.includes('[redacted]') && !text.includes(secret) && !text.includes('\uFFFD'));
  this.attach(JSON.stringify({ catalogSize: 120, hints: Object.keys(hints(request)).length, bytes: Buffer.byteLength(text) }), 'application/json');
});
Then('规划摘要不得激活技能或包含正文路径和无关技能', function (this: SpecWorld) {
  const { model, skills } = fixture(this);
  const text = model.requests[0]!.messages.map(message => message.content).join('\n');
  for (const excluded of [body, skills, outside, 'unrelated-114']) assert(!text.includes(excluded));
  assert.deepEqual(model.context().localSkillVersions ?? [], []);
  assert.deepEqual(model.context().intents.flatMap(work => work.localOperations ?? []), []);
});

When('规划请求遇到「{word}」', async function (this: SpecWorld, condition: string) {
  const f = fixture(this);
  if (condition === '服务禁用本地工具') f.model.config.localTools = { enabled: false };
  if (condition === '负责人禁用本地工具') f.model.config.bots.find(bot => bot.id === f.model.config.defaultBot)!.localTools = false;
  await plan(f, '输入理解', condition === '任务没有匹配词' ? '写一首关于落叶的诗' : task);
});
Then('实际规划请求应省去技能摘要且没有为筛选追加模型调用', function (this: SpecWorld) {
  const { requests } = fixture(this).model;
  assert.equal(requests.length, 1);
  assert.equal(hintMessage(requests[0]!), undefined);
});

When('负责人规划迁移后按名称查找并加载一项未入选的技能', async function (this: SpecWorld) {
  const f = fixture(this);
  f.model.replies.push({ type: 'listSkills', query: outside }, { type: 'loadSkill', skillId: outside },
    { type: 'answer', text: '已按需读取。' });
  await plan(f, '负责人');
});
Then('后续请求应取得该技能的固定版本正文且不重复自动附加首轮摘要', function (this: SpecWorld) {
  const { model } = fixture(this);
  assert.equal(model.requests.length, 3);
  assert(!Object.hasOwn(hints(model.requests[0]!), outside));
  assert.equal(hintMessage(model.requests[1]!), undefined);
  assert.equal(hintMessage(model.requests[2]!), undefined);
  assert(model.requests[2]!.messages.some(message => message.content.includes(body)));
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
  const first = hints(requests[0]!), second = hints(requests[1]!);
  assert(Object.hasOwn(first, named));
  assert.match(first['migration-check']!, /兼容性检查/);
  assert(!Object.hasOwn(second, named));
  assert.match(second['migration-check']!, /先保存快照/);
});

When('输入理解选出点名技能后出现同名技能且负责人按原摘要标识加载', async function (this: SpecWorld) {
  const f = fixture(this);
  await plan(f, '输入理解');
  const originalId = Object.keys(JSON.parse(hintMessage(f.model.requests[0]!)!.content).bySkillId)[0];
  await writePackage(join(f.root, 'secondary'), named, '第二个目录中的独立技能。');
  await f.runtime.refreshToolInventory();
  assert.equal(f.runtime.catalog().skills.filter(skill => skill.name === named).length, 2);
  f.model.replies.push({ type: 'loadSkill', skillId: originalId }, { type: 'answer', text: '已检查技能版本。' });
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
Then('协调员的规划摘要应省略已固定旧版的条目并保留其他迁移候选', function (this: SpecWorld) {
  const request = fixture(this).model.requests.at(-1)!;
  assert.equal(request.kind, 'facilitator');
  const cards = hints(request);
  assert(!Object.hasOwn(cards, named), '已固定旧版，不能用同 ID 的新版说明参与重规划');
  assert.match(cards['migration-check']!, /兼容性检查/);
});
