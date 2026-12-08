import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtureEntry = fileURLToPath(import.meta.url);
const [mode, backend] = process.argv.slice(2);

if (!mode) {
  const env = {
    ...process.env, MODEL_BASE_URL: 'http://127.0.0.1:1/v1', MODEL_NAME: 'shard-retry-control',
    MODEL_NO_AUTH: 'true', TSX_TSCONFIG_PATH: 'tests/bdd/tsconfig.json',
  };
  delete env.MODEL_API_KEY;
  for (const store of ['memory', 'sqlite']) {
    for (const variant of ['baseline', 'duplicate-billing', 'restored']) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', fixtureEntry, variant, store], {
        env, encoding: 'utf8', timeout: 45_000, maxBuffer: 1024 * 1024,
      });
      const log = result.stdout + result.stderr;
      assert.ifError(result.error);
      assert.equal(result.signal, null, log);
      if (variant === 'duplicate-billing') {
        assert.equal(result.status, 1, log);
        assert.match(log, /AssertionError(?: \[ERR_ASSERTION\])?: RecoveredProbeCharge/);
      } else {
        assert.equal(result.status, 0, log);
      }
      console.log(`${store} ${variant}: ${variant === 'duplicate-billing' ? '已检出' : '通过'}`);
    }
  }
} else {
  if (mode === 'duplicate-billing') {
    // Same reservation fault as the ReadPrerequisite composition negative control.
    const reservation = /return\s+work\.readPrerequisiteRetry\?\.charged\s*===\s*true\s*&&\s*work\.requestCount\s*===\s*0\s*;?(?=\s*})/g;
    registerHooks({ load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (!new URL(url).pathname.endsWith('/src/task/read-prerequisite.ts')) return loaded;
      const text = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString();
      assert.equal([...text.matchAll(reservation)].length, 1, 'Duplicate billing mutation anchor drift');
      return { ...loaded, source: text.replace(reservation, 'return false;') };
    } });
  }
  const { createShardRetryFixture } = await import('./shard-retry-composition-fixture.ts');
  const directory = mkdtempSync(join(tmpdir(), 'squad-shard-retry-control-'));
  try {
    const fixture = await createShardRetryFixture(process.cwd(), backend, directory);
    try {
      fixture.apply('ReachDeadline');
      const before = fixture.apply('ClaimRead');
      fixture.apply('CheckNetworkBlocked');
      fixture.apply('Recover');
      const resumed = fixture.apply('ClaimRead');
      assert.equal(resumed.ordinary, before.ordinary, 'RecoveredProbeCharge: recovering the one-slot probe must reuse its paid claim');
      assert.equal(resumed.retries, before.retries, 'RecoveredProbeCharge: the same probe reserves only one retry');
      fixture.apply('ReplayOldRead');
      fixture.apply('FinishRead');
      fixture.apply('ClaimNetwork');
      fixture.apply('FinishNetwork');
      assert.equal(fixture.apply('FinishPeer').settled, 3);
    } finally {
      fixture.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
