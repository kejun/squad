import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { TeamEngine } from '../src/engine.js';
import { SqliteStore } from '../src/store.js';
import { DocumentAttempts } from './host-scheduling-acceptance.js';
import { configuration } from './helpers.js';
import { describe, it } from 'vitest';
import { documentSelection, endedWake, physicalWake, reviewWake, unverifiedWindows } from './host-scheduling-model.js';

describe('宿主调度和只读采集的可恢复性质', () => {
  it.each([{ mode: 'concurrent', starts: 1 }, { mode: 'revoked', starts: 2 }] as const)(
    '[BT_L130] 同一资源在 $mode 条件下按授权实际启动 $starts 次', async ({ mode, starts }) => {
      const fixture = await DocumentAttempts.create(true);
      try { await fixture.read(mode); fixture.assertResult(starts); }
      finally { await fixture.close(); }
    });
  it('[BT_K10] 同事务回滚索引、重启从旧房间恢复归档的未决工作', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new SqliteStore(db), config = configuration(), now = () => 10000;
      const engine = new TeamEngine(store, config, now);
      const input = { id: 'first', text: '核查资料', goal: { text: '核查资料', constraints: [], criteria: ['完整'], requiredArtifacts: 0 } };
      const taskId = engine.submit('old', input).taskId!;
      assert(engine.setRoomArchived('old', 'archive', true).ok);
      const before = store.scheduledTasks(now(), 'old');
      assert.equal(before[0]?.taskId, taskId);
      store.failNextCommit = true;
      assert.throws(() => engine.submit('rollback', input));
      assert.deepEqual(store.scheduledTasks(now(), 'rollback'), []);
      assert.equal(db.prepare('SELECT id FROM rooms WHERE id=?').get('rollback'), undefined);
      db.exec('DELETE FROM task_schedule; DELETE FROM room_runtime');
      const recovered = new SqliteStore(db), reopened = new TeamEngine(recovered, config, now);
      reopened.recover('old');
      assert.deepEqual(recovered.scheduledTasks(now(), 'old'), before);
      assert(reopened.roomArchive('old').archived);
      assert.deepEqual(recovered.dirtyScheduleRooms(), []);
      db.exec("UPDATE rooms SET data=data WHERE id='old'");
      assert.deepEqual(recovered.dirtyScheduleRooms(), ['old']);
      reopened.refreshSchedule('old');
      assert.deepEqual(recovered.dirtyScheduleRooms(), []);
      assert.deepEqual(recovered.scheduledTasks(now(), 'old'), before);
    } finally { db.close(); }
  });
  it('[BT_K10] 停止后仍能领取取消责任', endedWake);
  it.each([100, 500, 1000].flatMap(timeout => [0, 1, 33].map(late => [timeout, late] as const)))(
    '[BT_K11] 命令期限 %i，迟到 %i 时等待物理结算', physicalWake);
  it.each([true, false])('[BT_K11] 并行结果到达顺序 %s 只在可消费时唤醒', reviewWake);
  it.each([['--write'], ['--page', '2'], ['--format', 'json']].map(args => ({ args })))(
    '[BT_L130] 复用须匹配来源契约及完整调用范围 $args', ({ args }) => documentSelection(args));
  it.each([0, 2500, 5000].flatMap(n => [false, true].map(failed => [n, failed] as const)))(
    '[BT_L131] 改变窗口 %i、进程失败 %s 仍受同一资源预算约束', unverifiedWindows);
});
