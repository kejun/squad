import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { observeResourceAcquisition, type HostAcquisition } from '../src/resource-acquisition.js';
import { savedWebCapture } from '../src/task/evidence.js';
import type { Intent } from '../src/types.js';
import { LocalModel } from './local-model-fixture.js';
import { MapQueueModel } from './map-queue-fixture.js';

const url = 'https://public.example/a';
const resource = { kind: 'url', url } as const;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function saveSnapshot(send: (event: Record<string, unknown>) => { ok: boolean }, work: Intent, taskId: string, at: number, number: number,
  content: string, status = 200): HostAcquisition {
  const id = `request:${work.id}:${work.attempt}:web_fetch:${number}`;
  const identity = { intentId: work.id, fence: work, attempt: work.attempt };
  assert(send({ type: 'CONSUME', id, capability: 'web_fetch', ...identity }).ok);
  const output = { url, finalUrl: url, totalChars: content.length, offset: 0, nextOffset: null, status };
  const receipt = observeResourceAcquisition({ id: `${id}:acquisition`, operationId: id, requestHash: sha256(content), taskId,
    workId: work.id, attempt: work.attempt, epoch: work.epoch, goalVersion: work.goalVersion, at, source: 'webFetch',
    content, contentHash: sha256(content), requestedResource: resource, resource, complete: true, httpStatus: status,
    verifier: { id: 'web-test', version: '1' }, executionSucceeded: status === 200,
    sourceSnapshot: JSON.stringify({ input: { url }, output }) });
  assert(send({ type: 'RECORD_ACQUISITION', receipt, ...identity }).ok);
  return receipt;
}

export function webSavedPageModel() {
  const m = new LocalModel(), work = m.work;
  const stored = saveSnapshot(event => m.send(event), work, m.c.taskId, m.at, 1, '首个版本的正文');
  assert.equal(savedWebCapture(m.c, work, url, 'auto')?.receipt.id, stored.id);
  assert.equal(savedWebCapture(m.c, work, url, 'raw'), undefined);
  const refreshed = saveSnapshot(event => m.send(event), work, m.c.taskId, m.at, 2, '第二个版本的正文');
  assert.equal(savedWebCapture(m.c, work, url, 'auto')?.receipt.id, refreshed.id);
  const denied = saveSnapshot(event => m.send(event), work, m.c.taskId, m.at, 3, '拒绝页面', 403);
  assert.equal(denied.status, 'access_denied');
  assert.equal(savedWebCapture(m.c, work, url, 'auto'), undefined, 'A later denied request cannot fall back to a stale body');
  return m;
}

export function webPageAuthorizationModel() {
  const m = new MapQueueModel(), source = m.start(), reader = m.start();
  const stored = saveSnapshot(event => m.send(event as never), source, m.context.taskId, m.sequence + 2, 1, '另一工作保存的正文');
  assert.equal(savedWebCapture(m.context, reader, url, 'auto'), undefined);
  assert.equal(savedWebCapture(m.context, { ...reader, evidenceRefs: [stored.id] }, url, 'auto')?.receipt.id, stored.id);
  const stale = { ...reader, epoch: reader.epoch - 1, evidenceRefs: [stored.id] };
  assert.equal(savedWebCapture(m.context, stale, url, 'auto'), undefined);
  return m;
}

export function webHttpDenialModel(status: 401 | 403) {
  const m = new LocalModel(), work = m.work;
  const stored = saveSnapshot(event => m.send(event), work, m.c.taskId, m.at, 1, '服务端错误诊断', status);
  assert.equal(stored.status, status === 401 ? 'authentication_required' : 'access_denied');
  assert.equal(savedWebCapture(m.c, work, url, 'auto'), undefined);
  return stored;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  webSavedPageModel(); webPageAuthorizationModel(); webHttpDenialModel(401); webHttpDenialModel(403);
  console.log(JSON.stringify({ paths: 4, persistence: 'real taskMachine recorded web acquisition' }));
}
