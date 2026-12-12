import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { it } from 'vitest';
import { createShardRetryFixture, type ShardRetryAction } from './shard-retry-composition-fixture.js';

type Backend = Awaited<ReturnType<typeof createShardRetryFixture>>;
type Phase = 'waiting' | 'claimed' | 'complete';
const ordinal = { waiting: 0, claimed: 1, complete: 2 } as const;

class ShardRetryModel {
  private due = false;
  private read: Phase = 'waiting';
  private network: Phase = 'waiting';
  private peerComplete = false;
  private grant = true;
  private readAttempt = 0;
  private networkAttempt = 0;
  private recoveryCount = 0;
  private revoked = false;
  private staleReadRejected = 0;
  private staleNetworkRejected = 0;

  observe() {
    const readReady = this.read === 'complete';
    const networkComplete = this.network === 'complete';
    const slotAvailable = this.read !== 'claimed' && this.network !== 'claimed';
    const peerReady = readReady && networkComplete;
    return {
      due: this.due, read: ordinal[this.read], network: ordinal[this.network],
      peer: this.peerComplete ? 2 : Number(peerReady),
      grant: this.grant, readReady,
      readEligible: this.due && slotAvailable && this.read === 'waiting',
      networkEligible: this.due && slotAvailable && this.network === 'waiting',
      peerEligible: peerReady && !this.peerComplete,
      ordinary: Number(this.readAttempt > 0) + this.networkAttempt + Number(this.revoked) + Number(readReady) + Number(this.peerComplete),
      retries: Number(this.readAttempt > 0) + this.networkAttempt,
      readAttempt: this.readAttempt, networkAttempt: this.networkAttempt,
      settled: Number(readReady) + Number(networkComplete) + Number(this.peerComplete),
      recoveryCount: this.recoveryCount, revoked: this.revoked,
      staleReadRejected: this.staleReadRejected, staleNetworkRejected: this.staleNetworkRejected,
    };
  }

  accepts(action: ShardRetryAction): boolean {
    const current = this.observe();
    switch (action) {
      case 'ReachDeadline': return !current.due;
      case 'ClaimRead': return current.readEligible;
      case 'ClaimNetwork': return current.networkEligible;
      case 'CheckReadBlocked': return !current.readEligible;
      case 'CheckNetworkBlocked': return !current.networkEligible;
      case 'RevokeRead': return this.read === 'claimed' && this.grant;
      case 'Recover': return this.recoveryCount === 0 && this.network !== 'claimed' && !this.peerComplete;
      case 'ReplayOldRead': return this.read === 'claimed';
      case 'ReplayOldNetwork': return this.network === 'claimed';
      case 'FinishRead': return this.read === 'claimed';
      case 'FinishNetwork': return this.network === 'claimed';
      case 'FinishPeer': return current.peerEligible;
    }
  }

  apply(action: ShardRetryAction) {
    assert(this.accepts(action), `Invalid model action ${action}`);
    switch (action) {
      case 'ReachDeadline': this.due = true; break;
      case 'ClaimRead': this.read = 'claimed'; this.readAttempt++; break;
      case 'ClaimNetwork': this.network = 'claimed'; this.networkAttempt++; break;
      case 'CheckReadBlocked':
      case 'CheckNetworkBlocked': break;
      case 'RevokeRead': this.grant = false; this.revoked = true; break;
      case 'Recover':
        if (this.read === 'claimed') this.read = 'waiting';
        this.grant = false;
        this.recoveryCount++;
        break;
      case 'ReplayOldRead': this.staleReadRejected++; break;
      case 'ReplayOldNetwork': this.staleNetworkRejected++; break;
      case 'FinishRead': this.read = 'complete'; break;
      case 'FinishNetwork': this.network = 'complete'; break;
      case 'FinishPeer': this.peerComplete = true; break;
    }
    return this.observe();
  }
}

class ShardCommand implements fc.Command<ShardRetryModel, readonly Backend[]> {
  constructor(private readonly action: ShardRetryAction) {}
  check(model: ShardRetryModel) { return model.accepts(this.action); }
  run(model: ShardRetryModel, stores: readonly Backend[]) {
    const expected = model.apply(this.action);
    for (const store of stores) assert.deepEqual(store.apply(this.action), expected, `ShardRetryConformance after ${this.action}`);
  }
  toString() { return this.action; }
}

async function runBoth(replay: (model: ShardRetryModel, stores: readonly Backend[]) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'squad-shard-property-'));
  const stores: Backend[] = [];
  try {
    for (const backend of ['memory', 'sqlite'] as const) {
      const location = join(directory, backend);
      mkdirSync(location);
      stores.push(await createShardRetryFixture(process.cwd(), backend, location));
    }
    const model = new ShardRetryModel();
    for (const store of stores) assert.deepEqual(store.observe(), model.observe(), 'ShardRetryConformance at the shared wait');
    replay(model, stores);
    assert.equal(model.observe().settled, 3, 'AllowedWorkProgress: each distinct partition reached one settlement');
  } finally {
    for (const store of stores) store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

const actions: ShardRetryAction[] = [
  'ClaimRead', 'ClaimNetwork', 'CheckReadBlocked', 'CheckNetworkBlocked', 'RevokeRead',
  'Recover', 'ReplayOldRead', 'ReplayOldNetwork', 'FinishRead', 'FinishNetwork', 'FinishPeer',
];
const generated = fc.commands(actions.map(action => fc.constant(new ShardCommand(action))), { maxCommands: 22 });

const beforeDeadline = ['CheckReadBlocked', 'CheckNetworkBlocked'] as const;
const letEligibleWorkFinish = [
  'FinishNetwork', 'ClaimRead', 'ReplayOldRead', 'FinishRead',
  'ClaimNetwork', 'ReplayOldNetwork', 'FinishNetwork', 'FinishPeer',
] as const;

function perform(actions: readonly ShardRetryAction[], model: ShardRetryModel, stores: readonly Backend[]) {
  for (const action of actions) new ShardCommand(action).run(model, stores);
}

const sharedTraces: { name: string; actions: ShardRetryAction[] }[] = [
  { name: '先读取，撤销后重启并拒绝两个旧结果', actions: [
    'ReachDeadline', 'ClaimRead', 'CheckNetworkBlocked', 'RevokeRead', 'Recover', 'ClaimRead', 'ReplayOldRead',
    'FinishRead', 'ClaimNetwork', 'ReplayOldNetwork', 'FinishNetwork', 'FinishPeer',
  ] },
  { name: '先处理模型网络补试，再恢复同路径读取', actions: [
    'Recover', 'ReachDeadline', 'ClaimNetwork', 'CheckReadBlocked', 'ReplayOldNetwork', 'FinishNetwork',
    'ClaimRead', 'ReplayOldRead', 'FinishRead', 'FinishPeer',
  ] },
];

it.each(sharedTraces)('[BT_L215] 一槽双补试见证：$name', async ({ actions }) => {
  await runBoth((model, stores) => perform([...beforeDeadline, ...actions], model, stores));
}, 30_000);

it('[BT_L215] 重开后保存的旧领取拒绝不会阻止已到期的补试', async () => {
  await runBoth((model, stores) => {
    for (const store of stores) store.rememberLegacyNetworkDenial();
    perform([
      'Recover', 'ReachDeadline', 'ClaimNetwork', 'FinishNetwork', 'ClaimRead', 'FinishRead', 'FinishPeer',
    ], model, stores);
  });
}, 30_000);

// Four independent seeds allow the long dual-store runs to be replayed separately.
const smoke = process.env.SQUAD_PROPERTY_PROFILE === 'smoke';
const seeds = [0x122f, 0x1230, 0x1231, 0x1232];
it.each(seeds)('[BT_L215] 双存储与独立调度模型一致，种子 %i', async seed => {
  const first = fc.constantFrom('ClaimRead', 'ClaimNetwork');
  await fc.assert(fc.asyncProperty(first, fc.boolean(), generated, async (winner, reopen, sequence) => {
    await runBoth((model, stores) => {
      perform(beforeDeadline, model, stores);
      if (reopen) perform(['Recover'], model, stores);
      perform(['ReachDeadline', winner, winner === 'ClaimRead' ? 'CheckNetworkBlocked' : 'CheckReadBlocked'], model, stores);
      fc.modelRun(() => ({ model, real: stores }), sequence);
      for (const action of letEligibleWorkFinish) {
        const command = new ShardCommand(action);
        if (command.check(model)) command.run(model, stores);
      }
    });
  }), { seed, numRuns: (smoke ? 20 : 1_000) / seeds.length });
}, smoke ? 90_000 : 600_000);
