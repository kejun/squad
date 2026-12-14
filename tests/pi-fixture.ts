import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TeamEngine } from '../src/engine.js';
import { SqliteStore } from '../src/store.js';
import { WorkRunner, type WorkAdapter } from '../src/runner.js';
import { PiDurableHost } from '../src/pi-durable.js';
import { reconcileUncertainTools, type ToolReceiptQuery } from '../src/pi-reconciliation.js';
import { configuration } from './helpers.js';

export class PiFixture {
  readonly directory = mkdtempSync(join(tmpdir(), 'squad-pi-'));
  readonly path = join(this.directory, 'team.sqlite');
  readonly piPath = this.path + '.pi.sqlite';
  readonly room = 'r';
  readonly task = 'task:M1';
  config = configuration({ retries: 1 });
  now = 0;
  woken: string[] = [];
  store!: SqliteStore;
  engine!: TeamEngine;
  runner!: WorkRunner;
  host!: PiDurableHost;
  adapter: WorkAdapter = { async execute() { throw new Error('Unexpected model call'); } };
  private opened = false;
  async reopen() {
    await this.close();
    const now = () => this.now;
    this.store = new SqliteStore(this.path);
    this.engine = new TeamEngine(this.store, this.config, now);
    this.runner = new WorkRunner(this.engine, {
      execute: (...args) => this.adapter.execute(...args),
      cancel: async work => { await this.adapter.cancel?.(work); },
    }, now);
    try {
      this.host = await PiDurableHost.open(this.piPath, this.engine, () => this.runner, {
        now, onWake: room => this.woken.push(room),
      });
      this.opened = true;
    } catch (error) { this.store.close(); throw error; }
  }
  async recover(query?: ToolReceiptQuery) {
    this.engine.recover(this.room);
    await reconcileUncertainTools(this.engine, this.room, query, () => this.now);
    this.host.bindRoom(this.room);
  }
  async close() {
    if (!this.opened) return;
    this.opened = false;
    try { await this.host.close(); }
    finally { this.store.close(); }
  }
  async dispose() {
    try { await this.close(); }
    finally { rmSync(this.directory, { recursive: true, force: true }); }
  }
}

const fixtures = new WeakMap<object, PiFixture>();
export function piFixture(world: object): PiFixture {
  let value = fixtures.get(world);
  if (!value) { value = new PiFixture(); fixtures.set(world, value); }
  return value;
}
