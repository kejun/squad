import { maximumTimeoutMs } from './budget-defaults.js';
import { prepareCliStdin, type PreparedCliStdin } from './local-stdin.js';
import { knownCliFailureLimit, repeatedCliFailures } from './cli-failure.js';
import { cliOutputTruncated, cliTruncationFlags } from './cli-output.js';
import { discoverHostCapabilities } from './host-capabilities.js';
import { CliCatalogError, requiredHostCliReason, type CliCatalogEntry } from './cli-catalog.js';
import type { CliDescriptionInput } from './cli-discovery-usage.js';
import type { PrivateCliUsage } from './private-cli-usage.js';
import { cliEntryVersion, ToolInventoryStore, type ToolInventorySnapshot } from './tool-inventory.js';
import type { CliDiscoveryOptions } from './automatic-cli-catalog.js';
import { observeCliAcquisitions, readerForAction, readerTargets, type CliAcquisitionReader } from './acquisition-readers.js';
import type { ReadingPattern } from './task/execution-memory.js';
import { documentReadExhausted, documentReadTarget, exactDocumentReader, savedDocumentRead } from './task/document-read.js';
import { evidencePageFeedback } from './task/evidence.js';
import { hostSessionActive } from './host-session.js';
import { release } from 'node:os';
import type { HostAcquisition, ResourceIdentity } from './resource-acquisition.js';
import { RuntimeOwnership, type ClaimedRuntimeCleanup, type RoomCleanupInput } from './runtime-ownership.js';
import type { RuntimeCleanupInventory } from './room-deletion.machine.js';
import { localExecutionLeases, resolveLocalResourcePolicy } from './local-resource-policy.js';
import { heldLocalResourceLeases, type LocalAction } from './local-operation.js';
import { publishObservation } from './measurement.js';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, open, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Intent, TaskContext, TeamConfig } from './types.js';
import { attachCapturedEvidence, workspaceTextReceipt } from './evidence-reader.js';
import { cliArtifactMaxBytes, excludedWorkspacePath, hostApprovalLifetimeMs, hostReadAuthorization, type CapturedCliArtifact, type HostApproval, type HostCommandPlan, type LocalOperation, type LocalStartedMetadata, type LocalToolResult, type SkillBinding } from './local-operation.js';
import { digest, LocalToolError, within, type RegistryOptions, type SkillPage } from './local-skills.js';
import type { ResidentCatalog } from './skill-gateway.js';
import { CliJournal, cliSearchPath, executableObservation, hostCliEnvironment, hostIdentity, identityAlive, minimalCliEnvironment, processIdentity, resolveExecutable, runProcess, SandboxCliBackend, type CliBackend, type CliCompletion } from './local-cli.js';
import { freezeWorkspaceText } from './workspace-text.js';
import { authenticationPage } from './resource-acquisition.js';
import type { ReadPrerequisiteObservation, ReadPrerequisitePath } from './task/read-prerequisite.js';
import { yuqueDeviceAuthorizationPending, yuqueDocumentCommand, yuqueDocumentPath, yuqueDocumentUsage } from './yuque-cli.js';

export interface LocalRuntimeOptions {
  dataRoot: string; skillRoots?: string[]; workspaceRoot?: string; commandTimeoutMs?: number;
  /** Trusted host profiles only; neither skill text nor model actions can change these. */
  commandEnv?: Record<string, Record<string, string>>; redact?: string[];
  /** Host-maintained usage metadata only; does not grant execution permission. */
  cliCatalog?: CliCatalogEntry[];
  cliCatalogFile?: string;
  privateCliUsageFile?: string;
  cliDiscovery?: CliDiscoveryOptions;
  /** Zero disables background file observation and periodic refresh for controlled embeddings. */
  catalogRefreshIntervalMs?: number;
  acquisitionReaders?: CliAcquisitionReader[];
  backend?: CliBackend; registryLimits?: Omit<RegistryOptions, 'roots' | 'snapshotRoot'>;
  /** Explicit for non-service embedding/tests; production bootstrap always takes the single-host lock. */
  acquireServiceLock?: boolean;
  clock?: () => number;
}
interface Workspace { path: string; revision: string; isolated: boolean }
type HostReadScope = (resource: ResourceIdentity) => Pick<TeamConfig, 'version' | 'toolVersion'> | undefined;
async function executableDigest(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex');
}
export interface LocalExecution extends CliCompletion { workspaceRevision?: string; isolated?: boolean; approval?: HostApproval }

function cliReferenceText(text: string, budget: number): string {
  let end = 0;
  for (const character of text.slice(0, Math.max(0, budget))) {
    budget -= Buffer.byteLength(JSON.stringify(character)) - 2;
    if (budget < 0) break;
    end += character.length;
  }
  return text.slice(0, end);
}

function privateCliDescription(input: CliDescriptionInput, usage: PrivateCliUsage): LocalToolResult {
  const examples: NonNullable<PrivateCliUsage['examples']> = [];
  const summary = { ...input, source: 'private', description: cliReferenceText(usage.description, 512), examples };
  const available = 2_048 - Buffer.byteLength(JSON.stringify({ ...summary, help: '', helpTruncated: true }));
  const help = usage.help && cliReferenceText(usage.help, available);
  const data = help ? { ...summary, help, ...(help !== usage.help ? { helpTruncated: true } : {}) } : summary;
  for (const example of usage.examples ?? []) {
    examples.push(example);
    if (Buffer.byteLength(JSON.stringify(data)) > 2_048) { examples.pop(); break; }
  }
  return { ok: true, code: 'CLI_PRIVATE_USAGE', data };
}

/** Prepared before WebService recovery. No discovery or script installation inside Bot loops. */
export class LocalRuntime {
  private readonly inventory: ToolInventoryStore;
  get registry() { return this.inventory.registry; }
  toolInventory(): ToolInventorySnapshot { return this.inventory.snapshot(); }
  private onlyOnHostCliPath(executable: string): boolean {
    const profile = this.options.commandEnv?.[executable];
    const sandbox = cliSearchPath('sandbox', profile), host = cliSearchPath('host', profile);
    return sandbox !== host && !executableObservation(executable, sandbox) && !!executableObservation(executable, host);
  }
  routeCli(action: LocalAction): LocalAction {
    if (action.type !== 'runCli' || action.execution === 'host') return action;
    const reason = requiredHostCliReason(action.executable, this.toolInventory().cli.entries, () => this.onlyOnHostCliPath(action.executable));
    return reason ? { ...action, execution: 'host', reason } : action;
  }
  private cliExecutionEnvironment(command: string, execution: 'host' | 'sandbox', executable = command) {
    const profile = this.options.commandEnv?.[command];
    const sandbox = execution === 'sandbox';
    const backend = digest(JSON.stringify([hostIdentity(), process.platform, process.arch, release(), execution,
      sandbox ? this.backend.readingBoundary ?? [this.options.dataRoot, this.backend.constructor.name] : null]));
    const searchPath = cliSearchPath(execution, profile);
    const installed = isAbsolute(executable) || !executable.includes('/') ? executableObservation(executable, searchPath) : undefined;
    const available = !!installed && (!sandbox || this.backend.available);
    const environment = digest(JSON.stringify([backend, searchPath,
      Object.entries(profile ?? {}).sort(([left], [right]) => left.localeCompare(right))]));
    return { cliScope: { environment, backend }, available, installed };
  }
  private yuqueReadPath(execution: 'host' | 'sandbox', executable = 'yuque', accountVariable = 'SQUAD_YUQUE_SCOPE'): ReadPrerequisitePath {
    const profile = this.options.commandEnv?.yuque;
    const { cliScope, available, installed } = this.cliExecutionEnvironment('yuque', execution, executable);
    const yuqueEnvironment = Object.entries(execution === 'host' ? hostCliEnvironment(profile, this.options.redact) : profile ?? {})
      .filter(([name]) => name.startsWith('YUQUE_')).sort(([left], [right]) => left.localeCompare(right));
    const key = 'cli:' + digest(JSON.stringify([cliScope.environment, installed ?? null, available, process.env[accountVariable] ?? null, yuqueEnvironment]));
    return { key, kind: 'cli', executable: 'yuque', execution, cliScope, available };
  }
  readPrerequisitePath(action: LocalAction, executable?: string): ReadPrerequisitePath | undefined {
    if (action.type !== 'runCli' || !yuqueDocumentCommand(action) || action.stdin || action.artifactPath || action.skillId
      || action.cwd && action.cwd !== '.') return undefined;
    const reader = exactDocumentReader(this.options.acquisitionReaders ?? [], action);
    const contract = reader?.reading;
    const registered = reader && contract && readerTargets(reader, action.args)[0]?.documentId;
    if (!registered && (action.args.length !== 3 || !yuqueDocumentPath(action.args[2]))) return undefined;
    const path = this.yuqueReadPath(action.execution ?? 'sandbox', executable, registered ? contract?.accountEnvironment : undefined);
    return path.available ? path : undefined;
  }
  private yuqueTargetFormatProblem(action: Extract<LocalAction, { type: 'runCli' }>): boolean {
    if (!yuqueDocumentCommand(action) || action.args.length !== 3 || !/^https?:\/\//i.test(action.args[2]!)) return false;
    const reader = exactDocumentReader(this.options.acquisitionReaders ?? [], action);
    return reader?.resource.kind !== 'url-argument';
  }
  private readonly documentReads = new Set<string>();

  async withDocumentRead<T>(action: LocalAction, work: Intent, namespace: string, goal: TaskContext['goal'], signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    const target = action.type === 'runCli' && documentReadTarget(goal, action, this.options.acquisitionReaders ?? []);
    if (!target) return run();
    const key = JSON.stringify(['document', namespace, work.epoch, work.goalVersion, target]);
    while (this.documentReads.has(key)) await this.waitForWorkspace(key, this.workspaceGeneration(key), signal);
    signal.throwIfAborted();
    this.documentReads.add(key);
    try { return await run(); }
    finally { this.documentReads.delete(key); this.notifyWorkspace(key); this.workspaceWaiters.delete(key); }
  }

  private documentBinding(reader: CliAcquisitionReader, action: Extract<LocalAction, { type: 'runCli' }>, cwd: string) {
    const host = action.execution === 'host', profile = this.options.commandEnv?.[action.executable];
    const env = host ? hostCliEnvironment(profile, this.options.redact) : minimalCliEnvironment(cwd, profile);
    const executable = executableObservation(action.executable, env.PATH!);
    if (!executable) return undefined;
    const accountScope = reader.reading?.accountEnvironment;
    return digest(JSON.stringify([reader, executable, hostIdentity(), accountScope ? process.env[accountScope] ?? null : null,
      Object.entries(env).sort(([a], [b]) => a.localeCompare(b))]));
  }

  documentAction(c: TaskContext, work: Intent, action: Extract<LocalAction, { type: 'runCli' }>, namespace: string): LocalAction | 'exhausted' {
    const readers = this.options.acquisitionReaders ?? [], reader = exactDocumentReader(readers, action);
    if (reader) {
      const source = savedDocumentRead(c, work, action, reader, this.workspaceId(work, namespace), op => {
        if (op.approval?.sessionGrantId && (!hostSessionActive(c) || op.approval.sessionGrantId !== c.hostSession?.id)) return false;
        const data = op.result?.data, invocation = data?.invocation as { cwd?: string } | undefined;
        return typeof data?.documentReaderBinding === 'string' && !!invocation?.cwd && this.documentBinding(reader, action, invocation.cwd) === data.documentReaderBinding;
      });
      if (source) {
        const read = { type: 'readEvidence', sourceOperationId: source.id, stream: 'stdout' } as const;
        const next = evidencePageFeedback(c, work, read)?.data.nextUnreadCursor;
        return typeof next === 'string' ? { ...read, cursor: next } : read;
      }
    }
    return documentReadExhausted(c, action, readers, work) ? 'exhausted' : action;
  }
  protectedReadingPrefixes(): string[] {
    return [...new Set((this.options.acquisitionReaders ?? []).flatMap(reader => reader.reading?.urlPrefix ?? []))];
  }
  executionMemoryInventory(): ToolInventorySnapshot {
    const inventory = this.toolInventory();
    const readers = (this.options.acquisitionReaders ?? []).filter(reader => reader.reading);
    if (inventory.refresh.status !== 'current') return readers.length
      ? { ...inventory, reading: { patterns: [], protectedPrefixes: this.protectedReadingPrefixes() } } : inventory;
    const patterns = readers.flatMap(reader => (['host', 'sandbox'] as const).flatMap(execution => this.readingPattern(reader, execution, inventory) ?? []));
    const yuque = this.routeCli({ type: 'runCli', executable: 'yuque', args: [] }) as Extract<LocalAction, { type: 'runCli' }>;
    const execution = yuque.execution ?? 'sandbox';
    const yuquePath = this.yuqueReadPath(execution);
    const readPrerequisitePaths: ReadPrerequisitePath[] = yuquePath.available || inventory.cli.entries.some(entry => entry.command === 'yuque')
      ? [{ ...yuquePath, service: 'yuque' }] : [];
    for (const reader of readers) {
      const contract = reader.reading!;
      const entry = inventory.cli.entries.find(entry => entry.command === reader.command);
      if (reader.command === 'yuque' && reader.argsPrefix?.length === 2 && reader.argsPrefix[0] === 'show' && reader.argsPrefix[1] === 'doc') {
        readPrerequisitePaths.push({ ...this.yuqueReadPath(execution, undefined, contract.accountEnvironment), urlPrefix: contract.urlPrefix });
      } else if (entry?.execution) {
        const { cliScope, available, installed } = this.cliExecutionEnvironment(reader.command, entry.execution);
        const pattern = patterns.find(item => item.execution === entry.execution && item.verifier.id === reader.id && item.verifier.version === reader.version);
        const binding = pattern?.binding ?? digest(JSON.stringify([reader.command, cliScope.environment, installed ?? null, available,
          contract.accountEnvironment ? process.env[contract.accountEnvironment] ?? null : null]));
        const key = 'cli:' + binding;
        readPrerequisitePaths.push({ key, kind: 'cli', executable: reader.command, execution: entry.execution,
          urlPrefix: contract.urlPrefix, pilot: false, cliScope, available });
      }
    }
    if (!readers.length && !readPrerequisitePaths.length) return inventory;
    return { ...inventory, ...(readers.length ? { reading: { patterns, protectedPrefixes: this.protectedReadingPrefixes() } } : {}),
      ...(readPrerequisitePaths.length ? { readPrerequisitePaths } : {}) };
  }
  private readingPattern(reader: CliAcquisitionReader, execution: 'host' | 'sandbox', inventory: ToolInventorySnapshot,
    executable?: string): ReadingPattern | undefined {
    const contract = reader.reading;
    const entry = inventory.cli.entries.find(item => item.command === reader.command);
    const boundary = execution === 'sandbox' ? this.backend.available && this.backend.readingBoundary : 'host';
    if (!contract || !entry || !boundary || inventory.refresh.status !== 'current') return undefined;
    const profile = this.options.commandEnv?.[reader.command];
    const installed = executableObservation(executable ?? reader.command, cliSearchPath(execution, profile));
    if (!installed) return undefined;
    const account = contract.accountEnvironment ? process.env[contract.accountEnvironment] : undefined;
    const accountId = account && /^[a-zA-Z0-9_.-]{1,128}$/.test(account) ? account : undefined;
    return { urlPrefix: contract.urlPrefix, executable: reader.command, execution,
      argsPrefix: reader.argsPrefix ?? [], documentArgument: reader.resource.kind === 'document-argument',
      separateDocumentId: reader.documentIdArgument !== undefined,
      verifier: { id: reader.id, version: reader.version }, accountKnown: accountId !== undefined,
      binding: digest(JSON.stringify([reader, cliEntryVersion(entry), installed, boundary, process.platform, process.arch,
        release(), hostIdentity(), accountId ?? null, Object.entries(profile ?? {}).sort(([a], [b]) => a.localeCompare(b))])) };
  }
  refreshToolInventory(): Promise<ToolInventorySnapshot> { return this.inventory.refresh(); }
  get skillCatalogId(): string { return this.inventory.skillCatalogId; }
  skillCatalog(id: string) { return this.inventory.skillCatalog(id); }
  planDiscovery(objective: string, catalog: () => Promise<ResidentCatalog>, signal: AbortSignal) {
    return this.inventory.planDiscovery(objective, catalog, signal);
  }
  describeCli({ command, execution }: CliDescriptionInput): LocalToolResult {
    const unavailable = { ok: false, code: 'CLIDEX_USAGE_UNAVAILABLE', data: {} };
    const snapshot = this.toolInventory();
    if (snapshot.refresh.status !== 'current') return unavailable;
    const entry = snapshot.cli.entries.find(item => item.command === command);
    if (execution === 'sandbox') {
      const hostOnly = () => this.onlyOnHostCliPath(command);
      if (entry ? requiredHostCliReason(command, [entry], hostOnly) : hostOnly())
        return { ok: false, code: 'CLI_REQUIRES_HOST', data: { command, requiredExecution: 'host' } };
      if (!snapshot.environment.sandbox.available) return unavailable;
    }
    const variant = entry?.discovery?.find(item => item.execution === execution);
    const metadata = variant?.usage ?? entry;
    if (command === 'yuque' && execution === 'host' && !metadata?.privateUsage && !metadata?.clidex
      && executableObservation(command, cliSearchPath(execution, this.options.commandEnv?.[command]))) {
      return { ok: true, code: 'CLI_LOCAL_DOCUMENTATION', data: { command, execution, source: 'deployment_diagnostic',
        description: yuqueDocumentUsage, helpArgs: ['--help'], subcommandHelpArgs: ['show', 'doc', '--help'] } };
    }
    if (!entry || !variant) return unavailable;
    const { clidex: usage, privateUsage, description, documentation } = variant.usage ?? entry;
    if (!usage) {
      if (privateUsage) return privateCliDescription({ command, execution }, this.clean(privateUsage));
      if (documentation?.state !== 'documented') return unavailable;
      return { ok: true, code: 'CLI_LOCAL_DOCUMENTATION', data: { command, execution, source: documentation.source,
        description: cliReferenceText(this.clean(description), 512), ...(documentation.scope ? { scope: documentation.scope } : {}) } };
    }
    const data = { command, execution, source: 'clidex', generated: usage.generated, sourceSha256: usage.sourceSha256,
      description: usage.description, exampleSource: 'tldr-pages', examples: (usage.examples ?? []).slice(0, 3) };
    while (Buffer.byteLength(JSON.stringify(data)) > 2_048) {
      if (!data.examples.length) return unavailable;
      data.examples.pop();
    }
    return this.clean({ ok: true, code: 'CLIDEX_USAGE', data });
  }
  readonly backend: CliBackend;
  readonly journal: CliJournal;
  private workspaces = new Map<string, Promise<Workspace>>();
  private lockPath: string | undefined;
  private readonly workspaceWaiters = new Map<string, { generation: number; waiters: Set<() => void> }>();
  private readonly lockToken = randomUUID();
  private readonly ownership: RuntimeOwnership;
  private readonly physicalJobs = new Map<string, Set<Promise<unknown>>>();
  private readonly legacyPhysicalJobs = new Set<Promise<unknown>>();
  private constructor(readonly options: LocalRuntimeOptions, backend: CliBackend, readonly sourceRoot?: string) {
    this.backend = backend; this.journal = new CliJournal(join(options.dataRoot, 'sessions'));
    this.inventory = new ToolInventoryStore(options, backend);
    this.ownership = new RuntimeOwnership(options.dataRoot, sourceRoot, options.clock ?? Date.now);
  }
  static async create(options: LocalRuntimeOptions): Promise<LocalRuntime> {
    await mkdir(resolve(options.dataRoot), { recursive: true, mode: 0o700 }); const dataRoot = await realpath(resolve(options.dataRoot));
    await chmod(dataRoot, 0o700);
    const sourceRoot = options.workspaceRoot ? await realpath(resolve(options.workspaceRoot)) : undefined;
    if (sourceRoot && (within(sourceRoot, dataRoot) || within(dataRoot, sourceRoot) || within(sourceRoot, process.cwd()) || within(process.cwd(), sourceRoot))) throw new LocalToolError('WORKSPACE_SERVICE_OVERLAP');
    // Acquire before scanning/recovery; one host owns this journal and all workspace effects.
    const runtime = new LocalRuntime({ ...options, dataRoot }, options.backend ?? await SandboxCliBackend.create(), sourceRoot);
    if (options.acquireServiceLock !== false) await runtime.acquireLock();
    try {
      await runtime.inventory.initialize(); return runtime;
    } catch (error) { await runtime.close(); throw error; }
  }
  private async acquireLock() {
    const path = join(this.options.dataRoot, 'service.lock');
    // Probe before creating the file: unsupported/failed native probes cannot leave an empty lock.
    const identity = await processIdentity(process.pid);
    for (let attempt = 0; attempt < 2; attempt++) {
      let created = false;
      try {
        const handle = await open(path, 'wx', 0o600);
        created = true;
        try { await handle.writeFile(JSON.stringify({ token: this.lockToken, identity })); await handle.sync(); } finally { await handle.close(); }
        this.lockPath = path; return;
      } catch (error) {
        if (created) { await rm(path).catch(() => {}); throw error; }
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        let old: { identity?: Awaited<ReturnType<typeof processIdentity>> };
        try { old = JSON.parse(await readFile(path, 'utf8')) as typeof old; } catch { throw new LocalToolError('LOCAL_RUNTIME_LOCK_UNCERTAIN'); }
        if (!old.identity || await identityAlive(old.identity) !== false) throw new LocalToolError('LOCAL_RUNTIME_IN_USE');
        await rm(path);
      }
    }
    throw new LocalToolError('LOCAL_RUNTIME_IN_USE');
  }
  catalog(): SkillPage { return this.registry.list(); }
  observeAcquisitions(work: Intent, op: LocalOperation, configuration?: HostAcquisition['configuration']): HostAcquisition[] {
    return observeCliAcquisitions(work, op, this.options.acquisitionReaders ?? [], digest, configuration);
  }
  async planRoomCleanup(input: RoomCleanupInput): Promise<RuntimeCleanupInventory> {
    const inventory = await this.ownership.inventory(input);
    if (input.force) for (const owner of inventory.sessions) {
      // Reuse the journal's PID/start-identity check; never signal a bare or reused PID.
      await this.journal.reconcile(owner.operationId, owner.sessionId);
      const session = await this.journal.review(owner.operationId, owner.sessionId);
      if (session?.state === 'unconfirmed') inventory.blockers.push({ id: `process:${owner.sessionId}`, kind: 'execution',
        human: false, reason: '已请求终止所属进程，等待退出', taskId: owner.taskId, operationId: owner.operationId });
    }
    inventory.executionsSettled = inventory.executionsSettled && !inventory.blockers.some(b => b.kind === 'execution');
    return inventory;
  }
  private trackPhysical<T>(roomId: string | undefined, job: Promise<T>): Promise<T> {
    let jobs = roomId ? this.physicalJobs.get(roomId) : this.legacyPhysicalJobs;
    if (!jobs) { jobs = new Set(); this.physicalJobs.set(roomId!, jobs); }
    jobs.add(job);
    return job.finally(() => {
      jobs.delete(job);
      if (roomId && jobs.size === 0) this.physicalJobs.delete(roomId);
    });
  }
  roomQuiescent(roomId: string): boolean {
    return this.legacyPhysicalJobs.size === 0 && (this.physicalJobs.get(roomId)?.size ?? 0) === 0;
  }
  private retireWorkspaceCache(asset: ClaimedRuntimeCleanup['asset']) {
    const { namespace, workId } = asset.owner;
    if (asset.kind === 'workspace') {
      for (const key of this.workspaces.keys()) if (key.startsWith(`${namespace}:`)) this.workspaces.delete(key);
    } else if (asset.kind === 'copy' && workId) this.workspaces.delete(`${namespace}:${workId}`);
  }
  cleanupRoom(claim: ClaimedRuntimeCleanup, signal: AbortSignal) {
    const cleanup = this.ownership.remove(claim, signal).then(result => {
      this.retireWorkspaceCache(claim.asset);
      return result;
    });
    return this.trackPhysical(claim.roomId, cleanup);
  }
  async verifyRoomCleanup(inventory: RuntimeCleanupInventory, force = false): Promise<boolean> {
    if (!await this.ownership.verify(inventory, force)) return false;
    return ![...this.workspaces.keys()].some(key => inventory.tasks.some(task => key.startsWith(`${task.namespace}:`)));
  }
  workspaceId(work: Intent, namespace?: string): string {
    // Explicit engineering roots are shared; default task roots must include room identity.
    const taskNamespace = namespace ?? digest(work.id.slice(0, work.id.lastIndexOf(':E')));
    return this.sourceRoot ? `workspace:${this.sourceRoot}` : `workspace:${join(this.options.dataRoot, 'workspaces', taskNamespace)}`;
  }
  resourcePolicy(work: Intent, action: LocalAction, namespace?: string) {
    if (action.type !== 'runCli' && action.type !== 'verifyWorkspace' && action.type !== 'readWorkspaceText') return undefined;
    const taskNamespace = namespace ?? digest(work.id.slice(0, work.id.lastIndexOf(':E')));
    const isolatedWork = work.kind === 'check' || !!work.discussionId;
    const copyId = action.type !== 'readWorkspaceText' || isolatedWork ? `workspace:${this.copyPath(work, { namespace: taskNamespace })}` : undefined;
    return resolveLocalResourcePolicy({ workspaceId: this.workspaceId(work, taskNamespace), ...(copyId ? { copyId } : {}), isolatedWork,
      execution: action.type === 'runCli' && action.execution === 'host' ? 'host' : 'sandbox', action: action.type,
      sandboxConfinesWorkspace: this.backend.available && this.backend.isolation === 'workspace' });
  }
  workspaceGeneration(key: string): number { return this.workspaceWaiters.get(key)?.generation ?? 0; }
  /** Call only after the durable settlement has released its leases. */
  notifyResourceRelease(operation: Pick<LocalOperation, 'workspaceId' | 'resourceLeases'>): void {
    this.notifyWorkspace('resources');
    if (operation.workspaceId) this.notifyWorkspace(operation.workspaceId);
    for (const lease of operation.resourceLeases ?? []) this.notifyWorkspace(lease.key);
  }
  waitForWorkspace(key: string, generation: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    let entry = this.workspaceWaiters.get(key);
    if (!entry) { entry = { generation: 0, waiters: new Set() }; this.workspaceWaiters.set(key, entry); }
    if (entry.generation !== generation) return Promise.resolve();
    return new Promise((resolveWait, rejectWait) => {
      const done = () => { entry!.waiters.delete(done); signal.removeEventListener('abort', abort); resolveWait(); };
      const abort = () => { entry!.waiters.delete(done); signal.removeEventListener('abort', abort); rejectWait(signal.reason); };
      entry!.waiters.add(done); signal.addEventListener('abort', abort, { once: true });
    });
  }
  notifyWorkspace(key: string) {
    let entry = this.workspaceWaiters.get(key);
    if (!entry) { entry = { generation: 0, waiters: new Set() }; this.workspaceWaiters.set(key, entry); }
    entry.generation++; for (const done of [...entry.waiters]) done();
  }
  private copyPath(work: Intent, op: Pick<LocalOperation, 'namespace'>) { return join(this.options.dataRoot, 'copies', digest(`${op.namespace}:${work.id}`)); }
  private async publishedWorkspaceCopy(work: Intent, op: LocalOperation): Promise<Workspace | undefined> {
    const path = this.copyPath(work, op);
    try {
      const marker = JSON.parse(await readFile(`${path}.json`, 'utf8'));
      if (marker?.workId === work.id && typeof marker.revision === 'string' && /^[a-f0-9]{64}$/.test(marker.revision)
        && (await lstat(path)).isDirectory() && await realpath(path) === path) {
        return { path, revision: marker.revision, isolated: true };
      }
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return undefined;
  }
  private async workspace(work: Intent, op: LocalOperation): Promise<Workspace> {
    if (op.workspaceId !== this.workspaceId(work, op.namespace)) throw new LocalToolError('WORKSPACE_IDENTITY_MISMATCH');
    if (work.kind !== 'check' && !work.discussionId) return this.prepareWorkspace(work, op);
    // A CLI holding the source write lease also owns its default task directory, even when a read prepared the copy first.
    if (!this.sourceRoot && op.action.type === 'runCli'
      && heldLocalResourceLeases(op).some(lease => lease.key === op.workspaceId && lease.mode === 'write')) {
      await mkdir(join(this.options.dataRoot, 'workspaces', op.namespace), { recursive: true, mode: 0o700 });
    }
    const key = `${op.namespace}:${work.id}`;
    let pending = this.workspaces.get(key);
    if (!pending) { pending = this.prepareWorkspace(work, op); this.workspaces.set(key, pending); pending.catch(() => this.workspaces.delete(key)); }
    return pending;
  }
  private async prepareWorkspace(work: Intent, op: LocalOperation): Promise<Workspace> {
    const root = this.sourceRoot ?? join(this.options.dataRoot, 'workspaces', op.namespace);
    const isolated = work.kind === 'check' || !!work.discussionId;
    if (isolated) {
      const published = await this.publishedWorkspaceCopy(work, op);
      if (published) {
        // The marker can survive a host exit before scratch preparation finishes.
        await prepareScratch(published.path);
        return published;
      }
    } else {
      await mkdir(root, { recursive: true, mode: 0o700 });
    }
    // A task with no owner workspace yet has an empty source. Copy preparation holds only a read lease there.
    const readSource = () => workspaceManifest(root, isolated && !this.sourceRoot);
    const files = await readSource();
    const revision = sourceRevision(files);
    if (!isolated) { await prepareScratch(root); return { path: root, revision, isolated }; }
    const copy = this.copyPath(work, op);
    const marker = `${copy}.json`;
    await rm(marker, { force: true });
    await rm(copy, { recursive: true, force: true }); await mkdir(copy, { recursive: true, mode: 0o700 });
    for (const file of files) {
      const target = join(copy, file.path); await mkdir(join(target, '..'), { recursive: true });
      if (file.link !== undefined) { await symlink(file.link, target); continue; }
      const source = await realpath(join(root, file.path)); if (!within(root, source)) throw new LocalToolError('WORKSPACE_PATH_ESCAPE');
      await copyFile(source, target, constants.COPYFILE_EXCL);
      if (digest(await readFile(target)) !== file.hash) throw new LocalToolError('WORKSPACE_REVISION_CHANGED');
      await chmod(target, file.executable ? 0o755 : 0o644);
    }
    if (JSON.stringify(await readSource()) !== JSON.stringify(files)) throw new LocalToolError('WORKSPACE_REVISION_CHANGED');
    await writeFile(marker, JSON.stringify({ workId: work.id, revision }), { mode: 0o600 }); await prepareScratch(copy); if (work.kind === 'check') for (const dir of validationOutputs) await mkdir(join(copy, dir), { recursive: true });
    return { path: copy, revision, isolated };
  }
  clean<T>(value: T): T {
    const secrets = this.secrets();
    const scrub = (item: unknown): unknown => {
      if (typeof item === 'string') { for (const secret of secrets) item = (item as string).replaceAll(secret, '[redacted]'); return item; }
      if (Array.isArray(item)) return item.map(scrub);
      if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, val]) => [key, scrub(val)]));
      return item;
    };
    return scrub(value) as T;
  }
  private secrets(): string[] {
    return [...(this.options.redact ?? []), ...Object.values(this.options.commandEnv ?? {}).flatMap(env => Object.values(env)),
      ...Object.entries(process.env).filter(([key]) => /TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY/i.test(key)).map(([, value]) => value ?? '')].filter(s => s.length >= 4);
  }

  private boundedResult(result: LocalToolResult): LocalToolResult {
    const cleaned = this.clean(result);
    if (cleaned.ok && ['discoverHost', 'listSkills'].includes(cleaned.code)) return cleaned;
    if (JSON.stringify(cleaned).length <= 90_000) return cleaned;
    const data = cleaned.data;
    if ('exitCode' in data) {
      const stdout = String(data.stdout ?? ''), stderr = String(data.stderr ?? '');
      const boundedStreams = (limit: number) => ({
        stdout: stdout.slice(0, limit), stderr: stderr.slice(0, limit),
        stdoutTruncated: stdout.length > limit || cliOutputTruncated(data, 'stdout'),
        stderrTruncated: stderr.length > limit || cliOutputTruncated(data, 'stderr'),
      });
      const bounded = { ...cleaned, data: { ...data, ...boundedStreams(6000),
        outputFiles: Array.isArray(data.outputFiles) ? data.outputFiles.slice(0, 20) : [], truncated: true, outputFilesTruncated: true } };
      if (JSON.stringify(bounded).length <= 90_000) return bounded;
      return { ok: cleaned.ok, code: cleaned.code, data: { exitCode: data.exitCode, signal: data.signal,
        ...cliTruncationFlags(data), ...boundedStreams(4000), truncated: true, outputFilesTruncated: true,
        ...(data.cliExecutionScope ? { cliExecutionScope: data.cliExecutionScope } : {}),
        ...(data.readPrerequisite ? { readPrerequisite: data.readPrerequisite } : {}),
        ...(data.artifactStatus ? { artifactStatus: data.artifactStatus } : {}) } };
    }
    return { ok: false, code: 'LOCAL_RESULT_LIMIT', data: { originalCode: cleaned.code } };
  }
  execute(work: Intent, op: LocalOperation, signal: AbortSignal,
    started: (metadata: LocalStartedMetadata) => void,
    observe?: (phase: 'local.prepareStarted' | 'local.prepareFinished' | 'local.processStarted' | 'local.processFinished') => void,
    owner?: { roomId: string; taskId: string },
    workspacePrepared?: (metadata: { workspaceRevision?: string; isolated?: boolean }) => void,
    hostReadScope?: HostReadScope): Promise<LocalExecution> {
    return this.trackPhysical(owner?.roomId, this.executeOperation(work, op, signal, started, observe, owner, workspacePrepared, hostReadScope));
  }
  private async executeOperation(work: Intent, op: LocalOperation, signal: AbortSignal,
    started: (metadata: LocalStartedMetadata) => void,
    observe?: (phase: 'local.prepareStarted' | 'local.prepareFinished' | 'local.processStarted' | 'local.processFinished') => void,
    owner?: { roomId: string; taskId: string },
    workspacePrepared?: (metadata: { workspaceRevision?: string; isolated?: boolean }) => void,
    hostReadScope?: HostReadScope): Promise<LocalExecution> {
    const action = op.action; signal.throwIfAborted();
    // A persisted sandbox intent cannot acquire host authority during restoration.
    if (this.routeCli(action) !== action) return { result: { ok: false, code: 'HOST_EXECUTION_REQUIRED',
      data: { requiredExecution: 'host', started: false } }, settled: true, effectsKnown: true };
    if (action.type === 'readArtifact') return { result: { ok: false, code: 'ARTIFACT_UNAVAILABLE', data: {} }, settled: true, effectsKnown: true };
    if (action.type === 'saveEvidenceArtifact') return { result: { ok: false, code: 'EVIDENCE_ARTIFACT_SOURCE_REQUIRED', data: {} }, settled: true, effectsKnown: true };
    if (action.type === 'readEvidence') return { result: { ok: false, code: 'EVIDENCE_SOURCE_REQUIRED', data: {} }, settled: true, effectsKnown: true };
    if (action.type !== 'runCli') {
      try {
        let data: object;
        if (action.type === 'discoverHost') data = await discoverHostCapabilities({
          platform: process.platform, arch: process.arch, runtimeVersion: process.version,
          sandbox: { available: this.backend.available, ...(this.backend.unavailableReason ? { reason: this.backend.unavailableReason } : {}) },
          skills: this.catalog(),
          catalog: this.inventory.recallCli(action),
          locate: async (command, execution) => {
            const profile = this.options.commandEnv?.[command];
            const env = { PATH: cliSearchPath(execution, profile) };
            try { await resolveExecutable(command, env); return true; }
            catch (error) { if (error instanceof LocalToolError && error.code === 'CLI_NOT_FOUND') return false; throw error; }
          },
        }, action.commands ?? [], signal);
        else if (action.type === 'listSkills') data = this.registry.list(action);
        else if (action.type === 'readWorkspaceText') {
          if (op.workspaceId !== this.workspaceId(work, op.namespace)) throw new LocalToolError('WORKSPACE_IDENTITY_MISMATCH');
          const policy = this.resourcePolicy(work, action, op.namespace)!;
          const held = heldLocalResourceLeases(op);
          const preparing = held.some(lease => lease.phase === 'prepare');
          const requiredLeases = preparing ? policy.resourceLeases : localExecutionLeases(policy.resourceLeases);
          if (!requiredLeases.every(required => held.some(lease =>
            lease.key === required.key && lease.mode === required.mode && lease.phase === required.phase))) {
            throw new LocalToolError('WORKSPACE_READ_LEASE_REQUIRED');
          }
          let root = op.workspaceId.slice('workspace:'.length);
          if (work.kind === 'check' || work.discussionId) {
            if (preparing) {
              if (!workspacePrepared) throw new LocalToolError('LOCAL_PREPARATION_CALLBACK_REQUIRED');
              const workspace = await this.workspace(work, op);
              signal.throwIfAborted();
              workspacePrepared({ workspaceRevision: workspace.revision, isolated: workspace.isolated });
              root = workspace.path;
            } else {
              // A restored read-only grant can consume an already published copy.
              const published = await this.publishedWorkspaceCopy(work, op);
              if (!published) throw new LocalToolError('WORKSPACE_READ_LEASE_REQUIRED');
              root = published.path;
            }
          }
          const { stdout, workspaceText } = await freezeWorkspaceText(root, op.namespace, action, this.secrets(), signal);
          return { result: workspaceTextReceipt(op.id, stdout, workspaceText), settled: true, effectsKnown: true };
        }
        else if (action.type === 'verifyWorkspace') {
          if (op.workspaceId !== this.workspaceId(work, op.namespace)) throw new LocalToolError('WORKSPACE_IDENTITY_MISMATCH');
          const root = op.workspaceId.slice('workspace:'.length);
          const currentRevision = sourceRevision(await workspaceManifest(root, !this.sourceRoot));
          const copyRevision = sourceRevision(await workspaceManifest(this.copyPath(work, op)));
          const matches = currentRevision === action.expectedRevision && copyRevision === action.expectedRevision;
          return { result: { ok: matches, code: matches ? 'WORKSPACE_REVISION_CONFIRMED' : 'WORKSPACE_REVISION_CHANGED',
            data: { expectedRevision: action.expectedRevision, currentRevision, copyRevision } }, settled: true, effectsKnown: true };
        }
        else if (action.type === 'loadSkill') {
          const binding = op.skillBindings?.find(item => item.skillId === action.skillId) ?? this.binding(work, action.skillId); data = await this.registry.load(binding?.skillId ?? action.skillId, binding?.skillVersion);
        }
        else {
          const binding = this.binding(work, action.skillId); if (!binding) throw new LocalToolError('SKILL_NOT_ACTIVE');
          data = await this.registry.read(binding.skillId, action.path, binding.skillVersion, action.offset);
        }
        signal.throwIfAborted();
        return { result: this.boundedResult({ ok: true, code: action.type, data: data as Record<string, unknown> }), settled: true, effectsKnown: true };
      } catch (error) {
        signal.throwIfAborted();
        const code = error instanceof LocalToolError || error instanceof CliCatalogError ? error.code
          : action.type === 'readWorkspaceText' ? 'WORKSPACE_TEXT_UNAVAILABLE' : 'LOCAL_READ_FAILED';
        return { result: { ok: false, code, data: {} }, settled: true, effectsKnown: true };
      }
    }
    const { cliScope: cliExecutionScope, available } = this.cliExecutionEnvironment(action.executable, action.execution ?? 'sandbox');
    if (available && this.yuqueTargetFormatProblem(action)) return { result: { ok: false, code: 'CLI_YUQUE_TARGET_FORMAT',
      data: { usage: yuqueDocumentUsage, started: false, cliExecutionScope } }, settled: true, effectsKnown: true };
    const sessionId = op.sessionId!;
    publishObservation(observe, 'local.prepareStarted');
    let prepared = false;
    const finishPreparation = () => {
      if (prepared) return;
      prepared = true;
      publishObservation(observe, 'local.prepareFinished');
    };
    if (owner) await this.ownership.register(work, op, owner);
    await this.journal.write({ operationId: op.id, sessionId, phase: 'prepared' });
    let launched = false;
    let completion: LocalExecution;
    let stdin: PreparedCliStdin | undefined;
    let invocation: (Pick<HostCommandPlan, 'executable' | 'args' | 'cwd' | 'environmentHash' | 'stdin'> & { execution: 'sandbox' | 'host' }) | undefined;
    try {
      const host = action.execution === 'host';
      if (!host && !this.backend.available) throw new LocalToolError('CLI_SANDBOX_UNAVAILABLE');
      const workspace = await this.workspace(work, op); signal.throwIfAborted();
      if (op.resourceLeases?.some(lease => lease.phase === 'prepare')) {
        if (!workspacePrepared) throw new LocalToolError('LOCAL_PREPARATION_CALLBACK_REQUIRED');
        workspacePrepared({ workspaceRevision: workspace.revision, isolated: workspace.isolated });
      }
      let skillPath: string | undefined;
      if (action.skillId) {
        const binding = this.binding(op.skillBindings ? { ...work, localSkills: op.skillBindings } : work, action.skillId);
        if (!binding) throw new LocalToolError('SKILL_NOT_ACTIVE');
        skillPath = (await this.registry.snapshot(binding.skillId, binding.skillVersion)).path;
      }
      const cwd = await realpath(resolve(workspace.path, action.cwd ?? '.'));
      if (isAbsolute(action.cwd ?? '') || !within(workspace.path, cwd)) throw new LocalToolError('CLI_CWD_INVALID');
      const expand = async (arg: string) => {
        if (arg === '@workspace') return workspace.path;
        if (arg.startsWith('@workspace/')) { const target = resolve(workspace.path, arg.slice(11)); if (!within(workspace.path, target)) throw new LocalToolError('WORKSPACE_PATH_ESCAPE'); return target; }
        if (arg === '@skill' || arg.startsWith('@skill/')) {
          if (!skillPath) throw new LocalToolError('SKILL_NOT_ACTIVE');
          const target = await realpath(resolve(skillPath, arg === '@skill' ? '.' : arg.slice(7)));
          if (!within(skillPath, target)) throw new LocalToolError('SKILL_PATH_ESCAPE'); return target;
        }
        return arg;
      };
      const env = host ? hostCliEnvironment(this.options.commandEnv?.[action.executable], this.options.redact)
        : minimalCliEnvironment(workspace.path, this.options.commandEnv?.[action.executable]);
      const executable = await resolveExecutable(await expand(action.executable), env);
      const prerequisitePath = this.readPrerequisitePath(action, executable);
      const args = await Promise.all(action.args.map(expand));
      const reader = (action.cwd ?? '.') === '.' && !action.skillId && !action.stdin
        ? readerForAction(this.options.acquisitionReaders ?? [], action) : undefined;
      const readArgument = reader?.resource.kind === 'url-argument' || reader?.resource.kind === 'document-argument' ? reader.resource.index : undefined;
      const boundReader = reader?.reading && readArgument === reader.argsPrefix?.length
        && (reader.documentIdArgument === undefined || reader.documentIdArgument === readArgument! + 1)
        && args.length === readArgument! + (reader.documentIdArgument === undefined ? 1 : 2) ? reader : undefined;
      const readingPattern = boundReader && this.readingPattern(boundReader, host ? 'host' : 'sandbox', this.toolInventory(), executable);
      const exactReader = exactDocumentReader(this.options.acquisitionReaders ?? [], action);
      const documentReaderBinding = exactReader && this.documentBinding(exactReader, action, cwd);
      const environmentHash = digest(JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b))));
      if (action.stdin) stdin = await prepareCliStdin(workspace.path, action.stdin, this.options.dataRoot, signal);
      invocation = { executable, args, cwd, execution: host ? 'host' : 'sandbox', environmentHash, ...(stdin ? { stdin: stdin.plan } : {}) };
      if (stdin && repeatedCliFailures(work, action, { ...stdin.plan, environmentHash }) >= knownCliFailureLimit) throw new LocalToolError('CLI_REPEAT_FAILURE_LIMIT');
      let hostRead: LocalStartedMetadata['hostRead'];
      if (host) {
        const executableHash = await executableDigest(executable, signal);
        const rule = exactReader?.hostRead;
        const target = exactReader && rule && rule.executablePath === executable && rule.executableHash === executableHash
          && !op.approval && !op.hostRetryRequestId && !op.forceManualApproval
          && !within(workspace.path, executable) && !within(this.options.dataRoot, executable)
          ? readerTargets(exactReader, action.args)[0] : undefined;
        const documentId = target?.documentId;
        const resource = target?.resource;
        // Normalized aliases and metacharacters never enter the unattended invocation.
        const canonicalRead = resource?.kind === 'url' && !!documentId && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(documentId)
          && exactReader?.reading !== undefined && 'index' in exactReader.resource
          && action.args[exactReader.resource.index] === (exactReader.resource.kind === 'url-argument' ? resource.url : documentId)
          && action.args.every((arg, index) => arg === args[index]);
        const configuration = canonicalRead && hostReadScope?.(resource);
        const plan: HostCommandPlan = { executable, args, cwd,
          workspaceRevision: configuration ? workspace.revision : digest(JSON.stringify(await workspaceManifest(workspace.path))),
          executableHash, environmentHash,
          ...hostIdentity(), reason: action.reason!, ...(stdin ? { stdin: stdin.plan } : {}) };
        if (configuration && exactReader) {
          hostRead = hostReadAuthorization(op, work, configuration, plan, { verifier: exactReader.id,
            binding: digest(JSON.stringify([exactReader, resource, plan])) });
        } else {
          const commandDigest = digest(JSON.stringify({ plan, action, requestHash: op.requestHash, workId: work.id, epoch: work.epoch, goalVersion: work.goalVersion }));
          const now = (this.options.clock ?? Date.now)();
          if (!op.approval) {
            const approval: HostApproval = { id: randomUUID(), digest: commandDigest, plan, status: 'pending',
              expiresAt: Math.min(now + hostApprovalLifetimeMs, work.deadline ?? Infinity, op.deadline ?? Infinity) };
            const prepared = { result: { ok: false, code: 'HOST_APPROVAL_REQUIRED', data: {} }, settled: true, effectsKnown: true };
            await this.journal.write({ operationId: op.id, sessionId, phase: 'settled', completion: prepared });
            finishPreparation();
            return { ...prepared, approval };
          }
          if (op.approval.status !== 'approved') throw new LocalToolError('HOST_APPROVAL_REQUIRED');
          if (now >= op.approval.expiresAt) throw new LocalToolError('HOST_APPROVAL_EXPIRED');
          if (op.approval.digest !== commandDigest) throw new LocalToolError('HOST_APPROVAL_STALE');
        }
      }
      const deadline = Math.min(work.deadline ?? Infinity, op.deadline ?? Infinity);
      const remaining = deadline === Infinity ? maximumTimeoutMs : deadline - (this.options.clock ?? Date.now)();
      const timeoutMs = Math.min(action.timeoutMs ?? this.options.commandTimeoutMs ?? maximumTimeoutMs, Math.max(1, remaining));
      if (work.kind === 'check') for (const dir of validationOutputs) await mkdir(join(workspace.path, dir), { recursive: true });
      const baseline = new Map((await workspaceManifest(workspace.path)).map(file => [file.path, file.hash]));
      const markStarted = () => {
        signal.throwIfAborted();
        started({ workspaceRevision: workspace.revision, isolated: workspace.isolated, ...(hostRead ? { hostRead } : {}) });
        launched = true;
      };
      const execute: typeof runProcess = host ? runProcess : (input, executionSignal, onSpawn) => {
        markStarted(); return this.backend.execute(input, executionSignal, onSpawn);
      };
      finishPreparation();
      const result = await execute({ executable, args, cwd, ...(stdin ? { stdinFd: stdin.file.fd } : {}), workspace: workspace.path, ...(skillPath ? { skillPath } : {}), env, timeoutMs, sessionId, redact: this.secrets(),
        ...(observe ? { observeProcess: observe } : {}),
        ...(work.kind === 'check' ? { writeRoots: [...validationOutputs, '.home', '.tmp'].map(dir => join(workspace.path, dir)) } : {}),
        logPath: join(this.options.dataRoot, 'logs', `${digest(sessionId)}.log`) }, signal,
        async identity => { await this.journal.write({ operationId: op.id, sessionId, phase: 'spawned', identity }); }, markStarted);
      let outputFiles: WorkspaceFile[] = [], outputFilesTruncated = false;
      let artifact: CapturedCliArtifact | undefined;
      try {
        const changed = (await workspaceManifest(workspace.path)).filter(file => baseline.get(file.path) !== file.hash);
        outputFiles = changed.slice(0, 100); outputFilesTruncated = changed.length > 100;
        const declared = action.artifactPath && result.result.ok && result.settled && result.effectsKnown
          ? changed.find(file => file.path === action.artifactPath) : undefined;
        if (declared) {
          const captured = await captureCliArtifact(workspace.path, declared, signal);
          if (captured && captured.content === this.clean(captured.content)) artifact = captured;
        }
      } catch { outputFilesTruncated = true; }
      const validationInputsChanged = work.kind === 'check' ? sourceRevision(await workspaceManifest(workspace.path)) !== workspace.revision : null;
      const stderr = result.result.data.stderr;
      const yuqueRead = yuqueDocumentCommand(action);
      const sandboxReadFailure = !host && (yuqueRead || boundReader?.reading?.sandboxStartupPs === true)
        && result.settled && !result.result.ok && result.result.code === 'failed' && cliOutputTruncated(result.result.data, 'stderr') === false
        && typeof result.result.data.exitCode === 'number' && result.result.data.exitCode !== 0 && !result.result.data.signal
        && typeof stderr === 'string' && /(?:^|\s)(?:spawn(?:Sync)?\s+\/bin\/ps\s+(?:EPERM|EACCES)|\/bin\/ps:\s*(?:Operation not permitted|Permission denied))/i.test(stderr);
      // A terminated sandbox may have written files. Their bounded content fingerprint makes the effect
      // observable; it is still not a proof of arbitrary network effects (network is denied by default).
      const artifactUnavailable = !!action.artifactPath && result.result.ok && !artifact;
      const stdout = result.result.data.stdout;
      let readPrerequisite: ReadPrerequisiteObservation | undefined;
      if (prerequisitePath && launched && result.settled && result.effectsKnown && !outputFilesTruncated && !outputFiles.length) {
        const ready = result.result.ok && result.result.data.exitCode === 0 && typeof stdout === 'string'
          && !!stdout.trim() && !authenticationPage(stdout);
        readPrerequisite = { key: prerequisitePath.key,
          kind: yuqueDeviceAuthorizationPending(result.result) ? 'device_authorization' : ready ? 'ready' : 'unconfirmed' };
      }
      const useStdout = artifactUnavailable && typeof stdout === 'string' && !!stdout.trim();
      const resultCode = validationInputsChanged ? 'CHECK_INPUTS_CHANGED'
        : artifactUnavailable && !useStdout ? 'CLI_ARTIFACT_UNAVAILABLE' : undefined;
      completion = { ...result, ...(artifact ? { artifact } : {}), result: attachCapturedEvidence(this.boundedResult({ ...result.result, ...(resultCode ? { ok: false, code: resultCode } : {}), data: { ...result.result.data, workspaceRevision: workspace.revision, isolated: workspace.isolated,
        outputFiles, outputFilesTruncated, validationInputsChanged, invocation, execution: host ? 'host' : 'sandbox', cliExecutionScope,
        ...(readPrerequisite ? { readPrerequisite } : {}),
        ...(useStdout ? { artifactStatus: 'CLI_ARTIFACT_UNAVAILABLE' } : {}),
        ...(documentReaderBinding ? { documentReaderBinding } : {}), ...(readingPattern ? { readingPattern } : {}), ...(sandboxReadFailure ? { sandboxReadFailure: true } : {}) } })), workspaceRevision: workspace.revision, isolated: workspace.isolated };
    } catch (error) {
      finishPreparation();
      completion = { result: this.boundedResult({ ok: false, code: signal.aborted ? 'cancelled' : error instanceof LocalToolError ? error.code : 'CLI_EXECUTION_FAILED',
        data: { cliExecutionScope, ...(launched && invocation ? { invocation } : {}) } }), settled: !launched, effectsKnown: !launched };
    } finally { await stdin?.file.close(); }
    await this.journal.write({ operationId: op.id, sessionId, phase: 'settled', completion });
    return completion;
  }
  private binding(work: Intent, id: string): SkillBinding | undefined {
    const exact = work.localSkills?.find(s => s.skillId === id); if (exact) return exact;
    try { const canonical = this.registry.resolveId(id); return work.localSkills?.find(s => s.skillId === canonical); } catch { return undefined; }
  }
  async reconcile(op: LocalOperation) {
    if (op.action.type !== 'runCli') return { resolution: 'notStarted' as const, detail: 'Host-classified read-only skill operation may be replayed' };
    return this.journal.reconcile(op.id, op.sessionId!);
  }
  async reviewOperation(work: Intent, op: LocalOperation) {
    if (!op.sessionId || op.action.type !== 'runCli' || op.workspaceId !== this.workspaceId(work, op.namespace)) throw new LocalToolError('LOCAL_REVIEW_IDENTITY_MISMATCH');
    const session = await this.journal.review(op.id, op.sessionId);
    if (!session) throw new LocalToolError('LOCAL_REVIEW_UNAVAILABLE');
    const path = op.isolated ? this.copyPath(work, op) : op.workspaceId.slice('workspace:'.length);
    const files = await workspaceManifest(path);
    const review = { operationId: op.id, sessionId: op.sessionId, action: op.action, processState: session.state,
      receipt: session.record.completion?.result ?? null, workspaceRevision: digest(JSON.stringify(files)), files: files.slice(0, 100), filesTruncated: files.length > 100 };
    return { ...this.clean(review), reviewDigest: digest(JSON.stringify(review)) };
  }
  async acknowledgeOperation(work: Intent, op: LocalOperation, expectedDigest: string) {
    const review = await this.reviewOperation(work, op);
    if (review.reviewDigest !== expectedDigest) throw new LocalToolError('LOCAL_REVIEW_STALE');
    if (review.processState !== 'exited') throw new LocalToolError('LOCAL_SESSION_NOT_SETTLED');
    const result = this.clean({ ...(review.receipt ?? { ok: false, code: 'CLI_EFFECTS_RECONCILED', data: { exitCode: null } }),
      data: { ...(review.receipt?.data ?? {}), operatorConfirmed: true, reviewedWorkspaceRevision: review.workspaceRevision } });
    const original = await this.journal.read(op.sessionId!);
    const saved = original?.operationId === op.id && original.sessionId === op.sessionId && original.phase === 'settled' ? original.completion : undefined;
    const artifact = result.ok && saved?.settled && saved.effectsKnown && saved.artifact ? { artifact: saved.artifact } : {};
    await this.journal.write({ operationId: op.id, sessionId: op.sessionId!, phase: 'settled', completion: { result, settled: true, effectsKnown: true, ...artifact } });
    return { resolution: 'receipt' as const, result, ...artifact, detail: `Operator acknowledged effects: ${review.reviewDigest}` };
  }
  async close() {
    await this.inventory.close();
    await Promise.allSettled([...this.legacyPhysicalJobs, ...[...this.physicalJobs.values()].flatMap(jobs => [...jobs])]);
    await this.backend.close?.();
    if (this.lockPath) {
      try { const lock = JSON.parse(await readFile(this.lockPath, 'utf8')) as { token: string }; if (lock.token === this.lockToken) await rm(this.lockPath); } catch { /* Keep an uncertain lock rather than claiming it was removed. */ }
    }
  }
}
async function prepareScratch(path: string) { await mkdir(join(path, '.home'), { recursive: true, mode: 0o700 }); await mkdir(join(path, '.tmp'), { recursive: true, mode: 0o700 }); }
interface WorkspaceFile { path: string; hash: string; bytes: number; executable: boolean; link?: string }
async function captureCliArtifact(root: string, file: WorkspaceFile, signal: AbortSignal): Promise<CapturedCliArtifact | undefined> {
  if (file.link !== undefined || file.bytes === 0 || file.bytes > cliArtifactMaxBytes || signal.aborted) return undefined;
  const path = join(root, file.path);
  try {
    if (await realpath(path) !== path) return undefined;
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.bytes || await realpath(path) !== path) return undefined;
      const bytes = Buffer.alloc(file.bytes + 1);
      let length = 0;
      while (length < bytes.length && !signal.aborted) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      const contentBytes = bytes.subarray(0, length);
      if (signal.aborted || length !== file.bytes || digest(contentBytes) !== file.hash) return undefined;
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(contentBytes);
      return content.trim() && !content.includes('\0') ? { path: file.path, content, sha256: file.hash } : undefined;
    } finally { await handle.close(); }
  } catch { return undefined; }
}

async function workspaceManifest(root: string, emptyIfMissing = false): Promise<WorkspaceFile[]> {
  const files: WorkspaceFile[] = [], visited = new Set<string>(); let bytes = 0; const deadline = Date.now() + 10_000;
  if (emptyIfMissing) {
    try { await lstat(root); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return files; throw error; }
  }
  async function walk(dir: string, prefix: string, depth: number) {
    const canonical = await realpath(dir);
    if (!within(root, canonical)) throw new LocalToolError('WORKSPACE_PATH_ESCAPE');
    if (visited.has(canonical) || depth > 24) throw new LocalToolError('WORKSPACE_LINK_CYCLE'); visited.add(canonical);
    for (const name of (await readdir(dir)).sort()) {
      if (excludedWorkspacePath.test(name)) continue;
      if (Date.now() > deadline || files.length >= 50_000) throw new LocalToolError('WORKSPACE_SCAN_LIMIT');
      const rel = prefix ? `${prefix}/${name}` : name, raw = join(dir, name), path = await realpath(raw);
      if (!within(root, path)) throw new LocalToolError('WORKSPACE_PATH_ESCAPE');
      const info = await lstat(path);
      if ((await lstat(raw)).isSymbolicLink()) {
        if (info.isDirectory() && within(path, dirname(raw))) throw new LocalToolError('WORKSPACE_LINK_CYCLE');
        const link = relative(dirname(raw), path);
        files.push({ path: rel, hash: digest(`link:${link}`), bytes: 0, executable: false, link });
      } else if (info.isDirectory()) await walk(path, rel, depth + 1);
      else if (info.isFile()) {
        if (info.size > 64 * 1024 * 1024 || (bytes += info.size) > 1024 * 1024 * 1024) throw new LocalToolError('WORKSPACE_SCAN_LIMIT');
        files.push({ path: rel, hash: digest(await readFile(path)), bytes: info.size, executable: !!(info.mode & 0o111) });
      } else throw new LocalToolError('WORKSPACE_SPECIAL_FILE');
    }
    visited.delete(canonical);
  }
  await walk(root, '', 0); return files;
}

const validationOutputs = new Set(['dist', 'test-results', 'reports', 'coverage']);
const sourceRevision = (files: WorkspaceFile[]) => digest(JSON.stringify(files.filter(file => !validationOutputs.has(file.path.split('/')[0]!))));
