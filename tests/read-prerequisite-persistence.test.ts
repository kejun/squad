import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { TeamEngine } from '../src/engine.js';
import { SqliteStore } from '../src/store.js';
import type { TaskContext } from '../src/types.js';

interface SavedTask {
  name: 'waiting' | 'ready';
  room: string;
  task: string;
  at: number;
  key: string;
  work: string;
  record: { version: number; snapshot: { context: TaskContext } };
}

// These task records were exported from SQLite written by the pre-change 44b31cf
// TeamEngine. Recreate the database around the original records without reshaping them.
const { cases: [waiting, ready] } = JSON.parse(readFileSync(
  new URL('./fixtures/read-prerequisite-snapshots.json', import.meta.url), 'utf8',
)) as { cases: [SavedTask, SavedTask] };

type Reopened = ReturnType<typeof reopenTask>;

function reopenTask(directory: string, sample: SavedTask) {
  const { room, task, at, key, record } = sample;
  const path = join(directory, 'team.sqlite');
  const writer = new SqliteStore(path);
  try {
    writer.transact(room, tx => {
      tx.room.tasks[task] = record;
      tx.room.activeTaskId = task;
    });
  } finally { writer.close(); }

  let now = at;
  const store = new SqliteStore(path);
  const engine = new TeamEngine(store, record.snapshot.context.config, () => now);
  const context = () => engine.view(room, task)!.context;
  const prerequisite = () => context().discussion?.mapReduce?.scheduling?.readPrerequisites?.find(state => state.key === key);
  return { store, engine, context, prerequisite, setTime: (at: number) => { now = at; } };
}

function withReopenedTask(sample: SavedTask, verify: (test: Reopened) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'squad-old-read-prerequisite-'));
  try {
    const test = reopenTask(directory, sample);
    try {
      expect(test.store.read(sample.room).tasks[sample.task]).toEqual(sample.record);
      verify(test);
    } finally { test.store.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

it('[KEJ-121][BT_L211] preserves the old SQLite wait and charges one retry only when due', () => {
  withReopenedTask(waiting, ({ engine, context, prerequisite, setTime }) => {
    const original = prerequisite();
    if (original?.status !== 'waiting') throw new Error('Expected the historical waiting prerequisite');
    const { room, task, work, record } = waiting;
    const attempt = record.snapshot.context.intents.find(item => item.id === work)!.attempt;
    const before = context().usage;

    engine.recover(room);
    expect(prerequisite()).toEqual(original);
    setTime(original.retryAt - 1);
    expect(engine.pending(room, task).map(item => item.id)).not.toContain(work);
    expect(engine.claim(room, task, work)).toBeNull();
    expect(context().usage).toEqual(before);

    setTime(original.retryAt);
    expect(engine.claim(room, task, work)).toMatchObject({ attempt: attempt + 1, readPrerequisiteRetry: { status: 'probing' } });
    expect(context().usage.retries).toBe(before.retries + 1);
    expect(engine.claim(room, task, work)).toBeNull();
    expect(context().usage.retries).toBe(before.retries + 1);
  });
});

it('[KEJ-121][BT_L211] revalidates an old SQLite ready prerequisite exactly at expiry', () => {
  withReopenedTask(ready, ({ engine, context, prerequisite, setTime }) => {
    const original = prerequisite();
    if (original?.status !== 'ready') throw new Error('Expected the historical ready prerequisite');
    const { room, task, work, key } = ready;

    engine.recover(room);
    expect(prerequisite()).toEqual(original);
    setTime(original.readyUntil - 1);
    const assigned = engine.claim(room, task, work);
    if (!assigned) throw new Error('Expected the next partition assignment to be available');
    const before = context().usage;
    expect(engine.claimReadPrerequisitePath(room, task, assigned, key)).toMatchObject({ ok: true });
    expect(prerequisite()).toEqual(original);

    setTime(original.readyUntil);
    expect(engine.claimReadPrerequisitePath(room, task, assigned, key)).toMatchObject({ ok: true });
    expect(prerequisite()).toEqual({ key, status: 'validating', owner: work, kind: original.kind,
      failedAt: original.failedAt, failureOperationId: original.failureOperationId });
    expect(context().usage).toEqual(before);
  });
});
