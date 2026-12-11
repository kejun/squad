import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { canAcquireResourceLeases, resolveLocalResourcePolicy, unconfinedEffectsKey } from '../../src/local-resource-policy.ts';
import { heldLocalResourceLeases } from '../../src/local-operation.ts';

// One different owner can hold any subset of the eight key/mode classes.
const source = 'source', copy = 'copy', other = 'other-copy';
const rows = [source, copy, unconfinedEffectsKey, other].flatMap(key =>
  ['read', 'write'].map(mode => ({ key, mode, phase: 'execute', owner: 'competitor' })));
const mask = value => '#x' + value.toString(16).padStart(2, '0');
const forRows = include => rows.reduce((bits, row, index) => include(row) ? bits | (1 << index) : bits, 0);
const readPolicy = sandboxConfinesWorkspace => resolveLocalResourcePolicy({
  action: 'readWorkspaceText', workspaceId: source, copyId: copy,
  isolatedWork: true, execution: 'sandbox', sandboxConfinesWorkspace,
}).resourceLeases;

// Generate the admission relation from the production policy and Store predicate.
function admission(leases) {
  const accepted = [];
  for (let bits = 0; bits < 1 << rows.length; bits++) {
    const held = rows.filter((_, index) => bits & (1 << index));
    if (canAcquireResourceLeases(held, leases, 'checker')) accepted.push(`(= held ${mask(bits)})`);
  }
  return `(or false ${accepted.join(' ')})`;
}

// Source, copy and global writers conflict throughout. Same-copy readers
// also conflict during materialization, and can coexist after preparation.
const writers = forRows(({ key, mode }) => key !== other && mode === 'write');
const copyReader = forRows(({ key, mode }) => key === copy && mode === 'read');
function counterexample(leases) {
  const claim = { status: 'claimed', resourceLeases: leases };
  const preparing = admission(heldLocalResourceLeases(claim));
  const ready = admission(heldLocalResourceLeases({ ...claim, preparedAt: 1 }));
  const queuedAgain = admission(heldLocalResourceLeases({ ...claim, status: 'queued', preparedAt: 1 }));
  return `(set-logic QF_BV)
(declare-const held (_ BitVec 8))
(declare-const prepared Bool)
(declare-const requeued Bool)
(assert (=> requeued prepared))
(define-fun admitted () Bool (ite requeued ${queuedAgain} (ite prepared ${ready} ${preparing})))
(define-fun conflicts () (_ BitVec 8) (ite (and prepared (not requeued)) ${mask(writers)} ${mask(writers | copyReader)}))
(assert (xor admitted (= (bvand held conflicts) #x00)))
(check-sat)`;
}

function check(label, leases, expected) {
  const query = counterexample(leases);
  const solve = input => execFileSync('z3', ['-in'], { input, encoding: 'utf8', timeout: 10_000 }).trim();
  const result = solve(query);
  console.log(label, result === 'sat' ? solve(query + '\n(get-value (held prepared requeued))') : result);
  assert.equal(result, expected, label);
}

const leases = readPolicy(true);
check('Isolated read admission', leases, 'unsat');
check('Isolated read without backend confinement', readPolicy(false), 'unsat');
check('Remove copy preparation writer', leases.filter(lease =>
  !(lease.key === copy && lease.mode === 'write' && lease.phase === 'prepare')), 'sat');
check('Remove copy execution reader', leases.filter(lease =>
  !(lease.key === copy && lease.mode === 'read' && lease.phase === 'execute')), 'sat');
