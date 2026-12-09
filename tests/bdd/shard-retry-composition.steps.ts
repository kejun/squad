import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { createShardRetryFixture } from '../shard-retry-composition-fixture.js';
import type { SpecWorld } from './steps.js';

type Fixture = Awaited<ReturnType<typeof createShardRetryFixture>>;
const runs = new WeakMap<SpecWorld, { fixture: Fixture; directory: string }>();
const scenario = (world: SpecWorld) => {
  const run = runs.get(world);
  assert(run);
  return run.fixture;
};

Given('两个分片分别等待设备授权和模型网络恢复，同路径的第三片仍在排队', async function (this: SpecWorld) {
  const directory = mkdtempSync(join(tmpdir(), 'squad-shard-retry-'));
  let fixture: Fixture;
  try {
    fixture = await createShardRetryFixture(process.cwd(), 'sqlite', directory);
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  runs.set(this, { fixture, directory });
  assert.partialDeepStrictEqual(fixture.observe(), { read: 0, network: 0, peer: 0, grant: true, ordinary: 0, retries: 0 });
});

When('在共同补试到期前尝试领取，到期后再领取读取补试', function (this: SpecWorld) {
  const fixture = scenario(this);
  fixture.apply('CheckReadBlocked');
  fixture.apply('CheckNetworkBlocked');
  fixture.apply('ReachDeadline');
  fixture.apply('ClaimRead');
  fixture.apply('CheckNetworkBlocked');
});

Then('到期前两类补试都不得开始，到期后只能占用唯一执行槽', function (this: SpecWorld) {
  assert.partialDeepStrictEqual(scenario(this).observe(), {
    read: 1, network: 0, peer: 0, networkEligible: false, ordinary: 1, retries: 1,
  });
});

When('读取命令已领取但尚未启动时撤销宿主授权，且服务从 SQLite 恢复任务', function (this: SpecWorld) {
  const fixture = scenario(this);
  fixture.apply('RevokeRead');
  fixture.apply('Recover');
  fixture.apply('ClaimRead');
  fixture.apply('ReplayOldRead');
});

Then('已撤销的命令和旧结果不得让同路径的第三片提前执行', function (this: SpecWorld) {
  assert.partialDeepStrictEqual(scenario(this).observe(), {
    grant: false, revoked: true, recoveryCount: 1, readReady: false, staleReadRejected: 1,
    peer: 0, peerEligible: false, ordinary: 2, retries: 1,
  });
});

When('当前批准的读取补试和模型网络补试各自成功', function (this: SpecWorld) {
  const fixture = scenario(this);
  fixture.apply('FinishRead');
  fixture.apply('ClaimNetwork');
  fixture.apply('ReplayOldNetwork');
  fixture.apply('FinishNetwork');
});

Then('剩余同路径分片应可完成，每个已启动的执行身份只结算一次', function (this: SpecWorld) {
  const fixture = scenario(this);
  assert.partialDeepStrictEqual(fixture.observe(), { peer: 1, peerEligible: true });
  assert.partialDeepStrictEqual(fixture.apply('FinishPeer'), {
    read: 2, network: 2, peer: 2, settled: 3, ordinary: 5, retries: 2, readReady: true, staleNetworkRejected: 1,
  });
});

After({ tags: '@BT_L215' }, function (this: SpecWorld) {
  const run = runs.get(this);
  if (!run) return;
  run.fixture.close();
  rmSync(run.directory, { recursive: true, force: true });
});
