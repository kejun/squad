import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { CliCatalogEntry } from '../../src/cli-catalog.js';
import { cliEntryVersion } from '../../src/tool-inventory.js';
import { ClidexDiscoveryFixture, cliIndexEntry, indexOrigin } from '../clidex-discovery-fixture.js';
import { readRequestSchema, userMessages, type JsonSchema, type SchemaRequest } from '../model-request-schema-fixture.js';
import type { SpecWorld } from './steps.js';

const scanner = 'squad-archive-scan', scannerAlias = 'paper-digitizer', scannerPackage = '@fixture/archive-scan';
const imageCheck = 'squad-image-measure', imagePackage = '@fixture/image-measure';
const scannerPurpose = '从扫描账册提取可检索文字';
const imagePurpose = '核对彩色图片尺寸和分辨率';
const exampleUse = Array.from({ length: 3 }, (_, i) => ({ description: `示例 ${i + 1} 的扫描账册读取${'注'.repeat(208)}`,
  command: `${scanner} --page ${i + 1} sample.pdf` }));
const scannerIndex = cliIndexEntry(scanner, scannerPackage, scannerPurpose, scannerAlias, exampleUse);
const imageIndex = cliIndexEntry(imageCheck, imagePackage, imagePurpose, 'picture-dimensions',
  [{ description: '只应显示图片命令的示例', command: `${imageCheck} --width cover.png` }]);
const localPurpose = '读取本机业务账簿的现有摘要';
const sandboxPurpose = '核对沙箱中压缩包的归档格式';
const aliasGoal = `请使用 ${scannerAlias} 处理扫描账册并核对彩色图片尺寸；分别说明当前环境，最后交付报告。`;

interface CliCandidate { command: string; description: string; installation: string; descriptionSource?: string }
interface PlanningMessage {
  type: 'planning_discovery'; untrusted: boolean; metadataOnly: boolean; executionAuthority: boolean;
  hostCli: { candidates: CliCandidate[] }; sandbox: { candidates: CliCandidate[] }; hostSkills: { candidates: { name: string }[] };
}
const fixtures = new WeakMap<SpecWorld, { fixture: ClidexDiscoveryFixture; condition?: string | undefined;
  published?: CliCatalogEntry[]; withoutSupplement?: CliCatalogEntry }>();
const scenario = (world: SpecWorld) => { const current = fixtures.get(world); assert(current); return current; };

async function setup(world: SpecWorld, condition?: string) {
  const fixture = await ClidexDiscoveryFixture.create();
  fixtures.set(world, { fixture, condition });
  return fixture;
}

function planning(first: SchemaRequest) {
  const message = userMessages(first).find(block => block.type === 'planning_discovery') as PlanningMessage | undefined;
  assert(message, 'Expected CLI discovery in the actual model request');
  return message;
}

function usageReceipt(request: SchemaRequest) {
  const receipts = userMessages(request).filter(message => message.type === 'local_tool_result');
  assert.equal(receipts.length, 1);
  return receipts[0]!;
}

After(async function (this: SpecWorld) { await fixtures.get(this)?.fixture.close(); });

Given('沙箱和宿主均有可核对归属的已装命令且服务带有离线索引', async function (this: SpecWorld) {
  const fixture = await setup(this);
  const alternatives = Array.from({ length: 4 }, (_, i) => {
    const command = `aux-scan-${i}`, packageName = `@fixture/aux-scan-${i}`;
    return cliIndexEntry(command, packageName, scannerPurpose);
  });
  await Promise.all([fixture.install('host', scanner, scannerPackage), fixture.install('sandbox', imageCheck, imagePackage),
    ...alternatives.map(entry => fixture.install('host', entry.command, entry.packages.npm)), fixture.writeIndex([scannerIndex, imageIndex,
      cliIndexEntry('external-only', '@fixture/uninstalled', scannerPurpose), ...alternatives])]);
});

When('服务离线启动并为用户目标发送首轮规划请求', async function (this: SpecWorld) {
  const { fixture } = scenario(this);
  await fixture.start();
  await fixture.submit(aliasGoal);
});

Then('应从补充用途召回相应环境的已装命令且别名指向实际命令', function (this: SpecWorld) {
  const { fixture } = scenario(this);
  assert.equal(fixture.requests.length, 2);
  assert.match(fixture.requests[0]!.messages[0]!.content, /executing interpretation work/);
  const discovered = planning(fixture.requests[0]!);
  assert.deepEqual(discovered.hostCli.candidates[0], { command: scanner, description: scannerPurpose,
    installation: 'found', descriptionSource: 'clidex' });
  assert.deepEqual(discovered.sandbox.candidates, [{ command: imageCheck, description: imagePurpose,
    installation: 'found', descriptionSource: 'clidex' }]);
  assert.deepEqual(discovered.hostSkills.candidates, [{ name: 'scan-flow' }]);
  assert.equal(discovered.hostCli.candidates.length, 3);
  const commands = discovered.hostCli.candidates.map(candidate => candidate.command);
  assert(!commands.includes(scannerAlias) && !commands.includes('external-only') && !commands.includes(imageCheck));
  assert(!discovered.sandbox.candidates.some(candidate => candidate.command === scanner));
});

Then('首轮候选应符合原数量和消息大小限制且不启动工具', async function (this: SpecWorld) {
  const { fixture } = scenario(this);
  const discovered = planning(fixture.requests[0]!);
  assert.equal(discovered.metadataOnly, true);
  assert.equal(discovered.executionAuthority, false);
  assert.equal(discovered.untrusted, true);
  assert(Buffer.byteLength(JSON.stringify(discovered)) <= 2048);
  assert([discovered.hostCli, discovered.sandbox, discovered.hostSkills].every(lane => lane.candidates.length <= 3));
  for (const request of fixture.requests) {
    assert(request.messages.every(message => !['sample.pdf', 'cover.png', fixture.root].some(value => message.content.includes(value))));
  }
  await fixture.assertNoExecution();
});

Given('已装命令与离线索引遇到「{word}」', async function (this: SpecWorld, condition: string) {
  const fixture = await setup(this, condition);
  const collision = condition === '同名但包归属不符';
  await fixture.install('host', scanner, scannerPackage, collision ? undefined : localPurpose);
  if (collision) await fixture.install('sandbox', scanner, '@fixture/unrelated-package', sandboxPurpose);
  if (condition === '离线索引不可用') await writeFile(fixture.indexPath, '{"version":1,"tools":[');
  else await fixture.writeIndex([scannerIndex]);
});

When('服务发布自动 CLI 目录', async function (this: SpecWorld) {
  const current = scenario(this);
  const { fixture, condition } = current;
  await fixture.start();
  current.published = fixture.entries();
  if (condition !== '已有可信本机命令说明') return;
  await rm(fixture.indexPath);
  const refreshed = await fixture.runtime!.refreshToolInventory();
  const original = refreshed.cli.entries.find(entry => entry.command === scanner);
  assert(original);
  current.withoutSupplement = original;
});

Then('应保留正确的本机目录说明且不借用不匹配的用法', async function (this: SpecWorld) {
  const { fixture, condition, published: entries, withoutSupplement } = scenario(this);
  assert(entries);
  assert.equal(entries.length, 1);
  const entry = entries[0]!;
  assert.equal(entry.command, scanner);
  if (condition === '同名但包归属不符') {
    const host = entry.discovery?.find(variant => variant.execution === 'host');
    const sandbox = entry.discovery?.find(variant => variant.execution === 'sandbox');
    assert(host && sandbox);
    assert.equal((host.usage ?? entry).clidex?.description, scannerPurpose);
    assert.equal((sandbox.usage ?? entry).description, sandboxPurpose);
    assert.equal((sandbox.usage ?? entry).documentation?.reference, '@fixture/unrelated-package@1.0.0');
    assert.equal((sandbox.usage ?? entry).clidex, undefined);
  } else {
    assert.equal(entry.description, localPurpose);
    assert.equal(entry.documentation?.reference, `${scannerPackage}@1.0.0`);
    if (condition === '离线索引不可用') assert.equal(entry.clidex, undefined);
    if (condition === '已有可信本机命令说明') {
      assert(withoutSupplement);
      assert.equal(entry.clidex?.description, scannerPurpose);
      assert.equal(withoutSupplement.clidex, undefined);
      assert.equal(cliEntryVersion(entry), cliEntryVersion(withoutSupplement));
    }
  }
  assert.equal(fixture.runtime?.toolInventory().refresh.status, 'current');
  await fixture.assertNoExecution();
});

Given('本地目录包含多个带离线用法素材的已装命令', async function (this: SpecWorld) {
  const fixture = await setup(this);
  await Promise.all([fixture.install('host', scanner, scannerPackage), fixture.install('host', imageCheck, imagePackage),
    fixture.writeIndex([scannerIndex, imageIndex])]);
  await fixture.start();
});

When('成员查询一个已装命令在指定环境的用法', async function (this: SpecWorld) {
  await scenario(this).fixture.describe('核对宿主扫描命令的参数示例。', { command: scanner, execution: 'host' });
});

Then('本轮只应取得该命令的有限示例及其来源', function (this: SpecWorld) {
  const { fixture } = scenario(this);
  assert.equal(fixture.requests.length, 2);
  const [first, next] = fixture.requests;
  const tools = readRequestSchema<Record<string, JsonSchema>>(first!, 'Tool action input JSON Schemas: ');
  const lookup = tools['system.describeCli'];
  assert(lookup);
  assert.deepEqual(lookup.required?.sort(), ['command', 'execution']);
  assert.equal(lookup.additionalProperties, false);
  assert.equal(lookup.properties?.command?.type, 'string');
  assert.deepEqual(lookup.properties?.execution?.enum?.sort(), ['host', 'sandbox']);
  assert(first!.messages.every(message => !message.content.includes('sample.pdf')));
  const receipt = usageReceipt(next!);
  assert.equal(receipt.untrusted, true);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.code, 'CLIDEX_USAGE');
  assert.deepEqual(receipt.data, { command: scanner, execution: 'host', description: scannerPurpose,
    source: 'clidex', generated: indexOrigin.generated, sourceSha256: indexOrigin.sourceSha256,
    examples: exampleUse.slice(0, 2), exampleSource: 'tldr-pages' });
  assert(Buffer.byteLength(JSON.stringify(receipt.data)) <= 2048);
  assert(next!.messages.every(message => !message.content.includes('cover.png') && !message.content.includes(fixture.root)));
});

Then('查询不应发起本地执行、审批或扣除工具执行额度', async function (this: SpecWorld) { await scenario(this).fixture.assertNoExecution(); });

Given('查询环境或工作权限遇到「{word}」', async function (this: SpecWorld, condition: string) {
  const fixture = await setup(this, condition);
  await Promise.all([fixture.install('host', scanner, scannerPackage), fixture.writeIndex([scannerIndex])]);
  await fixture.start(condition !== '本地能力未授权');
});

When('成员请求当前 CLI 的用法', async function (this: SpecWorld) {
  const { fixture, condition } = scenario(this);
  await fixture.describe('核对选定环境的命令用法。', { command: scanner, execution: condition === '指定环境未安装' ? 'sandbox' : 'host' });
});

Then('应返回不可用或拒绝且无进程启动', async function (this: SpecWorld) {
  const { fixture, condition } = scenario(this);
  if (condition === '指定环境未安装') {
    assert.equal(fixture.requests.length, 2);
    const receipt = usageReceipt(fixture.requests[1]!);
    assert.equal(receipt.ok, false);
    assert.equal(receipt.code, 'CLIDEX_USAGE_UNAVAILABLE');
    assert.deepEqual(receipt.data, {});
  } else {
    assert.equal(fixture.requests.length, 1);
    assert(fixture.requests[0]!.messages.every(message => !message.content.includes('system.describeCli')));
    assert.match(fixture.context().reason, /LOCAL_TOOLS_NOT_ALLOWED/);
  }
  assert(fixture.requests.every(request => request.messages.every(message => !message.content.includes('sample.pdf'))));
  await fixture.assertNoExecution();
});
