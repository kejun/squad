import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { buildDetailDocument } from '../../web/src/detail-document.js';
import { DetailActionsFixture, detailSnapshot } from '../detail-actions-fixture.js';
import type { SpecWorld } from './steps.js';

const cases = new WeakMap<SpecWorld, { snapshot: ReturnType<typeof detailSnapshot>; view: DetailActionsFixture }>();

After(async function (this: SpecWorld) {
  await cases.get(this)?.view.close();
  cases.delete(this);
});

Given('任务同时记录了未知费用、零费用和非零费用', function (this: SpecWorld) {
  const snapshot = detailSnapshot();
  const task = snapshot.tasks.find(item => item.id === snapshot.activeTaskId)!;
  // Five observed calls, with separate quotas for three ordinary requests and one check.
  task.openRouterCreditsByRequest = [null, 0, 0.1, 0.2, 1e-7];
  cases.set(this, { snapshot, view: new DetailActionsFixture({ snapshot, target: { taskId: task.id } }) });
});

When('用户查看任务用量和逐笔费用', async function (this: SpecWorld) {
  const { view } = cases.get(this)!;
  await view.mount();
  view.dom.query('[aria-label="模型费用"] summary').click();
});

Then('用户能区分已知费用小计、未知笔数与执行和核检额度', function (this: SpecWorld) {
  const { snapshot, view } = cases.get(this)!;
  const fees = view.dom.query('[aria-label="模型费用"]');
  assert.match(fees.textContent!, /已知费用小计\s*0\.3000001 OpenRouter 点数/);
  assert.match(fees.textContent!, /4 笔已报告 · 1 笔未知/);
  assert.match(fees.querySelector('summary')!.textContent!, /5 次调用/);
  assert(fees.querySelector('details')!.open);
  assert.deepEqual([...fees.querySelectorAll('li')].map(item => item.textContent),
    ['未知', '0 OpenRouter 点数', '0.1 OpenRouter 点数', '0.2 OpenRouter 点数', '0.0000001 OpenRouter 点数']);
  const quota = view.dom.query('[aria-label="额度使用"]');
  assert.match(quota.textContent!, /执行额度\s*3 \/ 300/);
  assert.match(quota.textContent!, /核检额度\s*1 \/ 30/);
  const record = buildDetailDocument(snapshot)!.content;
  assert.match(record, /已知费用小计：0\.3000001 OpenRouter 点数/);
  assert.match(record, /4 笔已报告 · 1 笔未知/);
  assert.deepEqual(view.requests, []);
});
