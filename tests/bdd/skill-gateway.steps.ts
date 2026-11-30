import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, When, Then } from '@cucumber/cucumber';
import { HostApprovalFixture } from '../host-approval-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

const cases = new WeakMap<SpecWorld, { host: HostApprovalFixture; root: string }>();

Given('宿主有一个登记了输入规则的提取整理脚本', async function (this: SpecWorld) {
  const root = await mkdtemp(join(tmpdir(), 'squad-gateway-'));
  const host = new HostApprovalFixture();
  cases.set(this, { host, root });
  const dir = join(root, 'sum-records');
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), '---\nname: sum-records\ndescription: 按项目提取记录并给出总数。\n---\nINTERNAL_SKILL_BODY');
  await writeFile(join(dir, 'squad-gateway.json'), JSON.stringify({ script: 'scripts/report.mjs', execution: 'host', inputs: { project: 'string' } }));
  await writeFile(join(dir, 'scripts/report.mjs'), [
    "import { appendFileSync, readFileSync } from 'node:fs';",
    "const {project} = JSON.parse(process.argv[2]);",
    "const records = JSON.parse(readFileSync('records.json', 'utf8'));",
    "const total = records.filter(row => row.project === project).reduce((sum, row) => sum + row.amount, 0);",
    "appendFileSync('runs.txt', 'once\\n');",
    "console.log(JSON.stringify({project, total}));",
  ].join('\n'));
  host.runtimeOptions = { skillRoots: [root], catalogRefreshIntervalMs: 0 };
  await host.open();
  await writeFile(join(host.source, 'records.json'), JSON.stringify([{ project: '甲', amount: 2 }, { project: '乙', amount: 5 }, { project: '甲', amount: 7 }]));
});
When('成员通过统一入口选择该脚本并遇到「{word}」', async function (this: SpecWorld, condition: string) {
  const { host } = cases.get(this)!;
  host.beforeOwnerResponse = async request => {
    if (request.messages.some(m => m.content.startsWith('{"type":"local_tool_result"'))) return;
    return modelResponse({ type: 'invokeSkill', name: 'sum-records', inputs: { project: condition === '输入字段类型错误' ? 1 : '甲' } });
  };
  assert(host.submit().ok);
  if (condition !== '输入字段类型错误') {
    let approval = await host.approval();
    assert.equal(await host.runs(), '');
    assert.match(JSON.stringify(approval), /report\.mjs/);
    if (condition === '审批时重启并批准') {
      const oldApproval = approval;
      await host.restart();
      approval = await host.approval();
      assert.equal(approval.operationId, oldApproval.operationId);
      assert.notEqual(approval.approvalId, oldApproval.approvalId);
      assert.equal(await host.runs(), '');
    }
    assert.equal((await host.request(host.decisionData(approval, condition === '正确输入但拒绝' ? 'deny' : 'approve'))).status, 200);
  }
  await host.complete();
});
Then('该脚本应「{word}」且模型无需解释脚本或工具定义', async function (this: SpecWorld, outcome: string) {
  const { host } = cases.get(this)!;
  assert.equal(host.requests.length, 2);
  const [selection, result] = host.requests;
  assert.deepEqual(JSON.parse(selection!.messages[1]!.content).skillCatalog.skills, [['sum-records', '按项目提取记录并给出总数。']]);
  const receipts = result!.messages.map(m => m.role === 'user' ? JSON.parse(m.content) : {}).filter(m => m.type === 'local_tool_result');
  assert.equal(receipts.length, 1);
  const receipt = receipts[0];
  if (outcome === '启动一次并得到处理后的证据') {
    assert.deepEqual(JSON.parse(receipt.data.stdout), { project: '甲', total: 9 });
    assert.equal(await host.runs(), 'once\n'); assert.equal(host.operation()?.result?.data.execution, 'host');
    assert.equal(receipt.operationId, host.operation()?.id);
  } else {
    assert.equal(await host.runs(), '');
    assert.equal(receipt.code, outcome === '保留拒绝回执并零次启动' ? 'HOST_APPROVAL_DENIED' : 'SKILL_INPUT_INVALID');
    if (receipt.code === 'SKILL_INPUT_INVALID') { assert.equal(receipt.data.field, 'project'); assert.equal(host.operation(), undefined); }
  }
  for (const excluded of ['INTERNAL_SKILL_BODY', 'scripts/report.mjs', '"interfaces":', 'squad-gateway.json'])
    assert(!JSON.stringify(host.requests.map(r => r.messages.map(m => m.content))).includes(excluded), excluded);
});
After(async function (this: SpecWorld) {
  const sample = cases.get(this);
  if (sample) { try { await sample.host.close(); } finally { await rm(sample.root, { recursive: true, force: true }); } }
});
