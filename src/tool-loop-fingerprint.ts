import { createHash } from 'node:crypto';
import type { ToolLoopObservation } from './task/tool-loop.js';

const maxCanonicalUnits = 2 * 1024 * 1024;
const maxCanonicalNodes = 16_384;
const maxTextUnits = 12_000;
const featureLimit = 64;

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const prototype = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) return value as Record<string, unknown>;
}

/** Hash complete JSON values within a bounded traversal. Oversized values never become prefix matches. */
function canonicalDigest(value: unknown): string | undefined {
  const hash = createHash('sha256');
  let units = maxCanonicalUnits, nodes = maxCanonicalNodes;
  function addString(text: string): boolean {
    units -= text.length;
    if (units < 0) return false;
    hash.update(JSON.stringify(text));
    return true;
  }
  function visit(item: unknown, depth: number): boolean {
    if (--nodes < 0 || depth > 24) return false;
    if (typeof item === 'string') return addString(item);
    if (item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) {
      hash.update(Object.is(item, -0) ? '-0' : JSON.stringify(item));
      return true;
    }
    if (Array.isArray(item)) {
      if (item.length > nodes) return false;
      hash.update('[');
      for (let index = 0; index < item.length; index++) {
        if (index) hash.update(',');
        if (!visit(item[index] ?? null, depth + 1)) return false;
      }
      hash.update(']');
      return true;
    }
    const object = record(item);
    if (!object) return false;
    const keys = Object.keys(object);
    if (keys.length > nodes) return false;
    hash.update('{');
    let previous = false;
    for (const key of keys.sort()) {
      if (object[key] === undefined) continue;
      if (previous) hash.update(',');
      if (!addString(key)) return false;
      hash.update(':');
      if (!visit(object[key], depth + 1)) return false;
      previous = true;
    }
    hash.update('}');
    return true;
  }
  return visit(value, 0) ? hash.digest('hex') : undefined;
}

/** Callers supply the final host-resolved route and its effective parameters. */
export function toolLoopInputKey(tool: string, input: unknown, scope?: unknown): string | undefined {
  if (!tool.trim() || tool.length > 1024) return;
  return canonicalDigest(['tool-input/v1', tool, input, scope ?? null]);
}

interface OutputOptions {
  kind?: 'local' | 'webFetch' | 'webSearch' | 'skillSearch' | 'checkSource';
  context?: unknown;
  useful?: boolean;
  progress?: boolean;
}

interface OutputParts {
  value: unknown;
  useful: boolean;
  prose?: { context: unknown; texts: string[] };
}

const textPresent = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

function localParts(value: Record<string, unknown>): OutputParts {
  const data = record(value.data);
  if (!data) return { value, useful: false };
  const { logId, sessionId, logBytes, processRecorded, ...saved } = data;
  const hasCliStreams = typeof data.stdout === 'string' && typeof data.stderr === 'string';
  if (hasCliStreams) {
    // The host already supplied the invocation and transport details to the request ledger.
    delete saved.invocation;
    delete saved.capturedEvidence;
  }
  const normalized = { ...value, data: saved };
  const textField = textPresent(saved.stdout) ? 'stdout' : textPresent(saved.stderr) ? 'stderr' : 'text';
  const { [textField]: text, ...facts } = saved;
  const bodyExpected = hasCliStreams || ['stdout', 'stderr', 'text'].some(key => typeof saved[key] === 'string');
  const noBody = value.code === 'EVIDENCE_PAGE_ALREADY_READ' || value.code === 'WORKSPACE_TEXT_END';
  const useful = value.ok === true && !noBody && (bodyExpected ? textPresent(text) : Object.keys(saved).length > 0);
  return { value: normalized, useful, ...(textPresent(text) ? { prose: {
    context: [{ ...normalized, data: facts }, textField], texts: [text],
  } } : {}) };
}

function searchParts(value: Record<string, unknown>): OutputParts {
  const { metadata, query: _query, ...body } = value;
  // These fields are the transport's correlation, latency and echo of the input, not search results.
  const { requestId, latencyMs, query, ...metadataFacts } = record(metadata) ?? {};
  const normalized = { ...body, ...(Object.keys(metadataFacts).length ? { metadata: metadataFacts } : {}) };
  if (!Array.isArray(value.items) || value.items.length > maxCanonicalNodes) return { value: normalized, useful: false };
  const texts: string[] = [];
  const items = value.items.map(item => {
    const entry = record(item);
    if (!entry || !textPresent(entry.description)) return item;
    const { description, ...facts } = entry;
    texts.push(description);
    return { ...facts, description: texts.length };
  });
  return { value: normalized, useful: items.length > 0,
    ...(texts.length ? { prose: { context: { ...normalized, items }, texts } } : {}) };
}

function outputParts(value: unknown, kind: OutputOptions['kind']): OutputParts {
  const object = record(value);
  if (object && (kind === 'local' || kind === 'checkSource')) return localParts(object);
  if (object && kind === 'webSearch') return searchParts(object);
  if (object && kind === 'webFetch') {
    const { content, ...facts } = object;
    return { value, useful: textPresent(content), ...(textPresent(content) ? { prose: { context: facts, texts: [content] } } : {}) };
  }
  if (textPresent(value)) return { value, useful: true, prose: { context: null, texts: [value] } };
  return { value, useful: Array.isArray(value) ? value.length > 0 : !!object && Object.keys(object).length > 0 };
}

// Only ordinary prose participates in approximate matching. Ordered JSON, tables, code and
// enumerated output always retain their exact structure.
const structuredText = /^[ \t]*(?:```|~~~|[-*+•][ \t]+|\d{1,6}[.)、][ \t]+|\||#)|[\u0000-\u0008\u000b-\u001f]/m;
const tableRow = /[,;\t|]/;
const criticalToken = /https?:\/\/[^\s<>"']+|(?:[A-Za-z0-9]+[_-])+[A-Za-z0-9_-]+|[+\-−±]?(?:[$€¥￥£])?\p{N}+(?:[.,:/]\p{N}+)*(?:[eE][+\-−]?\p{N}+)?(?:[%％]|[A-Za-z]{1,4}\b)?|\b(?:no|not|never|without|true|false|none|null|approved?|approval|allowed?|denied?|denial|deny|rejected?|refused?|failed?|success(?:ful)?|missing|passed?|removed?|deleted?|cancel(?:led|ed)?|enabled?|disabled?)\b|\b[A-Z][A-Za-z0-9_]*\b|不|未|无|否|拒绝|拒批|允许|批准|通过|禁止|失败|成功|取消|删除|缺少|开启|关闭|[!?！？]/gu;
const wrappedCjk = /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。！？；：「」『』（）《》])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。！？；：「」『』（）《》])/gu;

function proseFeatures(texts: readonly string[], context: unknown): ToolLoopObservation['similarity'] {
  let left = maxTextUnits;
  const facts: { critical: string[]; words: string }[] = [];
  const histogram = new Map<number, number>();
  for (const text of texts) {
    left -= text.length;
    if (left < 0 || ['[', '{', '<'].includes(text.trimStart()[0] ?? '') || structuredText.test(text)
      || text.trim().split('\n').filter(line => tableRow.test(line)).length > 1) return;
    const normalized = text.normalize('NFC');
    const points = Array.from(normalized.replace(/\s+/gu, ' ').trim());
    if (points.length < 12) return;
    // Keep the answer boundary in "No, more work is needed". Without it, the same
    // words can say that no more work is needed. Other clause punctuation may vary.
    const words = normalized.replace(/\b(no)\s*([.,])(?=\s|$)|[.,](?=\s|$)/giu,
      (_match, answer: string | undefined, boundary: string) => answer ? answer + boundary : '',
    ).replace(wrappedCjk, '').replace(/\s+/gu, ' ').trim();
    facts.push({ critical: [...normalized.matchAll(criticalToken)].map(match => match[0]), words });
    for (let index = 2; index < points.length; index++) {
      let feature = 0x811c9dc5;
      for (let step = index - 2; step <= index; step++)
        feature = Math.imul(feature ^ points[step]!.codePointAt(0)!, 0x01000193);
      const id = feature >>> 0;
      histogram.set(id, (histogram.get(id) ?? 0) + 1);
    }
  }
  const factsDigest = canonicalDigest([context, facts]);
  if (!factsDigest || !histogram.size) return;
  const vector = [...histogram].sort(([id, count], [otherId, otherCount]) => otherCount - count || id - otherId)
    .slice(0, featureLimit).sort(([id], [otherId]) => id - otherId);
  return { facts: factsDigest, vector };
}

/** Persist only normalized hashes and bounded features. Progress comes from a separate host proof. */
export function toolLoopOutput(value: unknown, options: OutputOptions = {}): ToolLoopObservation | undefined {
  const parts = outputParts(value, options.kind);
  const context = [options.kind ?? null, options.context ?? null];
  const digest = canonicalDigest(['tool-output/v1', context, parts.value]);
  if (!digest) return;
  const useful = options.useful ?? parts.useful;
  const similarity = useful && parts.prose ? proseFeatures(parts.prose.texts, [context, parts.prose.context]) : undefined;
  return { digest, useful, ...(similarity ? { similarity } : {}), ...(options.progress === true ? { progress: true } : {}) };
}
