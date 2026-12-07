import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { TeamEngine } from '../../src/engine.js';
import type { LocalOperation } from '../../src/local-operation.js';
import { LocalRuntime } from '../../src/local-runtime.js';
import type { MeasurementSink } from '../../src/measurement.js';
import { WorkRunner } from '../../src/runner.js';
import { SqliteStore } from '../../src/store.js';
import { InputIntentFixture, intentConfig, parsedIntent } from '../input-intent-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import { userMessages } from '../model-request-schema-fixture.js';
import type { SpecWorld } from './steps.js';

const partitions = ['first', 'second'].map(id => ({ id, objective: `核对${id}资料`, expectedOutput: '文档正文' }));
const spec = parsedIntent('request', {
  objective: '分别核对语雀资料并合并结果', constraints: [], expectedOutputs: ['资料合并'], acceptanceCriteria: ['保留正文来源'],
  decomposition: { kind: 'mapReduce', partitions, synthesis: '保留每份资料的正文与来源' },
});
const approvalReceipt = (operation: LocalOperation) => operation.approval?.status === 'approved' && !operation.approval.sessionGrantId;
type Approval = { workId: string; operationId: string; approvalId: string };
type Mode = 'restart' | 'usage';

class YuqueFixture {
  runtime!: LocalRuntime;
  readonly f = new InputIntentFixture(intentConfig({ ordinary: 30, retries: 4 }), true);
  readonly processStarts: { operationId: string; at: number }[] = [];
  waitForApproval?: (approval: Approval) => void;
  firstWorkId = '';
  private original?: LocalOperation;
  private originalDeadline?: number | null;
  private ordinaryBeforeRestart = 0;
  private retryAt = 0;

  constructor(readonly mode: Mode, readonly diagnosis: 'pending' | 'required' = 'pending') {}

  async prepare() {
    const root = this.f.directory!;
    await mkdir(join(root, 'workspace'));
    // The controlled path behaves like the reported CLI boundary. No network or user account is used.
    await writeFile(join(root, 'yuque'), `#!/bin/sh
case "$*" in
  --help) printf '%s\\n' 'Usage: yuque show doc <group>/<book>/<doc>'; exit ;;
  --version) printf '%s\\n' 'fixture-version'; exit ;;
  'show doc team/book/first')
    if [ ! -f "${join(root, 'device-ready')}" ]; then
      echo 'Error: device license authorization ${this.diagnosis}' >&2
      exit 12
    fi ;;
  'show doc team/book/second') ;;
  *) echo 'unexpected document arguments' >&2; exit 13 ;;
esac
printf '原文回执：%s\\n' "$3"
`, { mode: 0o700 });
    this.f.config.skillSearch = { enabled: false };
    await this.openRuntime();
    this.f.response = request => {
      if (request.kind === 'interpretation') return modelResponse({ type: 'interpretation', spec });
      assert.equal(request.kind, 'assistance');
      const part = request.context.partition as { id: string };
      const receipt = userMessages(request).filter(message => message.type === 'local_tool_result').at(-1);
      const run = (args: string[]) => modelResponse({ type: 'runCli', executable: 'yuque', args });
      if (this.mode === 'usage') {
        if (!receipt) return run(['--help']);
        const payload = receipt.data as { stdout?: string };
        if (payload.stdout?.includes('Usage:')) return run(['--version']);
        if (payload.stdout === 'fixture-version\n') return run(['show', 'doc', 'https://www.yuque.com/team/book/first']);
        return modelResponse({ type: 'answer', status: 'partial', text: '已取得语雀命令用法和安装信息' });
      }
      if (!receipt) return run(['show', 'doc', `team/book/${part.id}`]);
      assert.equal(receipt.code, 'succeeded', '探测失败时应暂停，确认授权后模型才能继续综合');
      assert.equal((receipt.data as { stdout?: string }).stdout, `原文回执：team/book/${part.id}\n`);
      return modelResponse({ type: 'answer', text: `已核对${part.id}的原文回执` });
    };
    const objective = '请分别读取两份语雀文档，汇总并保留各自的来源';
    assert(this.f.submit(objective, { goal: {
      text: objective, constraints: [], criteria: ['每份文档保留出处'], requiredArtifacts: 0,
      partitionResources: Object.fromEntries(partitions.map(part => [part.id, [
        { kind: 'document' as const, service: 'yuque', namespace: 'team/book', id: part.id },
      ]])),
    } }).ok);
    assert(await this.runner().runOne(this.f.room, this.f.task));
    const candidates = this.pending();
    assert.equal(candidates.length, 1);
    this.firstWorkId = candidates[0]!.id;
  }

  private async openRuntime() {
    const root = this.f.directory!;
    this.runtime = await LocalRuntime.create({ dataRoot: join(root, 'runtime'), workspaceRoot: join(root, 'workspace'),
      cliCatalog: [{ command: 'yuque', execution: 'host', helpArgs: ['--help'], description: '读取资料的受控宿主命令' }],
      commandEnv: { yuque: { PATH: root + ':/usr/bin:/bin' } },
      backend: { available: false, execute: async () => assert.fail('宿主读取不应进入沙箱') },
      clock: () => this.f.now, catalogRefreshIntervalMs: 0,
    });
    this.f.engine = new TeamEngine(this.f.store, this.f.config, () => this.f.now, undefined,
      () => this.runtime.executionMemoryInventory(), () => this.runtime.skillCatalogId);
  }

  private runner() {
    const observe: MeasurementSink = (context, event) => {
      if (event.phase === 'local.approvalRequired' && !event.sessionApproved) {
        const approval = { workId: context.workId, operationId: event.operationId, approvalId: event.approvalId };
        if (this.waitForApproval) this.waitForApproval(approval);
        else this.approve(approval);
      }
      if (event.phase === 'local.processStarted') this.processStarts.push({ operationId: event.operationId, at: this.f.now });
    };
    return new WorkRunner(this.f.engine, this.f.adapter, () => this.f.now, undefined, undefined, this.runtime, observe);
  }

  private approve(approval: Approval) {
    const decision = this.f.engine.decideHostApproval(this.f.room, this.f.task, approval.workId, approval.operationId, approval.approvalId,
      'approve', `fixture-approval:${approval.approvalId}`);
    assert(decision.ok, decision.code);
    this.runtime.notifyWorkspace(`approval:${approval.operationId}`);
  }

  private pending() { return this.f.engine.pending(this.f.room, this.f.task).filter(work => work.kind === 'assistance'); }
  private first() { return this.f.context().intents.find(work => work.id === this.firstWorkId)!; }
  private wake() {
    const states = this.f.context().discussion!.mapReduce!.scheduling?.readPrerequisites ?? [];
    const path = states.find(item => item.status === 'waiting');
    assert(path?.retryAt !== undefined);
    return path.retryAt;
  }

  async firstRead() {
    assert(await this.runner().runOne(this.f.room, this.f.task, this.firstWorkId));
    const original = this.first().localOperations?.[0];
    assert(original && approvalReceipt(original));
    this.original = structuredClone(original);
    assert.equal(this.original.result?.data.readPrerequisite && (this.original.result.data.readPrerequisite as { kind: string }).kind, 'device_authorization');
    assert.equal(this.processStarts.length, 1);
    assert.equal(this.pending().length, 0);
    this.retryAt = this.wake();
    assert(this.retryAt - this.f.now >= 10_000 && this.retryAt - this.f.now <= 30_000);
    this.originalDeadline = this.first().deadline;
    this.ordinaryBeforeRestart = this.f.context().usage.ordinary;
  }

  async restart() {
    await this.runtime.close();
    this.f.store.close();
    this.f.store = new SqliteStore(this.f.path!);
    await this.openRuntime();
    this.f.engine.recover(this.f.room);
    this.f.now = this.retryAt - 1;
    this.f.engine.tick(this.f.room);
    assert.equal(await this.runner().runOne(this.f.room, this.f.task, this.firstWorkId), false);
  }

  verifyWait() {
    assert.equal(this.processStarts.length, 1);
    assert.equal(this.wake(), this.retryAt);
    assert.equal(this.first().deadline, this.originalDeadline);
    assert.equal(this.f.context().usage.ordinary, this.ordinaryBeforeRestart);
    assert.deepEqual(this.first().localOperations, [this.original]);
  }

  async probeAndComplete() {
    this.f.now = this.retryAt;
    this.f.engine.tick(this.f.room);
    assert.deepEqual(this.pending().map(work => work.id), [this.firstWorkId]);
    await writeFile(join(this.f.directory!, 'device-ready'), '');
    let handle!: (approval: Approval) => void;
    const awaitingApproval = new Promise<Approval>(resolve => { handle = resolve; });
    this.waitForApproval = handle;
    const probe = this.runner().runOne(this.f.room, this.f.task, this.firstWorkId);
    const approval = await Promise.race([awaitingApproval, probe.then(() => assert.fail('补试应等待新的按次批准'))]);
    delete this.waitForApproval;
    assert.equal(this.processStarts.length, 1, '首次批准不能作为补试批准');
    this.approve(approval);
    assert(await probe);
    this.f.engine.flushResults(this.f.room, this.f.task);
    const [next] = this.pending();
    assert(next && next.id !== this.firstWorkId);
    assert(await this.runner().runOne(this.f.room, this.f.task, next.id));
    this.f.engine.flushResults(this.f.room, this.f.task);
  }

  verifyProbe() {
    const [first, probe] = this.first().localOperations ?? [];
    assert.deepEqual(first, this.original);
    assert.equal(this.first().localOperations?.length, 2);
    assert(probe && approvalReceipt(probe));
    assert.notEqual(probe.approval!.id, first!.approval!.id);
    assert.deepEqual(probe.action, first!.action);
    assert.equal(probe.status, 'succeeded');
    assert.equal(this.first().deadline, this.originalDeadline);
    assert.deepEqual(this.processStarts.slice(0, 2), [{ operationId: first!.id, at: 100 }, { operationId: probe.id, at: this.retryAt }]);
  }

  verifyCompletion() {
    const queue = this.f.context().discussion!.mapReduce!.queue!;
    assert.deepEqual(queue.map(part => [part.status, part.attempt]), [['succeeded', 1], ['succeeded', 1]]);
    assert.equal(this.processStarts.length, 3);
    assert.equal(new Set(this.processStarts.map(start => start.operationId)).size, 3);
    assert.equal(this.f.context().usage.ordinary, this.f.requests.length + this.processStarts.length);
    assert.equal(this.f.context().usage.retries, 1);
  }

  async readUsage() { assert(await this.runner().runOne(this.f.room, this.f.task, this.firstWorkId)); }
  verifyUsage() {
    const messages = userMessages(this.f.requests.at(-1)!);
    const failure = messages.filter(message => message.type === 'local_tool_result').at(-1);
    assert.equal(failure?.code, 'CLI_YUQUE_TARGET_FORMAT');
    assert.match(JSON.stringify(failure.data), /<group>\/<book>\/<doc>/);
    assert.equal(this.processStarts.length, 2);
    const operations = this.first().localOperations!.filter(operation => operation.startedAt !== undefined);
    assert.deepEqual(operations.map(operation => operation.action.type === 'runCli' ? operation.action.args : null), [['--help'], ['--version']]);
  }

  verifyNotReady() {
    const states = this.f.context().discussion!.mapReduce!.scheduling?.readPrerequisites ?? [];
    assert(states.every(state => state.status !== 'ready'));
    assert(this.first().localOperations?.every(operation => !operation.result?.data.readPrerequisite));
  }

  async close() { await this.runtime?.close(); this.f.close(); }
}

const fixtures = new WeakMap<SpecWorld, YuqueFixture>();
function current(world: SpecWorld) { const fixture = fixtures.get(world); assert(fixture); return fixture; }
async function prepare(world: SpecWorld, mode: Mode, diagnosis?: 'pending' | 'required') {
  const fixture = new YuqueFixture(mode, diagnosis);
  fixtures.set(world, fixture);
  await fixture.prepare();
  return fixture;
}
After(async function (this: SpecWorld) { await fixtures.get(this)?.close(); });
Given('同一宿主语雀路径的首个分片获得按次批准并收到设备授权「{word}」',
  async function (this: SpecWorld, diagnosis: 'pending' | 'required') { await (await prepare(this, 'restart', diagnosis)).firstRead(); });
When('服务从 SQLite 恢复该任务并推进到补试时刻', async function (this: SpecWorld) { await current(this).restart(); });
Then('到期前不得再次启动宿主命令，原等待、截止时间和额度应保留', function (this: SpecWorld) { current(this).verifyWait(); });
When('宿主批准该次补试且设备授权恢复', async function (this: SpecWorld) { await current(this).probeAndComplete(); });
Then('同一分片应执行一次新的只读调用并保留原回执', function (this: SpecWorld) { current(this).verifyProbe(); });
Then('其余分片应完成且每次已启动的调用只计一次执行额度', function (this: SpecWorld) { current(this).verifyCompletion(); });

Given('已安装的宿主语雀可返回帮助和版本', async function (this: SpecWorld) { await prepare(this, 'usage'); });
When('分片取得帮助和版本并误用完整网址读取文档', async function (this: SpecWorld) { await current(this).readUsage(); });
Then('模型应收到支持的文档路径格式且没有文档读取进程启动', function (this: SpecWorld) { current(this).verifyUsage(); });
Then('帮助和版本不得作为设备授权就绪凭证', function (this: SpecWorld) { current(this).verifyNotReady(); });
