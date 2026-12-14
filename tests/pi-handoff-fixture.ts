import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import type { CommandResult } from '../src/engine.js';
import type { Intent, TaskContext } from '../src/types.js';
import type { PiFixture } from './pi-fixture.js';

const message = { id: 'M1', text: '核查月报来源', mentions: ['A'] };
const answer = '第三周已补齐。';
const effects = (c: TaskContext) => ({
  intents: c.intents, messages: c.messages, board: c.board, history: c.boardHistory,
  results: c.results, consumed: c.consumedResults, usage: c.usage,
});

/** T1 and R1 name the actual task and result identities allocated by the engine and runner. */
export class PiHandoff {
  readonly calls: Intent[] = [];
  private first!: CommandResult;
  reply!: CommandResult;
  private ownerId!: string;
  private helpId!: string;
  private accepted!: number;
  resubmitted!: number;
  private beforeAdmission!: unknown;
  private resultId!: string;
  private beforeDuplicate!: ReturnType<typeof effects>;
  private boundarySuccessor!: string;

  constructor(readonly f: PiFixture) {
    f.adapter = { execute: async work => {
      this.calls.push(structuredClone(work));
      if (work.kind === 'owner') return { type: 'help', requestId: 'H1', target: 'B', question: '核对第三周记录', expected: '缺失项' };
      assert.equal(work.kind, 'assistance');
      assert.equal(work.target, 'B');
      assert.equal(work.payload.requestId, 'H1');
      return { type: 'answer', text: answer };
    } };
  }

  get view() { return this.f.engine.view(this.f.room, this.f.task)!; }

  private submit() {
    const f = this.f;
    this.first = f.engine.submit(f.room, message);
    assert(this.first.ok && !this.first.duplicate);
    assert.equal(this.first.taskId, f.task);
    const [owner] = f.engine.pending(f.room, f.task);
    assert(owner && owner.kind === 'owner' && owner.target === 'A');
    this.ownerId = owner.id;
  }

  async admitOwner() {
    this.submit();
    const f = this.f;
    this.accepted = await f.host.admit(f.room, f.task, this.ownerId);
    assert(Number.isSafeInteger(this.accepted));
  }

  async repeatSubmission() {
    const f = this.f;
    await f.reopen();
    await f.recover();
    assert.equal(await f.host.activeTaskId(f.room, f.task, this.ownerId), this.accepted);
    this.reply = f.engine.submit(f.room, message);
    this.resubmitted = await f.host.admit(f.room, f.task, this.ownerId);
  }

  assertOriginal() {
    assert.deepEqual(this.reply, { ...this.first, duplicate: true });
    assert.equal(this.resubmitted, this.accepted);
  }

  async ask() {
    this.submit();
    const f = this.f;
    assert(await f.host.runOne(f.room, f.task, this.ownerId));
    const [work] = f.engine.pending(f.room, f.task);
    assert(work && work.kind === 'assistance' && work.payload.requestId === 'H1');
    this.helpId = work.id;
    this.assertRequest();
    this.assertWaiting();
  }

  assertRequest() {
    const messages = this.view.context.messages.filter(m => m.kind === 'help');
    assert.equal(messages.length, 1);
    assert.equal(messages[0]!.requestId, 'H1');
    assert.equal(messages[0]!.recipient, 'B');
  }

  assertWaiting() {
    const { context: c, phase } = this.view;
    assert.equal(phase, 'waitingAssistance');
    assert.equal(c.assists.length, 1);
    const [h] = c.assists;
    assert(h && h.requestedBy === 'A' && h.target === 'B' && h.id === 'H1' && !h.consumed);
  }

  async dispatch(restart = false) {
    const f = this.f;
    if (restart) { await f.reopen(); await f.recover(); }
    assert(await f.host.runOne(f.room, f.task, this.helpId));
    const [result] = this.view.context.results;
    assert(result && result.requestId === 'H1' && result.workId === this.helpId && !result.consumed);
    this.resultId = result.resultId;
  }

  assertDispatchedOnce() {
    assert.deepEqual(this.calls.filter(w => w.kind === 'assistance').map(w => [w.target, w.id, w.payload.requestId]),
      [['B', this.helpId, 'H1']]);
    assert.deepEqual(this.view.context.intents.filter(w => w.kind === 'assistance').map(w => w.id), [this.helpId]);
  }

  private sender() {
    const db = new DatabaseSync(this.f.path, { readOnly: true });
    try {
      return [db.prepare('SELECT data FROM rooms WHERE id=?').get(this.f.room),
        db.prepare('SELECT id,result FROM receipts WHERE room_id=? ORDER BY id').all(this.f.room)];
    } finally { db.close(); }
  }

  private async crash(point: 'accepted' | 'beforeCommit' | 'afterCommit') {
    const f = this.f;
    await f.close();
    const child = spawnSync(process.execPath, ['--experimental-transform-types', '--loader', './tests/fixtures/typescript-loader.mjs',
      'tests/fixtures/pi-handoff-child.ts', point, f.path, f.piPath, f.room, f.task, this.helpId],
    { encoding: 'utf8', timeout: 15_000 });
    assert.ifError(child.error);
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    const evidence = JSON.parse(child.stdout);
    assert.equal(evidence.point, point);
    assert.equal(evidence.pid, child.pid);
    return evidence;
  }

  async loseAcknowledgement() {
    this.beforeAdmission = this.sender();
    this.accepted = (await this.crash('accepted')).piTask;
    assert(Number.isSafeInteger(this.accepted));
  }
  assertNoAcknowledgement() { assert.deepEqual(this.sender(), this.beforeAdmission); }

  async resend() {
    const f = this.f;
    await f.reopen();
    await f.recover();
    // Read before admitting: a fresh ticket could otherwise reuse the same sequence number.
    assert.equal(await f.host.activeTaskId(f.room, f.task, this.helpId), this.accepted);
    this.resubmitted = await f.host.admit(f.room, f.task, this.helpId);
    await this.dispatch();
  }
  assertSameTask() { assert.equal(this.resubmitted, this.accepted); }

  async stage() {
    await this.ask();
    await this.dispatch();
    this.assertUnconsumed();
  }

  assertUnconsumed() {
    this.assertWaiting();
    const c = this.view.context;
    assert.equal(c.results[0]!.resultId, this.resultId);
    assert.equal(c.results[0]!.consumed, false);
    assert(!c.consumedResults.includes(this.resultId));
    assert(!c.intents.some(w => w.payload.resultId === this.resultId));
    assert(!c.messages.some(m => m.kind === 'answer'));
  }

  assertReturned() {
    const c = this.view.context;
    assert.deepEqual(c.consumedResults, [this.resultId]);
    assert.equal(c.results[0]!.consumed, true);
    assert.equal(c.assists[0]!.resultId, this.resultId);
    const [next] = this.f.engine.pending(this.f.room, this.f.task);
    assert(next && next.kind === 'owner' && next.target === 'A');
    assert.equal(next.payload.resultId, this.resultId);
    assert.equal(next.payload.answer, answer);
    return next.id;
  }

  assertOnce() {
    const next = this.assertReturned();
    const c = this.view.context;
    assert.deepEqual(c.intents.filter(w => w.payload.resultId === this.resultId).map(w => w.id), [next]);
    assert.deepEqual(c.messages.filter(m => m.kind === 'answer').map(m => m.requestId), ['H1']);
    assert.equal(this.f.engine.flushResults(this.f.room, this.f.task), false);
  }

  async consume() {
    await this.stage();
    const f = this.f;
    assert(f.engine.flushResults(f.room, f.task));
    this.assertOnce();
    assert(f.engine.send(f.room, f.task, { type: 'BOARD_WRITE', id: 'evidence', at: f.now, entryId: 'week-3',
      kind: 'evidence', author: 'A', text: answer, sources: [this.resultId] }).ok);
    assert.equal(this.view.context.board.length, 1);
    this.beforeDuplicate = effects(this.view.context);
  }

  duplicate() {
    const f = this.f;
    this.reply = f.engine.send(f.room, f.task, { type: 'HELP_RESULT', id: 'another-delivery', at: f.now,
      requestId: 'H1', resultId: this.resultId, status: 'success', answer });
  }
  assertUnchanged() { assert.deepEqual(effects(this.view.context), this.beforeDuplicate); }

  async interrupt(point: string) {
    assert(point === '推进提交之前' || point === '推进提交之后但确认返回之前');
    const evidence = await this.crash(point === '推进提交之前' ? 'beforeCommit' : 'afterCommit');
    assert.equal(evidence.resultId, this.resultId);
    this.boundarySuccessor = evidence.successor;
    await this.f.reopen(); // Recovery itself consumes pending results. Inspect the committed prefix first.
  }

  assertBoundary(consumed: string, parent: string) {
    if (consumed === '未消费') {
      assert.equal(parent, '等待 R1');
      this.assertUnconsumed();
    } else {
      assert.equal(consumed, '已消费');
      assert.equal(parent, '已保存可执行动作');
      assert.equal(this.assertReturned(), this.boundarySuccessor);
    }
  }

  async replay() {
    await this.f.recover();
    this.assertOnce();
    this.duplicate();
    assert.equal(this.reply.code, 'DUPLICATE_RESULT');
    this.assertOnce();
  }
}
