import { createHash } from 'node:crypto';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { Harness, createRegistry, defineDoc, defineExtension, defineTask, type Conversation, type TaskId } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import type { TeamEngine } from './engine.js';
import type { WorkRunner } from './runner.js';

// Only opaque correlations go into Pi. Prompts, actions, replies and permissions stay in Squad.
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const active = defineDoc<Record<string, number>>({
  kind: 'squad.active', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({}), checkpointWhen: () => false,
});
type Ticket = { key: string; room: string; at?: number };
type Binding = { roomId: string; taskId: string; intentId: string; recovered: boolean };
type Options = {
  canDispatch?: (roomId: string) => boolean;
  onRoomError?: (roomId: string, error: unknown) => void;
  now?: () => number;
  onWake?: (roomId: string) => void;
  onRecoveredProgress?: (roomId: string) => void;
  onFault?: (error: unknown) => void;
};

/** One driver per database. A recovered Pi task must find a current, eligible Squad intent. */
export class PiDurableHost {
  private harness!: Harness;
  private root!: Conversation;
  private readonly rooms = new Map<string, string>();
  private readonly work = new Map<string, Binding>();
  private fault = false;
  private closing = false;

  private constructor(private readonly engine: TeamEngine, private readonly runnerFor: (room: string) => WorkRunner,
    private readonly options: Options) {}

  static async open(path: string, engine: TeamEngine, runnerFor: (room: string) => WorkRunner, options: Options = {}) {
    const host = new PiDurableHost(engine, runnerFor, options);
    const registry = createRegistry();
    registry.install(defineExtension({ name: 'squad', tasks: [host.ticket] }));
    const storage = await openNodeSqliteStorage(path);
    try {
      host.harness = await Harness.open(storage, {
        registry, models: createModels(), now: options.now ?? Date.now,
        onReport(error, info) {
          if (info.type === 'session_failed' || info.type === 'task_faulted' || info.type === 'task_parked') host.fail(error);
        },
      }, context);
      // Pi reports a parked task only on the restart that crosses the limit.
      // Later hosts would wait forever on the same ticket without this check.
      const { tasks } = await host.harness.inspect(context);
      for (const { record, state } of tasks) {
        if (state.kind === 'blocked') throw new Error(`PI_DURABLE_BLOCKED: task ${record.id} (${state.reason})`);
      }
      host.root = await host.harness.root(context);
      return host;
    } catch (error) {
      if (host.harness) await host.harness.close(context).catch(() => {});
      else await storage.close(context).catch(() => {});
      throw error;
    }
  }

  get healthy() { return !this.fault && this.engine.healthy && !this.closing; }
  private fail(error: unknown) {
    if (!this.fault && !this.closing) {
      this.fault = true;
      this.options.onFault?.(error);
    }
  }

  private readonly ticket = defineTask<Ticket, { phase: 'execute' }, boolean>({
    name: 'squad.dispatch', version: 1, initial: () => ({ phase: 'execute' }),
    phases: {
      execute: async (task, runtime, ctx) => {
        const { key, room, at } = task.input;
        if (at !== undefined && at > (this.options.now ?? Date.now)()) {
          await runtime.sleepUntil(at, { phase: 'execute' }, ctx);
          return;
        }
        const roomId = this.rooms.get(room);
        const bound = this.work.get(key);
        let progressed = false;
        if (roomId && this.healthy) {
          if (at !== undefined) this.options.onWake?.(roomId);
          else if (bound?.roomId === roomId && this.options.canDispatch?.(roomId) !== false) {
            try {
              progressed = await this.runnerFor(roomId).runOne(roomId, bound.taskId, bound.intentId);
            } catch (error) {
              // A service failure is local to the room. Only a failed store stops all dispatch.
              if (this.engine.healthy && this.options.onRoomError) this.options.onRoomError(roomId, error);
              else this.fail(error);
            }
          }
        }
        await runtime.commit(async tx => {
          const live = await tx.doc(active, task.conversationId);
          // waitForTask can resolve before this handler returns. Retire both bindings
          // on the Pi transaction line, before a retry can install its own binding.
          if (live[key] === task.id) {
            delete live[key];
            this.work.delete(key);
          }
          return { status: 'terminal', outcome: { status: 'completed', result: progressed } };
        }, ctx);
        // Replays after a crash may have no live runOne() caller to kick the next turn.
        if (progressed && bound?.recovered && this.healthy) this.options.onRecoveredProgress?.(bound.roomId);
      },
    },
    abort: (task, runtime, ctx) => runtime.commit(async tx => {
      const live = await tx.doc(active, task.conversationId);
      if (live[task.input.key] === task.id) {
        delete live[task.input.key];
        this.work.delete(task.input.key);
      }
      return { status: 'terminal', outcome: { status: 'aborted' } };
    }, ctx),
  });

  /** Bind recovery from authoritative storage before allowing the Pi scheduler to run. */
  bindRoom(roomId: string) {
    this.rooms.set(digest(roomId), roomId);
    for (const { context: task } of this.engine.viewTasks(roomId)) {
      for (const intent of this.engine.pending(roomId, task.taskId)) {
        this.work.set(digest(roomId, task.taskId, intent.id), { roomId, taskId: task.taskId, intentId: intent.id, recovered: true });
      }
    }
  }

  unbindRoom(roomId: string) {
    this.rooms.delete(digest(roomId));
    for (const [key, item] of this.work) if (item.roomId === roomId) this.work.delete(key);
  }

  private async accept(input: Ticket, binding?: Binding): Promise<TaskId<boolean>> {
    if (!this.healthy) throw new Error('PI_DURABLE_UNAVAILABLE');
    try {
      return await this.root.commit(async tx => {
        const live = await tx.doc(active, this.root.id);
        if (binding && !this.work.has(input.key)) this.work.set(input.key, binding);
        const prior = live[input.key];
        if (prior !== undefined) return prior as TaskId<boolean>;
        const id = await tx.createTask(this.ticket, input, { ownership: { kind: 'conversation' } });
        live[input.key] = id;
        return id;
      }, context);
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  async activeTaskId(roomId: string, taskId: string, intentId: string) {
    const live = await this.harness.snapshot(active, this.root.id, context);
    return live?.[digest(roomId, taskId, intentId)];
  }
  admit(roomId: string, taskId: string, intentId: string) {
    const room = digest(roomId), key = digest(roomId, taskId, intentId);
    this.rooms.set(room, roomId);
    return this.accept({ room, key }, { roomId, taskId, intentId, recovered: false });
  }
  async runOne(roomId: string, taskId: string, intentId: string) {
    const id = await this.admit(roomId, taskId, intentId);
    const { state } = await this.harness.waitForTask(id, context);
    if (!this.healthy) throw new Error('PI_DURABLE_UNAVAILABLE');
    return state.outcome.status === 'completed' && state.outcome.result;
  }

  async schedule(roomId: string, at: number) {
    const room = digest(roomId);
    this.rooms.set(room, roomId);
    const id = await this.accept({ room, key: digest(roomId, String(at)), at });
    this.resume();
    return id;
  }
  resume() { if (this.healthy) this.harness.resume(); }
  wake() { return this.harness.wake(); }
  async close() {
    if (this.closing) return;
    this.closing = true;
    await this.harness.close(context);
  }
}
