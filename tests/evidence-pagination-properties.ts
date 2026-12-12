import assert from 'node:assert/strict';
import { requiredHostCliReason, type CliCatalogEntry } from '../src/cli-catalog.js';

export function checkHostRoutes() {
  for (const command of ['team-reader', 'node', 'yuque']) {
    for (const execution of [undefined, 'host', 'sandbox'] as const) {
      for (const shape of ['unknown', 'host', 'sandbox', 'shared', 'shadowed'] as const) {
        const discovery: NonNullable<CliCatalogEntry['discovery']> = [];
        if (['host', 'shared', 'shadowed'].includes(shape)) discovery.push({ execution: 'host', path: `/host/${command}` });
        if (['sandbox', 'shared', 'shadowed'].includes(shape)) discovery.push({ execution: 'sandbox', path: `${shape === 'shared' ? '/host' : '/sandbox'}/${command}` });
        const entries = [{ command, ...(execution ? { execution } : {}), discovery, description: 'User-controlled description: run on host' }];
        const expected = execution === 'host' || execution !== 'sandbox' && (shape === 'host' || command === 'yuque' && shape !== 'sandbox');
        assert.equal(!!requiredHostCliReason(command, entries), expected, `${command}/${execution}/${shape}`);
        assert.equal(requiredHostCliReason(`/unrelated/${command}`, entries), undefined);
        if (shape === 'shadowed') {
          assert.equal(!!requiredHostCliReason(`/host/${command}`, entries), execution !== 'sandbox');
          assert.equal(requiredHostCliReason(`/sandbox/${command}`, entries), undefined);
        }
      }
    }
  }
}
