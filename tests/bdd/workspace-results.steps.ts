import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { act } from 'react';
import { persistTask, type TaskSnapshot } from '../../src/task.machine.js';
import type { RoomSnapshot } from '../../src/web/contracts.js';
import { WebService } from '../../src/web/service.js';
import { CollaborativePublicationModel } from '../collaborative-publication-model-fixture.js';
import { DetailActionsFixture } from '../detail-actions-fixture.js';
import { MapQueueModel } from '../map-queue-fixture.js';
import { WorkspaceRevision } from '../workspace-revision-browser-case.mjs';
import { PanelFixture } from '../panel-fixture.js';
import type { SpecWorld } from './steps.js';

interface Results {
  snapshot: RoomSnapshot;
  model?: CollaborativePublicationModel;
  panel?: PanelFixture;
  detail?: DetailActionsFixture;
  revising?: string;
}
const results = new WeakMap<SpecWorld, Results>();
function state(world: SpecWorld) { const value = results.get(world); assert(value); return value; }
After(async function (this: SpecWorld) {
  const value = results.get(this);
  await value?.panel?.close();
  await value?.detail?.close();
  results.delete(this);
});

// Replay the XState snapshot through the same SQLite and web projection as a room refresh.
async function project(snapshot: TaskSnapshot) {
  const { config, taskId, outcome } = snapshot.context;
  const web = new WebService(config, ':memory:', { async execute() { throw Error('Unexpected model request'); } });
  try {
    const { id } = web.createRoom();
    web.engine.store.transact(id, tx => {
      tx.room.tasks[taskId] = { version: 1, snapshot: persistTask(snapshot) };
      tx.room.activeTaskId = outcome === null ? taskId : null;
    });
    const result = web.snapshot(id);
    assert.equal(web.rooms(id)[0]!.status, result.room.status);
    return result;
  } finally { await web.close(); }
}

async function workspace(value: Results) {
  await Promise.all([import('../../web/src/Details.js'), import('../../web/src/MessageText.js')]);
  value.panel = new PanelFixture();
  return value.panel.mount(value.snapshot);
}

async function openStatus(value: Results, action: string) {
  const f = await workspace(value);
  const button = f.query('.task-status-button');
  assert(button.textContent?.includes(action), button.textContent ?? '');
  await act(async () => { button.click(); });
  return f;
}

Given('资料汇总任务的普通分片同时有正在处理和排队的部分', async function (this: SpecWorld) {
  const model = new MapQueueModel();
  const first = model.pending('assistance').map(work => model.start(work));
  assert(model.answer(first[0]!).ok);
  model.start();
  assert.equal(model.queue.filter(item => item.status === 'running').length, 4);
  assert.equal(model.queue.filter(item => item.status === 'queued').length, 3);
  const snapshot = await project(model.snapshot);
  assert.equal(snapshot.tasks[0]!.stage, undefined);
  results.set(this, { snapshot });
});
When('用户从当前任务状态查看分工进度', async function (this: SpecWorld) {
  await openStatus(state(this), '查看分工');
});
Then('用户可核对处理数和排队数以及各部分目标与状态', function (this: SpecWorld) {
  const f = state(this).panel!;
  const section = f.query('[aria-label="分工进度"]');
  assert.match(section.textContent!, /处理中\s*4/);
  assert.match(section.textContent!, /排队\s*3/);
  for (let n = 1; n <= 8; n++) {
    const item = [...section.querySelectorAll('li')].find(row => row.textContent?.includes(`读取doc-${n}`));
    assert(item, `缺少第 ${n} 片`);
    assert.match(item.textContent!, n === 1 ? /已完成/ : n <= 5 ? /处理中/ : /排队/);
  }
  assert.deepEqual(f.requests, []);
});

Then('分工进度只计入成功项且交接说明使用成员显示名', function (this: SpecWorld) {
  const f = state(this).panel!;
  const progress = f.query('progress[aria-label="已完成的分工"]');
  assert.equal(progress.getAttribute('value'), '1');
  assert.equal(progress.getAttribute('max'), '8');
  assert.match(f.query('.notice-message').textContent!, /8 项工作.*4 位成员.*交给方案师/);
  assert(!f.container.textContent!.includes('再交回 A'));
  assert.deepEqual(f.requests, []);
});

const draft = '月报初稿中含有内部执行记录。';
const finalText = '本月交付三项新功能。';
const issue = '请移除内部执行记录，保留可核对的来源。';
const source = 'https://example.test/weekly';
function submit(run: CollaborativePublicationModel, text: string, replacesArtifactId?: string) {
  const owner = run.claim(run.pending('owner')[0]!);
  assert(run.send({ type: 'DELIVER', workId: owner.id, fence: owner, attempt: owner.attempt, text,
    artifactIds: [], artifacts: [{ name: '月报.md', content: text, ...(replacesArtifactId ? { replacesArtifactId,
      sourceItems: [{ sourceDocId: source, sourceEvidenceId: 'P1', status: '已核实', text: '本周投产' }] } : {}) }] }).ok);
}

function revision() {
  const run = new CollaborativePublicationModel();
  run.context.config.limits.retries = 30;
  run.context.config.limits.ordinary = 50;
  submit(run, draft);
  const check = run.claimCheck(), candidate = run.context.candidate!;
  const criteriaResults = candidate.acceptance!.criteria.map(({ id }) => id.endsWith(':publication')
    ? { criterionId: id, status: 'failed' as const, reason: issue, affectedFields: ['text'] }
    : { criterionId: id, status: 'passed' as const });
  assert.equal(criteriaResults.filter(item => item.status === 'failed').length, 1);
  assert(run.send({ type: 'CHECK_RESULT', workId: check.id, fence: check, attempt: check.attempt,
    resultId: 'first-check', candidateRevision: candidate.revision!, criteriaResults }).ok);
  return run;
}

function exhaust(run: CollaborativePublicationModel) {
  const work = run.claim(run.pending('owner')[0]!);
  for (let i = 1; i <= 3; i++) {
    assert(run.send({ type: 'CONSUME', intentId: work.id, fence: work, attempt: work.attempt }).ok);
    const response = run.send({ type: 'REGENERATE_MODEL_OUTPUT', intentId: work.id, fence: work, attempt: work.attempt,
      issue: 'invalid_work_output', diagnostic: { invalidFields: ['text'] } });
    assert.equal(response.code, i === 3 ? 'PUBLICATION_REPAIR_EXHAUSTED' : 'OK');
  }
  assert.equal(run.context.outcome, 'partial');
}

const stoppedReviews = new WeakMap<SpecWorld, WorkspaceRevision>();
const timeout = { timeout: 45_000 };
After(timeout, async function (this: SpecWorld) { await stoppedReviews.get(this)?.close(); });
Given('月报正文连续修订失败后只交付了部分结果', timeout, async function (this: SpecWorld) {
  const model = revision();
  exhaust(model);
  const fixture = new WorkspaceRevision('BT_U40');
  stoppedReviews.set(this, fixture);
  await fixture.givenStopped(model.snapshot);
});
When('用户查看群状态和核检问题并选择补充要求', timeout, async function (this: SpecWorld) {
  await stoppedReviews.get(this)!.openRevision();
});
Then('用户可以辨认部分交付和待补项且明确确认之前不会继续执行', timeout, async function (this: SpecWorld) {
  await stoppedReviews.get(this)!.verifyPending(issue);
});

Given('月报只有发布要求未通过且正在修订正文', async function (this: SpecWorld) {
  const model = revision();
  const snapshot = await project(model.snapshot);
  assert.equal(snapshot.tasks[0]!.phase, 'running');
  results.set(this, { model, snapshot });
});
When('用户查看此次核检并跟进到同类问题连续三次导致停止', async function (this: SpecWorld) {
  const s = state(this), model = s.model!;
  const f = await openStatus(s, '查看核检');
  s.revising = f.query('[aria-label="发布核检"]').textContent!;
  await f.close(); delete s.panel;
  exhaust(model);
  s.snapshot = await project(model.snapshot);
  await openStatus(s, '查看核检');
});
Then('用户能辨认上次核检通过数和问题字段以及本次自动纠错已停止', function (this: SpecWorld) {
  const s = state(this), total = s.model!.context.candidate!.acceptance!.criteria.length;
  const stopped = s.panel!.query('[aria-label="发布核检"]').textContent!;
  for (const text of [s.revising!, stopped]) {
    assert(text.includes(`${total - 1}/${total} 项通过`), text);
    assert(text.includes(issue), text);
    assert.match(text, /正文/);
    assert(text.includes(s.model!.context.candidate!.revision!), text);
  }
  assert.match(s.revising!, /修订中|正在修订/);
  assert.match(stopped, /自动纠错已停止/);
  assert.match(stopped, /连续同类失败\s*3\s*次/);
});
Then('未通过的稿件不能作为已核准成稿复制', async function (this: SpecWorld) {
  const { snapshot, panel } = state(this);
  assert(panel);
  assert(snapshot.tasks[0]!.artifacts.some(file => file.content === draft));
  assert.deepEqual(snapshot.tasks[0]!.currentArtifactIds, []);
  const published = '[aria-label="复制成稿"],[aria-label="成稿"],[aria-label="引用到新任务"]';
  assert(!panel.container.querySelector(published));
  await panel.click('查看 月报.md');
  assert(panel.query('#workspace-details').textContent!.includes(draft));
  assert(!panel.container.querySelector(published));
});

Given('已发布月报的任务同时保留了内部执行记录', async function (this: SpecWorld) {
  const run = new CollaborativePublicationModel();
  submit(run, finalText);
  assert(run.review(run.claimCheck(), true).ok);
  const snapshot = await project(run.snapshot);
  assert.equal(snapshot.tasks[0]!.outcome, 'complete');
  assert(snapshot.tasks[0]!.trace.some(record => record.event === 'CHECK_RESULT'));
  results.set(this, { snapshot });
});
When('用户复制月报成稿并导出任务记录', async function (this: SpecWorld) {
  const s = state(this);
  s.detail = new DetailActionsFixture({ snapshot: s.snapshot, target: { taskId: s.snapshot.tasks[0]!.id } });
  await s.detail.mount();
  await s.detail.click('复制成稿');
  await s.detail.click('导出任务记录');
});
Then('剪贴板只包含月报正文且导出记录保留内部过程', async function (this: SpecWorld) {
  const f = state(this).detail!;
  assert.deepEqual(f.copies.map(item => item.text), [finalText]);
  assert.equal(f.downloads.length, 1);
  const text = await f.downloadText();
  assert.match(text, /CHECK_RESULT/);
  assert(text.includes(finalText));
  assert.deepEqual(f.requests, []);
});

Given('新版月报有明确的旧稿来源且新版超过可引用大小', async function (this: SpecWorld) {
  const run = revision(), old = run.context.candidate!.artifactIds[0]!;
  submit(run, finalText + '周报明细'.repeat(2800), old);
  assert(run.review(run.claimCheck(), true).ok);
  const snapshot = await project(run.snapshot), task = snapshot.tasks[0]!;
  const current = task.artifacts.find(item => item.id === task.currentArtifactIds![0])!;
  assert.equal(current.replacesArtifactId, old);
  assert(Buffer.byteLength(current.content) > 32 * 1024 && current.content.length < 32 * 1024);
  results.set(this, { snapshot });
});
When('用户打开这版月报并比较两个版本', async function (this: SpecWorld) {
  const f = await workspace(state(this));
  await f.click('查看 月报.md');
  assert.match(f.query('#workspace-details').textContent!, /32\s*KiB/);
  await f.click('版本对照');
  const sources = [...f.container.querySelectorAll('summary')].find(summary => summary.textContent?.includes('依据与来源'));
  assert(sources);
  await act(async () => { sources.click(); });
});
Then('用户能辨认旧稿和新版内容并提前看到引用限制', function (this: SpecWorld) {
  const f = state(this).panel!, panel = f.query('#workspace-details');
  assert.equal(f.label('版本对照').getAttribute('aria-expanded'), 'true');
  assert(panel.querySelector('del')?.textContent?.includes(draft));
  assert(panel.querySelector('ins')?.textContent?.includes(finalText));
  const reference = panel.querySelector(`details a[href="${source}"]`);
  assert(reference?.closest('details')?.textContent?.includes('P1'));
  assert(!panel.querySelector('[aria-label="引用到新任务"]'));
  assert.deepEqual(f.requests, []);
});

Given('月报因反复修订未通过而停止后又继续并成功交付', async function (this: SpecWorld) {
  const run = revision();
  exhaust(run);
  assert(run.send({ type: 'CONTINUE', text: '只修订正文' }).ok);
  submit(run, finalText);
  assert(run.review(run.claimCheck(), true).ok);
  const snapshot = await project(run.snapshot);
  assert.equal(snapshot.tasks[0]!.outcome, 'complete');
  assert.equal(snapshot.messages.filter(message => message.kind === 'final').length, 2);
  results.set(this, { snapshot });
});
When('用户回看月报的两次结果', async function (this: SpecWorld) {
  const f = await workspace(state(this));
  const prior = [...f.container.querySelectorAll('article')].find(message => message.textContent?.includes('已停止自动纠错'));
  const button = prior?.querySelector<HTMLButtonElement>('[aria-label="查看消息详情"]');
  assert(button);
  await act(async () => { button.click(); });
});
Then('原来未通过的消息不得被标成成功交付且新稿显示已交付', function (this: SpecWorld) {
  const f = state(this).panel!, messages = [...f.container.querySelectorAll('article')];
  const badge = (text: string) => messages.find(item => item.textContent?.includes(text))?.querySelector('.delivery-label')?.textContent;
  assert.equal(badge('已停止自动纠错'), '部分交付');
  assert.equal(f.query('#workspace-details .task-state').textContent, '部分交付');
  assert(!f.container.querySelector('[aria-label="复制成稿"]'));
  assert.equal(badge(finalText), '交付');
});

When('用户分别从月报预览和任务记录复制内容', async function (this: SpecWorld) {
  const s = state(this), taskId = s.snapshot.tasks[0]!.id;
  const f = s.detail = new DetailActionsFixture({ snapshot: s.snapshot, target: { taskId } });
  await f.mount();
  await f.click('查看 月报.md');
  const preview = f.container.querySelector('[aria-label="报告预览"]');
  assert(preview);
  assert.equal(preview.querySelectorAll('button[aria-label^="复制"]').length, 1);
  assert.equal(preview.querySelectorAll('button[aria-label^="下载"],button[aria-label^="导出"]').length, 1);
  await f.click('复制成稿');
  assert.match(f.feedback, /已复制成稿/);
  await f.click('下载成稿');
  assert.match(f.feedback, /已开始下载成稿/);
  await act(async () => {
    const back = [...preview.querySelectorAll('button')].find(button => button.textContent?.includes('返回详情'));
    assert(back);
    back.click();
  });
  assert(!f.feedback.includes('成稿'));
  assert(!f.container.querySelector('button[aria-label="复制详情"]'));
  await f.click('复制成稿');
  assert.equal(f.feedback, '已复制成稿');
  await f.click('复制任务记录');
});
Then('每次操作和反馈都表明复制对象且只有任务记录包含内部过程', async function (this: SpecWorld) {
  const f = state(this).detail!;
  assert.equal(f.feedback, '已复制任务记录');
  assert.equal(f.copies.length, 3);
  assert.deepEqual(f.copies.slice(0, 2).map(copy => copy.text), [finalText, finalText]);
  assert.equal(await f.downloadText(), finalText);
  assert.match(f.copies[2]!.text, /CHECK_RESULT/);
  assert(f.copies[2]!.text.includes(finalText));
  assert.deepEqual(f.requests, []);
});
