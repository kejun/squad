import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./verify-merge-gate.mjs', import.meta.url));
const sha = 'a'.repeat(40);
const runId = '120';
const attempt = '2';
const jobs = {
  verify: { result: 'success', outputs: {} },
  'browser-controls': { result: 'success', outputs: {} },
  'formal-checks': { result: 'success', outputs: {} },
  'formal-composition': { result: 'success', outputs: {} },
};
const slices = [
  'verify', 'browser-controls',
  'formal-handoff', 'formal-delivery', 'formal-authority', 'formal-coordination',
  'composition-handoff', 'composition-authority', 'composition-coordination',
  'composition-local-effects', 'composition-host-retry',
];
const verificationSteps = Object.fromEntries([
  'sandbox', 'sandbox_concurrency', 'model_resilience', 'model_tool_repair', 'model_input_intent',
  'complete_check', 'gate_controls', 'composition_controls', 'production_build', 'offline_rebuild',
].map(step => [step, { outcome: 'success', conclusion: 'success', outputs: {} }]));

function temporaryDirectory(t) {
  const path = mkdtempSync(join(tmpdir(), 'squad-merge-gate-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function artifactPath(directory, slice, runAttempt = attempt) {
  return join(directory, `merge-gate-${slice}-${runAttempt}`);
}

function writeFixtureReceipt(directory, slice, changes = {}) {
  const artifact = artifactPath(directory, slice);
  mkdirSync(artifact, { recursive: true });
  writeFileSync(join(artifact, 'receipt.json'), JSON.stringify({ slice, sha, runId, attempt, ...changes }));
}

function runGate(args, overrides = {}, cwd) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    cwd,
    env: {
      ...process.env,
      GATE_FULL: 'true',
      GATE_RESULTS: JSON.stringify(jobs),
      GATE_STEPS: JSON.stringify(verificationSteps),
      GITHUB_SHA: sha,
      GITHUB_RUN_ID: runId,
      GITHUB_RUN_ATTEMPT: attempt,
      ...overrides,
    },
  });
}

function completeArtifacts(t) {
  const directory = temporaryDirectory(t);
  for (const slice of slices) writeFixtureReceipt(directory, slice);
  return directory;
}

test('the same commit and attempt must pass all required jobs and slices', t => {
  const result = runGate([completeArtifacts(t)]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /All 11 verification slices passed/);
});

for (const status of ['skipped', 'failure', 'cancelled']) {
  test(`complete receipts cannot clear a required job with result ${status}`, t => {
    const results = { ...jobs, 'browser-controls': { result: status, outputs: {} } };
    const result = runGate([completeArtifacts(t)], { GATE_RESULTS: JSON.stringify(results) });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`browser-controls: expected success, got "${status}"`));
  });
}

test('the gate requires a declared result for every required job', t => {
  const results = { ...jobs };
  delete results['formal-checks'];

  const result = runGate([completeArtifacts(t)], { GATE_RESULTS: JSON.stringify(results) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /formal-checks: expected success, got missing/);
});

test('a green matrix result cannot hide a missing composition slice', t => {
  const directory = completeArtifacts(t);
  rmSync(artifactPath(directory, 'composition-host-retry'), { recursive: true });

  const result = runGate([directory]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /composition-host-retry: missing verification artifact/);
});

test('a targeted run cannot pass even with all successful statuses and receipts', t => {
  const result = runGate([completeArtifacts(t)], { GATE_FULL: 'false' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /A complete verification run is required/);
});

test('receipts for another commit and attempt are reported together', t => {
  const directory = completeArtifacts(t);
  writeFixtureReceipt(directory, 'verify', { sha: 'b'.repeat(40) });
  writeFixtureReceipt(directory, 'formal-coordination', { attempt: '1' });
  writeFixtureReceipt(directory, 'formal-delivery', { runId: '121' });
  renameSync(artifactPath(directory, 'composition-coordination'), artifactPath(directory, 'composition-coordination', '1'));

  const result = runGate([directory]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /verify: receipt sha/);
  assert.match(result.stderr, /formal-coordination: receipt attempt is "1", expected 2/);
  assert.match(result.stderr, /formal-delivery: receipt runId is "121", expected 120/);
  assert.match(result.stderr, /composition-coordination: missing verification artifact/);
});

function temporaryRepository(t) {
  const repository = temporaryDirectory(t);
  const git = args => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
  git(['init', '--quiet']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'Fixture']);
  return {
    repository,
    checkout: git(['rev-parse', 'HEAD']),
    receipt: join(repository, 'test-results/merge-gate-receipt/receipt.json'),
  };
}

test('the receipt writer verifies the checkout and refuses to attest another commit', t => {
  const { repository, checkout, receipt } = temporaryRepository(t);

  const wrong = runGate(['--receipt', 'verify'], {}, repository);
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /verify: checked out [a-f0-9]+, expected/);
  assert.equal(existsSync(receipt), false);

  const correct = runGate(['--receipt', 'verify'], { GITHUB_SHA: checkout }, repository);
  assert.equal(correct.status, 0, correct.stderr);
  assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')), { slice: 'verify', sha: checkout, runId, attempt });
});

test('the receipt writer refuses a missing, skipped or continued failed critical step', t => {
  const { repository, checkout, receipt } = temporaryRepository(t);
  const steps = {
    ...verificationSteps,
    complete_check: { outcome: 'skipped', conclusion: 'skipped' },
    gate_controls: { outcome: 'failure', conclusion: 'success' },
  };
  delete steps.offline_rebuild;

  const result = runGate(['--receipt', 'verify'], { GITHUB_SHA: checkout, GATE_STEPS: JSON.stringify(steps) }, repository);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /complete_check: expected successful step outcome, got "skipped"/);
  assert.match(result.stderr, /gate_controls: expected successful step outcome, got "failure"/);
  assert.match(result.stderr, /offline_rebuild: expected successful step outcome, got missing/);
  assert.equal(existsSync(receipt), false);
});
