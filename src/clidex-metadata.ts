import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { z } from 'zod';

export interface CliClidexUsage {
  description: string;
  alias?: string;
  generated: string;
  sourceSha256: string;
  examples?: { description: string; command: string }[];
}

interface InstallationIdentity { npm?: string; homebrew?: string; dpkgHomepage?: string }

const command = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/);
const text = (max: number) => z.string().max(max).refine(value => !!value.trim() && !/[\x00-\x1f\x7f]/.test(value));
const generated = text(64);
const sourceSha256 = z.string().regex(/^[a-f0-9]{64}$/);
const usageExample = z.strictObject({ description: text(256), command: text(512) });
const usage = z.strictObject({ description: text(512), alias: command.optional(), generated, sourceSha256,
  examples: z.array(usageExample).max(3).optional() });
const tool = z.strictObject({
  name: text(128), command, description: text(2048),
  packages: z.strictObject({ npm: text(256).optional(), homebrew: text(256).optional() }).optional(),
  urls: z.array(text(2048)).max(8).optional(),
  examples: z.array(z.strictObject({ description: text(2048), command: text(4096) })).max(3).optional(),
});
const snapshot = z.strictObject({ version: z.literal(1), generated, sourceSha256, tools: z.array(tool).max(20_000) });

export function validClidexUsage(value: unknown): value is CliClidexUsage {
  return usage.safeParse(value).success;
}

function projectUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    url.hash = '';
    return `${url.origin}${url.pathname.replace(/\/+$/u, '')}${url.search}`;
  } catch { return undefined; }
}

class ClidexIndex {
  private readonly byCommand = new Map<string, z.infer<typeof tool>[]>();
  constructor(private readonly data: z.infer<typeof snapshot>) {
    for (const metadata of data.tools) {
      const matches = this.byCommand.get(metadata.command) ?? [];
      if (!matches.length) this.byCommand.set(metadata.command, matches);
      matches.push(metadata);
    }
  }

  match(name: string, identity: InstallationIdentity): CliClidexUsage | undefined {
    const homepage = identity.dpkgHomepage && projectUrl(identity.dpkgHomepage);
    const matches = this.byCommand.get(name)?.filter(metadata =>
      !!identity.npm && metadata.packages?.npm === identity.npm
      || !!identity.homebrew && metadata.packages?.homebrew === identity.homebrew
      || !!homepage && metadata.urls?.some(url => projectUrl(url) === homepage)) ?? [];
    if (matches.length !== 1) return;
    const metadata = matches[0]!;
    const examples = metadata.examples?.filter(example => usageExample.safeParse(example).success);
    return { description: metadata.description.slice(0, 512), generated: this.data.generated, sourceSha256: this.data.sourceSha256,
      ...(metadata.name !== name && command.safeParse(metadata.name).success ? { alias: metadata.name } : {}),
      ...(examples?.length ? { examples } : {}) };
  }
}

function parseSnapshot(value: unknown): ClidexIndex | undefined {
  const parsed = snapshot.safeParse(value);
  return parsed.success ? new ClidexIndex(parsed.data) : undefined;
}

let bundledIndex: Promise<ClidexIndex | undefined> | undefined;

/** Both inputs are local observations. An unavailable snapshot leaves ordinary catalog discovery usable. */
export async function loadClidexIndex(file?: string): Promise<ClidexIndex | undefined> {
  if (file === undefined) return bundledIndex ??= import('./clidex-index.json', { with: { type: 'json' } })
    .then(module => parseSnapshot(module.default)).catch(() => undefined);
  const maxBytes = 8 * 1024 * 1024;
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > maxBytes) return;
      const content = Buffer.allocUnsafe(maxBytes + 1);
      let length = 0;
      while (length < content.length) {
        const { bytesRead } = await handle.read(content, length, content.length - length);
        if (!bytesRead) return parseSnapshot(JSON.parse(content.toString('utf8', 0, length)) as unknown);
        length += bytesRead;
      }
    } finally {
      await handle.close();
    }
  } catch { return undefined; }
}
