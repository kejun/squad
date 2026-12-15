import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RoomSnapshot } from '../src/web/contracts.js';
import { fixtureJudgments, fixtureWorkInput } from './delivery-protocol-fixture.js';
import { hostUntil } from './host-approval-fixture.js';
import { bounded, healthy, request, sqliteTask, startWorker, stopWorker, type Worker } from './web-worker-fixture.js';

export interface Submission {
  room: string;
  message: { id: string; text: string; intent: 'new' };
  task: string;
}

export class PiHostFixture {
  readonly directory = mkdtempSync(join(tmpdir(), 'squad-pi-host-'));
  readonly pi = join(this.directory, 'team.sqlite.pi.sqlite');
  readonly env: NodeJS.ProcessEnv = { SQUAD_INTENT_ANALYSIS_ENABLED: 'false' };
  readonly owners: string[] = [];
  private worker!: Worker;
  private hold = false;

  // Keep the provider alive across Web process restarts. A held request has left
  // Squad and consumed its attempt, but no answer can have reached the worker.
  private readonly provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { workId, context } = fixtureWorkInput(Buffer.concat(chunks).toString());
    const { requirements } = context;
    const check = Array.isArray(requirements);
    if (!check) {
      this.owners.push(workId);
      if (this.hold) return;
    }
    const output = check ? fixtureJudgments(requirements)
      : { type: 'deliver', text: '本周已完成两项交付。', artifactIds: [] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] }));
  });

  async start(flag?: string) {
    if (!this.provider.listening) {
      await new Promise<void>(resolve => this.provider.listen(0, '127.0.0.1', resolve));
      const address = this.provider.address();
      assert(address && typeof address !== 'string');
      this.env.MODEL_BASE_URL = 'http://127.0.0.1:' + address.port + '/v1';
      this.env.MODEL_NAME = 'fixture';
      this.env.MODEL_NO_AUTH = 'true';
    }
    this.worker = await startWorker(this.directory, flag === undefined ? this.env : { ...this.env, SQUAD_PI_DURABLE: flag });
    await healthy(this.worker);
  }

  async failedStart() {
    this.worker = await startWorker(this.directory, this.env);
    const result = await bounded(this.worker.exit, '错误配置不应启动服务');
    assert.equal(result.signal, null);
    assert.notEqual(result.code, 0);
    assert.doesNotMatch(this.worker.logs(), /Squad API:/);
    assert(!existsSync(join(this.directory, 'runtime/service.lock')));
    return this.worker.logs();
  }

  async submit(id: string): Promise<Submission> {
    const room = await request<{ id: string }>(this.worker, '/api/rooms', { title: id });
    const message = { id, text: '请用一句话说明本周已完成两项交付。', intent: 'new' as const };
    const reply = await request<{ taskId: string; ok: boolean }>(this.worker, '/api/rooms/' + room.id + '/messages', message);
    assert(reply.ok && reply.taskId);
    return { room: room.id, message, task: reply.taskId };
  }

  async repeat({ room, message, task }: Submission) {
    const reply = await request<{ taskId: string; ok: boolean }>(this.worker, '/api/rooms/' + room + '/messages', message);
    assert(reply.ok);
    assert.equal(reply.taskId, task);
  }

  async settled({ room, task, message }: Submission, outcome: 'complete' | 'stopped' = 'complete') {
    const snapshot = await hostUntil(() => request<RoomSnapshot>(this.worker, '/api/rooms/' + room),
      value => value.tasks[0]?.phase === 'ended');
    assert.deepEqual(snapshot.tasks.map(t => [t.id, t.outcome]), [[task, outcome]]);
    assert.deepEqual(snapshot.messages.filter(m => m.kind === 'user').map(m => m.text), [message.text]);
    if (outcome === 'complete') assert.equal(snapshot.messages.filter(m => m.kind === 'final').length, 1);
    return snapshot.messages;
  }

  async inFlight() {
    const previous = this.owners.length;
    this.hold = true;
    const submission = await this.submit('inflight');
    await hostUntil(() => this.owners.length, count => count > previous);
    const work = sqliteTask(this.directory, submission.room, submission.task).context.intents.find(i => i.kind === 'owner');
    assert(work && work.status === 'inflight');
    assert.equal(work.id, this.owners[previous]);
    return { ...submission, work: work.id };
  }

  assertDispatch({ room, task }: Submission, work: string) {
    const key = createHash('sha256').update(JSON.stringify([room, task, work])).digest('hex');
    const db = new DatabaseSync(this.pi, { readOnly: true });
    try {
      const rows = db.prepare("SELECT id FROM tasks WHERE json_extract(record, '$.kind') = 'squad.dispatch' AND json_extract(record, '$.input.key') = ?").all(key);
      assert.equal(rows.length, 1, '原工作身份应只接纳一次');
      const id = rows[0]!.id;
      assert(typeof id === 'number');
      return id;
    } finally { db.close(); }
  }

  async crash() {
    assert(this.worker.child.kill('SIGKILL'));
    assert.equal((await bounded(this.worker.exit, '宿主未退出')).signal, 'SIGKILL');
    this.hold = false;
  }

  async stop() {
    await stopWorker(this.worker, this.directory);
    this.hold = false;
  }

  async dispose() {
    if (this.worker?.child.exitCode === null && this.worker.child.signalCode === null) {
      this.worker.child.kill('SIGKILL');
      await bounded(this.worker.exit, '测试子进程未退出');
    }
    this.provider.closeAllConnections();
    if (this.provider.listening) await new Promise<void>(resolve => this.provider.close(() => resolve()));
    rmSync(this.directory, { recursive: true, force: true });
  }
}
