import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { cliEntryVersion } from '../../src/tool-inventory.js';
import { ClidexDiscoveryFixture, type CliEnvironment } from '../clidex-discovery-fixture.js';
import { userMessages, type SchemaRequest } from '../model-request-schema-fixture.js';
import type { SpecWorld } from './steps.js';

const command = 'squad-private-reader';
const alias = 'ledger-workbench';
const nativePurpose = '读取本机登记的机构归档文件';
const sandboxPurpose = '整理当前沙箱中的工作材料';
const privatePurpose = '核对已批准归档的内部台账';
const help = 'INTERNAL_READER_HELP_LEDGER';
const updatedHelp = `UPDATED_READER_HELP\n${'说明'.repeat(500)}`;
const examples = [{ description: '读取经授权的台账编号', command: `${command} entry approved-record` }];

interface UsageRow {
  command: string; execution: CliEnvironment; realPath: string; sha256: string;
  description: string; aliases?: string[]; examples?: typeof examples; help?: string;
}
interface Scenario {
  fixture: ClidexDiscoveryFixture; row?: UsageRow; fingerprint?: string; output?: string;
  originalPath?: { value: string | undefined };
}

const fixtures = new WeakMap<SpecWorld, Scenario>();
function scenario(world: SpecWorld) { const current = fixtures.get(world); assert(current); return current; }
const path = (fixture: ClidexDiscoveryFixture) => join(fixture.root, 'private-usage.json');

async function setup(world: SpecWorld): Promise<Scenario> {
  const fixture = await ClidexDiscoveryFixture.create();
  const current = { fixture };
  fixtures.set(world, current);
  return current;
}

async function prepareRow(fixture: ClidexDiscoveryFixture): Promise<UsageRow> {
  const realPath = await fixture.install('host', command, '@fixture/private-reader-host', nativePurpose);
  const sha256 = await digestFile(realPath);
  return { command, execution: 'host', realPath, sha256, description: privatePurpose, aliases: [alias], examples, help };
}

async function digestFile(file: string) { return createHash('sha256').update(await readFile(file)).digest('hex'); }

function writeOverlay(fixture: ClidexDiscoveryFixture, entries: UsageRow[]) {
  return writeFile(path(fixture), JSON.stringify({ version: 1, entries }));
}

function assertReceipt(request: SchemaRequest, code: string, ok: boolean) {
  const receipts = userMessages(request).filter(block => block.type === 'local_tool_result' && block.code === code);
  assert.equal(receipts.length, 1, `Expected the model to receive ${code}`);
  const receipt = receipts[0]!;
  assert.equal(receipt.ok, ok);
  assert.equal(receipt.untrusted, true);
  assert(receipt.data && typeof receipt.data === 'object');
  return receipt.data;
}

function assertLocalUsage(request: SchemaRequest, execution: CliEnvironment, description: string) {
  const data = assertReceipt(request, 'CLI_LOCAL_DOCUMENTATION', true);
  assert.partialDeepStrictEqual(data, { command, execution, source: 'npm', description });
  assert(!Object.hasOwn(data, 'examples') && !Object.hasOwn(data, 'help'));
}

function assertNoPrivateText(request: SchemaRequest) {
  for (const message of request.messages) {
    assert(!message.content.includes(help));
    assert(!message.content.includes(examples[0]!.command));
  }
}

After(async function (this: SpecWorld) {
  const current = fixtures.get(this);
  if (current?.originalPath) {
    const { value } = current.originalPath;
    if (value === undefined) delete process.env.PATH;
    else process.env.PATH = value;
  }
  await current?.fixture.close();
});

Given('指定环境已安装有本机用途说明且无公共或私有用法的命令', async function (this: SpecWorld) {
  const { fixture } = await setup(this);
  await Promise.all([fixture.install('host', command, '@fixture/local-reader-host', nativePurpose),
    fixture.install('sandbox', command, '@fixture/local-reader-sandbox', sandboxPurpose)]);
  await fixture.start(true, { loopback: true });
});

When('成员查询该环境的 CLI 用法', async function (this: SpecWorld) {
  await scenario(this).fixture.describe('核对沙箱内的命令说明。', { command, execution: 'sandbox' });
});

Then('应返回该安装对应的本机用途且不启动命令', async function (this: SpecWorld) {
  const { fixture } = scenario(this);
  assert.equal(fixture.requests.length, 3);
  assertLocalUsage(fixture.requests[2]!, 'sandbox', sandboxPurpose);
  await fixture.assertNoExecution();
});

Given('「{word}」时目录已确认一个宿主专属命令', async function (this: SpecWorld, sandbox: string) {
  const { fixture } = await setup(this);
  await fixture.install('host', command, '@fixture/host-only-reader');
  await fixture.start(true, { loopback: true, sandboxAvailable: sandbox === '沙箱可用' });
  assert.deepEqual(fixture.entries()[0]?.discovery?.map(variant => variant.execution), ['host']);
});

When('成员按沙箱环境查询这个宿主命令', async function (this: SpecWorld) {
  await scenario(this).fixture.describe('核对选定命令。', { command, execution: 'sandbox' });
});

Then('应返回 CLI_REQUIRES_HOST 和必需的宿主环境且不启动命令或创建审批', async function (this: SpecWorld) {
  const { fixture } = scenario(this);
  assert.equal(fixture.requests.length, 3);
  assert.deepEqual(assertReceipt(fixture.requests[2]!, 'CLI_REQUIRES_HOST', false), { command, requiredExecution: 'host' });
  await fixture.assertNoExecution();
});

async function setupExactPath(world: SpecWorld, installed: boolean, configuredSandbox = false) {
  const current = await setup(world), { fixture } = current;
  if (installed) await fixture.install('host', command, '@fixture/exact-host-path');
  current.originalPath = { value: process.env.PATH };
  process.env.PATH = [fixture.bin('host'), current.originalPath.value].filter(Boolean).join(':');
  await fixture.start(true, { cliCatalog: configuredSandbox ? [{ command, description: nativePurpose, execution: 'sandbox' }] : [] });
}

Given('已发布目录缺少「{word}」的命令', async function (this: SpecWorld, installation: string) {
  await setupExactPath(this, installation === '宿主路径已装');
  assert.deepEqual(scenario(this).fixture.entries(), []);
});

Given('已发布目录指定一个实际仅在宿主路径找到的命令在沙箱执行', async function (this: SpecWorld) {
  await setupExactPath(this, true, true);
  assert.equal(scenario(this).fixture.entries()[0]?.execution, 'sandbox');
});

When('获准成员先按名称发现该命令再按沙箱查询用法', async function (this: SpecWorld) {
  const { fixture } = scenario(this);
  fixture.replies.push({ type: 'invokeSkill', name: 'system.discoverHost', inputs: { commands: [command] } },
    { type: 'invokeSkill', name: 'system.describeCli', inputs: { command, execution: 'sandbox' } });
  await fixture.submit(`核对 ${command} 的发现和本机用法，说明适用环境和用法来源。`);
});

function assertDiscovery(world: SpecWorld, host: 'found' | 'not_found') {
  const request = scenario(world).fixture.requests.at(-2);
  assert(request);
  const data = assertReceipt(request, 'discoverHost', true);
  assert.partialDeepStrictEqual(data, { cli: { commands: [{ command, sandbox: 'not_found', host }] } });
}

Then('发现应显示命令只在宿主可解析', function (this: SpecWorld) { assertDiscovery(this, 'found'); });
Then('发现应显示命令在两个环境均未找到', function (this: SpecWorld) { assertDiscovery(this, 'not_found'); });

Then('查询应给出宿主环境提示且不启动命令或创建审批', async function (this: SpecWorld) {
  const { fixture } = scenario(this), request = fixture.requests.at(-1);
  assert(request);
  assert.deepEqual(assertReceipt(request, 'CLI_REQUIRES_HOST', false), { command, requiredExecution: 'host' });
  await fixture.assertNoExecution(['discoverHost']);
});

Then('查询应返回用法不可用且不启动命令或创建审批', async function (this: SpecWorld) {
  const { fixture } = scenario(this), request = fixture.requests.at(-1);
  assert(request);
  assert.deepEqual(assertReceipt(request, 'CLIDEX_USAGE_UNAVAILABLE', false), {});
  await fixture.assertNoExecution(['discoverHost']);
});

Given('已装命令有与路径及内容指纹相符的私有用法', async function (this: SpecWorld) {
  const current = await setup(this);
  const { fixture } = current;
  const row = await prepareRow(fixture);
  current.row = row;
  const peer = 'squad-peer-reader';
  const peerPath = await fixture.install('host', peer, '@fixture/peer-reader');
  await writeOverlay(fixture, [row, { ...row, command: peer, realPath: peerPath, sha256: await digestFile(peerPath), aliases: [],
    help: 'UNSELECTED_READER_HELP', examples: [{ description: '另一个命令的示例', command: `${peer} list unselected-record` }] }]);
  await fixture.start(true, { loopback: true, privateCliUsageFile: path(fixture) });
  assert.equal(fixture.entries().find(entry => entry.command === peer)?.privateUsage?.help, 'UNSELECTED_READER_HELP');
});

When('成员按私有别名规划并查询指定环境的实际命令', async function (this: SpecWorld) {
  const { fixture } = scenario(this);
  fixture.replies.push({ type: 'invokeSkill', name: 'system.discoverHost', inputs: { commands: [command] } },
    { type: 'invokeSkill', name: 'system.describeCli', inputs: { command, execution: 'host' } });
  await fixture.submit(`用 ${alias} 检查资料；保留出处；按环境汇报。`);
});

Then('首轮应召回实际命令且查询只返回对应的私有用法', function (this: SpecWorld) {
  const { fixture, row } = scenario(this);
  assert(row);
  const [interpretation, owner, discovery, selected] = fixture.requests;
  assert.equal(fixture.requests.length, 4);
  assert.match(interpretation!.messages[0]!.content, /executing interpretation work/);
  const planning = userMessages(interpretation!).find(message => message.type === 'planning_discovery');
  const host = planning?.hostCli as { candidates: { command: string; description: string }[] } | undefined;
  assert.partialDeepStrictEqual(host?.candidates[0], { command, installation: 'found' });
  assert(userMessages(discovery!).some(message => message.code === 'discoverHost' || message.type === 'tool_catalog_result'),
    'Expected an actual explicit discovery receipt before the selected description');
  for (const request of [interpretation!, owner!, discovery!]) assertNoPrivateText(request);
  const privateReceipt = assertReceipt(selected!, 'CLI_PRIVATE_USAGE', true);
  assert.partialDeepStrictEqual(privateReceipt, { command, execution: 'host',
    source: 'private', description: privatePurpose, examples, help });
  assert(interpretation!.messages.every(message => !message.content.includes(row.realPath)));
  assert(!JSON.stringify(privateReceipt).includes(row.realPath));
  for (const request of fixture.requests) for (const message of request.messages) {
    for (const excluded of [row.sha256, 'UNSELECTED_READER_HELP', 'unselected-record'])
      assert(!message.content.includes(excluded), `Unexpected private data ${excluded}`);
  }
});

Then('发现和查询不得启动命令或扣除工具执行额度', async function (this: SpecWorld) {
  await scenario(this).fixture.assertNoExecution(['discoverHost']);
});

Given('当前已发布某个已装命令的私有用法', async function (this: SpecWorld) {
  const current = await setup(this);
  const { fixture } = current;
  current.row = await prepareRow(fixture);
  await writeOverlay(fixture, [current.row]);
  await fixture.start(true, { loopback: true, privateCliUsageFile: path(fixture) });
  current.fingerprint = cliEntryVersion(fixture.entries()[0]!);
  await fixture.describe('查看本机命令现有用法。', { command, execution: 'host' });
});

When('管理员替换静态资料并显式刷新', async function (this: SpecWorld) {
  const { fixture, row } = scenario(this);
  assert(row && fixture.runtime);
  await writeOverlay(fixture, [{ ...row, description: '新版已登记的台账核对说明', help: updatedHelp }]);
  await fixture.runtime.refreshToolInventory();
});

When('成员再次查询原命令的用法', async function (this: SpecWorld) {
  await scenario(this).fixture.describe('重新查看本机命令用法。', { command, execution: 'host' });
});

Then('后续查用法应读取新代次且刷新不启动命令', async function (this: SpecWorld) {
  const { fixture, fingerprint } = scenario(this);
  assert.equal(fixture.requests.length, 6);
  assert.partialDeepStrictEqual(assertReceipt(fixture.requests[2]!, 'CLI_PRIVATE_USAGE', true), { description: privatePurpose, help });
  const refreshed = assertReceipt(fixture.requests[5]!, 'CLI_PRIVATE_USAGE', true) as Record<string, unknown>;
  assert.partialDeepStrictEqual(refreshed, { description: '新版已登记的台账核对说明', helpTruncated: true });
  assert(typeof refreshed.help === 'string' && refreshed.help.startsWith('UPDATED_READER_HELP') && refreshed.help.length < updatedHelp.length);
  assert(Buffer.byteLength(JSON.stringify(refreshed)) <= 2048);
  assert.equal(cliEntryVersion(fixture.entries()[0]!), fingerprint);
  assert.equal(fixture.runtime?.toolInventory().refresh.status, 'current');
  await fixture.assertNoExecution();
});

Given('私有用法条目遇到「{word}」', async function (this: SpecWorld, mismatch: string) {
  const { fixture } = await setup(this);
  const row = await prepareRow(fixture);
  if (mismatch === '配置无法解析') {
    await writeFile(path(fixture), '{"version":1,"entries":[');
    return;
  }
  if (mismatch === '环境不符') row.execution = 'sandbox';
  else if (mismatch === '真实路径不符') {
    const other = join(fixture.root, 'wrong-installation.cjs');
    await copyFile(row.realPath, other);
    row.realPath = other;
  } else if (mismatch === '内容指纹不符') await appendFile(row.realPath, '\n// changed after binding\n');
  else assert.fail(mismatch);
  await writeOverlay(fixture, [row]);
});

When('服务发布目录并查询指定环境的实际命令', async function (this: SpecWorld) {
  const { fixture } = scenario(this);
  await fixture.start(true, { loopback: true, privateCliUsageFile: path(fixture) });
  await fixture.describe('查看本机命令用法。', { command, execution: 'host' });
});

Then('应保留已装目录且不得使用未核实的私有用法', async function (this: SpecWorld) {
  const { fixture } = scenario(this);
  assert.equal(fixture.runtime?.toolInventory().refresh.status, 'current');
  assert.deepEqual(fixture.entries()[0]?.discovery?.map(variant => variant.execution), ['host']);
  assert.equal(fixture.requests.length, 3);
  assertLocalUsage(fixture.requests[2]!, 'host', nativePurpose);
  for (const request of fixture.requests) {
    assertNoPrivateText(request);
    assert(request.messages.every(message => !message.content.includes(privatePurpose)));
  }
  await fixture.assertNoExecution();
});

Given('管理员持有一个已装命令的静态用途和事先取得的帮助文本', async function (this: SpecWorld) {
  const current = await setup(this);
  current.row = await prepareRow(current.fixture);
  const { sha256: _computedByImporter, ...input } = current.row;
  await writeFile(path(current.fixture), JSON.stringify({ version: 1, entries: [input] }));
});

When('管理员把静态用法导入指定执行环境的私有目录', async function (this: SpecWorld) {
  const current = scenario(this);
  current.output = join(current.fixture.root, 'bound-private-usage.json');
  await promisify(execFile)(process.execPath, ['--import', 'tsx',
    fileURLToPath(new URL('../../scripts/import-private-cli-usage.ts', import.meta.url)), path(current.fixture), current.output],
  { env: { ...process.env, PATH: `${join(current.fixture.root, 'host-bin')}:${process.env.PATH ?? ''}` } });
});

Then('应登记当前安装真实路径与摘要且不调用该命令', async function (this: SpecWorld) {
  const { fixture, output, row } = scenario(this);
  assert(output && row);
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), { version: 1, entries: [row] });
  await fixture.assertNoExecution();
});
