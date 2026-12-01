import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { access, lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';

const maxRows = 64;
const maxIndexBytes = 256 * 1024;
const maxExecutableBytes = 16n * 1024n * 1024n;
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const singleLineControls = /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u;
const multilineControls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uD800-\uDFFF]/u;
const text = (maxBytes: number, controls = singleLineControls) => z.string()
  .refine(value => !!value.trim() && !controls.test(value) && Buffer.byteLength(value) <= maxBytes);
const usage = z.strictObject({
  description: text(512),
  aliases: z.array(text(64)).max(8).optional(),
  examples: z.array(z.strictObject({ description: text(256), command: text(512) })).max(3).optional(),
  help: text(4_096, multilineControls).optional(),
});
const installation = z.strictObject({
  command: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/),
  execution: z.enum(['host', 'sandbox']),
  realPath: text(4096).refine(isAbsolute),
});
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const row = z.strictObject({ ...installation.shape, sha256, ...usage.shape });
const indexSchema = z.strictObject({ version: z.literal(1), entries: z.array(row).max(maxRows) });
const draftSchema = z.strictObject({
  version: z.literal(1), entries: z.array(row.extend({ sha256: sha256.optional() })).max(maxRows),
});

type Installation = z.infer<typeof installation>;
type UsageRow = z.infer<typeof row>;
export type PrivateCliUsage = z.infer<typeof usage>;
export type PrivateCliUsageIndex = ReadonlyMap<string, UsageRow>;

const key = ({ command, execution }: Installation) => `${execution}:${command}`;
const stamp = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.size}:${info.ctimeNs}:${info.mtimeNs}`;
const uniqueInstallations = (rows: readonly Installation[]) => new Set(rows.map(key)).size === rows.length;

export function validPrivateCliUsage(value: unknown): value is PrivateCliUsage {
  return usage.safeParse(value).success;
}

async function readDocument(file: string): Promise<unknown> {
  try {
    const handle = await open(file, readFlags);
    try {
      const start = await handle.stat({ bigint: true });
      if (!start.isFile() || start.size > BigInt(maxIndexBytes)) return;
      const content = Buffer.allocUnsafe(Number(start.size) + 1);
      let length = 0;
      while (length < content.length) {
        const { bytesRead } = await handle.read(content, length, content.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== Number(start.size) || stamp(await handle.stat({ bigint: true })) !== stamp(start)) return;
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content.subarray(0, length))) as unknown;
    } finally { await handle.close(); }
  } catch { return undefined; }
}

export async function loadPrivateCliUsage(file?: string): Promise<PrivateCliUsageIndex | undefined> {
  if (!file) return;
  const parsed = indexSchema.safeParse(await readDocument(file));
  if (!parsed.success || !uniqueInstallations(parsed.data.entries)) return;
  return new Map(parsed.data.entries.map(entry => [key(entry), entry] as const));
}

async function hashExecutable(handle: FileHandle, byteLength: number): Promise<string | undefined> {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  for (let offset = 0; offset < byteLength;) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, byteLength - offset), offset);
    if (!bytesRead) return;
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest('hex');
}

// Only exact installations need a digest. Share bounded reads across refreshes and environment variants.
const fingerprints = new Map<string, { version: string; digest: Promise<string | undefined> }>();

async function executableSha256(path: string): Promise<string | undefined> {
  try {
    if (await realpath(path) !== path) return;
    await access(path, constants.X_OK);
    const handle = await open(path, readFlags);
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.size > maxExecutableBytes) return;
      const version = stamp(before);
      let fingerprint = fingerprints.get(path);
      if (fingerprint?.version !== version) {
        if (fingerprints.size >= maxRows) fingerprints.delete(fingerprints.keys().next().value!);
        fingerprint = { version, digest: hashExecutable(handle, Number(before.size)).catch(() => undefined) };
        fingerprints.set(path, fingerprint);
      }
      const digest = await fingerprint.digest;
      const current = await lstat(path, { bigint: true });
      if (digest === undefined || !current.isFile() || stamp(current) !== version || await realpath(path) !== path) {
        if (fingerprints.get(path) === fingerprint) fingerprints.delete(path);
        return;
      }
      return digest;
    } finally { await handle.close(); }
  } catch { return undefined; }
}

export async function matchPrivateCliUsage(index: PrivateCliUsageIndex | undefined, observed: Installation): Promise<PrivateCliUsage | undefined> {
  const entry = index?.get(key(observed));
  if (!entry || observed.realPath !== entry.realPath || await executableSha256(observed.realPath) !== entry.sha256) return;
  const { command: _command, execution: _execution, realPath: _realPath, sha256: _sha256, ...metadata } = entry;
  return metadata;
}

/** Convert approved data to a bound snapshot. The caller observes the selected executable without starting it. */
export async function preparePrivateCliUsageImport(file: string,
  observe: (command: string, execution: Installation['execution']) => Promise<string>,
): Promise<{ content: string; entries: number }> {
  const parsed = draftSchema.safeParse(await readDocument(file));
  if (!parsed.success || !uniqueInstallations(parsed.data.entries)) throw new Error('Invalid private CLI usage document');
  const entries: UsageRow[] = [];
  for (const draft of parsed.data.entries) {
    const resolved = await observe(draft.command, draft.execution).catch(() => undefined);
    if (resolved !== draft.realPath) throw new Error(`Selected installation does not match row ${entries.length + 1}`);
    const actual = await executableSha256(resolved);
    if (actual === undefined || draft.sha256 !== undefined && draft.sha256 !== actual)
      throw new Error(`Executable fingerprint could not be verified for row ${entries.length + 1}`);
    entries.push({ ...draft, sha256: actual });
  }
  const content = JSON.stringify({ version: 1, entries }) + '\n';
  if (Buffer.byteLength(content) > maxIndexBytes) throw new Error('Private CLI usage output exceeds 256 KiB');
  return { content, entries: entries.length };
}
