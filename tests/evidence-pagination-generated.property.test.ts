import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import fc from 'fast-check';
import { it } from 'vitest';
import { readSavedEvidence } from '../src/evidence-reader.js';
import type { LocalAction, LocalToolResult } from '../src/local-operation.js';
import { savedPageCodePoints } from '../src/saved-page.js';
import { requestPageOperation, settlePageOperation } from './evidence-pagination-model-fixture.js';
import { LocalModel } from './local-model-fixture.js';

const numRuns = process.env.SQUAD_PROPERTY_PROFILE === 'smoke' ? 32 : 1_000;

const sourceOperationId = 'capture';
const preservationSeed = 0x5a8ed; // Includes 3999, 4000, and 4001 code points in both streams.
const cursorBindingSeed = 0xc07507;
type Stream = 'stdout' | 'stderr';
type ReadEvidence = Extract<LocalAction, { type: 'readEvidence' }>;
const stream = fc.constantFrom<Stream>('stdout', 'stderr');
const unicodeScalar = fc.oneof(fc.integer({ min: 0, max: 0xd7ff }), fc.integer({ min: 0xe000, max: 0x10ffff }))
  .map(point => String.fromCodePoint(point));
const surroundingText = fc.array(unicodeScalar, { maxLength: 20 });
const boundaryLength = fc.tuple(fc.integer({ min: 1, max: 4 }), fc.constantFrom(-1, 0, 1))
  .map(([multiple, delta]) => multiple * savedPageCodePoints + delta);

function boundaryDocument(length: number, characters: readonly string[]): string {
  const alphabet = ['🛰', 'e', '\u0301', '\r', '\n', ...characters];
  const points = Array.from({ length }, (_, index) => alphabet[index % alphabet.length]!);
  // Place a CRLF across the first page boundary when both characters fit.
  if (length > savedPageCodePoints) {
    points[savedPageCodePoints - 1] = '\r';
    points[savedPageCodePoints] = '\n';
  }
  return points.join('');
}

function capture(stdout: string, stderr: string, model = new LocalModel(), id = sourceOperationId): LocalModel {
  const action: LocalAction = { type: 'runCli', executable: 'node', args: ['read.js'] };
  assert(requestPageOperation(model, action, id).ok);
  settlePageOperation(model, id, { ok: true, code: 'succeeded', data: { stdout, stderr, truncated: false } });
  return model;
}

function pageAction(stream: Stream, cursor?: string | null): ReadEvidence {
  return { type: 'readEvidence', sourceOperationId, stream, ...(cursor === undefined ? {} : { cursor }) };
}

function inspectPage(model: LocalModel, action: ReadEvidence): LocalToolResult {
  const work = model.c.intents.find(item => item.id === model.work.id)!;
  return readSavedEvidence(model.c, work, action);
}

function readPage(model: LocalModel, action: ReadEvidence) {
  const id = `page-${model.seq}`;
  assert(requestPageOperation(model, action, id).ok);
  const result = inspectPage(model, action);
  settlePageOperation(model, id, result);
  return { id, result };
}

function issuedCursor(result: LocalToolResult): string {
  assert.equal(result.code, 'EVIDENCE_PAGE');
  const cursor = result.data.nextCursor;
  assert(typeof cursor === 'string');
  return cursor;
}

it('[BT_L126] 分页保留 Unicode 原文和连续覆盖，旧页重读不重复扣额', async () => {
  const shortDocument = fc.array(fc.oneof(unicodeScalar, fc.constantFrom('\r\n', 'e\u0301', '🛰')), { maxLength: 16 })
    .map(tokens => tokens.join(''));
  const longDocument = fc.tuple(boundaryLength, surroundingText);
  const document = fc.oneof({ withCrossShrink: true }, shortDocument, longDocument);
  await fc.assert(fc.asyncProperty(stream, document, fc.array(fc.nat(15), { minLength: 1, maxLength: 3 }), async (selected, input, repeats) => {
    await setImmediate();
    const text = typeof input === 'string' ? input : boundaryDocument(...input);
    const other = '另一输出流';
    const model = selected === 'stdout' ? capture(text, other) : capture(other, text);
    const charged = model.c.usage.ordinary;
    const invalid = readPage(model, pageAction(selected, null)).result;
    assert.deepEqual([invalid.code, invalid.data.startWithoutCursor, invalid.data.text], ['EVIDENCE_CURSOR_INVALID', true, undefined]);
    assert.equal(model.c.usage.ordinary, charged);
    const length = [...text].length;
    const expectedPages = Math.max(1, Math.ceil(length / savedPageCodePoints));
    const pages: { id: string; cursor: string | undefined; text: string }[] = [];
    let cursor: string | undefined;
    let end = 0;

    for (let index = 0; index < expectedPages; index++) {
      const { id, result } = readPage(model, pageAction(selected, cursor));
      const chunk = result.data.text;
      assert.equal(result.code, 'EVIDENCE_PAGE');
      assert(typeof chunk === 'string');
      // In Unicode regex mode a valid surrogate pair is consumed as a single scalar.
      assert(!/[\uD800-\uDFFF]/u.test(chunk), 'A page must not end or begin with a split surrogate pair');
      assert.equal(result.data.offset, end);
      const width = [...chunk].length;
      assert(width <= savedPageCodePoints);
      end += width;
      assert.equal(result.data.end, end);
      pages.push({ id, cursor, text: chunk });
      if (index + 1 === expectedPages) assert.equal(result.data.nextCursor, null);
      else cursor = issuedCursor(result);
      const replay = pages[repeats[index % repeats.length]! % pages.length]!;
      const repeated = readPage(model, pageAction(selected, replay.cursor)).result;
      const saved = model.c.intents.find(work => work.id === model.work.id)!.localOperations!.find(op => op.id === replay.id)!.result!;
      assert(saved.ok);
      assert.equal(saved.data.text, replay.text);
      assert.deepEqual([repeated.code, repeated.data.pageOperationId, repeated.data.nextUnreadCursor, repeated.data.text,
        repeated.data.offset, repeated.data.capturedContentHash],
      ['EVIDENCE_PAGE_ALREADY_READ', replay.id, result.data.nextCursor, undefined, saved.data.offset, saved.data.capturedContentHash]);
      const forged = readPage(model, pageAction(selected, 'f'.repeat(64) + ':4000')).result;
      assert.deepEqual([forged.code, forged.data.nextUnreadCursor, forged.data.text],
        [index + 1 === expectedPages ? 'EVIDENCE_READ_COMPLETE' : 'EVIDENCE_CURSOR_INVALID', result.data.nextCursor, undefined]);
      assert.equal(model.c.usage.ordinary - charged, index + 1);
    }

    assert.equal(pages.map(page => page.text).join(''), text);
    assert.equal(end, length);
    assert.equal(model.c.usage.ordinary - charged, expectedPages);

    assert.equal(model.c.usage.retries, 0);
  }), { seed: preservationSeed, numRuns });
}, 300_000);

it('[BT_L186] 游标只查读签发时的输出流和正文快照', async () => {
  await fc.assert(fc.asyncProperty(stream, surroundingText, fc.integer({ min: 1, max: 32 }), async (selected, characters, extra) => {
    await setImmediate();
    const prefix = boundaryDocument(savedPageCodePoints + extra, characters);
    const original = `${prefix}甲`, changed = `${prefix}乙`;
    const other = selected === 'stdout' ? 'stderr' : 'stdout';
    const issuingWork = capture(original, original);
    capture(original, original, issuingWork, 'other');
    const changedSnapshot = capture(changed, changed);
    const cursor = issuedCursor(readPage(issuingWork, pageAction(selected)).result);
    const otherStreamCursor = issuedCursor(readPage(issuingWork, pageAction(other)).result);
    const changedSnapshotCursor = issuedCursor(readPage(changedSnapshot, pageAction(selected)).result);

    const charged = issuingWork.c.usage.ordinary;
    for (const result of [
      readPage(issuingWork, { ...pageAction(selected, cursor), sourceOperationId: 'other' }).result,
      readPage(issuingWork, pageAction(other, cursor)).result,
      inspectPage(changedSnapshot, pageAction(selected, cursor)),
    ]) {
      assert.equal(result.code, 'EVIDENCE_CURSOR_INVALID');
      assert.equal(result.data.text, undefined);
    }
    assert.equal(issuingWork.c.usage.ordinary, charged);
    assert.equal(inspectPage(issuingWork, pageAction(selected, cursor)).code, 'EVIDENCE_PAGE');
    assert.equal(inspectPage(issuingWork, pageAction(other, otherStreamCursor)).code, 'EVIDENCE_PAGE');
    const changedPage = inspectPage(changedSnapshot, pageAction(selected, changedSnapshotCursor));
    assert.equal(changedPage.code, 'EVIDENCE_PAGE');
    assert.equal((changedPage.data.text as string).at(-1), '乙');
  }), { seed: cursorBindingSeed, numRuns });
}, 240_000);
