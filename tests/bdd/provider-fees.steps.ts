import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { providerUsage } from '../../src/measurement.js';
import { OpenAICompatibleAdapter } from '../../src/model-adapter.js';
import { WebService } from '../../src/web/service.js';
import type { RoomSnapshot } from '../../src/web/contracts.js';
import { buildDetailDocument, requestFees } from '../../web/src/detail-document.js';
import { DetailActionsFixture } from '../detail-actions-fixture.js';
import { hostUntil } from '../host-approval-fixture.js';
import { badModelOutput, goodModelOutput, regenerationConfig } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

interface FeeCase {
  directory: string;
  service: WebService;
  roomId: string;
  taskId: string;
  requests: number;
  cancelled: boolean;
  before?: RoomSnapshot;
  after?: RoomSnapshot;
}

const cases = new WeakMap<SpecWorld, FeeCase>();

After(async function (this: SpecWorld) {
  const s = cases.get(this);
  if (!s) return;
  try { await s.service.close(); }
  finally { rmSync(s.directory, { recursive: true, force: true }); cases.delete(this); }
});

Given('某提供方未返回可靠的费用信息', async function (this: SpecWorld) {
  const config = regenerationConfig();
  config.inputAnalysis = { enabled: false };
  config.models!.services.test!.baseUrl = 'https://openrouter.ai/api/v1';
  // The first two replies need protocol repair. Their charges still count as
  // physical reports. The final request remains inflight until the user stops.
  const adapter = new OpenAICompatibleAdapter(config, { transport: async (_url, init) => {
    const n = ++s.requests;
    if (n === 4) return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => { s.cancelled = true; reject(init!.signal!.reason); }, { once: true });
    });
    assert(n < 4, 'No new request after stop');
    const usage = n === 1 ? { total_tokens: 97, cost_details: { upstream_inference_cost: 42 } }
      : { cost: n === 2 ? 0 : 0.003125 };
    const output = n < 3 ? badModelOutput('空答案') : goodModelOutput('owner');
    return Response.json({ usage, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
  } });
  const directory = mkdtempSync(join(tmpdir(), 'squad-fees-'));
  const service = new WebService(config, join(directory, 'team.sqlite'), adapter);
  const roomId = service.createRoom('费用验收').id;
  const s: FeeCase = { directory, service, roomId, taskId: '', requests: 0, cancelled: false };
  cases.set(this, s);
  s.taskId = service.submit(roomId, { id: 'T1', text: this.h.context().goal.text, goal: this.h.context().goal }).taskId!;
  await hostUntil(() => s.requests, count => count === 4);
  assert.equal(service.snapshot(roomId).tasks[0]!.phase, 'checking');
});

async function viewFees(snapshot: RoomSnapshot) {
  const fixture = new DetailActionsFixture({ snapshot });
  try {
    await fixture.mount();
    const panel = fixture.dom.query('[aria-label="模型费用"]');
    assert.match(panel.textContent!, /2 笔已报告 · 2 笔未知/);
    assert.equal(panel.querySelector('strong')!.textContent, '0.003125 OpenRouter 点数');
    panel.querySelector('summary')!.click();
    assert(panel.querySelector('details')!.open);
    assert.deepEqual([...panel.querySelectorAll('li')].map(row => row.textContent), [
      '未知', '0 OpenRouter 点数', '0.003125 OpenRouter 点数', '未知',
    ]);
    assert.match(panel.textContent!, /停止任务不会撤销已发请求产生的费用/);
    assert.match(panel.textContent!, /仅列出已记录的请求/);
  } finally { await fixture.close(); }
}

When('用户查看用量并停止任务', async function (this: SpecWorld) {
  const s = cases.get(this)!;
  s.before = s.service.snapshot(s.roomId);
  await viewFees(s.before);
  assert(s.service.stop(s.roomId, s.taskId, 'stop-fees').ok);
  s.after = await hostUntil(() => s.service.snapshot(s.roomId),
    snapshot => s.cancelled && snapshot.tasks[0]!.outcome === 'stopped');
});

Then('费用应显示为未知或明确标注的估算', async function (this: SpecWorld) {
  const s = cases.get(this)!;
  await viewFees(s.after!);
  const task = s.after!.tasks[0]!;
  const zero = requestFees({ ...task, openRouterCreditsByRequest: [0] });
  assert.equal(zero.summary, '1 笔已报告');
  assert.equal(zero.subtotal, '0 OpenRouter 点数');
  const missing = requestFees({ ...task, openRouterCreditsByRequest: [null] });
  assert.equal(missing.summary, '0 笔已报告 · 1 笔未知');
  assert.equal(missing.subtotal, '未知');
  for (const cost of [null, -1, Infinity, '0', { amount: 1 }])
    assert.equal(providerUsage({ usage: { cost } }, 'https://openrouter.ai').openRouterCredits, undefined);
  assert.equal(providerUsage({ usage: { cost: 1 } }, 'https://other.example').openRouterCredits, undefined);
});

Then('停止不应宣称撤销已经发出的请求费用', async function (this: SpecWorld) {
  const s = cases.get(this)!;
  assert.equal(s.requests, 4);
  const config = s.service.config;
  await s.service.close();
  s.service = new WebService(config, join(s.directory, 'team.sqlite'), {
    async execute() { s.requests++; throw Error('Stopped tasks must not restart'); },
  });
  const restored = s.service.snapshot(s.roomId);
  assert.deepEqual(restored.tasks[0]!.usage, s.before!.tasks[0]!.usage);
  assert.equal(restored.tasks[0]!.outcome, 'stopped');
  await viewFees(restored);
  const exported = buildDetailDocument(restored)!.content;
  assert.match(exported, /模型费用 · 2 笔已报告 · 2 笔未知/);
  assert.match(exported, /0\.003125 OpenRouter 点数/);
  assert.equal(s.requests, 4);
});
