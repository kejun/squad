import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import type { LocalAction } from './local-operation.js';
import { digest, LocalToolError, within } from './local-skills.js';
import type { WorkspaceTextSnapshot } from './task/evidence.js';

const maxFileBytes = 64 * 1024;
const maxSavedJsonChars = 72_000;
type WorkspaceTextRead = Extract<LocalAction, { type: 'readWorkspaceText' }>;

function protectedPath(path: string): boolean {
  return path.split(sep).some(part => {
    const name = part.toLowerCase();
    return ['.git', '.home', '.squad-local', '.env'].includes(name) || name.startsWith('.env.') || /\.sqlite3?(?:-|$)/.test(name);
  });
}

function sameFile(first: BigIntStats, second: BigIntStats): boolean {
  return second.isFile() && second.nlink === 1n && first.dev === second.dev && first.ino === second.ino
    && first.size === second.size && first.mtimeNs === second.mtimeNs && first.ctimeNs === second.ctimeNs;
}

function redactText(text: string, secrets: readonly string[]): string {
  let edges: Int32Array | undefined;
  for (const secret of new Set(secrets.filter(Boolean))) {
    // A match can overlap another credential. Compute intervals against the original text.
    for (let from = text.indexOf(secret); from >= 0; from = text.indexOf(secret, from + 1)) {
      edges ??= new Int32Array(text.length + 1);
      const to = from + secret.length;
      const first = text.charCodeAt(from), last = text.charCodeAt(to - 1);
      const start = first >= 0xdc00 && first <= 0xdfff ? Math.max(0, from - 1) : from;
      const end = last >= 0xd800 && last <= 0xdbff ? Math.min(text.length, to + 1) : to;
      edges[start] = edges[start]! + 1;
      edges[end] = edges[end]! - 1;
    }
  }
  if (!edges) return text;
  const chunks: string[] = [];
  let offset = 0, matching = 0;
  for (let index = 0; index < edges.length; index++) {
    const previous = matching;
    matching += edges[index]!;
    if ((matching === 0) === (previous === 0)) continue;
    const slice = text.slice(offset, index);
    chunks.push(previous === 0 ? slice : '*'.repeat(Array.from(slice).length));
    offset = index;
  }
  return chunks.join('') + text.slice(offset);
}

function boundedEnd(points: readonly string[], start: number, end: number): number {
  if (JSON.stringify(points.slice(start, end).join('')).length <= maxSavedJsonChars) return end;
  let size = 2;
  for (let index = start; index < end; index++) {
    size += JSON.stringify(points[index]).length - 2;
    if (size > maxSavedJsonChars) return index;
  }
  return end;
}

/** Freeze a bounded regular file under the leased runtime workspace. */
export async function freezeWorkspaceText(root: string, namespace: string, read: WorkspaceTextRead, secrets: readonly string[],
  signal: AbortSignal): Promise<{ stdout: string; workspaceText: WorkspaceTextSnapshot }> {
  signal.throwIfAborted();
  const requested = resolve(root, read.path);
  if (!within(root, requested) || protectedPath(relative(root, requested))) throw new LocalToolError('WORKSPACE_TEXT_PATH_FORBIDDEN');
  if (await realpath(root) !== root) throw new LocalToolError('WORKSPACE_TEXT_PATH_FORBIDDEN');
  const file = await realpath(requested);
  const path = relative(root, file);
  if (!within(root, file) || protectedPath(path)) throw new LocalToolError('WORKSPACE_TEXT_PATH_FORBIDDEN');
  const checked = await lstat(file, { bigint: true });
  if (!checked.isFile()) throw new LocalToolError('WORKSPACE_TEXT_UNAVAILABLE');
  if (checked.nlink !== 1n) throw new LocalToolError('WORKSPACE_TEXT_PATH_FORBIDDEN');
  if (checked.size > maxFileBytes) throw new LocalToolError('WORKSPACE_TEXT_TOO_LARGE');

  const bytes = Buffer.alloc(Number(checked.size) + 1);
  signal.throwIfAborted();
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(checked, await handle.stat({ bigint: true }))) throw new LocalToolError('WORKSPACE_TEXT_CHANGED');
    let length = 0;
    while (length < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== Number(checked.size) || !sameFile(checked, await handle.stat({ bigint: true }))
      || await realpath(root) !== root || await realpath(requested) !== file || !sameFile(checked, await lstat(file, { bigint: true }))) {
      throw new LocalToolError('WORKSPACE_TEXT_CHANGED');
    }
  } finally {
    await handle.close();
  }
  signal.throwIfAborted();

  const content = bytes.subarray(0, bytes.length - 1);
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content); }
  catch { throw new LocalToolError('WORKSPACE_TEXT_NOT_UTF8'); }
  if (text.includes('\0')) throw new LocalToolError('WORKSPACE_TEXT_NOT_UTF8');
  const points = Array.from(redactText(text, secrets));
  const totalCodePoints = points.length;
  const start = Math.min(read.start ?? 0, totalCodePoints);
  const end = boundedEnd(points, start, Math.min(read.end ?? totalCodePoints, totalCodePoints));
  return {
    stdout: points.slice(start, end).join(''),
    workspaceText: { sourceId: digest(JSON.stringify([namespace, root, path])), sourceVersion: digest(content),
      path: redactText(path.split(sep).join('/'), secrets), start, end, totalCodePoints, sourceComplete: start === 0 && end === totalCodePoints,
      atSourceEnd: end === totalCodePoints, nextStart: end > start && end < totalCodePoints ? end : null },
  };
}
