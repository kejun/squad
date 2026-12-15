import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { After, Before, Given, Then, When } from '@cucumber/cucumber';
import type { Message } from '../../src/types.js';
import { PiHostFixture, type Submission } from '../pi-host-fixture.js';
import { sqliteTask } from '../web-worker-fixture.js';
import type { SpecWorld } from './steps.js';

interface HostWorld extends SpecWorld {
  host: PiHostFixture;
  first: Submission;
  second: Submission;
  inflight: Submission & { work: string };
  ticket?: number;
  history: Message[];
  saved: Buffer;
  rejection: string;
}
const timeout = { timeout: 30_000 };
Before({ tags: '@pi_host' }, function (this: HostWorld) { this.host = new PiHostFixture(); });
After({ tags: '@pi_host', ...timeout }, async function (this: HostWorld) { await this.host?.dispose(); });

Given('宿主使用全新的{string}且 Pi 开关为{string}', function (this: HostWorld, database: string, flag: string) {
  if (database === '内存库') this.host.env.WEB_DATABASE = ':memory:';
  else assert.equal(database, '文件库');
  if (flag !== '未设置') writeFileSync(join(this.host.directory, '.env'), 'SQUAD_PI_DURABLE=' + flag + '\n');
});
When('用户启动宿主并提交一条新委托', timeout, async function (this: HostWorld) {
  await this.host.start();
  this.first = await this.host.submit('first');
});
Then('宿主应使用{string}并且只接收一次委托', timeout, async function (this: HostWorld, mode: string) {
  const f = this.host;
  await f.settled(this.first);
  assert.equal(f.owners.length, 1);
  if (mode === '持久派发') f.assertDispatch(this.first, f.owners[0]!);
  else {
    assert.equal(mode, '直接派发');
    assert(!existsSync(f.pi));
    assert(!existsSync(join(f.directory, ':memory:.pi.sqlite')));
  }
  await f.stop();
});

Given('{string}的宿主已保存历史委托且新委托的模型请求仍在途中', timeout, async function (this: HostWorld, mode: string) {
  const f = this.host;
  await f.start(mode === '仅有业务库' ? '0' : undefined);
  this.first = await f.submit('history');
  this.history = await f.settled(this.first);
  this.inflight = await f.inFlight();
  if (mode === '仅有业务库') assert(!existsSync(f.pi));
  else {
    assert.equal(mode, '已有持久派发');
    this.ticket = f.assertDispatch(this.inflight, this.inflight.work);
  }
});
When('宿主意外退出并以默认配置重新打开原业务库', timeout, async function (this: HostWorld) {
  await this.host.crash();
  await this.host.start();
});
Then('历史委托应保留且 Pi 应按原工作身份恢复中断的请求', timeout, async function (this: HostWorld) {
  const f = this.host;
  assert.deepEqual(await f.settled(this.first), this.history);
  await f.settled(this.inflight);
  const ticket = f.assertDispatch(this.inflight, this.inflight.work);
  if (this.ticket !== undefined) assert.equal(ticket, this.ticket);
  assert.equal(f.owners.length, 3);
  assert.deepEqual(f.owners.slice(1), [this.inflight.work, this.inflight.work]);
});
Then('重新提交原消息也只有一个逻辑任务和一份回复', timeout, async function (this: HostWorld) {
  await this.host.repeat(this.inflight);
  await this.host.settled(this.inflight);
  await this.host.stop();
  assert.equal(this.host.owners.length, 3);
});

Given('默认宿主已派发一条尚未返回的普通模型请求', timeout, async function (this: HostWorld) {
  await this.host.start();
  this.inflight = await this.host.inFlight();
  this.host.assertDispatch(this.inflight, this.inflight.work);
});
When('运维人员正常关闭宿主并以默认配置重启', timeout, async function (this: HostWorld) {
  await this.host.stop();
  await this.host.start();
});
Then('原宿主应正常释放资源且已停止的请求不得再次执行', timeout, async function (this: HostWorld) {
  await this.host.settled(this.inflight, 'stopped');
  await this.host.stop();
  assert.deepEqual(this.host.owners, [this.inflight.work]);
});

Given('默认宿主已保存一条委托并正常关闭', timeout, async function (this: HostWorld) {
  const f = this.host;
  await f.start();
  this.first = await f.submit('first');
  this.history = await f.settled(this.first);
  f.assertDispatch(this.first, f.owners[0]!);
  await f.stop();
  this.saved = readFileSync(f.pi);
});
When('运维人员关闭 Pi 并使用原库办理第二条委托', timeout, async function (this: HostWorld) {
  await this.host.start('0');
  this.second = await this.host.submit('second');
  await this.host.settled(this.second);
  await this.host.stop();
});
Then('原持久派发记录应保持不变', function (this: HostWorld) {
  assert(readFileSync(this.host.pi).equals(this.saved));
});
Then('重新开启后两条委托仍可查看且新委托使用持久派发', timeout, async function (this: HostWorld) {
  const f = this.host;
  await f.start('1');
  assert.deepEqual(await f.settled(this.first), this.history);
  await f.settled(this.second);
  const third = await f.submit('third');
  await f.settled(third);
  await f.stop();
  assert.equal(f.owners.length, 3);
  f.assertDispatch(third, f.owners[2]!);
});

Given('原业务库有中断的模型请求且 Pi 存储路径无法打开', timeout, async function (this: HostWorld) {
  const f = this.host;
  await f.start('0');
  this.inflight = await f.inFlight();
  await f.crash();
  mkdirSync(f.pi);
});
When('运维人员按默认配置启动宿主', timeout, async function (this: HostWorld) {
  this.rejection = await this.host.failedStart();
});
Then('宿主应报告存储故障并释放资源且不接收工作', function (this: HostWorld) {
  assert.match(this.rejection, /unable to open database file|SQLITE_CANTOPEN/i);
  assert.deepEqual(this.host.owners, [this.inflight.work]);
  const { room, task, work } = this.inflight;
  const saved = sqliteTask(this.host.directory, room, task);
  assert.equal(saved.context.intents.find(intent => intent.id === work)?.status, 'inflight');
});
Then('显式关闭 Pi 后应能按原工作身份完成中断的请求', timeout, async function (this: HostWorld) {
  await this.host.start('0');
  await this.host.settled(this.inflight);
  await this.host.stop();
  assert.deepEqual(this.host.owners, [this.inflight.work, this.inflight.work]);
});
When('运维人员使用该配置启动宿主', timeout, async function (this: HostWorld) {
  this.rejection = await this.host.failedStart();
});
Then('宿主应退出且指出{string}', function (this: HostWorld, key: string) {
  assert(this.rejection.includes(key), this.rejection);
});
