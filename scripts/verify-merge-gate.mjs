import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const requiredJobs = ['verify', 'browser-controls', 'formal-checks', 'formal-composition'];
const formalSteps = ['formal_check', 'formal_readback'];
const compositionSteps = ['composition_check', 'composition_readback'];
const compositionWithControls = [...compositionSteps, 'composition_controls'];
const requiredSteps = {
  verify: [
    'sandbox', 'sandbox_concurrency', 'model_resilience', 'model_tool_repair', 'model_input_intent',
    'complete_check', 'gate_controls', 'composition_controls', 'production_build', 'offline_rebuild',
  ],
  'browser-controls': [
    'sandbox', 'browser_mutants', 'shared_agent_mutants', 'crash_mutants', 'authorized_effect_controls',
    'resilience_mutants', 'inventory_mutants', 'composition_mutants', 'evidence_publication_controls',
  ],
  'formal-handoff': formalSteps,
  'formal-delivery': [...formalSteps, 'delivery_controls'],
  'formal-authority': formalSteps,
  'formal-coordination': formalSteps,
  'composition-handoff': compositionWithControls,
  'composition-authority': compositionSteps,
  'composition-coordination': compositionSteps,
  'composition-local-effects': [...compositionWithControls, 'workspace_read_leases'],
  'composition-host-retry': compositionWithControls,
};
const requiredSlices = Object.keys(requiredSteps);

function currentRun() {
  const { GITHUB_SHA: sha = '', GITHUB_RUN_ID: runId = '', GITHUB_RUN_ATTEMPT: attempt = '' } = process.env;
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^[1-9]\d*$/.test(runId) || !/^[1-9]\d*$/.test(attempt)) {
    throw new Error('A valid GITHUB_SHA, GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT are required.');
  }
  return { sha, runId, attempt };
}

function writeReceipt(slice) {
  if (!requiredSlices.includes(slice)) throw new Error(`Unknown verification slice: ${slice}`);
  const run = currentRun();
  const checkout = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).trim();
  if (checkout !== run.sha) throw new Error(`${slice}: checked out ${checkout}, expected ${run.sha}.`);

  const steps = parseObject(process.env.GATE_STEPS ?? '{}');
  const problems = [];
  for (const step of requiredSteps[slice]) {
    const outcome = steps[step]?.outcome;
    if (outcome !== 'success') problems.push(`${step}: expected successful step outcome, got ${JSON.stringify(outcome) ?? 'missing'}.`);
  }
  if (problems.length) throw new Error(`${slice}: verification receipt blocked:\n- ${problems.join('\n- ')}`);

  const directory = 'test-results/merge-gate-receipt';
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'receipt.json'), `${JSON.stringify({ slice, ...run }, null, 2)}\n`);
  console.log(`${slice} verified ${run.sha} in run ${run.runId}, attempt ${run.attempt}.`);
}

function parseObject(source) {
  const object = JSON.parse(source);
  if (object === null || Array.isArray(object) || typeof object !== 'object') {
    throw new Error('Expected a JSON object.');
  }
  return object;
}

function jobProblems() {
  let jobs;
  try {
    jobs = parseObject(process.env.GATE_RESULTS ?? '');
  } catch (error) {
    return [`Cannot read required job results: ${error.message}`];
  }

  const problems = [];
  for (const job of requiredJobs) {
    const result = jobs[job]?.result;
    if (result !== 'success') problems.push(`${job}: expected success, got ${JSON.stringify(result) ?? 'missing'}.`);
  }
  for (const job of Object.keys(jobs)) {
    if (!requiredJobs.includes(job)) problems.push(`Unexpected verification job result: ${job}.`);
  }
  return problems;
}

function receiptProblems(directory, run) {
  const problems = [];
  let entries = [];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    problems.push(`Cannot read verification artifacts: ${error.message}`);
  }

  const expected = new Map(requiredSlices.map(slice => [`merge-gate-${slice}-${run.attempt}`, slice]));
  for (const entry of entries) {
    if (!expected.has(entry.name)) problems.push(`Unexpected verification artifact: ${entry.name}.`);
  }

  for (const [artifact, slice] of expected) {
    if (!entries.some(entry => entry.name === artifact && entry.isDirectory())) {
      problems.push(`${slice}: missing verification artifact ${artifact}.`);
      continue;
    }
    try {
      const receipt = parseObject(readFileSync(join(directory, artifact, 'receipt.json'), 'utf8'));
      const expectedFields = { slice, ...run };
      for (const [field, value] of Object.entries(expectedFields)) {
        if (receipt[field] !== value) {
          problems.push(`${slice}: receipt ${field} is ${JSON.stringify(receipt[field]) ?? 'missing'}, expected ${value}.`);
        }
      }
    } catch (error) {
      problems.push(`${slice}: cannot read verification receipt: ${error.message}`);
    }
  }
  return problems;
}

function verify(directory) {
  const run = currentRun();
  const problems = [...jobProblems(), ...receiptProblems(directory, run)];
  if (process.env.GATE_FULL !== 'true') problems.unshift('A complete verification run is required.');
  if (problems.length) {
    throw new Error(`Merge gate blocked for ${run.sha}, run ${run.runId}, attempt ${run.attempt}:\n- ${problems.join('\n- ')}`);
  }
  console.log(`All ${requiredSlices.length} verification slices passed for ${run.sha}, run ${run.runId}, attempt ${run.attempt}.`);
}

try {
  const args = process.argv.slice(2);
  if (args[0] === '--receipt' && args.length === 2) writeReceipt(args[1]);
  else if (args.length === 1 && !args[0].startsWith('-')) verify(args[0]);
  else throw new Error('Usage: verify-merge-gate.mjs <artifact directory> | --receipt <slice>');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
