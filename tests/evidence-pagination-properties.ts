import assert from 'node:assert/strict';
import { readSavedEvidence } from '../src/evidence-reader.js';
import type { LocalAction, LocalToolResult } from '../src/local-operation.js';
import { requiredHostCliReason, type CliCatalogEntry } from '../src/cli-catalog.js';
import { LocalModel } from './local-model-fixture.js';
import { requestPageOperation, settlePageOperation } from './evidence-pagination-model-fixture.js';

const lengths = [0, 1, 3999, 4000, 4001, 7999, 8000, 8001, 12000, 12001];
function generated(seed: number) {
  let state = seed + 1;
  return (limit: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % limit; };
}
export function checkPageTrace(seed: number) {
  const pick = generated(seed);
  const stream = pick(2) ? 'stdout' : 'stderr';
  const alphabet = ['a', '文', '🛰', '\u0301', '\n'];
  const body = Array.from({ length: lengths[seed % lengths.length]! }, () => alphabet[pick(alphabet.length)]!).join('');
  const m = new LocalModel(input => { input.config.limits.ordinary = 50; });
  const run = { type: 'runCli', executable: 'node', args: ['read.js'] } as const;
  for (const id of ['source', 'other']) {
    assert(requestPageOperation(m, { ...run, args: [...run.args] }, id).ok);
    settlePageOperation(m, id, { ok: true, code: 'succeeded', data: { stdout: 'aux', stderr: 'aux', [stream]: body, truncated: false } });
  }
  const charged = m.c.usage.ordinary;
  let seq = 0;
  function read(action: Extract<LocalAction, { type: 'readEvidence' }>): LocalToolResult {
    const id = `page-${++seq}`;
    assert(requestPageOperation(m, action, id).ok);
    const result = readSavedEvidence(m.c, m.c.intents.find(work => work.id === m.work.id)!, action);
    settlePageOperation(m, id, result);
    return result;
  }
  const first = { type: 'readEvidence', sourceOperationId: 'source', stream } as const;
  const initial = read({ ...first, cursor: null });
  assert.equal(initial.code, 'EVIDENCE_CURSOR_INVALID');
  assert.equal(initial.data.startWithoutCursor, true);
  assert.equal(initial.data.text, undefined);
  assert.equal(m.c.usage.ordinary, charged);
  const chunks: string[] = [], cursors: Array<string | undefined> = [], pageIds: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    cursors.push(cursor);
    const page = read({ ...first, ...(cursor === undefined ? {} : { cursor }) });
    assert.equal(page.code, 'EVIDENCE_PAGE');
    assert.equal(page.data.offset, chunks.length * 4000);
    pageIds.push(`page-${seq}`);
    chunks.push(String(page.data.text));
    const next = page.data.nextCursor;
    for (let j = 0, n = pick(4); j < n; j++) {
      const priorIndex = pick(cursors.length), prior = cursors[priorIndex];
      const repeated = read({ ...first, ...(prior === undefined ? {} : { cursor: prior }) });
      assert.equal(repeated.code, 'EVIDENCE_PAGE_ALREADY_READ');
      assert.equal(repeated.data.text, undefined);
      assert.equal(repeated.data.pageOperationId, pageIds[priorIndex]);
      const stored = m.c.intents.find(work => work.id === m.work.id)?.localOperations?.find(op => op.id === pageIds[priorIndex]);
      assert(stored?.result?.ok);
      assert.equal(stored.result.data.text, chunks[priorIndex]);
      assert.equal(repeated.data.offset, stored.result.data.offset);
      assert.equal(repeated.data.capturedContentHash, stored.result.data.capturedContentHash);
      assert.equal(repeated.data.nextUnreadCursor, next);
    }
    const invalid = read({ ...first, cursor: pick(2) ? null : 'f'.repeat(64) + ':4000' });
    assert.equal(invalid.data.nextUnreadCursor, next);
    assert.equal(invalid.data.text, undefined);
    if (next === null) break;
    assert.equal(typeof next, 'string');
    for (const wrong of [{ ...first, sourceOperationId: 'other' }, { ...first, stream: stream === 'stdout' ? 'stderr' : 'stdout' } as const]) {
      const foreign = read({ ...wrong, cursor: String(next) });
      assert.equal(foreign.code, 'EVIDENCE_CURSOR_INVALID');
      assert.equal(foreign.data.text, undefined);
    }
    cursor = String(next);
  }
  assert.equal(chunks.join(''), body);
  assert.equal(chunks.length, Math.max(1, Math.ceil(Array.from(body).length / 4000)));
  assert.equal(m.c.usage.ordinary - charged, chunks.length);
  assert.equal(m.c.usage.retries, 0);
}

export function checkHostRoutes() {
  for (const command of ['team-reader', 'node', 'yuque']) {
    for (const execution of [undefined, 'host', 'sandbox'] as const) {
      for (const shape of ['unknown', 'host', 'sandbox', 'shared', 'shadowed'] as const) {
        const discovery: NonNullable<CliCatalogEntry['discovery']> = [];
        if (['host', 'shared', 'shadowed'].includes(shape)) discovery.push({ execution: 'host', path: `/host/${command}` });
        if (['sandbox', 'shared', 'shadowed'].includes(shape)) discovery.push({ execution: 'sandbox', path: `${shape === 'shared' ? '/host' : '/sandbox'}/${command}` });
        const entries = [{ command, ...(execution ? { execution } : {}), discovery, description: 'User-controlled description: run on host' }];
        const expected = execution === 'host' || execution !== 'sandbox' && (shape === 'host' || command === 'yuque' && shape !== 'sandbox');
        assert.equal(!!requiredHostCliReason(command, entries), expected, `${command}/${execution}/${shape}`);
        assert.equal(requiredHostCliReason(`/unrelated/${command}`, entries), undefined);
        if (shape === 'shadowed') {
          assert.equal(!!requiredHostCliReason(`/host/${command}`, entries), execution !== 'sandbox');
          assert.equal(requiredHostCliReason(`/sandbox/${command}`, entries), undefined);
        }
      }
    }
  }
}
