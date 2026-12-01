import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';

const pinnedSource = {
  version: 1,
  generated: '2026-11-30T18:59:27Z',
  sha256: 'de55edb4d76979dfb917e6dc8d402546552cf0ba033184a440a3ea3bbeb06e45',
};
const bundledIndex = new URL('../src/clidex-index.json', import.meta.url);

function text(value, maxLength) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) return;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
}

function projectUrl(value) {
  const input = text(value, 2048);
  if (!input) return;
  const url = URL.parse(input);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return;
  return url.origin + url.pathname.replace(/\/+$/, '') + url.search;
}

function projectRow(tool) {
  const name = text(tool.name, 64);
  const command = tool.binary ?? name;
  const description = text(tool.desc, 512);
  if (!name || typeof command !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(command) || !description) return;

  const homebrew = /^brew install ([A-Za-z0-9][A-Za-z0-9._+@-]{0,127})$/.exec(tool.install?.brew)?.[1];
  const npm = /^npm install -g ((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)$/.exec(tool.install?.npm)?.[1];
  const urls = [...new Set([projectUrl(tool.links?.repo), projectUrl(tool.links?.homepage)].filter(Boolean))];
  if (!homebrew && !npm && urls.length === 0) return;

  const examples = (Array.isArray(tool.examples) ? tool.examples : []).flatMap(example => {
    const note = text(example?.description, 256);
    const usage = text(example?.command, 512);
    return note && usage ? [{ description: note, command: usage }] : [];
  }).slice(0, 3);
  return {
    name, command, description,
    ...(homebrew || npm ? { packages: { ...(homebrew ? { homebrew } : {}), ...(npm ? { npm } : {}) } } : {}),
    ...(urls.length ? { urls } : {}),
    ...(examples.length ? { examples } : {}),
  };
}

function buildIndex(sourcePath, check) {
  const source = readFileSync(sourcePath);
  const sourceSha256 = createHash('sha256').update(source).digest('hex');
  if (sourceSha256 !== pinnedSource.sha256) throw new Error(`Clidex index SHA-256 mismatch: expected ${pinnedSource.sha256}, found ${sourceSha256}`);
  const upstream = parse(source.toString('utf8'), { maxAliasCount: 0 });
  if (upstream?.version !== pinnedSource.version || upstream.generated !== pinnedSource.generated || !Array.isArray(upstream.tools)) {
    throw new Error('Unexpected Clidex index format or generation');
  }

  // Preserve distinct package identities when different catalog rows share a command.
  const projected = upstream.tools.map(projectRow).filter(Boolean);
  const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;
  projected.sort((a, b) => compare(a.command, b.command) || compare(a.name, b.name));
  const rows = [...new Set(projected.map(row => `    ${JSON.stringify(row)}`))];
  if (!rows.length) throw new Error('Clidex projection is empty');
  const header = JSON.stringify({ version: pinnedSource.version, generated: pinnedSource.generated, sourceSha256 }, null, 2);
  const output = `${header.slice(0, -2)},\n  "tools": [\n${rows.join(',\n')}\n  ]\n}\n`;
  if (check) {
    if (readFileSync(bundledIndex, 'utf8') !== output) throw new Error('Bundled Clidex index differs from the pinned projection');
  } else {
    const temporary = new URL(`./.clidex-index-${randomUUID()}.tmp`, bundledIndex);
    try {
      writeFileSync(temporary, output, { flag: 'wx' });
      renameSync(temporary, bundledIndex);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  console.log(`${rows.length} Clidex entries, ${Buffer.byteLength(output)} bytes${check ? ', verified' : ''}`);
}

try {
  const [sourcePath, check, ...extra] = process.argv.slice(2);
  if (!sourcePath || (check !== undefined && check !== '--check') || extra.length) {
    throw new Error('Usage: node scripts/import-clidex-index.mjs <upstream-index.yaml> [--check]');
  }
  buildIndex(sourcePath, check === '--check');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
