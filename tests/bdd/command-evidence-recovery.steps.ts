import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { After, Before, Given, Then, When } from '@cucumber/cucumber';
import { OpenAICompatibleAdapter, WorkRunner } from '../../src/index.js';
import { LocalRuntime } from '../../src/local-runtime.js';
import { InputIntentFixture, intentConfig } from '../input-intent-fixture.js';
import { ControlledProcessBackend } from '../local-tools-fixture.js';
import { mapIntent } from '../map-reduce-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import { outputSchemas, userMessages, type JsonSchema, type SchemaRequest } from '../model-request-schema-fixture.js';
import { assertWorkspaceEvidenceRequest } from '../workspace-evidence-request-assertion.js';
import type { SpecWorld } from './steps.js';

const longBody = 'A'.repeat(4_000) + 'B'.repeat(4_000) + 'C'.repeat(1_003);
const shortBody = 'UNPAGED_COMPLETE_STDOUT';
const workspaceBody = '已保存的工作区材料。';
const privateBody = 'UNASSIGNED_COMMAND_STDOUT';
const answer = { type: 'answer', status: 'success', text: '已核对保存的证据。' };
const invalidCommand = { type: 'runCli', executable: 'node', args: 'invalid' };
const command = (path: string) => ({ type: 'runCli', executable: 'node', args: [path] });
const nextPage = (sourceOperationId: string) => ({ type: 'readEvidence', sourceOperationId, stream: 'stdout', position: 'next' });
const sha256 = (body: string) => createHash('sha256').update(body).digest('hex');

class CommandEvidenceReplay {
  readonly fixture: InputIntentFixture;
  readonly backend = new ControlledProcessBackend();
  readonly requests: SchemaRequest[] = [];
  private runtime?: LocalRuntime;
  private workId = '';
  private resumed = -1;
  private forceAnswer = false;

  constructor(limited: boolean) {
    const config = intentConfig({ retries: 2, ordinary: 50 });
    if (limited) config.models!.services.test!.contextWindowTokens = 56_000;
    this.fixture = new InputIntentFixture(config, true);
  }

  private get work() {
    const work = this.fixture.context().intents.find(item => item.id === this.workId);
    assert(work);
    return work;
  }

  private get operations() { return this.work.localOperations ?? []; }

  private run(workId: string, reply: () => Promise<Response>) {
    const f = this.fixture;
    const adapter = new OpenAICompatibleAdapter(f.config, { clock: () => f.now, transport: async (_url, init) => {
      if (workId === this.workId) this.requests.push(JSON.parse(String(init?.body)) as SchemaRequest);
      return reply();
    } });
    return new WorkRunner(f.engine, adapter, () => f.now, undefined, undefined, this.runtime).runOne(f.room, f.task, workId);
  }

  async prepare() {
    const f = this.fixture;
    const source = join(f.directory!, 'source');
    await mkdir(source);
    await Promise.all([
      writeFile(join(source, 'long.cjs'), `process.stdout.write(${JSON.stringify(longBody)})`),
      writeFile(join(source, 'short.cjs'), `process.stdout.write(${JSON.stringify(shortBody)})`),
      writeFile(join(source, 'private.cjs'), `process.stdout.write(${JSON.stringify(privateBody)})`),
      writeFile(join(source, 'workspace.txt'), workspaceBody),
    ]);
    this.runtime = await LocalRuntime.create({ dataRoot: join(f.directory!, 'runtime'), workspaceRoot: source, skillRoots: [],
      cliCatalog: [], backend: this.backend, clock: () => f.now });
    f.replies.push({ type: 'interpretation', spec: mapIntent() });
    assert(f.submit('分别研究甲乙两个来源，保留出处并汇总差异').ok);
    assert(await f.run());
    const partitions = f.engine.pending(f.room, f.task).filter(item => item.payload.partition);
    const helper = partitions.find(item => item.target === 'B');
    const other = partitions.find(item => item.id !== helper?.id);
    assert(helper && other);
    this.workId = helper.id;
    const privateReplies = [command('private.cjs'), answer];
    assert(await this.run(other.id, async () => modelResponse(privateReplies.shift())));
    const unrelated = f.context().intents.find(item => item.id === other.id)?.localOperations?.[0];
    assert(unrelated?.result?.data.stdout === privateBody && !this.work.evidenceRefs?.includes(unrelated.id));

    assert(await this.run(this.workId, async () => {
      const turn = this.requests.length - 1;
      if (turn === 6) throw new TypeError('Controlled model interruption');
      const read = () => nextPage(this.operations[1]!.id);
      const replies = [() => command('short.cjs'), () => command('long.cjs'), read,
        () => ({ type: 'invokeSkill', name: 'system.readWorkspaceText', inputs: { path: 'workspace.txt' } }), read, read];
      assert(replies[turn]);
      return modelResponse(replies[turn]());
    }));
    const [direct, long, , workspace] = this.operations;
    assert(direct?.result?.data.stdout === shortBody && long?.result?.data.stdout === longBody);
    assert.equal(workspace?.result?.data.stdout, workspaceBody);
    assert.equal(this.operations.length, 6);
    assert.equal(this.work.modelRetry?.status, 'waiting');
  }

  async resume(forceAnswer: boolean) {
    const { fixture: f } = this;
    const retry = this.work.modelRetry;
    assert(retry?.status === 'waiting' && typeof retry.retryAt === 'number');
    const before = this.operations;
    const progress = this.work.readProgress;
    f.now = retry.retryAt;
    f.reopen();
    assert.deepEqual(this.operations, before);
    assert.deepEqual(this.work.readProgress, progress);
    this.resumed = this.requests.length;
    this.forceAnswer = forceAnswer;
    const replies = forceAnswer ? [invalidCommand, invalidCommand, answer] : [answer];
    assert(await this.run(this.workId, async () => {
      const turn = this.requests.length - this.resumed - 1;
      assert(replies[turn]);
      return modelResponse(replies[turn]);
    }));
    assert.equal(this.requests.length - this.resumed, replies.length, '应完成计划内的续办请求');
    assert(f.context().discussion?.results.some(result => result.workId === this.workId && result.answer === answer.text));
  }

  private expectedPages() {
    const [direct, long, first, workspace, second, third] = this.operations;
    assert(direct && long && first && workspace && second && third);
    const workspaceSnapshot = workspace.result?.data.workspaceText as { sourceId?: string };
    assert(workspaceSnapshot?.sourceId);
    const commandPage = (operationId: string, sourceOperationId: string, body: string, offset: number, end: number) => ({
      operationId, sourceOperationId, stream: 'stdout', offset, end, text: body.slice(offset, end),
      coverage: { sourceId: 'capture:stdout', sourceVersion: sha256(body), start: offset, end, totalCodePoints: body.length,
        sourceComplete: false, unit: 'codepoint' },
    });
    return [
      commandPage(direct.id, direct.id, shortBody, 0, shortBody.length),
      commandPage(first.id, long.id, longBody, 0, 4_000),
      { operationId: workspace.id, sourceOperationId: workspace.id, stream: 'stdout', offset: 0, end: workspaceBody.length,
        text: workspaceBody, coverage: { sourceId: workspaceSnapshot.sourceId, sourceVersion: sha256(workspaceBody), start: 0,
          end: workspaceBody.length, totalCodePoints: workspaceBody.length, sourceComplete: true, unit: 'codepoint' } },
      commandPage(second.id, long.id, longBody, 4_000, 8_000),
      commandPage(third.id, long.id, longBody, 8_000, 9_003),
    ];
  }

  private assertFinalBoundary() {
    const final = this.requests.at(-1)!;
    if (this.forceAnswer) {
      const repair = this.requests.at(-2)!;
      assert(repair.messages[0]?.content.includes('Tool rewrite JSON Schema:'));
      assert.partialDeepStrictEqual(userMessages(repair)[0], { type: 'runCli', invalidFields: ['runCli.args'] });
      const rejected = userMessages(final).find(message => message.type === 'tool_request_rejected');
      assert(rejected && rejected.executed === false);
      assert.deepEqual(Object.keys(outputSchemas(rejected.schema as JsonSchema)), ['answer']);
      assert(!Object.hasOwn(final, 'tools'));
    }
    assert.equal(this.backend.calls.length, 3);
    assert.equal(this.operations.length, 6);
    assert.equal(this.work.toolLoop?.sequence, 6);
  }

  assertBodies() {
    const expected = this.expectedPages();
    for (const request of new Set([this.requests[this.resumed]!, this.requests.at(-1)!])) {
      const { gaps } = assertWorkspaceEvidenceRequest(request, expected, [privateBody]);
      assert.deepEqual(gaps, []);
    }
  }

  assertOutputEnd() {
    this.assertFinalBoundary();
    const final = this.requests.at(-1)!;
    const messages = userMessages(final);
    const direct = messages.find(message => message.type === 'saved_evidence_page' && message.operationId === this.operations[0]!.id);
    const last = messages.find(message => message.type === 'local_tool_result' && message.operationId === this.operations[5]!.id);
    const boundary = { atOutputEnd: true, atSourceEnd: false, sourceComplete: false };
    assert.partialDeepStrictEqual(direct, boundary);
    assert.partialDeepStrictEqual(last?.data, boundary);
  }

  assertBudget() {
    this.assertFinalBoundary();
    for (const request of [this.requests[this.resumed]!, this.requests.at(-1)!]) {
      const { pages, gaps } = assertWorkspaceEvidenceRequest(request, this.expectedPages(), [privateBody]);
      assert(pages.some(page => page.sourceOperationId === this.operations[1]!.id), '容量有限时应保留可放入的命令页');
      assert(gaps.some(gap => gap.sourceOperationId === this.operations[1]!.id && gap.stream === 'stdout'),
        '容量不足时应标明哪段命令 stdout 被省略');
    }
  }

  async close() {
    await this.runtime?.close();
    this.fixture.close();
  }
}

const replays = new WeakMap<SpecWorld, CommandEvidenceReplay>();
const limitedContexts = new WeakSet<SpecWorld>();
const replay = (world: SpecWorld) => replays.get(world)!;
Before({ tags: '@BT_L218' }, function (this: SpecWorld) { limitedContexts.add(this); });
After(async function (this: SpecWorld) { await replays.get(this)?.close(); });

Given('分片已保存一份三页命令正文、一份短命令输出和一份工作区正文', async function (this: SpecWorld) {
  const run = new CommandEvidenceReplay(limitedContexts.has(this));
  replays.set(this, run);
  await run.prepare();
});
When('分片从检查点恢复后「{word}」', async function (this: SpecWorld, mode: string) {
  await replay(this).resume(mode === '工具纠错失败后强制答复');
});
When('分片从检查点在有限上下文中恢复并因工具纠错失败而强制答复', async function (this: SpecWorld) {
  await replay(this).resume(true);
});
Then('模型请求应带齐获准的命令和工作区正文，每段只发送一次', function (this: SpecWorld) { replay(this).assertBodies(); });
Then('应复用保存的输出末尾信息且不产生额外工具调用', function (this: SpecWorld) { replay(this).assertOutputEnd(); });
Then('请求应对放不下的命令正文标明回执、输出流和码点区间', function (this: SpecWorld) { replay(this).assertBudget(); });
