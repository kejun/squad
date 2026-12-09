import { existsSync, rmSync } from 'node:fs';
import { runNode } from './check-runner.mjs';
import { runTests } from './test.mjs';

for (const args of [
  ['scripts/check-domain-dependencies.mjs'],
  ['--test', 'scripts/check-domain-dependencies.test.mjs', 'scripts/migrate-partition-resources.test.mjs'],
  ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'],
  ['node_modules/typescript/bin/tsc', '-p', 'web/tsconfig.json'],
  ['node_modules/typescript/bin/tsc', '-p', 'tests/tsconfig.json'],
]) {
  const result = await runNode(args, { idleTimeout: 90000, maxDuration: 90000 });
  if (result.status !== 0) process.exit(result.status);
}
const cucumberReport = 'test-results/cucumber.ndjson';
rmSync(cucumberReport, { force: true });
const status = await runTests();
if (status !== 0 && !existsSync(cucumberReport)) process.exit(status);
const coverage = await runNode(['--import', 'tsx', 'scripts/spec-coverage.ts'], { idleTimeout: 90000, maxDuration: 90000 });
process.exitCode = status || coverage.status;
