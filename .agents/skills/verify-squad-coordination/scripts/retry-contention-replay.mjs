import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createShardRetryFixture } from '../../../../tests/shard-retry-composition-fixture.ts';

const [root, planPath, reportPath] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const report = {};

for (const [name, steps] of Object.entries(plan)) {
  report[name] = {};
  for (const backend of ['memory', 'sqlite']) {
    const directory = mkdtempSync(join(tmpdir(), 'squad-retry-contention-'));
    let fixture;
    try {
      fixture = await createShardRetryFixture(root, backend, directory);
      report[name][backend] = steps.map(({ action, expected }) => {
        const observed = action === 'Init' ? fixture.observe() : fixture.apply(action);
        const actual = Object.fromEntries(Object.keys(expected).map(key => [key, observed[key]]));
        assert.deepEqual(actual, expected, `${name}/${backend}/${action}: XState projection differs from TLC`);
        return { action, actual };
      });
      console.log(`${name}/${backend}: ${steps.length - 1} steps matched the TLC graph`);
    } finally {
      fixture?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
