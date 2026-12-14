import assert from 'node:assert/strict';
import { writeSync } from 'node:fs';
import { TeamEngine } from '../src/engine.js';
import { PiDurableHost } from '../src/pi-durable.js';
import { WorkRunner } from '../src/runner.js';
import { SqliteStore } from '../src/store.js';
import { configuration } from './helpers.js';

// Die after the real execution permit has committed, before WorkRunner sees any response.
const [point, path, piPath, room, task, workId] = process.argv.slice(2);
assert((point === 'inflight' || point === 'stopped') && path && piPath && room && task && workId);
const engine = new TeamEngine(new SqliteStore(path), configuration({ retries: 1 }), () => 0);
const runner = new WorkRunner(engine, {
  async execute(work) {
    assert.equal(work.kind, 'owner');
    assert.equal(work.id, workId);
    if (point === 'stopped') assert(engine.send(room, task, { type: 'STOP', at: 0, id: 'stop-before-restart' }).ok);
    const saved = engine.view(room, task)!.context;
    assert.equal(saved.stopped, point === 'stopped');
    assert.equal(saved.intents.find(i => i.id === workId)?.status, 'inflight');
    if (saved.stopped) assert(saved.intents.some(i => i.kind === 'cancel' && i.payload.intentId === workId && i.status === 'pending'));
    writeSync(1, JSON.stringify({ point, workId, attempt: work.attempt }) + '\n');
    process.kill(process.pid, 'SIGKILL');
    throw new Error('Expected process termination');
  },
}, () => 0);
const host = await PiDurableHost.open(piPath, engine, () => runner);
await host.runOne(room, task, workId);
throw new Error('Owner did not reach the selected interruption point');
