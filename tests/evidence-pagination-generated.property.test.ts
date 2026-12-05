import assert from 'node:assert/strict';
import fc from 'fast-check';
import { it } from 'vitest';
import { readSavedEvidence } from '../src/evidence-reader.js';
import type { LocalAction, LocalToolResult } from '../src/local-operation.js';
import { savedPageCodePoints } from '../src/saved-page.js';
import { requestPageOperation, settlePageOperation } from './evidence-pagination-model-fixture.js';
import { LocalModel } from './local-model-fixture.js';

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

function capture(stdout: string, stderr: string): LocalModel {
  const model = new LocalModel();
  const action: LocalAction = { type: 'runCli', executable: 'node', args: ['read.js'] };
  assert(requestPageOperation(model, action, sourceOperationId).ok);
  settlePageOperation(model, sourceOperationId, { ok: true, code: 'succeeded', data: { stdout, stderr, truncated: false } });
  return model;
}

function pageAction(stream: Stream, cursor?: string): ReadEvidence {
  return { type: 'readEvidence', sourceOperationId, stream, ...(cursor === undefined ? {} : { cursor }) };
}

function inspectPage(model: LocalModel, action: ReadEvidence): LocalToolResult {
  const work = model.c.intents.find(item => item.id === model.work.id)!;
  return readSavedEvidence(model.c, work, action);
}

function readPage(model: LocalModel, stream: Stream, cursor?: string) {
  const action = pageAction(stream, cursor);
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

it('[BT_L126] 分页保留 Unicode 原文和连续覆盖，旧页重读不重复扣额', () => {
  const shortDocument = fc.array(fc.oneof(unicodeScalar, fc.constantFrom('\r\n', 'e\u0301', '🛰')), { maxLength: 16 })
    .map(tokens => tokens.join(''));
  const longDocument = fc.tuple(boundaryLength, surroundingText).map(([length, characters]) => boundaryDocument(length, characters));
  const document = fc.oneof({ withCrossShrink: true }, shortDocument, longDocument);
  fc.assert(fc.property(stream, document, fc.nat(15), (selected, text, repeatIndex) => {
    const other = '另一输出流';
    const model = selected === 'stdout' ? capture(text, other) : capture(other, text);
    const charged = model.c.usage.ordinary;
    const length = [...text].length;
    const expectedPages = Math.max(1, Math.ceil(length / savedPageCodePoints));
    const pages: { id: string; cursor: string | undefined; text: string }[] = [];
    let cursor: string | undefined;
    let end = 0;

    for (let index = 0; index < expectedPages; index++) {
      const { id, result } = readPage(model, selected, cursor);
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
    }

    assert.equal(pages.map(page => page.text).join(''), text);
    assert.equal(end, length);
    assert.equal(model.c.usage.ordinary - charged, expectedPages);

    const replay = pages[repeatIndex % pages.length]!;
    const { result } = readPage(model, selected, replay.cursor);
    assert.deepEqual([result.code, result.data.pageOperationId, result.data.nextUnreadCursor, result.data.text],
      ['EVIDENCE_PAGE_ALREADY_READ', replay.id, null, undefined]);
    assert.equal(model.c.usage.ordinary - charged, expectedPages);
  }), { seed: preservationSeed, numRuns: 22 });
});

it('[BT_L186] 游标只查读签发时的输出流和正文快照', () => {
  fc.assert(fc.property(stream, surroundingText, fc.integer({ min: 1, max: 32 }), (selected, characters, extra) => {
    const prefix = boundaryDocument(savedPageCodePoints + extra, characters);
    const original = `${prefix}甲`, changed = `${prefix}乙`;
    const other = selected === 'stdout' ? 'stderr' : 'stdout';
    const issuingWork = capture(original, original);
    const changedSnapshot = capture(changed, changed);
    const cursor = issuedCursor(readPage(issuingWork, selected).result);
    const otherStreamCursor = issuedCursor(readPage(issuingWork, other).result);
    const changedSnapshotCursor = issuedCursor(readPage(changedSnapshot, selected).result);

    for (const result of [inspectPage(issuingWork, pageAction(other, cursor)), inspectPage(changedSnapshot, pageAction(selected, cursor))]) {
      assert.equal(result.code, 'EVIDENCE_CURSOR_INVALID');
      assert.equal(result.data.text, undefined);
    }
    assert.equal(inspectPage(issuingWork, pageAction(selected, cursor)).code, 'EVIDENCE_PAGE');
    assert.equal(inspectPage(issuingWork, pageAction(other, otherStreamCursor)).code, 'EVIDENCE_PAGE');
    const changedPage = inspectPage(changedSnapshot, pageAction(selected, changedSnapshotCursor));
    assert.equal(changedPage.code, 'EVIDENCE_PAGE');
    assert.equal((changedPage.data.text as string).at(-1), '乙');
  }), { seed: cursorBindingSeed, numRuns: 20 });
});
