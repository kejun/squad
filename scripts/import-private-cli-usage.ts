import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cliSearchPath, resolveExecutable } from '../src/local-cli.js';
import { preparePrivateCliUsageImport } from '../src/private-cli-usage.js';

try {
  const [input, output, ...extra] = process.argv.slice(2);
  if (!input || !output || extra.length) {
    throw new Error('Usage: node --import tsx scripts/import-private-cli-usage.ts <approved-json> <output>');
  }
  const prepared = await preparePrivateCliUsageImport(input, (command, execution) => resolveExecutable(command, { PATH: cliSearchPath(execution) }));
  const destination = resolve(output);
  const temporary = `${destination}.private-cli-${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, prepared.content, { flag: 'wx', mode: 0o600 });
    await rename(temporary, destination);
  } finally { await rm(temporary, { force: true }); }
  console.log(`Imported ${prepared.entries} private CLI usage entr${prepared.entries === 1 ? 'y' : 'ies'}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
