import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { localEffectCrashAcceptance } from '../tests/local-effect-crash-fixture.js';

const authorizationControls = process.argv.includes('--authorized-negative-controls');
if (process.argv.includes('--negative-controls') || authorizationControls) {
  const parent = resolve('work'); await mkdir(parent, { recursive: true });
  const issue = authorizationControls ? 'kej-122' : 'kej-103';
  const evidence = resolve('reports', issue, `negative-controls-${Date.now()}-${process.pid}`);
  await mkdir(evidence, { recursive: true });
  const anchor = '// Absence of a live process does not prove what it wrote. Retain the lease for explicit reconciliation.\n    return null;';
  const localFile = 'src/local-operation.ts';
  const mutations = authorizationControls ? [
    { name: 'revoked-grant-starts', file: localFile,
      anchor: "    if (op.approval?.sessionGrantId && (op.approval.sessionGrantId !== c.hostSession?.id || !hostSessionMatches(c, work, op, op.approval))) return 'HOST_APPROVAL_REQUIRED';",
      replacement: '',
      assertion: /A revoked durable claim must never produce an external effect or fee/ },
    { name: 'reconciliation-charges-again', file: localFile,
      anchor: "      if (e.resolution === 'receipt') finishOperation(work, op!, e.result!, e.at);",
      replacement: "      if (e.resolution === 'receipt') { c.usage.ordinary++; finishOperation(work, op!, e.result!, e.at); }",
      assertion: /Reconciling an already paid execution must not debit it again/ },
    { name: 'settled-session-accepts-late-receipt', file: localFile,
      anchor: "      if (!op || op.sessionId !== event.sessionId || !['claimed', 'running', 'cancelling', 'uncertain'].includes(op.status)) return 'LOCAL_SESSION_MISMATCH';",
      replacement: "      if (!op || op.sessionId !== event.sessionId) return 'LOCAL_SESSION_MISMATCH';",
      assertion: /The stale receipt must reach the actual session guard/ },
  ] : [
    { name: 'blind-replay', file: 'src/local-cli.ts', anchor,
      replacement: "return { resolution: 'notStarted', detail: 'negative control: replay unknown effect' };",
      assertion: /Unknown CLI effects must remain uncertain/ },
    { name: 'invented-receipt', file: 'src/local-cli.ts', anchor,
      replacement: "return { resolution: 'receipt', result: { ok: true, code: 'succeeded', data: {} }, detail: 'negative control: invent settlement' };",
      assertion: /Unknown CLI effects must remain uncertain/ },
  ];
  const env = { ...process.env, MODEL_BASE_URL: 'http://127.0.0.1:1/v1', MODEL_NAME: 'crash-fixture', MODEL_NO_AUTH: 'true' };
  delete (env as NodeJS.ProcessEnv).MODEL_API_KEY;
  const mode = authorizationControls ? 'authorized' : 'beforeReceipt';
  const execute = (cwd: string) => spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    `const {localEffectCrashAcceptance}=await import('./tests/local-effect-crash-fixture.ts');await localEffectCrashAcceptance('${mode}');`],
  { cwd, env, encoding: 'utf8', timeout: authorizationControls ? 60_000 : 30_000, maxBuffer: 1024 * 1024 });
  const outputOf = (result: ReturnType<typeof execute>) => `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const verifyOriginal = async (cwd: string, name: string) => {
    const result = execute(cwd);
    await writeFile(join(evidence, `${name}.log`), outputOf(result));
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, outputOf(result));
  };
  for (const mutation of mutations) {
    const isolated = await mkdtemp(join(parent, `${issue}-${mutation.name}-`));
    try {
      for (const path of ['src', 'tests', 'package.json', 'team.config.ts', 'tsconfig.json']) await cp(resolve(path), join(isolated, path), { recursive: true });
      await symlink(resolve('node_modules'), join(isolated, 'node_modules'));
      const file = join(isolated, mutation.file), source = await readFile(file, 'utf8');
      if (authorizationControls) await verifyOriginal(isolated, `${mutation.name}-baseline`);
      assert.equal(source.split(mutation.anchor).length, 2, 'Mutation anchor must identify exactly one decision');
      await writeFile(file, source.replace(mutation.anchor, mutation.replacement));
      const result = execute(isolated), output = outputOf(result);
      await writeFile(join(evidence, `${mutation.name}.log`), output);
      assert.equal(result.error, undefined, 'Negative control must finish, not time out');
      assert.equal(result.signal, null, 'Negative control must exit normally after an assertion');
      assert.notEqual(result.status, 0, 'Unsafe mutation must fail');
      assert.match(output, /AssertionError/);
      assert.match(output, mutation.assertion, 'Mutation must fail its designated behavior assertion');
      if (authorizationControls) {
        await writeFile(file, source);
        await verifyOriginal(isolated, `${mutation.name}-restored`);
      }
      console.log(`${mutation.name}: detected by ${mutation.assertion.source}`);
    } finally { await rm(isolated, { recursive: true, force: true }); }
  }
  await writeFile(join(evidence, 'run.json'), JSON.stringify({ status: 'detected',
    mutations: mutations.map(({ assertion, ...mutation }) => ({ ...mutation, assertion: assertion.source })),
    ...(authorizationControls ? { baseline: 'passed', restored: 'passed' } : {}), temporaryCopiesRemoved: true }, null, 2));
  console.log(`Negative-control evidence: ${evidence}`);
} else if (process.argv.includes('--authorized')) {
  const result = await localEffectCrashAcceptance('authorized'); console.log(`authorized: verified; ${result.evidence}`);
} else {
  for (const mode of ['beforeReceipt', 'afterJournal', 'stopped'] as const) {
    const result = await localEffectCrashAcceptance(mode); console.log(`${mode}: verified; ${result.evidence}`);
  }
}
