import assert from 'node:assert/strict';
import { writeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { TeamEngine } from '../../src/engine.js';
import { PiDurableHost } from '../../src/pi-durable.js';
import { WorkRunner } from '../../src/runner.js';
import { SqliteStore } from '../../src/store.js';
import { configuration } from '../helpers.js';

const [point, path, piPath, room, task, workId] = process.argv.slice(2);
assert(point && path && piPath && room && task && workId);
const db = new DatabaseSync(path);
const engine = new TeamEngine(new SqliteStore(db), configuration({ retries: 1 }), () => 0);
const runner = new WorkRunner(engine, { execute: async () => assert.fail('No external dispatch at this checkpoint') });
const host = await PiDurableHost.open(piPath, engine, () => runner);

function crash(record: object): never {
  writeSync(1, JSON.stringify({ point, pid: process.pid, ...record }) + '\n');
  process.kill(process.pid, 'SIGKILL');
  throw new Error('Crash checkpoint unexpectedly returned');
}

if (point === 'accepted') {
  // The receiver has committed, but the sender never gets to persist an acknowledgement.
  const piTask = await host.admit(room, task, workId);
  crash({ piTask });
}

assert(point === 'beforeCommit' || point === 'afterCommit');
// Intercept only the business connection, after startup, during the real flushResults transaction.
const exec = db.exec.bind(db);
db.exec = sql => {
  if (sql !== 'COMMIT') return exec(sql);
  const current = engine.view(room, task)!.context;
  const result = current.results.find(item => item.workId === workId);
  assert(result?.consumed && current.consumedResults.includes(result.resultId));
  const successor = current.intents.filter(work => work.payload.resultId === result.resultId);
  assert.equal(successor.length, 1);
  assert.equal(successor[0]!.status, 'pending');
  if (point === 'afterCommit') exec(sql);
  assert.equal(db.isTransaction, point === 'beforeCommit');
  crash({ resultId: result.resultId, successor: successor[0]!.id });
};
engine.flushResults(room, task);
throw new Error('Expected the result and successor to reach COMMIT');
