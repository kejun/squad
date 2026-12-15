import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CliAcquisitionReader } from '../src/acquisition-readers.js';
import { currentToolVersion } from '../src/task/protocol.js';
import { bounded, healthy, request, sqliteTask, startWorker, stopWorker, type SavedTask, type Worker } from './web-worker-fixture.js';

async function taskSnapshot(worker: Worker, roomId: string, taskId: string): Promise<SavedTask> {
  const feed = await request<{ current: { taskId: string; snapshot: SavedTask } }>(worker,
    `/api/debug/rooms/${roomId}?task=${encodeURIComponent(taskId)}`);
  assert.equal(feed.current.taskId, taskId); return feed.current.snapshot;
}
function reader(version: string): CliAcquisitionReader {
  return { id: 'bootstrap-reader', version, command: 'document-reader', argsPrefix: ['document'], format: 'json-document',
    resource: { kind: 'document-argument', index: 1, service: 'yuque', namespace: 'team/book' } };
}
// This explicitly ordered fixture is the canonical public configuration contract, independent of input key order.
function expectedToolVersion(version: string) {
  const canonical = { acquisitionReaders: [{ argsPrefix: ['document'], command: 'document-reader', format: 'json-document',
    id: 'bootstrap-reader', resource: { index: 1, kind: 'document-argument', namespace: 'team/book', service: 'yuque' }, version }],
    acquisitionReadersConfigured: true };
  return `${currentToolVersion}:${createHash('sha256').update(JSON.stringify(canonical)).digest('hex')}`;
}
async function submitTask(worker: Worker, title: string) {
  const room = await request<{ id: string }>(worker, '/api/rooms', { title });
  const reply = await request<{ ok: boolean; taskId: string }>(worker, `/api/rooms/${room.id}/messages`,
    { id: 'bootstrap-task', text: '请基于已有上下文比较方案，需要更多条件时等待我的明确回复。' });
  assert(reply.ok && reply.taskId); return { roomId: room.id, taskId: reply.taskId };
}

/** Real scripts/web.ts subprocess, admin JSON, HTTP and SQLite; no external model/CLI/source service. */
export async function verifyToolBootstrapAcceptance() {
  const directory = mkdtempSync(join(tmpdir(), 'squad-tool-bootstrap-'));
  const readersFile = join(directory, 'readers.json'), catalogFile = join(directory, 'catalog.json');
  const files = { SQUAD_ACQUISITION_READERS_FILE: readersFile, SQUAD_CLI_CATALOG_FILE: catalogFile };
  const workers: Worker[] = [];
  writeFileSync(catalogFile, JSON.stringify([{ execution: 'sandbox', domains: ['docs.example.com'], description: '读取专用文档服务', command: 'document-reader' }]));
  assert.equal(existsSync(join(directory, '.env')), false, 'Child cwd must not load the repository model .env');
  try {
    writeFileSync(readersFile, JSON.stringify([reader('1')]));
    const first = await startWorker(directory, files); workers.push(first); await healthy(first);
    assert(existsSync(join(directory, 'runtime/service.lock')), 'Local tools disabled still needs a cleanup runtime owner');
    assert(first.logs().includes('CLI sandbox: unavailable'));
    assert.equal((await request<{ enabled: boolean }>(first, '/api/debug')).enabled, true);
    const original = await submitTask(first, '原配置任务');
    const initial = await taskSnapshot(first, original.roomId, original.taskId);
    assert.equal(initial.context.config.toolVersion, expectedToolVersion('1'));
    assert.equal(initial.context.config.localTools?.enabled, false); assert.equal(initial.context.config.models, undefined);
    assert(initial.context.intents.every(work => !work.localOperations?.length));
    assert.equal(sqliteTask(directory, original.roomId, original.taskId).context.config.toolVersion, expectedToolVersion('1'));
    await stopWorker(first, directory);

    // Catalog observations can change across a real restart without changing the execution contract.
    writeFileSync(catalogFile, JSON.stringify([{ command: 'document-reader', description: '更新后的目录说明', domains: ['docs.example.com'], execution: 'host' }]));
    const metadataOnly = await startWorker(directory, files); workers.push(metadataOnly); await healthy(metadataOnly);
    const metadataRecovered = await taskSnapshot(metadataOnly, original.roomId, original.taskId);
    assert.equal(metadataRecovered.context.config.toolVersion, expectedToolVersion('1'));
    assert(!metadataRecovered.context.resilience?.gates.some(gate => gate.cause === 'incompatibleExecution' && gate.status === 'open'),
      'A directory-only change must not invalidate the saved task execution contract');
    await stopWorker(metadataOnly, directory);

    // A real file edit and fresh process must not silently reuse the previous reader configuration.
    const changed = reader('2');
    writeFileSync(readersFile, JSON.stringify([{ resource: changed.resource, format: changed.format, argsPrefix: changed.argsPrefix,
      command: changed.command, version: changed.version, id: changed.id }]));
    const second = await startWorker(directory, files); workers.push(second); await healthy(second);
    const recovered = await taskSnapshot(second, original.roomId, original.taskId);
    const gate = recovered.context.resilience?.gates.find(item => item.cause === 'incompatibleExecution' && item.scope === 'task' && item.status === 'open');
    assert(gate, 'Changed administrator reader configuration must open the old task required incompatibility gate');
    assert.equal(gate.required, true); assert.deepEqual(gate.decisions, ['skip', 'stop']);
    assert.equal(recovered.value, 'waitingHuman'); assert.equal(recovered.context.outcome, null);
    assert.equal(recovered.context.config.toolVersion, expectedToolVersion('1'), 'Recovery must preserve the original execution identity');
    assert.equal(sqliteTask(directory, original.roomId, original.taskId).context.resilience!.gates.find(item => item.id === gate.id)!.required, true);
    const projected = await request<{ blockers: { id: string; requiredHuman: boolean }[] }>(second, `/api/rooms/${original.roomId}`);
    assert(projected.blockers.some(blocker => blocker.id === gate.id && blocker.requiredHuman));
    const fresh = await submitTask(second, '新配置任务'), active = await taskSnapshot(second, fresh.roomId, fresh.taskId);
    assert.equal(active.context.config.toolVersion, expectedToolVersion('2'));
    assert.notEqual(active.context.config.toolVersion, initial.context.config.toolVersion);
    assert.equal(active.context.config.models, undefined); assert(active.context.intents.every(work => !work.localOperations?.length));
    await stopWorker(second, directory);

    const syntheticSensitiveValue = 'synthetic-bootstrap-sensitive-do-not-print-7e29';
    writeFileSync(readersFile, JSON.stringify([{ ...reader('3'), apiKey: syntheticSensitiveValue }]));
    const invalid = await startWorker(directory, files); workers.push(invalid);
    const rejected = await bounded(invalid.exit, 'Invalid reader file must reject startup before listening');
    assert.notEqual(rejected.code, 0); assert.equal(rejected.signal, null);
    assert(invalid.logs().includes('正文校验器配置无效'));
    assert(!invalid.logs().includes(syntheticSensitiveValue), 'Invalid reader diagnostics leaked a synthetic sensitive configuration value');
    assert.equal(existsSync(join(directory, 'runtime/service.lock')), false);
    assert.equal(readFileSync(catalogFile, 'utf8').includes(syntheticSensitiveValue), false);
    return { bootstraps: 3, directoryOnlyRestartPreservesContract: true, rejectedConfigurations: 1, canonicalToolVersions: [expectedToolVersion('1'), expectedToolVersion('2')],
      changedConfiguration: { oldTaskPhase: recovered.value, requiredGate: gate.cause, originalProtocolPreserved: true },
      gracefulSigterm: 3, serviceLocksRemoved: true, invalidConfigurationValueRedacted: true,
      boundary: 'Real scripts/web.ts, administrator files, local HTTP, SQLite and process lifecycle; no model service, CLI execution, resource network read or OS isolation claim' };
  } finally {
    for (const worker of workers) if (worker.child.exitCode === null && worker.child.signalCode === null) {
      worker.child.kill('SIGKILL'); await bounded(worker.exit, 'Bootstrap fixture child failed to stop', 2000).catch(() => {});
    }
    rmSync(directory, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await verifyToolBootstrapAcceptance()));
