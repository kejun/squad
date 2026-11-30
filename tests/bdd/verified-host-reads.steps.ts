import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { parseCliAcquisitionReaders } from '../../src/acquisition-readers.js';
import { HostApprovalFixture } from '../host-approval-fixture.js';
import type { SpecWorld } from './steps.js';

const prefix = 'https://docs.example.test/team/';
const program = `#!/usr/bin/env node
console.log(JSON.stringify({id:process.argv[3],namespace:'team',complete:true,body:'原文内容'}));
`;
const fixtures = new WeakMap<SpecWorld, HostApprovalFixture>();
function fixture(world: SpecWorld) { return fixtures.get(world)!; }

After(function (this: SpecWorld) { return fixtures.get(this)?.close(); });

Given('宿主登记了内容指纹固定的只读文档读取器且当前任务要求读取指定文档', async function (this: SpecWorld) {
  const f = new HostApprovalFixture();
  fixtures.set(this, f);
  await f.open();
  await writeFile(f.executable, program);
  const executableHash = createHash('sha256').update(await readFile(f.executable)).digest('hex');
  f.runtimeOptions = {
    commandEnv: { 'fixture-cli': { PATH: dirname(f.executable) + ':' + dirname(process.execPath) } },
    acquisitionReaders: parseCliAcquisitionReaders([{
      id: 'fixture-doc', version: '1', command: 'fixture-cli', argsPrefix: ['document'], format: 'json-document',
      resource: { kind: 'document-argument', index: 1, service: 'fixture', namespace: 'team' },
      reading: { urlPrefix: prefix, namespaceField: 'namespace', namespaceValue: 'team', completeField: 'complete' },
      hostRead: { executablePath: f.executable, executableHash },
    }]),
    cliCatalog: [{ command: 'fixture-cli', description: '读取团队文档', execution: 'host' }],
  };
  f.action = { type: 'runCli', executable: 'fixture-cli', args: ['document', 'one'], reason: '读取当前任务指定的宿主文档' };
});

async function submit(f: HostApprovalFixture, documentId = 'one') {
  await f.restart();
  assert(f.submit(`读取 ${prefix}${documentId} 的正文`).ok);
}

When('Bot 提交与只读规则完全匹配的宿主调用', async function (this: SpecWorld) {
  await submit(fixture(this));
  await fixture(this).complete();
});

When('Bot 提交的宿主调用遇到「{word}」', async function (this: SpecWorld, change: string) {
  const f = fixture(this);
  let requestedDocument = 'one';
  if (change === '没有登记只读规则') f.runtimeOptions.acquisitionReaders = [];
  else if (change === '参数超出登记范围' && f.action.type === 'runCli') f.action.args.push('--output=other.md');
  else if (change === '可执行文件内容改变') await writeFile(f.executable, program + '// changed\n');
  else if (change === '目标不属于当前任务' && f.action.type === 'runCli') f.action.args[1] = 'another';
  else if (change === '目标标识是命令选项' && f.action.type === 'runCli') {
    requestedDocument = '--output';
    f.action.args[1] = requestedDocument;
  }
  else if (change === '调用声明写入交付文件' && f.action.type === 'runCli') f.action.artifactPath = 'output.md';
  else throw new Error(change);
  await submit(f, requestedDocument);
  await f.approval();
});

function observations(f: HostApprovalFixture) {
  const db = new DatabaseSync(join(f.root, 'team.sqlite'), { readOnly: true });
  try {
    return db.prepare("SELECT title FROM web_events WHERE roomId = ? AND taskId = ? AND kind = 'measurement' ORDER BY id")
      .all(f.room.id, f.taskId).map(row => String(row.title));
  } finally { db.close(); }
}

Then('应不等待审批且只启动一次宿主进程并保存真实回执', function (this: SpecWorld) {
  const f = fixture(this);
  assert.equal(f.operation()?.status, 'succeeded');
  assert.equal(f.operation()?.approval, undefined);
  assert.equal(f.operation()?.result?.data.execution, 'host');
  assert.match(String(f.operation()?.result?.data.stdout), /原文内容/);
  const events = observations(f);
  assert.equal(events.filter(event => event === 'local.processStarted').length, 1);
  assert(!events.includes('local.approvalRequired'));
});

Then('这次直接启动应只扣一次命令执行额度', function (this: SpecWorld) {
  const f = fixture(this);
  assert.equal(f.requests.length, 2);
  assert.equal(f.operation()?.executionCharged, true);
  assert.equal(f.snapshot().tasks[0]?.usage.ordinary, 3);
});

Then('应等待用户审批且尚未启动宿主进程', function (this: SpecWorld) {
  const f = fixture(this);
  assert.equal(f.operation()?.status, 'awaitingApproval');
  assert.equal(f.operation()?.startedAt, undefined);
  assert(!observations(f).includes('local.processStarted'));
});
