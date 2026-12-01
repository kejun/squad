import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalRuntime } from '../src/local-runtime.js';
import type { CliCatalogEntry } from '../src/cli-catalog.js';
import { OpenAICompatibleAdapter } from '../src/model-adapter.js';
import { createWebServer } from '../src/web/http.js';
import { WebService } from '../src/web/service.js';
import { fixtureCheck, fixtureWorkInput } from './delivery-protocol-fixture.js';
import { hostUntil } from './host-approval-fixture.js';
import { parsedIntent } from './input-intent-fixture.js';
import { localConfig, removeFixture, writeSkill } from './local-tools-fixture.js';
import type { SchemaRequest } from './model-request-schema-fixture.js';
import { modelResponse } from './model-regeneration-fixture.js';

export type CliEnvironment = 'host' | 'sandbox';
type Example = { description: string; command: string };
interface FixtureOptions { sandboxAvailable?: boolean; privateCliUsageFile?: string; loopback?: boolean; cliCatalog?: CliCatalogEntry[] }

export const indexOrigin = {
  version: 1, generated: '2026-11-30T18:59:27Z', sourceSha256: 'de55edb4d76979dfb917e6dc8d402546552cf0ba033184a440a3ea3bbeb06e45',
};

export function cliIndexEntry(command: string, packageName: string, description: string, alias = command, examples?: Example[]) {
  return { name: alias, command, description, packages: { npm: packageName }, ...(examples ? { examples } : {}) };
}

/** Static PATH installations and an offline file, with actual model request wiring and no provider HTTP. */
export class ClidexDiscoveryFixture {
  readonly requests: SchemaRequest[] = [];
  readonly replies: unknown[] = [];
  readonly indexPath: string;
  readonly marker: string;
  runtime?: LocalRuntime;
  service?: WebService;
  room = '';
  task = '';
  executions = 0;
  private server?: Server;
  private origin?: string;
  private readonly completed: { task: string; requests: number }[] = [];

  private constructor(readonly root: string) {
    this.indexPath = join(root, 'clidex.json');
    this.marker = join(root, 'unexpected-process');
  }

  static async create() {
    const fixture = new ClidexDiscoveryFixture(await mkdtemp(join(tmpdir(), 'squad-clidex-')));
    try {
      await Promise.all([mkdir(fixture.bin('host')), mkdir(fixture.bin('sandbox')),
        writeSkill(join(fixture.root, 'skills'), 'scan-flow', '扫描账册与彩色图片处理流程')]);
      return fixture;
    } catch (error) { await fixture.close(); throw error; }
  }

  bin(execution: CliEnvironment) { return join(this.root, `${execution}-bin`); }

  async install(execution: CliEnvironment, command: string, packageName: string, description?: string) {
    const packageRoot = join(this.root, `${execution}-${command}`);
    const executable = join(packageRoot, 'main.cjs');
    await mkdir(packageRoot);
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: packageName, version: '1.0.0',
      bin: { [command]: './main.cjs' }, ...(description ? { description } : {}) }));
    await writeFile(executable, `#!/usr/bin/env node\nrequire('node:fs').appendFileSync(${JSON.stringify(this.marker)}, 'ran');\n`, { mode: 0o755 });
    await symlink(executable, join(this.bin(execution), command));
    return realpath(executable);
  }

  writeIndex(tools: ReturnType<typeof cliIndexEntry>[]) { return writeFile(this.indexPath, JSON.stringify({ ...indexOrigin, tools })); }

  async start(localTools = true, options: FixtureOptions = {}) {
    this.runtime = await LocalRuntime.create({ dataRoot: join(this.root, 'runtime'), skillRoots: [join(this.root, 'skills')],
      cliDiscovery: { hostPaths: [this.bin('host')], sandboxPaths: [this.bin('sandbox')], manRoots: [],
        systemPackageRoot: join(this.root, 'no-system-packages'), clidexIndexFile: this.indexPath },
      catalogRefreshIntervalMs: 0,
      ...(options.cliCatalog ? { cliCatalog: options.cliCatalog } : {}),
      ...(options.privateCliUsageFile ? { privateCliUsageFile: options.privateCliUsageFile } : {}),
      backend: { available: options.sandboxAvailable ?? true,
        execute: async () => { this.executions++; throw new Error('Metadata must never execute a command'); } } });
    const config = localConfig();
    config.inputAnalysis = { enabled: true };
    config.localTools = { enabled: localTools };
    const adapter = new OpenAICompatibleAdapter(config, { transport: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as SchemaRequest;
      this.requests.push(request);
      const context = fixtureWorkInput(request).context;
      const input = context.input as { rawText: string } | undefined;
      if (input) return modelResponse({ type: 'interpretation', spec: parsedIntent('request', {
        objective: input.rawText, constraints: [], expectedOutputs: [], acceptanceCriteria: [],
      }) });
      return modelResponse(this.replies.length ? this.replies.shift() : { type: 'answer', text: '已整理指定环境的本机命令资料。' });
    } });
    this.service = new WebService(config, join(this.root, 'team.sqlite'), {
      execute: (work, signal, scope) => work.kind === 'check' ? Promise.resolve(fixtureCheck(work.payload.candidate)) : adapter.execute(work, signal, scope),
    }, undefined, false, this.runtime);
    await this.service.ready();
    this.room = this.service.createRoom().id;
    if (options.loopback) {
      const server = createWebServer(this.service);
      this.server = server;
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
      });
      this.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
  }

  describe(text: string, inputs: { command: string; execution: CliEnvironment }) {
    return this.submit(text, { type: 'invokeSkill', name: 'system.describeCli', inputs });
  }

  async submit(text: string, firstOwnerOutput?: Record<string, unknown>) {
    assert(this.service);
    if (firstOwnerOutput) this.replies.push(firstOwnerOutput);
    const input = { id: `clidex-input-${this.completed.length + 1}`, text };
    const requestStart = this.requests.length;
    let submitted: ReturnType<WebService['submit']>;
    if (this.origin) {
      const response = await fetch(`${this.origin}/api/rooms/${this.room}/messages`, { method: 'POST',
        headers: { 'content-type': 'application/json', origin: this.origin }, body: JSON.stringify(input) });
      assert.equal(response.status, 200);
      submitted = await response.json() as typeof submitted;
    } else submitted = this.service.submit(this.room, { ...input,
      ...(firstOwnerOutput ? { goal: { text, constraints: [], criteria: [], requiredArtifacts: 0 } } : {}) });
    assert(submitted.ok && submitted.taskId);
    this.task = submitted.taskId;
    await hostUntil(() => this.service!.engine.view(this.room, this.task), view => !!view &&
      (view.context.outcome !== null || view.phase === 'waitingHuman'));
    this.completed.push({ task: this.task, requests: this.requests.length - requestStart });
  }

  entries() { assert(this.runtime); return this.runtime.toolInventory().cli.entries; }

  context() {
    const current = this.service?.engine.view(this.room, this.task);
    assert(current);
    return current.context;
  }

  async assertNoExecution(metadataActions: string[] = []) {
    assert.equal(this.executions, 0);
    await assert.rejects(readFile(this.marker), { code: 'ENOENT' });
    for (const { task, requests } of this.completed) {
      const context = this.service?.engine.view(this.room, task)?.context;
      assert(context);
      const expected = task === this.task ? metadataActions : [];
      assert.deepEqual(context.intents.flatMap(work => work.localOperations?.map(operation => operation.action.type) ?? []), expected);
      if (!expected.length) assert(!context.trace.some(event => event.event === 'LOCAL_REQUEST'));
      assert.equal(context.usage.ordinary, requests);
    }
    if (this.task) assert.equal(this.service?.snapshot(this.room).hostApprovals?.length ?? 0, 0);
  }

  async close() {
    try {
      if (this.server?.listening) await new Promise<void>(resolve => this.server!.close(() => resolve()));
      await this.service?.close();
    } finally {
      try { await this.runtime?.close(); } finally { await removeFixture(this.root); }
    }
  }
}
