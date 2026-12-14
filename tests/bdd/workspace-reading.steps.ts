import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { act, createElement } from 'react';
import type { Message } from '../../src/types.js';
import type { WebRoom } from '../../src/web/contracts.js';
import { WebService } from '../../src/web/service.js';
import { WorkRunner } from '../../src/runner.js';
import { Workspace } from '../../web/src/App.js';
import { configuration } from '../helpers.js';
import { fixtureCheck } from '../delivery-protocol-fixture.js';
import { DebugUIFixture } from '../task-debug-ui-fixture.js';
import type { SpecWorld } from './steps.js';

function messages(count: number): Message[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `item-${i}`, taskId: 'month', author: 'A', kind: 'answer', text: `进度更新 ${i + 1}`, at: i,
  }));
}

async function setup(world: SpecWorld, service?: WebService) {
  const ui = new DebugUIFixture();
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const chats: WebRoom[] = [
    { id: 'a', title: '月报', createdAt: 1 },
    { id: 'b', title: '攻略', createdAt: 2 },
  ];
  const feed = messages(12);
  let selected: string | undefined;
  function render() {
    const rooms = service?.rooms() ?? chats;
    const room = rooms.find(item => item.id === selected) ?? rooms[0]!;
    root.render(createElement(Workspace, { workspace: {
      rooms, roomId: room.id, connected: true, error: '', setError() {},
      snapshot: service?.snapshot(room.id) ?? { room, agents: [], messages: room.id === 'a' ? feed : [], tasks: [], works: [], events: [],
        activeTaskId: null, serverTime: 0, modelConfigured: true },
      chooseRoom: id => { selected = id; render(); },
      createRoom: async () => assert.fail(), setRoomArchived: async () => assert.fail(), refreshRooms: async () => assert.fail(),
    } }));
  }
  const fixture = { ui, feed, render, service, close: async () => {
    await act(async () => root.unmount());
    await ui.close();
    await service?.close();
  } };
  runs.set(world, fixture);
  return fixture;
}
const runs = new WeakMap<SpecWorld, Awaited<ReturnType<typeof setup>>>();
const titles = () => [...document.querySelectorAll('.room-button')].map(button => button.textContent);
After(async function (this: SpecWorld) { await runs.get(this)?.close(); });

Given('群列表同时有运行中和等待用户处理的工作', async function (this: SpecWorld) {
  const web = new WebService({ ...configuration(), inputAnalysis: { enabled: false } }, ':memory:');
  const f = await setup(this, web);
  for (const title of ['月报', '攻略', '故障', '历史']) {
    const room = web.createRoom(title);
    const task = web.engine.submit(room.id, { id: 'request', text: title }).taskId;
    assert(task);
    assert.equal(web.rooms().find(item => item.id === room.id)?.status, 'running');
    if (title === '攻略' || title === '历史') {
      assert(web.engine.send(room.id, task, { type: 'WAIT_USER', id: 'ask', at: Date.now(), question: '哪天出发？' }).ok);
      if (title === '历史') web.setRoomArchived(room.id, 'archive', true);
    } else if (title === '故障') {
      assert(web.engine.send(room.id, task, { type: 'EXHAUSTED', id: 'limit', at: Date.now(), reason: '额度耗尽' }).ok);
    }
  }
  assert.deepEqual(web.rooms().map(item => item.status), ['running', 'attention', 'fault', 'attention']);
  await act(async () => f.render());
  assert.deepEqual(titles(), ['月报', '攻略', '故障']);
  for (const [name, status] of [['月报', '进行中'], ['攻略', '待我处理'], ['故障', '异常']] as const) {
    const id = f.ui.button(name).getAttribute('aria-describedby');
    assert(id && document.getElementById(id)?.textContent === status);
  }
});
When('用户选择只看待我处理的群聊', async function (this: SpecWorld) {
  await runs.get(this)!.ui.click('待我处理 1');
});
Then('只列出等待用户的群且还可以恢复全部群聊', async function (this: SpecWorld) {
  const { ui, service, render } = runs.get(this)!;
  assert(service);
  assert.deepEqual(titles(), ['攻略']);
  await ui.click('攻略');
  assert.equal(document.querySelector('h1')?.textContent, '攻略');
  await ui.click('群聊');
  assert.deepEqual(titles(), ['月报', '攻略', '故障']);
  const trip = service.rooms().find(room => room.title === '攻略')!;
  const task = service.snapshot(trip.id).activeTaskId!;
  assert(service.engine.send(trip.id, task, { type: 'HUMAN_DECISION', id: 'reply', at: Date.now(), text: '周五' }).ok);
  assert.equal(service.rooms().find(item => item.id === trip.id)?.status, 'running');
  const runner = new WorkRunner(service.engine, { execute: async work => work.kind === 'check'
    ? fixtureCheck(work.payload.candidate) : { type: 'deliver', text: '周五出发。', artifactIds: [] } });
  assert(await runner.runOne(trip.id, task));
  assert(await runner.runOne(trip.id, task));
  assert.equal(service.rooms().find(item => item.id === trip.id)?.status, 'complete');
  await act(async () => render());
  assert.equal(document.getElementById(ui.button('攻略').getAttribute('aria-describedby')!)?.textContent, '已完成');
  await ui.click('待我处理');
  assert.deepEqual(titles(), []);
  assert.equal(ui.requests.length, 0);
});

// happy-dom has no layout. Supply a measured viewport and reflow the rows on return.
Given('用户在较长对话中离开底部阅读旧消息', async function (this: SpecWorld) {
  const f = await setup(this);
  await act(async () => f.render());
  const log = document.querySelector<HTMLElement>('[role="log"]')!;
  const height = () => f.feed.length > 12 ? 120 : 100;
  Object.defineProperties(log, {
    clientHeight: { value: 250 }, scrollHeight: { get: () => f.feed.length * height() },
    getBoundingClientRect: { value: () => ({ top: 0, bottom: 250 }) },
  });
  const prototype = f.ui.window.HTMLElement.prototype;
  const original = prototype.getBoundingClientRect;
  const close = f.close;
  f.close = async () => { prototype.getBoundingClientRect = original; await close(); };
  prototype.getBoundingClientRect = function () {
    const id = this.dataset.messageId;
    if (!id) return original.call(this);
    const top = f.feed.findIndex(message => message.id === id) * height() - log.scrollTop;
    return new f.ui.window.DOMRect(0, top, 400, height());
  };
  await act(async () => { log.scrollTop = 215; log.dispatchEvent(new Event('scroll')); });
  assert.equal(document.querySelectorAll('article')[2]?.getBoundingClientRect().top, -15);
});
When('用户切群后原群收到新消息再切回原群', async function (this: SpecWorld) {
  const { ui, feed } = runs.get(this)!;
  await ui.click('攻略');
  assert(!document.querySelector('[aria-label="滚动到最新消息"]'));
  feed.push(...messages(16).slice(12));
  await ui.click('月报');
});
Then('仍能从原位置阅读并可跳到第一条新消息', async function (this: SpecWorld) {
  const { ui } = runs.get(this)!;
  const rows = document.querySelectorAll('article');
  assert.equal(rows[2]!.getBoundingClientRect().top, -15);
  await ui.click('4 条新消息，跳到第一条');
  assert.equal(document.activeElement, rows[12]);
  assert.equal(rows[12]!.getBoundingClientRect().top, 0);
  await ui.click('滚动到最新消息');
  assert(!document.querySelector('[aria-label$="跳到第一条"]'));
  assert(!document.querySelector('[aria-label="滚动到最新消息"]'));
});
