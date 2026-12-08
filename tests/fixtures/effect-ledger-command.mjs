#!/usr/bin/env node
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { access, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

const [root, operation] = process.argv.slice(2);
assert(root && ['revoked', 'authorized'].includes(operation));
const path = join(root, `journal-spawned-${operation}`);
const deadline = Date.now() + 5_000;
while (true) {
  try { await access(path, constants.F_OK); break; }
  catch (error) {
    if (error.code !== 'ENOENT' || Date.now() >= deadline) throw error;
    await delay(10);
  }
}

// Plain appends let the probe expose a second physical effect or provider fee.
const ledger = new DatabaseSync(join(root, 'external.sqlite'));
try {
  ledger.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
  ledger.prepare('INSERT INTO effects(operation) VALUES (?)').run(operation);
  ledger.prepare('INSERT INTO charges(operation, units) VALUES (?, 1)').run(operation);
  ledger.exec('COMMIT');
} finally { ledger.close(); }
if (operation === 'authorized') await appendFile('once.txt', 'x', { flush: true });
console.log('real-effect-receipt');
