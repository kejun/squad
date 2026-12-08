import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runNode } from './check-runner.mjs';
import { buildEnvironment, captureSource, recordBuild } from '../.agents/skills/verify-squad/scripts/build-proof.mjs';

export async function build({ webOnly = false } = {}) {
  rmSync('dist/web/build-proof.json', { force: true });
  const before = captureSource();
  const env = buildEnvironment();
  const commands = [
    ['node_modules/typescript/bin/tsc', '-p', 'web/tsconfig.json'],
    ['node_modules/vite/bin/vite.js', 'build', '--config', 'web/vite.config.ts'],
  ];
  if (!webOnly) commands.unshift(['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json']);
  for (const args of commands) {
    const result = await runNode(args, { env, idleTimeout: 90_000, maxDuration: 90_000 });
    if (result.status !== 0) return result.status;
  }
  recordBuild(process.cwd(), before);
  return 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && args[0] === '--web-only'), 'Usage: node scripts/build.mjs [--web-only]');
  process.exitCode = await build({ webOnly: args.length === 1 });
}
