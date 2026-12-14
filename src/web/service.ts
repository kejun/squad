import type { PiDurableHost } from '../pi-durable.js';
import { reconcileUncertainTools, type ToolReceiptQuery } from '../pi-reconciliation.js';
import { publicationIds } from '../task/delivery.js';
import { initialTransition, transition } from 'xstate';
import { serviceLifecycleMachine } from './service-lifecycle.js';
import { currentDeliveryIssues } from '../delivery-acceptance.js';
import { hostSessionActive } from '../host-session.js';
import type { LocalRuntime } from "../local-runtime.js";
import { heldLocalResourceLeases, isSavedRead, localAwaitingApproval, localWorkspaceWaiting, taskResourceWaiting, type LocalAction } from '../local-operation.js';
import { findHostRetry, hostRetryProblem } from '../host-retry.js';
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as hostTimeout, clearTimeout as clearHostTimeout } from 'node:timers';
import { DatabaseSync } from "node:sqlite";
import { TeamEngine, type CommandResult, type Submission, type TaskView } from "../engine.js";
import { artifactSourceMetadata } from '../types.js';
import { assistanceRetryProblem } from "../task.machine.js";
import { retryableAssistance, retryProblemText } from "../assistance-retry.js";
import { OpenAICompatibleAdapter } from "../model-adapter.js";
import { measurementRun, type ExecutionObservation, type MeasurementContext, type MeasurementIdentity, type MeasurementRecord, type MeasurementRun } from "../measurement.js";
import { resolveModel } from "../model-config.js";
import {
  ModelNetworkFailure,
  WorkFailure,
  WorkRunner,
  type WorkAdapter,
  type WorkScope,
} from "../runner.js";
import { operationLeaseOwner, SqliteStore, type ScheduledTask } from "../store.js";
import { RoomDeletionCoordinator } from '../room-deletion-coordinator.js';
import type { RuntimeCleanupInventory, SavedRoomDeletion } from '../room-deletion.machine.js';
import { taskPresentation } from './task-presentation.js';
import { DebugJournal } from "./debug-journal.js";
import type { DebugFeed } from "../task-debug.js";
import type { InputIntentSpec, Intent, TaskContext, TeamConfig } from "../types.js";
import { approvalGateSuperseded, effectiveWork, processingWindow, taskHumanGate } from '../task/resilience.js';
import { modelNetworkDeferred, modelNetworkEventProblem } from '../task/model-network.js';
import { stageSources } from '../task/stages.js';
import { coordinationView, type CoordinationView } from '../coordination-view.js';
import type { WebTools } from "../web-tools.js";
import type {
  ExecutionEvent,
  RoomSnapshot,
  WebAgent,
  WebRoom,
  WebTask,
  WebWork,
  WebModelNetwork,
  WebHostApproval,
  WebFailedSandboxCommand,
  WebBlocker,
  WebOperationReview,
  DeletedRoom,
} from "./contracts.js";

function publicIntentSpec({ okr: _internal, ...spec }: InputIntentSpec) {
  return spec;
}

function publicEventDetail(kind: ExecutionEvent["kind"], detail: string) {
  if (kind !== 'output' && kind !== 'cancelled' || !detail.includes('"reviewNotes"')) return detail;
  try {
    const output = JSON.parse(detail);
    if (!Object.hasOwn(output, 'reviewNotes')) return detail;
    delete output.reviewNotes;
    return JSON.stringify(output, null, 2);
  } catch {
    // Older execution records may have been truncated in the middle of the private note.
    return '执行结果记录不完整。';
  }
}

function modelNetworkSnapshot(c: TaskContext, at: number) {
  const works = new Map<string, 'waiting' | 'paused'>();
  let oldestWait: NonNullable<Intent['modelRetry']> | undefined;
  let paused: NonNullable<Intent['modelRetry']> | undefined;
  if (!c.stopped && c.outcome === null) for (const work of c.intents) {
    if (!modelNetworkDeferred(work) || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion
      || work.discussionId && (work.discussionId !== c.discussion?.id || ['cancelled', 'delivered'].includes(c.discussion.status))) continue;
    const retry = work.modelRetry!;
    if (retry.status === 'paused') { works.set(work.id, 'paused'); paused ??= retry; }
    else if (retry.status === 'waiting') {
      works.set(work.id, 'waiting');
      if (!oldestWait || (retry.retryAt ?? Infinity) < (oldestWait.retryAt ?? Infinity)) oldestWait = retry;
    }
  }
  const retry = paused ?? oldestWait;
  let task: WebModelNetwork | undefined;
  if (retry) {
    const reason = retry.code === 'MODEL_HTTP_429' ? '模型服务正在限流'
      : retry.code === 'MODEL_HTTP_408' || retry.code === 'MODEL_HTTP_504' ? '模型服务响应超时'
        : retry.stage === 'http' ? '模型服务暂时不可用' : retry.stage === 'body' ? '模型响应读取中断' : '模型连接中断';
    const allowed = (decision: 'retry' | 'partial') => !modelNetworkEventProblem(c, { type: 'MODEL_NETWORK_DECISION', id: '', at, decision });
    task = { status: paused ? 'paused' : 'waiting', reason, epoch: c.epoch, goalVersion: c.goalVersion,
      ...(paused ? { actions: { retry: allowed('retry'), partial: allowed('partial') } }
        : retry.retryAt === undefined ? {} : { retryAt: retry.retryAt }) };
  }
  return { task, works };
}

function needsCleanupReview(c?: TaskContext) {
  return c?.resilience?.gates.some(g => g.scope === 'cleanup' && g.status === 'open' && !approvalGateSuperseded(c, g));
}

function taskStatus(view: TaskView | undefined, cleanup: boolean): WebRoom['status'] {
  // Cleanup can outlive its task. All other decisions belong to the current task.
  if (cleanup) return 'attention';
  if (!view) return;
  const { phase, context: c } = view;
  if (phase === 'waitingHuman' || taskHumanGate(c)
    || modelNetworkSnapshot(c, Date.now()).task?.status === 'paused') return 'attention';
  if (phase !== 'ended') return 'running';
  if (c.outcome === 'complete') return 'complete';
  if (c.outcome === 'partial') return 'partial';
  if (c.outcome === 'failed') return 'fault';
}

function traceReadMetadataOnly(action: LocalAction): boolean {
  return isSavedRead(action) || action.type === 'readWorkspaceText';
}

function savedReadReceipt(code: string): boolean {
  return code.startsWith('EVIDENCE_') || code.startsWith('ARTIFACT_') || code.startsWith('WORKSPACE_TEXT_');
}

export class WebError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly commandResult?: CommandResult,
  ) {
    super(message);
  }
}

/** A local host for the existing execution engine. No client-supplied machine events are accepted. */
export class WebService {
  readonly engine: TeamEngine;
  private readonly db: DatabaseSync;
  private readonly store: SqliteStore;
  private readonly adapter: WorkAdapter;
  private pi?: PiDurableHost;
  get piDurableHost() { return this.pi; }
  private readonly runners = new Map<string, WorkRunner>();
  private readonly running = new Map<string, { roomId: string; taskId: string; job: Promise<void> }>();
  private readonly cancellationJobs = new Map<string, { roomId: string; taskId: string; job: Promise<void> }>();
  private readonly cleanupJobs = new Map<string, Promise<void>>();
  private readonly retiredRooms = new Set<string>();
  private storageClosed = false;
  private hostFault = false;
  private readonly failedRooms = new Set<string>();
  private readonly roomStatuses = new Map<string, { version: number; status: WebRoom['status'] }>();
  private timer?: ReturnType<typeof setTimeout>;
  private turn: ReturnType<typeof setImmediate> | undefined;
  private readonly readyRooms = new Map<string, { tasks: Map<string, ScheduledTask>; recover: boolean; deletion: boolean; reindex: boolean }>();
  private lifecycle = initialTransition(serviceLifecycleMachine)[0];
  private closePromise?: Promise<void>;
  private startup: Promise<void> = Promise.resolve();
  private get closing() { return this.lifecycle.matches('closing') || this.lifecycle.matches('closed'); }
  private get initialized() { return this.lifecycle.matches('ready'); }
  private readonly debugJournal: DebugJournal | null;
  private readonly measurement: MeasurementRun;
  private readonly deletions: RoomDeletionCoordinator;

  constructor(
    readonly config: TeamConfig,
    path: string,
    adapter?: WorkAdapter,
    private readonly webTools?: WebTools,
    readonly debugEnabled = false,
    private readonly localRuntime?: LocalRuntime,
    measurementIdentity?: MeasurementIdentity,
    private readonly backend?: { piDurable: true; queryReceipt?: ToolReceiptQuery },
  ) {
    this.measurement = measurementRun(config, measurementIdentity);
    // Web projections and task/deletion transactions share one database even for
    // :memory:. This service owns the connection; its store only borrows it.
    this.db = new DatabaseSync(path);
    this.store = new SqliteStore(this.db);
    this.debugJournal = debugEnabled ? new DebugJournal() : null;
    this.engine = new TeamEngine(this.store, config, Date.now,
      this.debugJournal ? (roomId, frame) => this.debugJournal!.append(roomId, frame) : undefined,
      localRuntime ? () => localRuntime.executionMemoryInventory() : undefined,
      localRuntime ? () => localRuntime.skillCatalogId : undefined);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS web_rooms(id TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS web_events(
        id INTEGER PRIMARY KEY AUTOINCREMENT, roomId TEXT NOT NULL, taskId TEXT NOT NULL,
        workId TEXT NOT NULL, agentId TEXT NOT NULL, at INTEGER NOT NULL,
        kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS web_events_room ON web_events(roomId, id);
    `);
    this.adapter =
      adapter ??
      (config.models
        ? new OpenAICompatibleAdapter(config)
        : {
            execute: async () => {
              throw new WorkFailure("请先在 .env 配置模型服务，然后重启应用。");
            },
          });
    this.deletions = new RoomDeletionCoordinator(this.store, this.engine, {
      prepare: async roomId => {
        this.retiredRooms.add(roomId); this.roomStatuses.delete(roomId);
        const runner = this.runners.get(roomId);
        runner?.abortExecutions(roomId);
        if (runner) { await runner.drainExecutions(this.config.resilience?.cancelGraceMs ?? 5000); runner.detachExecutions(); }
        if (this.localRuntime) for (const { context: c } of this.engine.viewTasks(roomId)) {
          const taskId = c.taskId;
          for (const work of c.intents) for (const op of work.localOperations ?? []) if (op.status === 'uncertain' && op.sessionId) {
            const reconciliation = await this.localRuntime.reconcile(op);
            if (this.closing) return;
            if (reconciliation) {
              const reply = this.engine.recordLocalReadResult(roomId, taskId, { type: 'LOCAL_RECONCILE', id: randomUUID(), at: Date.now(),
                intentId: work.id, operationId: op.id, sessionId: op.sessionId, ...reconciliation });
              if (reply.ok) this.localRuntime.notifyResourceRelease(op);
            }
          }
        }
      },
      inventory: (roomId, saved) => this.deletionInventory(roomId, saved),
      remove: (claim, signal) => {
        if (!this.localRuntime) throw new Error('CLEANUP_RUNTIME_UNAVAILABLE');
        return this.localRuntime.cleanupRoom(claim, signal);
      },
      filesGone: (inventory, force) => this.localRuntime ? this.localRuntime.verifyRoomCleanup(inventory, force) : Promise.resolve(inventory.assets.length === 0 && inventory.sessions.length === 0),
      retire: roomId => { this.pi?.unbindRoom(roomId); this.runners.get(roomId)?.abortExecutions(roomId); this.retiredRooms.add(roomId); this.roomStatuses.delete(roomId); this.debugJournal?.removeRoom(roomId); this.runners.get(roomId)?.detachExecutions(); this.runners.delete(roomId); this.failedRooms.delete(roomId); },
      erased: (_roomId, keys) => { for (const key of new Set(['resources', ...keys])) this.localRuntime?.notifyWorkspace(key); },
      projectionsGone: roomId => !this.runners.has(roomId) && !this.failedRooms.has(roomId) && !(this.debugJournal?.read(roomId).records.length),
      failed: roomId => { this.hostFault = true; this.hostError(roomId, new Error('DELETION_STORAGE_FAULT')); },
    });
    this.deletions.resume();
    if (localRuntime || backend) {
      this.startup = this.recoverHost(path).then(() => {
        this.advanceLifecycle('RECOVERED');
        if (this.initialized) for (const room of this.roomRecords()) this.kick(room.id);
      }).catch(error => {
        this.advanceLifecycle('RECOVERY_FAILED');
        throw error;
      });
      // Startup errors remain observable via ready, even if close is called first.
      void this.startup.catch(() => {});
    } else {
      this.advanceLifecycle('RECOVERED');
      for (const room of this.roomRecords()) { this.engine.recover(room.id); this.kick(room.id); }
    }
    this.armMaintenance();
  }

  private armMaintenance(): void {
    this.timer = setTimeout(() => {
      if (this.closing) return;
      try {
        if (this.initialized) {
          for (const id of this.store.dirtyScheduleRooms()) this.roomTurn(id).reindex = true;
          for (const id of this.store.dueDeletionRooms(Date.now())) this.roomTurn(id).deletion = true;
          if (this.engine.healthy) for (const id of this.failedRooms) this.roomTurn(id).recover = true;
          this.enqueueTasks(this.store.scheduledTasks(Date.now()));
          this.startTurn();
        }
      } catch { this.hostFault = true; }
      finally { if (!this.closing) this.armMaintenance(); }
    }, 1000);
    this.timer.unref();
  }

  private advanceLifecycle(type: 'RECOVERED' | 'RECOVERY_FAILED' | 'CLOSE' | 'CLOSED') {
    this.lifecycle = transition(serviceLifecycleMachine, this.lifecycle, { type })[0];
  }
  async ready(): Promise<void> {
    await this.startup;
    if (!this.initialized) throw new WebError(503, '执行服务未就绪或已经关闭。');
  }
  health() {
    return { healthy: this.initialized && !this.closing && !this.hostFault && this.engine.healthy,
      hostId: process.env.SQUAD_SUPERVISION_ID ?? null };
  }
  private async recoverHost(path: string): Promise<void> {
    if (this.backend) {
      if (!path || path === ':memory:') throw new Error('Pi Durable requires a file-backed WEB_DATABASE');
      const { PiDurableHost } = await import('../pi-durable.js');
      if (this.closing) return;
      const host = await PiDurableHost.open(path + '.pi.sqlite', this.engine, room => this.runner(room), {
        canDispatch: room => !this.closing && !this.retiredRooms.has(room) && !this.failedRooms.has(room),
        onRoomError: (room, error) => this.hostError(room, error),
        onWake: room => this.kick(room),
        onRecoveredProgress: room => this.kick(room),
        onFault: () => { this.hostFault = true; },
      });
      if (this.closing) { await host.close(); return; }
      this.pi = host;
    }
    await this.recoverLocal();
    if (!this.pi || this.closing) return;
    for (const room of this.roomRecords()) {
      if (room.deletion) continue;
      await reconcileUncertainTools(this.engine, room.id, this.backend?.queryReceipt);
      if (this.closing) return;
      this.pi.bindRoom(room.id);
    }
    this.pi.resume();
  }

  private async recoverLocal(): Promise<void> {
    const rooms = this.roomRecords().filter(room => !room.deletion);
    for (const room of rooms) { if (this.closing) return; this.engine.recover(room.id); }
    if (!this.localRuntime) return;
    for (const room of rooms) {
      for (const { context } of this.engine.viewTasks(room.id)) {
        const taskId = context.taskId;
        let reconciled = false;
        for (const work of context.intents) for (const op of work.localOperations ?? []) {
          if (op.status !== 'uncertain' || !op.sessionId) continue;
          if (this.closing) return;
          const reconciliation = await this.localRuntime!.reconcile(op);
          if (this.closing) return;
          if (reconciliation) {
            const reply = this.engine.recordLocalReadResult(room.id, taskId, { type: 'LOCAL_RECONCILE', id: `startup-local:${randomUUID()}`, at: Date.now(),
              intentId: work.id, operationId: op.id, sessionId: op.sessionId, ...reconciliation });
            const { artifact: _artifact, ...receipt } = reconciliation;
            if (reply.ok) {
              reconciled = true;
              const visible = traceReadMetadataOnly(op.action) && receipt.result
                ? { ...receipt, result: { ok: receipt.result.ok, code: receipt.result.code } } : receipt;
              this.append(room.id, work, 'tool-result', '已核对本地操作回执', JSON.stringify({ operationId: op.id, ...visible }));
            }
          } else this.append(room.id, work, 'error', '本地操作等待核对', JSON.stringify({ operationId: op.id, sessionId: op.sessionId, status: 'uncertain' }));
        }
        // Projection from committed child receipts also fills a crash between DB commit and UI append.
        const latest = reconciled ? this.engine.view(room.id, taskId)!.context : context;
        for (const work of latest.intents) for (const op of work.localOperations ?? []) {
          if (!op.result || !['succeeded', 'failed', 'cancelled'].includes(op.status)) continue;
          const shown = this.db.prepare("SELECT 1 FROM web_events WHERE roomId=? AND workId=? AND kind='tool-result' AND instr(detail,?)>0 LIMIT 1").get(room.id, work.id, op.id);
          if (!shown) {
            const receipt = traceReadMetadataOnly(op.action) ? { ok: op.result.ok, code: op.result.code } : op.result;
            this.append(room.id, work, 'tool-result', '本地操作持久回执', JSON.stringify({ operationId: op.id, ...receipt }));
          }
        }
      }
    }
  }
  rooms(id?: string): WebRoom[] {
    const rooms = this.roomRecords(id);
    // SqliteStore replaces the runtime row on every changed room. Never reuse a
    // missing/invalidated index entry (e.g. direct database writes from outside).
    const runtime = this.db.prepare("SELECT rowid AS version FROM room_runtime WHERE room_id=? AND unsafe_work<>'null'");
    for (const room of rooms) {
      if (room.deletion) continue;
      if (this.failedRooms.has(room.id)) { room.status = 'fault'; continue; }
      const version = runtime.get(room.id)?.version;
      const cached = this.roomStatuses.get(room.id);
      if (cached && cached.version === version) {
        if (cached.status) room.status = cached.status;
        continue;
      }
      try {
        const stored = this.store.read(room.id);
        const taskId = stored.activeTaskId ?? Object.keys(stored.tasks).at(-1);
        const view = taskId ? this.engine.viewTasks(room.id, { ...stored, tasks: { [taskId]: stored.tasks[taskId] } })[0] : undefined;
        // Inspect just the gate flags in older records without restoring their actors.
        const cleanup = Object.values(stored.tasks).some(task => needsCleanupReview((task as { snapshot?: TaskView })?.snapshot?.context));
        const status = taskStatus(view, cleanup);
        if (status) room.status = status;
        if (typeof version === 'number') this.roomStatuses.set(room.id, { version, status });
      } catch {
        // An incompatible task must not block access to unrelated rooms.
        room.status = 'fault';
      }
    }
    return rooms;
  }
  private roomRecords(id?: string): WebRoom[] {
    const select = 'SELECT id, title, createdAt FROM web_rooms';
    const rooms = (id === undefined ? this.db.prepare(select + ' ORDER BY createdAt, rowid').all()
      : this.db.prepare(select + ' WHERE id=?').all(id)) as unknown as WebRoom[];
    // Scheduling and recovery use this complete list, including archived rooms.
    const all: WebRoom[] = rooms.map(room => ({ ...room, ...this.engine.roomArchive(room.id) }));
    const deletions = id === undefined ? this.store.listDeletions() : [this.store.readDeletion(id)];
    for (const saved of deletions) {
      if (!saved) continue;
      if (saved.value === 'idle') continue;
      const index = all.findIndex(room => room.id === saved.context.roomId);
      if ((saved.value === 'deleted' || saved.context.force && saved.context.dataErased)) { if (index >= 0) all.splice(index, 1); continue; }
      const deletion = { id: saved.context.deletionId!, version: saved.context.revision, status: saved.value as 'preparing' | 'waiting' | 'deleting' | 'paused',
        reason: saved.context.reason, remaining: [...saved.context.blockers.map(b => b.reason),
          ...saved.context.assets.filter(a => a.status !== 'removed').map(a => `${a.kind}: ${a.id}`)], canRetry: ['waiting', 'paused'].includes(saved.value) };
      const room: WebRoom = { ...(index >= 0 ? all[index]! : { id: saved.context.roomId, title: '正在删除的会话', createdAt: saved.context.requestedAt ?? 0,
        archived: true, archiveVersion: saved.context.archiveVersion ?? 0 }), deletion };
      if (index >= 0) all[index] = room; else all.push(room);
    }
    return all;
  }
  deletedRooms(): DeletedRoom[] { return this.store.listDeletions().filter(saved => (saved.value === 'deleted' || saved.context.force && saved.context.dataErased)).map(saved => ({ roomId: saved.context.roomId, deletionVersion: saved.context.revision, status: 'deleted' })); }
  async deleteRoom(roomId: string, data: { id: string; expectedArchiveVersion?: number; expectedDeletionVersion?: number }): Promise<WebRoom | DeletedRoom> {
    const before = this.engine.roomDeletion(roomId);
    if (before && (before.value === 'deleted' || before.context.force && before.context.dataErased)) return { roomId, deletionVersion: before.context.revision, status: 'deleted' };
    this.room(roomId);
    const saved = this.engine.requestRoomDeletion(roomId, data.id, data.expectedArchiveVersion ?? this.engine.roomArchive(roomId).archiveVersion, true, !!this.localRuntime);
    if (!saved.context.reply.ok) throw new WebError(409, saved.context.reply.detail, saved.context.reply);
    this.deletions.kick(roomId);
    const erased = this.engine.roomDeletion(roomId)!;
    if (!erased.context.dataErased) throw new WebError(503, '删除未提交，请重试。');
    return { roomId, deletionVersion: erased.context.revision, status: 'deleted' };
  }
  async retryRoomDeletion(roomId: string, data: { id: string; deletionId: string; expectedDeletionVersion: number }): Promise<WebRoom | DeletedRoom> {
    const saved = this.engine.roomDeletion(roomId);
    if (!saved || saved.context.deletionId !== data.deletionId || saved.context.revision !== data.expectedDeletionVersion) throw new WebError(409, '删除请求已失效，请查看最新状态。');
    if ((saved.value === 'deleted' || saved.context.force && saved.context.dataErased)) return { roomId, deletionVersion: saved.context.revision, status: 'deleted' };
    const next = this.store.stepDeletion(roomId, { type: 'RETRY', id: data.id, at: Date.now(), deletionId: data.deletionId });
    if (!next.context.reply.ok) throw new WebError(409, next.context.reply.detail);
    this.deletions.kick(roomId); return this.room(roomId);
  }
  private async deletionInventory(roomId: string, saved: SavedRoomDeletion): Promise<RuntimeCleanupInventory> {
    const tasks = this.engine.viewTasks(roomId);
    const previous: RuntimeCleanupInventory = { tasks: saved.context.tasks, sessions: saved.context.sessions, assets: saved.context.assets,
      complete: saved.context.tasks.length === saved.context.allTasks.length, executionsSettled: saved.context.blockers.length === 0, blockers: saved.context.blockers };
    if (this.localRuntime) return this.localRuntime.planRoomCleanup({ roomId, tasks, previous, databaseErased: saved.context.dataErased, force: saved.context.force === true, quiescent: this.localRuntime.roomQuiescent(roomId) });
    if (saved.context.force && saved.context.dataErased) return { ...previous, assets: [], sessions: [], complete: true,
      executionsSettled: false, blockers: [] };
    const local = tasks.some(t => t.context.intents.some(w => w.localOperations?.length)) || previous.assets.length > 0 || previous.sessions.length > 0;
    const unknown = tasks.some(t => t.context.intents.some(w => w.status === 'uncertain' && w.replay === 'unsafe'));
    return { tasks: tasks.map(t => ({ taskId: t.context.taskId, namespace: this.engine.localNamespace(roomId, t.context.taskId), phase: t.phase,
      outcome: t.context.outcome, workIds: t.context.intents.map(w => w.id), operationIds: t.context.intents.flatMap(w => w.localOperations?.map(op => op.id) ?? []) })),
      sessions: [], assets: [], complete: !local, executionsSettled: !unknown && !local,
      blockers: local || unknown ? [{ id: 'runtime-unavailable', kind: local ? 'ownership' : 'effects', human: true, reason: '原执行或文件需要本地运行时核对，尚未清理完成。' }] : [] };
  }
  createRoom(title = "新的群聊"): WebRoom {
    const room = {
      id: randomUUID(),
      title: title.trim().slice(0, 80) || "新的群聊",
      createdAt: Date.now(),
      archived: false,
      archiveVersion: 0,
    };
    this.db
      .prepare("INSERT INTO web_rooms(id, title, createdAt) VALUES(?, ?, ?)")
      .run(room.id, room.title, room.createdAt);
    return room;
  }
  private room(id: string): WebRoom {
    const deletion = this.engine.roomDeletion(id);
    if (deletion && (deletion.value === 'deleted' || deletion.context.force && deletion.context.dataErased)) throw new WebError(410, '这个群聊已删除。', { ok: false, code: 'ROOM_DELETED', detail: '这个群聊已删除。', roomId: id, deletionVersion: deletion.context.revision });
    const room = this.roomRecords(id)[0];
    if (!room) throw new WebError(404, "找不到这个群聊。");
    return room;
  }
  setRoomArchived(roomId: string, commandId: string, archived: boolean): WebRoom {
    this.room(roomId);
    const reply = this.engine.setRoomArchived(roomId, commandId, archived);
    if (!reply.ok) throw new WebError(409, reply.detail);
    // A repeated old receipt returns current metadata, never reapplies its old target state.
    return this.room(roomId);
  }
  decideHostApproval(roomId: string, data: { id: string; taskId: string; workId: string; operationId: string; approvalId: string; decision: 'approve' | 'approveSession' | 'deny' }) {
    this.room(roomId);
    let work: Intent | undefined;
    try { work = this.engine.view(roomId, data.taskId)?.context.intents.find(item => item.id === data.workId); }
    catch { /* Recording the approval is best effort. */ }
    const operation = work?.localOperations?.find(op => op.id === data.operationId);
    const approval = operation?.approval;
    const result = this.engine.decideHostApproval(roomId, data.taskId, data.workId, data.operationId, data.approvalId, data.decision, data.id);
    if (!result.ok) throw new WebError(409, `授权请求已失效或不可用 (${result.code})`);
    if (work && approval?.id === data.approvalId && approval.status === "pending") {
      this.recordMeasurement({ roomId, taskId: data.taskId, workId: work.id, agentId: work.target, attempt: work.attempt,
        epoch: work.epoch, goalVersion: work.goalVersion },
      { phase: "local.approvalDecision", action: "runCli", operationId: data.operationId, approvalId: data.approvalId,
        ...(operation?.hostRetryRequestId ? { retryRequestId: operation.hostRetryRequestId } : {}),
        decisionId: createHash("sha256").update(data.id).digest("hex"), decision: data.decision });
    }
    this.localRuntime?.notifyWorkspace(`approval:${data.operationId}`);
    if (data.decision === 'approveSession') for (const work of this.engine.view(roomId, data.taskId)?.context.intents ?? [])
      for (const op of work.localOperations ?? []) if (op.approval?.sessionGrantId) this.localRuntime?.notifyWorkspace(`approval:${op.id}`);
    this.kick(roomId);
    return result;
  }
  revokeHostSession(roomId: string, data: { id: string; taskId: string; grantId: string }) {
    this.room(roomId);
    const result = this.engine.revokeHostSession(roomId, data.taskId, data.grantId, data.id);
    if (!result.ok) throw new WebError(409, `无法撤销会话授权 (${result.code})`);
    this.kick(roomId); return result;
  }
  requestHostRetry(roomId: string, data: { id: string; taskId: string; workId: string; operationId: string; sourceRequestHash: string }) {
    this.room(roomId);
    if (!this.localRuntime) throw new WebError(409, '本地运行时未开启。');
    let previousRequest: string | null | undefined;
    try {
      const before = this.engine.view(roomId, data.taskId)?.context;
      if (before) previousRequest = findHostRetry(before, data.workId, data.operationId)?.id ?? null;
    } catch { /* Recording the accepted request is best effort. */ }
    const reply = this.engine.requestHostRetry(roomId, data.taskId, data.workId, data.operationId, data.sourceRequestHash, data.id);
    if (!reply.ok) throw new WebError(409, reply.code === 'WINDOW_EXPIRED'
      ? '原处理窗口已到期，请先授权新窗口再申请宿主执行。' : `无法从该记录申请宿主执行 (${reply.code})`, reply);
    if (previousRequest === null) {
      try {
        const after = this.engine.view(roomId, data.taskId)?.context;
        const request = after && findHostRetry(after, data.workId, data.operationId);
        const source = request && after?.intents.find(work => work.id === request.sourceWorkId);
        if (request && source && reply.detail === request.id) {
          this.recordMeasurement({ roomId, taskId: data.taskId, workId: source.id, agentId: source.target, attempt: source.attempt,
            epoch: source.epoch, goalVersion: request.goalVersion },
          { phase: 'local.retryQueued', action: 'runCli', operationId: request.sourceOperationId,
            sourceOperationId: request.sourceOperationId, retryRequestId: request.id });
        }
      } catch { /* Recording the accepted request is best effort. */ }
    }
    this.kick(roomId); return reply;
  }
  coordinationSnapshot(): CoordinationView {
    const rooms = this.roomRecords().map(room => {
      const stored = this.store.read(room.id);
      return { id: room.id, title: room.title, archived: room.archived ?? false, activeTaskId: stored.activeTaskId,
        ...(room.deletion ? { deletion: { status: room.deletion.status, reason: room.deletion.reason } } : {}),
        tasks: this.engine.viewTasks(room.id, stored) };
    });
    const view = coordinationView(rooms, this.store.leaseInventory(), Date.now(),
      (workspaceId, owner, requests) => this.store.resourceBlockers(workspaceId, owner, requests));
    return this.localRuntime ? this.localRuntime.clean(view) : view;
  }
  private requestCosts(roomId: string) {
    // Transport starts with no known charge. Pair each provider report only with
    // its physical attempt, including across restarts, without exposing raw telemetry.
    const costs = new Map<string, (number | null)[]>();
    const rows = this.db.prepare(`SELECT taskId,
        CASE WHEN count(*) FILTER (WHERE title='model.usage') = 1
          THEN max(json_extract(detail,'$.observation.usage.openRouterCredits')) END AS credits
      FROM web_events
      WHERE roomId=? AND kind='measurement' AND title IN ('model.transport','model.usage') AND json_valid(detail)
      GROUP BY taskId, workId, json_extract(detail,'$.run.runId','$.attempt','$.observation.requestId')
      ORDER BY min(id)`);
    for (const { taskId, credits } of rows.iterate(roomId)) {
      const id = String(taskId);
      const requests = costs.get(id) ?? [];
      requests.push(typeof credits === 'number' ? credits : null);
      costs.set(id, requests);
    }
    return costs;
  }

  snapshot(roomId: string): RoomSnapshot {
    const room = this.room(roomId);
    const stored = this.store.read(roomId);
    const tasks: WebTask[] = [];
    const costs = this.requestCosts(roomId);
    const works: WebWork[] = [];
    const hostApprovals: WebHostApproval[] = [];
    const hostSessions: { taskId: string; grantId: string; host: string; account: string }[] = [];
    const failedSandboxCommands: WebFailedSandboxCommand[] = [];
    const blockers: WebBlocker[] = [];
    const agents: WebAgent[] = this.config.bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      instructions: bot.instructions,
      tools: bot.tools,
      model: resolveModel(this.config, "owner", bot.id)?.service.model ?? null,
    }));
    const views = this.engine.viewTasks(roomId, stored);
    for (const { phase, context: c } of views) {
      const taskId = c.taskId;
      const currentArtifactIds = publicationIds(c);
      const deliveryGaps = currentDeliveryIssues(c);
      for (const gate of c.resilience?.gates ?? []) if (['open', 'skipped'].includes(gate.status) && (gate.scope === 'cleanup' || gate.epoch === c.epoch && gate.goalVersion === c.goalVersion)
        && !(gate.status === 'open' && approvalGateSuperseded(c, gate))) {
        const actions: WebBlocker['actions'] = gate.scope === 'cleanup' || gate.status === 'skipped' ? [] : gate.approvalId
          ? [{ id: 'skip', label: '跳过此命令' }, { id: 'stop', label: '停止任务' }]
          : gate.cause === 'modelServiceError'
            ? [{ id: 'skip', label: '跳过' }, { id: 'stop', label: '停止任务' }]
          : gate.cause === 'windowExpired'
            ? [{ id: 'newWindow', label: '授权新窗口', requiresText: true, allowsNewWindowMs: true },
              { id: 'skip', label: '结束并保留成果' }, { id: 'stop', label: '停止任务' }]
          : [{ id: 'reply', label: '回复', requiresText: true }, { id: 'skip', label: '跳过' },
            { id: 'stop', label: '停止任务' }, { id: 'newWindow', label: '授权新窗口', requiresText: true, allowsNewWindowMs: true }];
        blockers.push({ id: gate.id, version: gate.createdAt, taskId, epoch: gate.epoch, goalVersion: gate.goalVersion,
          scope: gate.scope, kind: gate.kind, ...(gate.code ? { code: gate.code } : {}), ...(gate.workId && gate.operationId ? { operation: { workId: gate.workId, operationId: gate.operationId,
            ...(gate.approvalId ? { approvalId: gate.approvalId } : {}) } } : {}),
          title: gate.scope === 'cleanup' ? '执行效果等待核对' : gate.status === 'skipped' ? '内容已明确跳过'
            : gate.cause === 'modelServiceError' ? '模型服务调用失败' : gate.cause === 'windowExpired' ? '处理窗口已到期' : gate.cause === 'incompatibleExecution' ? '执行配置需要重新核对' : '需要你的回复', question: gate.question, requiredHuman: gate.required, status: gate.status === 'skipped' ? 'skipped' : 'open',
          actions: gate.decisions ? actions.filter(action => gate.decisions!.includes(action.id)) : actions });
      }
      const frozen = c.resilience?.frozen;
      const cleanup = c.resilience?.cleanup.some(item => item.state === 'pending');
      const resourceWaiting = taskResourceWaiting(c);
      const resourceOnly = resourceWaiting && effectiveWork(c, phase, Date.now()).length === 0;
      const modelNetwork = modelNetworkSnapshot(c, Date.now());
      const stage = c.stages?.goalVersion === c.goalVersion ? stageSources(c) : undefined;
      const stageQueue = stage && c.discussion?.stage ? c.discussion.mapReduce?.queue : undefined;
      tasks.push({
        ...taskPresentation(c, phase),
        ...(modelNetwork.task ? { modelNetwork: modelNetwork.task } : {}),
        ...(stage ? { stage: {
          name: c.stages!.name,
          ...(c.stages!.reason ? { reason: c.stages!.reason } : {}),
          ...(stageQueue ? { queue: {
            active: stageQueue.filter(part => part.status === 'running' || part.status === 'uncertain').length,
            queued: stageQueue.filter(part => part.status === 'queued').length,
            settled: stageQueue.filter(part => !['running', 'uncertain', 'queued'].includes(part.status)).length,
          } } : {}),
          results: stage.results.map(result => ({ id: result.id, name: result.partition?.objective ?? result.name,
            usable: stage.usable.has(result.id), artifactIds: result.artifactIds, ...(result.reason ? { reason: result.reason } : {}) })),
        } } : {}),
        ...(phase === 'queued' ? {} : { supervision: { status: this.failedRooms.has(roomId) ? 'faulted' : cleanup ? 'cleaning' : c.resilience?.gates.some(g => g.scope === 'task' && g.status === 'open') ? 'waitingHuman'
          : c.outcome !== null ? 'settled' : resourceOnly ? 'waitingResources' : c.resilience?.window.repairUsed ? 'repairing' : 'running',
          reason: this.failedRooms.has(roomId) ? '执行服务发生错误，正在自动核查与恢复。'
            : resourceWaiting ? resourceOnly ? '命令正在等待其他执行释放资源。' : '部分命令正在等待执行资源，其他工作仍可推进。' : c.reason,
          nextWakeAt: c.resilience?.nextSupervisionAt ?? null, hardDeadlineAt: processingWindow(c).hardDeadline,
          ...(c.resilience?.window.failure ? { failureCode: c.resilience.window.failure.code } : {}) } }),
        ...(frozen ? { delivery: { epoch: frozen.epoch, goalVersion: frozen.goalVersion, revision: frozen.id, status: frozen.verification,
          currentArtifactIds: [...frozen.artifactIds], reportArtifactId: frozen.reportArtifactId } } : {}),
        id: taskId,
        goal: c.goal.text,
        ...(c.config.deliveryReport ? { deliveryReport: c.config.deliveryReport } : {}),
        owner: c.owner,
        phase,
        outcome: c.outcome,
        reason: c.reason,
        usage: { ordinary: c.usage.ordinary, checks: c.usage.checks },
        openRouterCreditsByRequest: costs.get(taskId) ?? [],
        limits: {
          ordinary: c.config.limits.ordinary,
          checks: c.config.limits.checks,
        },
        artifacts: c.artifacts,
        ...(c.sourceArtifact ? { sourceArtifact: artifactSourceMetadata(c.sourceArtifact) } : {}),
        ...(currentArtifactIds ? { currentArtifactIds } : {}),
        ...(deliveryGaps.length ? { deliveryGaps } : {}),
        board: c.board,
        trace: c.trace,
        ...(c.inputAnalyses ? { inputAnalyses: c.inputAnalyses.map(input =>
          input.spec?.okr ? { ...input, spec: publicIntentSpec(input.spec) } : input) } : {}),
        assists: c.assists.filter(retryableAssistance).map((help) => {
          const problem = stored.activeTaskId && stored.activeTaskId !== taskId
            ? "ROOM_BUSY" : assistanceRetryProblem(c, help.id, this.config);
          return { id: help.id, taskId, target: help.target, retryable: problem === null,
            reason: problem ? retryProblemText(problem) : "" };
        }),
        ...(c.review
          ? {
              review: {
                targets: c.review.targets,
                completed: c.review.completed,
                status: c.review.status,
              },
            }
          : {}),
      });
      for (const bot of c.config.bots) {
        if (!agents.some((agent) => agent.id === bot.id))
          agents.push({ ...bot, model: null, retired: true });
      }
      if (hostSessionActive(c)) {
        const g = c.hostSession!; hostSessions.push({ taskId, grantId: g.id, host: g.host, account: g.account });
      }
      for (const i of c.intents) {
        for (const op of i.localOperations ?? []) {
          if (op.action.type !== 'runCli' || op.action.execution === 'host' || op.status !== 'failed' || op.result?.ok !== false) continue;
          const currentTask = stored.activeTaskId ?? Object.keys(stored.tasks).at(-1);
          const request = findHostRetry(c, i.id, op.id);
          const retryOp = c.intents.find(w => w.id === request?.workId)?.localOperations?.find(child => child.id === request?.operationId);
          const status = retryOp?.status === 'awaitingApproval' || retryOp?.status === 'running' ? retryOp.status : request?.status;
          const problem = !this.localRuntime ? 'LOCAL_RUNTIME_NOT_CONFIGURED' : currentTask !== taskId ? 'ROOM_BUSY' : hostRetryProblem(c, i.id, op.id, op.requestHash, Date.now());
          const visible: WebFailedSandboxCommand = { taskId, workId: i.id, operationId: op.id, sourceRequestHash: op.requestHash, executable: op.action.executable, args: op.action.args,
            error: String(op.result.data.stderr ?? op.result.code).slice(0, 1000), canRequest: !problem && !request, unavailableReason: problem ?? '',
            ...(request && status ? { retry: { id: request.id, status, ...(request.reason ? { reason: request.reason } : {}),
              ...(request.workId ? { workId: request.workId } : {}), ...(request.operationId ? { operationId: request.operationId } : {}) } } : {}) };
          failedSandboxCommands.push(this.localRuntime ? this.localRuntime.clean(visible) : visible);
        }
        if (!c.stopped && c.outcome === null && ['pending', 'inflight'].includes(i.status) && i.epoch === c.epoch && i.goalVersion === c.goalVersion)
          for (const op of i.localOperations ?? []) {
            const a = op.approval;
            if (op.status !== 'awaitingApproval' || !a || a.status !== 'pending' || a.expiresAt <= Date.now()) continue;
            const { executable, args, cwd, host, account, reason, stdin } = a.plan;
            const visible = { taskId, workId: i.id, operationId: op.id, approvalId: a.id, expiresAt: a.expiresAt, executable, args, cwd, host, account, reason,
              ...(stdin ? { stdin: structuredClone(stdin) } : {}) };
            hostApprovals.push(this.localRuntime ? this.localRuntime.clean(visible) : visible);
          }
        const networkStatus = modelNetwork.works.get(i.id);
        works.push({
          ...(localWorkspaceWaiting(i) ? { waitingResources: true } : {}),
          ...(networkStatus ? { modelNetwork: networkStatus } : {}),
          id: i.id,
          agentId: i.target,
          taskId,
          kind: i.kind,
          status: i.status,
          attempt: i.attempt,
          requestCount: i.requestCount,
          model: i.model?.service.model ?? null,
          reason:
            i.kind === "assistance"
              ? String(i.payload.question ?? "")
              : i.kind === "check"
                ? "核对交付是否符合任务要求"
                : String(i.payload.reason ?? i.payload.plan ?? c.goal.text),
          epoch: i.epoch,
        });
      }
      for (const work of c.intents) for (const op of work.localOperations ?? []) {
        if (!op.result || (op.action.type !== 'verifyWorkspace' && !op.hostRetryRequestId)) continue;
        const shown = this.db.prepare(`SELECT 1 FROM web_events WHERE roomId=? AND workId=? AND kind='tool-result'
          AND CASE WHEN json_valid(detail) THEN json_extract(detail,'$.operationId') END = ? LIMIT 1`).get(roomId, work.id, op.id);
        if (!shown) this.append(roomId, work, 'tool-result', op.hostRetryRequestId ? '宿主续办回执' : '工程版本复核',
          JSON.stringify({ operationId: op.id, ...op.result }));
      }
    }
    const events = this.db
      .prepare(
        "SELECT id, taskId, workId, agentId, at, kind, title, detail FROM web_events WHERE roomId = ? AND kind != 'measurement' ORDER BY id",
      )
      .all(roomId) as unknown as ExecutionEvent[];
    for (const event of events) event.detail = publicEventDetail(event.kind, event.detail);
    const current = views.find(v => v.context.taskId === stored.activeTaskId) ?? views.at(-1);
    const status = this.failedRooms.has(roomId) ? 'fault' : taskStatus(current, views.some(view => needsCleanupReview(view.context)));
    if (status && !room.deletion) room.status = status;
    for (const blocker of this.workspaceBlockers(roomId, current?.context)) if (!blockers.some(existing => existing.id === blocker.id)) blockers.push(blocker);
    return {
      room,
      agents,
      tasks,
      works,
      events,
      hostApprovals,
      hostSessions,
      failedSandboxCommands,
      blockers,
      deletedRooms: this.deletedRooms(),
      messages: views.flatMap(v => v.context.messages).sort((a, b) => a.at - b.at),
      activeTaskId: stored.activeTaskId,
      modelConfigured: !!this.config.models,
      serverTime: Date.now(),
    };
  }
  /** Explain only actual lease conflicts; this observation never grants a claim. */
  private workspaceBlockers(roomId: string, c?: TaskContext): WebBlocker[] {
    if (!c) return [];
    const taskId = c.taskId;
    const expiredWindowWaiting = c.resilience?.window.failure?.code === 'WINDOW_EXPIRED'
      && c.resilience.gates.some(gate => gate.scope === 'task' && gate.status === 'open'
        && gate.windowId === c.resilience!.window.id && gate.epoch === c.epoch && gate.goalVersion === c.goalVersion);
    const owners = new Set<string>();
    for (const work of c.intents) for (const op of work.localOperations ?? []) {
      // Cancelling the wait at expiry does not settle its conflicting lease owners.
      if (!op.workspaceWait || !op.workspaceId || !['queued', 'cancelled'].includes(op.status)) continue;
      if (!c.stopped && c.outcome === null && (work.epoch !== c.epoch || work.goalVersion !== c.goalVersion
        || !expiredWindowWaiting && (op.status !== 'queued' || !['pending', 'inflight'].includes(work.status)))) continue;
      for (const owner of this.store.resourceBlockers(op.workspaceId, operationLeaseOwner(roomId, taskId, op.id),
        op.resourceLeases?.length ? heldLocalResourceLeases(op) : undefined)) owners.add(owner);
    }
    if (!owners.size) return [];
    const blockers: WebBlocker[] = [];
    for (const source of this.roomRecords()) for (const { context: sourceContext } of this.engine.viewTasks(source.id)) {
      const sourceTaskId = sourceContext.taskId;
      for (const work of sourceContext.intents) {
        for (const op of work.localOperations ?? []) {
          if (op.status !== 'uncertain' || !owners.has(operationLeaseOwner(source.id, sourceTaskId, op.id))) continue;
          const gate = sourceContext.resilience?.gates.find(g => g.scope === 'cleanup' && g.status === 'open'
            && g.workId === work.id && g.operationId === op.id);
          const executable = op.action.type === 'runCli' ? op.action.executable : op.action.type;
          const blocker: WebBlocker = { id: gate?.id ?? `resource-wait:${source.id}:${sourceTaskId}:${op.id}`,
            version: gate?.createdAt ?? op.createdAt, taskId: sourceTaskId, epoch: sourceContext.epoch, goalVersion: sourceContext.goalVersion,
            scope: 'cleanup', source: { roomId: source.id, roomTitle: source.title },
            operation: { workId: work.id, operationId: op.id }, title: '执行资源等待核对',
            question: `当前命令尚未启动。会话「${source.title}」中 ${executable} 的执行效果尚未结算，正在占用所需资源。请先核对原执行；核对不会批准当前新命令。`,
            requiredHuman: true, status: 'open', actions: [] };
          blockers.push(this.localRuntime ? this.localRuntime.clean(blocker) : blocker);
        }
        if (work.replay === 'unsafe' && ['inflight', 'uncertain'].includes(work.status)
          && owners.has(operationLeaseOwner(source.id, sourceTaskId, work.id))) {
          blockers.push(this.legacyWorkspaceBlocker(source, sourceTaskId, sourceContext, work));
        }
      }
    }
    return blockers;
  }
  private legacyWorkspaceBlocker(source: WebRoom, taskId: string, c: TaskContext, work: Intent): WebBlocker {
    const gate = c.resilience?.gates.find(g => g.scope === 'cleanup' && g.status === 'open' && g.workId === work.id && !g.operationId);
    return { id: gate?.id ?? `resource-wait:${source.id}:${taskId}:${work.id}`,
      version: gate?.createdAt ?? c.resilience?.window.openedAt ?? c.messages[0]?.at ?? 0,
      taskId, epoch: c.epoch, goalVersion: c.goalVersion, scope: 'cleanup', source: { roomId: source.id, roomTitle: source.title },
      title: '执行资源等待核对', question: `当前命令尚未启动。会话「${source.title}」的旧工具执行效果未知，需要由提供方可信核对；普通回复不能释放资源。`,
      requiredHuman: true, status: 'open', actions: [] };
  }
  debugSnapshot(roomId: string, after = 0, sessionId?: string, taskId?: string): DebugFeed {
    if (!this.debugJournal) throw new WebError(404, "调试未开启。");
    this.room(roomId);
    const room = this.store.read(roomId);
    const tasks = this.engine.viewTasks(roomId, room).map(v => ({ id: v.context.taskId, phase: v.phase }));
    const id = taskId ?? room.activeTaskId ?? tasks.at(-1)?.id;
    if (taskId && !room.tasks[taskId]) throw new WebError(404, "找不到这个任务。");
    const stored = id ? room.tasks[id] as { snapshot: unknown } : undefined;
    return { ...this.debugJournal.read(roomId, after, sessionId), tasks,
      current: id && stored ? { taskId: id, snapshot: structuredClone(stored.snapshot) } : null };
  }
  submit(roomId: string, input: Submission) {
    if (!this.initialized) throw new WebError(503, "本地执行会话正在恢复，请稍后重试。");
    this.room(roomId);
    if (
      !input.id ||
      input.id.length > 120 ||
      !input.text.trim() ||
      input.text.length > 32_000
    )
      throw new WebError(400, "请输入 1–32000 字的消息。");
    if (
      input.mentions?.some(
        (id) => !this.config.bots.some((bot) => bot.id === id),
      )
    )
      throw new WebError(400, "点名的成员不存在。");
    const first = this.engine.timeline(roomId).length === 0;
    const result = this.engine.submit(roomId, input);
    if (!result.ok) throw new WebError(409, result.detail, result);
    if (result.taskId && this.engine.view(roomId, result.taskId)?.context.stopped) {
      this.scheduleCancellation(roomId, result.taskId);
    }
    if (first) {
      const title =
        input.text
          .replace(/@[\w-]+\s*/g, "")
          .trim()
          .slice(0, 24) || "新的群聊";
      this.db
        .prepare("UPDATE web_rooms SET title = ? WHERE id = ?")
        .run(title, roomId);
    }
    this.kick(roomId);
    return result;
  }
  stop(roomId: string, taskId: string, commandId: string) {
    this.room(roomId);
    const result = this.engine.send(roomId, taskId, {
      type: "STOP",
      id: commandId,
      at: Date.now(),
    });
    if (!result.ok) throw new WebError(409, result.detail);
    // Cancellation must be dispatched while execute() is still awaiting the model.
    this.scheduleCancellation(roomId, taskId);
    this.kick(roomId);
    return result;
  }
  decideModelNetwork(roomId: string, data: { id: string; taskId: string; epoch: number; goalVersion: number; decision: 'retry' | 'partial' }) {
    this.room(roomId);
    const c = this.engine.view(roomId, data.taskId)?.context;
    if (c?.epoch !== data.epoch || c.goalVersion !== data.goalVersion)
      throw new WebError(409, '网络续办状态已更新，请查看最新任务。');
    const result = this.engine.send(roomId, data.taskId, { type: 'MODEL_NETWORK_DECISION', id: data.id,
      at: Date.now(), fence: { epoch: data.epoch, goalVersion: data.goalVersion }, decision: data.decision });
    if (!result.ok) throw new WebError(409, result.code === 'MODEL_NETWORK_RETRY_UNAVAILABLE' ? '当前额度或处理时限不足，暂时无法恢复重试。'
      : result.code === 'HUMAN_GATE_REQUIRED' ? '请先处理任务中其他待确认事项。' : '网络续办状态已更新，请查看最新任务。', result);
    if (data.decision === 'partial') this.scheduleCancellation(roomId, data.taskId);
    this.kick(roomId);
    return result;
  }
  decideBlocker(roomId: string, data: { id: string; taskId: string; blockerId: string; blockerVersion: number;
    actionId: 'reply' | 'skip' | 'stop' | 'newWindow'; text?: string; newWindowMs?: number }) {
    this.room(roomId);
    const c = this.engine.view(roomId, data.taskId)?.context;
    const gate = c?.resilience?.gates.find(g => g.id === data.blockerId);
    if (!gate || gate.createdAt !== data.blockerVersion || gate.epoch !== c!.epoch || gate.goalVersion !== c!.goalVersion)
      throw new WebError(409, '这个请求已失效，请查看最新任务状态。');
    if (gate.scope === 'cleanup') throw new WebError(409, '执行效果必须通过真实核对结算。');
    const result = this.engine.send(roomId, data.taskId, { type: 'HUMAN_GATE_DECISION', id: data.id, at: Date.now(), gateId: gate.id,
      decision: data.actionId, fence: { epoch: gate.epoch, goalVersion: gate.goalVersion },
      ...(data.text === undefined ? {} : { text: data.text }), ...(data.newWindowMs === undefined ? {} : { newWindowMs: data.newWindowMs }) });
    if (!result.ok) throw new WebError(409, result.detail, result);
    this.failedRooms.delete(roomId); this.kick(roomId); return result;
  }
  private operation(roomId: string, taskId: string, workId: string, operationId: string) {
    this.room(roomId);
    if (!this.localRuntime) throw new WebError(409, '本地运行时不可用，无法核对执行。');
    const work = this.engine.view(roomId, taskId)?.context.intents.find(w => w.id === workId);
    const op = work?.localOperations?.find(o => o.id === operationId);
    if (!work || !op || op.status !== 'uncertain' || !op.sessionId || op.action.type !== 'runCli')
      throw new WebError(409, '找不到可核对的未决执行。');
    return { work, op };
  }
  async operationReview(roomId: string, data: { taskId: string; workId: string; operationId: string }): Promise<WebOperationReview> {
    const { work, op } = this.operation(roomId, data.taskId, data.workId, data.operationId);
    return this.localRuntime!.reviewOperation(work, op);
  }
  async reconcileOperation(roomId: string, data: { id: string; taskId: string; workId: string; operationId: string; reviewDigest: string }) {
    const { work, op } = this.operation(roomId, data.taskId, data.workId, data.operationId);
    const receipt = await this.localRuntime!.acknowledgeOperation(work, op, data.reviewDigest);
    if (this.closing) throw new WebError(503, '服务正在关闭，持久回执将在重启后继续核对。');
    const result = this.engine.recordLocalReadResult(roomId, data.taskId, { type: 'LOCAL_RECONCILE', id: data.id, at: Date.now(), intentId: work.id,
      operationId: op.id, sessionId: op.sessionId!, ...receipt });
    if (!result.ok) throw new WebError(409, result.detail, result);
    this.localRuntime!.notifyResourceRelease(op); this.kick(roomId); return result;
  }
  private async drainCancellation(roomId: string, taskId: string) {
    const runner = this.runner(roomId);
    while (!this.storageClosed && this.engine.pending(roomId, taskId).some((i) => i.kind === "cancel"))
      if (!await runner.runOne(roomId, taskId)) break;
  }
  private scheduleCancellation(roomId: string, taskId: string) {
    const key = JSON.stringify([roomId, taskId]); if (this.cancellationJobs.has(key)) return;
    const job = this.drainCancellation(roomId, taskId).catch(error => this.hostError(roomId, error)).finally(() => { this.cancellationJobs.delete(key); });
    this.cancellationJobs.set(key, { roomId, taskId, job });
  }
  private scheduleCleanup(roomId: string, taskId: string) {
    if (!this.localRuntime || this.closing || this.retiredRooms.has(roomId) || this.engine.roomDeletion(roomId)?.value && this.engine.roomDeletion(roomId)?.value !== 'idle') return;
    const c = this.engine.view(roomId, taskId)!.context;
    for (const item of c.resilience?.cleanup ?? []) {
      if (item.state !== 'pending' || item.nextCheckAt > Date.now()) continue;
      const key = JSON.stringify([roomId, taskId, item.operationId]); if (this.cleanupJobs.has(key)) continue;
      const work = c.intents.find(w => w.id === item.workId), op = work?.localOperations?.find(o => o.id === item.operationId);
      if (!work || !op?.sessionId || op.status !== 'uncertain') continue;
      const job = this.localRuntime.reconcile(op).then(receipt => {
        if (!receipt || this.closing || this.retiredRooms.has(roomId)) return;
        const result = this.engine.recordLocalReadResult(roomId, taskId, { type: 'LOCAL_RECONCILE', id: randomUUID(), at: Date.now(), intentId: work.id,
          operationId: op.id, sessionId: op.sessionId!, ...receipt });
        if (result.ok) this.localRuntime!.notifyResourceRelease(op);
        this.kick(roomId);
      }).catch(error => this.hostError(roomId, error)).finally(() => { this.cleanupJobs.delete(key); });
      this.cleanupJobs.set(key, job);
    }
  }
  private append(
    roomId: string,
    work: Intent,
    kind: ExecutionEvent["kind"],
    title: string,
    detail: string,
  ) {
    if (this.storageClosed || this.retiredRooms.has(roomId) || this.engine.roomDeletion(roomId)?.value && this.engine.roomDeletion(roomId)?.value !== 'idle') return;
    detail = publicEventDetail(kind, detail);
    // Never serialize service bindings, headers, environment variables or provider secrets.
    for (const service of Object.values(this.config.models?.services ?? {})) {
      const key = service.apiKeyEnv
        ? process.env[service.apiKeyEnv]
        : undefined;
      if (key) detail = detail.replaceAll(key, "[redacted]");
    }
    const taskId = work.id.slice(0, work.id.lastIndexOf(":E"));
    this.db
      .prepare(
        "INSERT INTO web_events(roomId, taskId, workId, agentId, at, kind, title, detail) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS(SELECT 1 FROM web_rooms WHERE id=?) AND NOT EXISTS(SELECT 1 FROM room_deletions WHERE room_id=? AND json_extract(data,'$.value') <> 'idle')",
      )
      .run(
        roomId,
        taskId,
        work.id,
        work.target,
        Date.now(),
        kind,
        title,
        detail.slice(0, 64_000),
        roomId,
        roomId,
      );
  }
  private recordMeasurement(context: MeasurementContext, observation: ExecutionObservation) {
    if (this.storageClosed || this.retiredRooms.has(context.roomId) || this.engine.roomDeletion(context.roomId)?.value && this.engine.roomDeletion(context.roomId)?.value !== 'idle') return;
    const record: MeasurementRecord = { ...context, run: this.measurement, at: Date.now(), monotonicMs: performance.now(), observation };
    try {
      this.db.prepare("INSERT INTO web_events(roomId, taskId, workId, agentId, at, kind, title, detail) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS(SELECT 1 FROM web_rooms WHERE id=?) AND NOT EXISTS(SELECT 1 FROM room_deletions WHERE room_id=? AND json_extract(data,'$.value') <> 'idle')")
        .run(record.roomId, record.taskId, record.workId, record.agentId, record.at, "measurement", observation.phase, JSON.stringify(record), record.roomId, record.roomId);
    } catch { /* Failed observation must never affect a completed operation or retry policy. */ }
  }
  private runner(roomId: string): WorkRunner {
    let runner = this.runners.get(roomId);
    if (runner) return runner;
    const observed: WorkAdapter = {
      ...(this.adapter.supportsReadFinalization ? { supportsReadFinalization: this.adapter.supportsReadFinalization } : {}),
      execute: async (work, signal, scope) => {
        this.append(
          roomId,
          work,
          "started",
          work.kind === "interpretation" ? "开始理解输入" : work.kind === "check" ? "开始检查交付" : "开始执行",
          String(
            work.payload.question ??
              work.payload.reason ??
              (work.payload.goal as { text?: string } | undefined)?.text ??
              "",
          ),
        );
        const tracedScope: WorkScope = {
          sessionId: roomId,
          get coordinationView() { return scope.coordinationView; },
          ...(scope.skillDirectory ? { skillDirectory: scope.skillDirectory } : {}),
          ...(scope.planningDiscovery ? { planningDiscovery: scope.planningDiscovery } : {}),
          ...(scope.receiptSources ? { receiptSources: scope.receiptSources } : {}),
          ...(scope.readCheckEvidence ? { readCheckEvidence: scope.readCheckEvidence } : {}),
          ...(scope.readFinalization ? { readFinalization: scope.readFinalization } : {}),
          ...(scope.evidencePageStall ? { evidencePageStall: scope.evidencePageStall } : {}),
          ...(scope.unreadEvidenceAlternative ? { unreadEvidenceAlternative: scope.unreadEvidenceAlternative } : {}),
          ...(scope.beginReadFinalization ? { beginReadFinalization: scope.beginReadFinalization } : {}),
          ...(scope.runToolCall ? { runToolCall: scope.runToolCall } : {}),
          ...(scope.observeModel ? { observeModel: scope.observeModel } : {}),
          ...(scope.modelNetworkRecovered ? { modelNetworkRecovered: scope.modelNetworkRecovered } : {}),
          ...(scope.recordToolFailure ? { recordToolFailure: scope.recordToolFailure } : {}),
          ...(scope.localTools ? { localTools: {
            get catalog() { return scope.localTools!.catalog; },
            get checkpoint() { return scope.localTools!.checkpoint; },
            get sharedToolKnowledge() { return scope.localTools!.sharedToolKnowledge; },
            get toolExperiences() { return scope.localTools!.toolExperiences; },
            get toolInventory() { return scope.localTools!.toolInventory; },
            get catalogInventory() { return scope.localTools!.catalogInventory; },
            get toolGuidance() { return scope.localTools!.toolGuidance; },
            invoke: async (action, messages, toolSignal, requested) => {
              const labels = { invokeSkill: "选择宿主技能", describeTool: "查看选定技能的输入规则", describeCli: "查看命令用法参考", discoverHost: "发现宿主能力", listSkills: "查看本地技能", loadSkill: "激活本地技能", readSkillResource: "读取技能资源", readEvidence: "查读执行证据", readArtifact: "查读历史产物", readWorkspaceText: "读取工作区文本", saveEvidenceArtifact: "从已核实原文保存产物", runCli: "执行本地命令", verifyWorkspace: "核对工程版本" };
              const actionSummary = action.type === "invokeSkill" ? { type: action.type, name: action.name } : action;
              this.append(roomId, work, "tool-start", labels[action.type], JSON.stringify(this.localRuntime!.clean(actionSummary)));
              let operationId: string | undefined;
              const result = await scope.localTools!.invoke(action, messages, toolSignal, id => {
                operationId = id;
                requested?.(id);
              });
              const schema = action.type === "describeTool";
              const description = action.type === "describeCli";
              const savedRead = action.type === "invokeSkill" ? savedReadReceipt(result.code)
                : !schema && !description && traceReadMetadataOnly(action);
              const receipt = schema || description || savedRead || result.code === "SKILL_INPUT_INVALID" ? { ok: result.ok, code: result.code } : result;
              this.append(roomId, work, "tool-result", action.type === "runCli" ? "本地命令结束" : schema ? "已读取技能输入规则" : description ? "命令用法查询结束" : savedRead ? "保存内容查读结束" : "本地技能操作完成", JSON.stringify({ operationId, ...receipt }));
              return result;
            },
            resume: async (operationId, toolSignal) => {
              this.append(roomId, work, "tool-start", "续办本地操作", operationId);
              const result = await scope.localTools!.resume(operationId, toolSignal);
              const receipt = savedReadReceipt(result.code) ? { ok: result.ok, code: result.code } : result;
              this.append(roomId, work, "tool-result", "已读取本地操作回执", JSON.stringify({ operationId, ...receipt }));
              return result;
            },
          } satisfies NonNullable<WorkScope["localTools"]> } : {}),
          regenerateModelOutput: (issue, diagnostic) => {
            if (!scope.regenerateModelOutput) throw new Error('Model output repair authorization unavailable');
            scope.regenerateModelOutput(issue, diagnostic);
            this.append(roomId, work, "error", "模型输出格式不合规，重新生成", issue);
          },
          authorizeAdditionalRequest: (id, purpose) => {
            scope.authorizeAdditionalRequest(id, purpose);
            this.append(roomId, work, "request", "发起后续请求", id);
          },
          findSkills: async (query, toolSignal) => {
            this.append(roomId, work, "tool-start", "搜索技能", query);
            try {
              const skills = await scope.findSkills(query, toolSignal);
              this.append(
                roomId,
                work,
                "tool-result",
                "技能搜索完成",
                JSON.stringify(skills, null, 2),
              );
              return skills;
            } catch (error) {
              this.append(roomId, work, "error", "技能搜索失败", String(error));
              throw error;
            }
          },
          webSearch: async (input, toolSignal) => {
            this.append(roomId, work, "tool-start", "搜索网页", input.query);
            try {
              const result = await scope.webSearch(input, toolSignal);
              this.append(roomId, work, "tool-result", "网页搜索完成", result.text);
              return result;
            } catch (error) {
              this.append(roomId, work, "error", "网页搜索失败", String(error));
              throw error;
            }
          },
          webFetch: async (input, toolSignal) => {
            this.append(roomId, work, "tool-start", "读取网页", input.url);
            try {
              const result = await scope.webFetch(input, toolSignal);
              this.append(roomId, work, "tool-result", "网页读取完成", result.text);
              return result;
            } catch (error) {
              this.append(roomId, work, "error", "网页读取失败", String(error));
              throw error;
            }
          },
        };
        try {
          const output = await this.adapter.execute(work, signal, tracedScope);
          const visibleOutput = output?.type === 'interpretation' && output.spec?.okr
            ? { ...output, spec: publicIntentSpec(output.spec) } : output;
          this.append(
            roomId,
            work,
            signal.aborted ? "cancelled" : "output",
            signal.aborted ? "执行已取消" : work.kind === "interpretation" ? "输入理解完成" : "返回执行结果",
            JSON.stringify(visibleOutput, null, 2),
          );
          return output;
        } catch (error) {
          this.append(
            roomId,
            work,
            signal.aborted ? "cancelled" : "error",
            signal.aborted ? "执行已取消" : error instanceof ModelNetworkFailure ? "模型连接异常" : "执行失败",
            String(error),
          );
          throw error;
        }
      },
      cancel: async (work) => {
        await this.adapter.cancel?.(work);
      },
    };
    runner = new WorkRunner(this.engine, observed, Date.now, globalThis.fetch, this.webTools, this.localRuntime,
      (context, observation) => this.recordMeasurement(context, observation), () => this.coordinationSnapshot());
    this.runners.set(roomId, runner);
    return runner;
  }
  private hostError(roomId: string, error: unknown) {
    if (this.storageClosed || this.retiredRooms.has(roomId)) return;
    this.failedRooms.add(roomId);
    console.error(
      `Web host failure in room ${roomId}:`,
      error instanceof Error ? error.name : "Unknown error",
    );
    // Surface unexpected host failures instead of leaving a task looking healthy.
    try {
      const view = this.engine.view(roomId);
      if (view) {
        this.engine.send(roomId, view.context.taskId, {
          type: "SUPERVISE",
          id: randomUUID(),
          at: Date.now(),
          trigger: 'hostFailure', reason: '执行服务发生错误，正在核查并尝试恢复。',
        });
      }
    } catch { this.hostFault = true; /* A storage fault cannot claim durable recovery; the independent watchdog restarts it. */ }
  }
  private roomTurn(roomId: string) {
    let room = this.readyRooms.get(roomId);
    if (!room) {
      room = { tasks: new Map(), recover: false, deletion: false, reindex: false };
      this.readyRooms.set(roomId, room);
    }
    return room;
  }
  private enqueueTasks(tasks: ScheduledTask[]) {
    for (const task of tasks) this.roomTurn(task.roomId).tasks.set(task.taskId, task);
  }
  private startTurn() {
    if (this.turn || this.closing || !this.readyRooms.size) return;
    this.turn = setImmediate(() => {
      this.turn = undefined;
      const [roomId, room] = this.readyRooms.entries().next().value!;
      this.readyRooms.delete(roomId);
      const recover = room.recover, deletion = !recover && room.deletion;
      const reindex = !recover && !deletion && room.reindex;
      const task = !recover && !deletion && !reindex ? room.tasks.values().next().value : undefined;
      if (recover) room.recover = false;
      if (deletion) room.deletion = false;
      if (reindex) room.reindex = false;
      if (task) room.tasks.delete(task.taskId);
      if (room.tasks.size || room.deletion || room.reindex) this.readyRooms.set(roomId, room);
      try {
        if (recover && this.failedRooms.has(roomId) && this.engine.healthy) {
          this.engine.recover(roomId); this.failedRooms.delete(roomId); this.kick(roomId);
        } else if (deletion) this.deletions.tickRoom(roomId);
        else if (reindex) { this.engine.refreshSchedule(roomId); this.kick(roomId); }
        else if (task) this.dispatchTask(task);
      } catch (error) { this.hostError(roomId, error); }
      this.startTurn();
    });
  }
  private scheduleWake(roomId: string) {
    if (!this.pi?.healthy) return;
    const at = this.engine.nextWake(roomId);
    if (at !== null && at > Date.now()) void this.pi.schedule(roomId, at).catch(error => this.hostError(roomId, error));
  }
  private kick(roomId: string) {
    if (this.closing || !this.initialized || this.retiredRooms.has(roomId)) return;
    this.scheduleWake(roomId);
    this.enqueueTasks(this.store.scheduledTasks(Date.now(), roomId));
    this.startTurn();
  }
  private dispatchTask({ roomId, taskId, wakeAt, maintenance }: ScheduledTask) {
    if (this.closing || this.failedRooms.has(roomId) || this.retiredRooms.has(roomId) || (this.pi && !this.pi.healthy)) return;
    const deletion = this.engine.roomDeletion(roomId);
    if (deletion && deletion.value !== 'idle') return;
    if (wakeAt !== null && wakeAt <= Date.now() || maintenance) {
      this.scheduleCleanup(roomId, taskId);
      this.engine.serviceTask(roomId, taskId, !!maintenance);
      this.scheduleWake(roomId);
    }
    if (this.engine.flushResults(roomId, taskId)) { this.kick(roomId); return; }
    for (const work of this.engine.pending(roomId, taskId)) {
      const key = `${roomId}:${work.id}`;
      if (this.running.has(key)) continue;
      let progressed = false;
      // The machine supplies eligibility; the transactional claim still checks every lock and budget.
      const job = Promise.resolve()
        .then(() => this.closing ? false : this.pi
          ? this.pi.runOne(roomId, taskId, work.id)
          : this.runner(roomId).runOne(roomId, taskId, work.id))
        .then(async value => {
          progressed = value;
          if (this.pi && work.kind === 'tool' && this.backend?.queryReceipt && !this.closing)
            await reconcileUncertainTools(this.engine, roomId, this.backend.queryReceipt);
        })
        .catch((error) => this.hostError(roomId, error))
        .finally(() => {
          this.running.delete(key);
          if (progressed) this.kick(roomId);
        });
      this.running.set(key, { roomId, taskId, job });
    }
  }
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.advanceLifecycle('CLOSE');
    clearTimeout(this.timer);
    if (this.turn) clearImmediate(this.turn);
    this.readyRooms.clear();
    this.closePromise = this.shutdown();
    return this.closePromise;
  }
  private async shutdown(): Promise<void> {
    // ready owns startup failure; it cannot bypass resource cleanup.
    const grace = this.config.resilience?.cancelGraceMs ?? 5000;
    await this.deletions.close(grace);
    await this.bounded(this.startup.catch(() => {}), grace);
    try {
      try { await this.stopRunning(); }
      finally {
        // STOP can fail on a broken store. Pi joins running tasks on close,
        // so even this path must detach the runners before waiting for Pi.
        for (const runner of this.runners.values()) runner.detachExecutions();
        const jobs = [...this.running.values(), ...this.cancellationJobs.values()].map(work => work.job);
        await this.bounded(Promise.allSettled([...jobs, ...this.cleanupJobs.values()]), 100);
        await this.pi?.close();
      }
    } finally {
      this.storageClosed = true;
      try { this.db.close(); }
      finally {
        try { this.store.close(); }
        finally { this.advanceLifecycle('CLOSED'); }
      }
    }
  }
  private async stopRunning(): Promise<void> {
    for (const room of this.roomRecords()) {
      const roomId = room.id;
      if (this.engine.roomDeletion(roomId)?.value && this.engine.roomDeletion(roomId)?.value !== 'idle') continue;
      for (const { context } of this.engine.viewTasks(roomId)) {
        const taskId = context.taskId;
        const active = context.intents.filter(work => work.kind !== 'cancel' && work.status === 'inflight');
        if (active.length && active.every(localAwaitingApproval)) {
          this.runner(roomId).suspendApprovals(roomId, taskId);
          continue;
        }
        if (active.length) this.engine.send(roomId, taskId, {
          type: "STOP",
          id: randomUUID(),
          at: Date.now(),
        });
        if (active.length) this.scheduleCancellation(roomId, taskId);
      }
    }
    for (const runner of this.runners.values()) runner.abortExecutions();
    await Promise.all([...this.runners.values()].map(runner => runner.drainExecutions(this.config.resilience?.cancelGraceMs ?? 5000)));
    for (const room of this.roomRecords()) for (const { context: c } of this.engine.viewTasks(room.id)) {
      if (this.engine.roomDeletion(room.id)?.value && this.engine.roomDeletion(room.id)?.value !== 'idle') continue;
      const taskId = c.taskId;
      if (!c.intents.some(work => work.status === 'inflight' && !localAwaitingApproval(work) || work.status === 'uncertain')) continue;
      this.engine.send(room.id, taskId, { type: 'RECOVER', id: randomUUID(), at: Date.now(), config: this.config });
      this.engine.send(room.id, taskId, { type: 'SUPERVISE', id: randomUUID(), at: Date.now(), trigger: 'recover' });
    }
  }
  private async bounded<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
    let timer: ReturnType<typeof hostTimeout> | undefined;
    try { return await Promise.race([promise, new Promise<undefined>(resolve => { timer = hostTimeout(() => resolve(undefined), timeoutMs); })]); }
    finally { if (timer) clearHostTimeout(timer); }
  }
}
