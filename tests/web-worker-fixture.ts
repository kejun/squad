import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { TaskContext } from '../src/types.js';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export interface SavedTask { context: TaskContext; value: unknown }
export interface Worker { child: ChildProcess; origin: string; logs: () => string; exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }> }

async function freePort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}
export async function bounded<T>(promise: Promise<T>, message: string, milliseconds = 10_000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error(message)), milliseconds); })]); }
  finally { if (timer) clearTimeout(timer); }
}
function bootstrapEnvironment(directory: string, port: number, overrides?: NodeJS.ProcessEnv) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(?:SQUAD_|WEB_)|(?:^|_)MODEL(?:_|$)/.test(key)) delete env[key];
  delete env.NODE_OPTIONS;
  return { ...env, WEB_PORT: String(port), WEB_DATABASE: join(directory, 'team.sqlite'),
    SQUAD_LOCAL_DATA_DIR: join(directory, 'runtime'), SQUAD_LOCAL_TOOLS_ENABLED: 'false',
    SQUAD_WEB_TOOLS_ENABLED: 'false', SQUAD_DEBUG: 'true', ...overrides };
}
export async function startWorker(directory: string, overrides?: NodeJS.ProcessEnv): Promise<Worker> {
  const port = await freePort();
  // A killed Web worker must not orphan an external tsx compiler process.
  const child = spawn(process.execPath, ['--experimental-transform-types', '--loader',
    join(repository, 'tests/fixtures/typescript-loader.mjs'), join(repository, 'scripts/web.ts')], {
    cwd: directory, env: bootstrapEnvironment(directory, port, overrides), stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  const capture = (data: Buffer) => { logs = (logs + data.toString()).slice(-256_000); };
  child.stdout!.on('data', capture); child.stderr!.on('data', capture);
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return { child, origin: `http://127.0.0.1:${port}`, logs: () => logs, exit };
}
export async function healthy(worker: Worker) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    assert.equal(worker.child.exitCode, null, 'scripts/web.ts exited before becoming healthy');
    try {
      const response = await fetch(`${worker.origin}/api/health`, { signal: AbortSignal.timeout(500) });
      if (response.status === 200 && (await response.json() as { healthy: boolean }).healthy) return;
    } catch { /* Startup has not bound its local port yet. */ }
    await pause(20);
  }
  throw Error('scripts/web.ts did not expose a healthy local HTTP service');
}
export async function request<T>(worker: Worker, path: string, body?: unknown): Promise<T> {
  const response = await fetch(worker.origin + path, { signal: AbortSignal.timeout(2000),
    ...(body === undefined ? {} : { method: 'POST', headers: { origin: worker.origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const text = await response.text();
  assert(response.ok, `Public HTTP request ${path} failed with ${response.status}`);
  return JSON.parse(text) as T;
}
export function sqliteTask(directory: string, roomId: string, taskId: string): SavedTask {
  const database = new DatabaseSync(join(directory, 'team.sqlite'), { readOnly: true });
  try {
    const row = database.prepare('SELECT data FROM rooms WHERE id=?').get(roomId) as { data: string };
    return (JSON.parse(row.data) as { tasks: Record<string, { snapshot: SavedTask }> }).tasks[taskId]!.snapshot;
  } finally { database.close(); }
}
export async function stopWorker(worker: Worker, directory: string) {
  assert(worker.child.kill('SIGTERM'));
  const result = await bounded(worker.exit, 'scripts/web.ts did not exit after SIGTERM');
  assert.equal(result.code, 0); assert.equal(result.signal, null);
  assert.equal(existsSync(join(directory, 'runtime/service.lock')), false, 'Graceful shutdown must release the cleanup runtime service lock');
}
