import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { generateMessages } from '@cucumber/gherkin';
import { IdGenerator, SourceMediaType, TestStepResultStatus, type Envelope } from '@cucumber/messages';
import { afterEach, describe, expect, it } from 'vitest';

const root = resolve('.');
const featureUri = 'features/test.feature';
const directories: string[] = [];
const timestamp = { seconds: 0, nanos: 0 };
const { FAILED, PASSED, SKIPPED } = TestStepResultStatus;
const plainScenario = '  @BT_Z01\n  场景: 新场景\n    假如 尚未绑定的前置条件\n    当 新事件发生\n    那么 产生可观察结果\n';
const hostRetryOutline = `  @BT_L211
  场景大纲: 宿主语雀的延迟补试
    假如 收到设备授权「<诊断>」
    那么 继续补试
    例子:
      | 诊断 |
      | pending |
      | required |
`;

afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function fixture(scenario = plainScenario, id = 'BT_Z01') {
  const directory = mkdtempSync(join(tmpdir(), 'gherkin-gate-'));
  directories.push(directory);
  for (const name of ['features', 'test-results', 'tests/bdd']) mkdirSync(join(directory, name), { recursive: true });
  symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'), 'dir');
  writeFileSync(join(directory, featureUri), `# language: zh-CN\n功能: 门禁\n${scenario}`);
  writeFileSync(join(directory, 'features/acceptance-gaps.json'), '{}');
  writeFileSync(join(directory, 'tests/bdd/empty.ts'), 'export {};');
  writeFileSync(join(directory, 'tests/bdd/tsconfig.json'), '{}');
  writeFileSync(join(directory, 'test-results/vitest.json'), JSON.stringify({
    numTotalTests: 1, numPassedTests: 1,
    testResults: [{ assertionResults: [{ status: 'passed', fullName: `[${id}] fixture` }] }],
  }));
  return directory;
}

function writeCucumberMessages(directory: string, executions: { pickleIndex: number; attempts: TestStepResultStatus[]; incomplete?: boolean }[]) {
  const gherkin = generateMessages(readFileSync(join(directory, featureUri), 'utf8'), featureUri, SourceMediaType.TEXT_X_CUCUMBER_GHERKIN_PLAIN, {
    newId: IdGenerator.incrementing(), includeGherkinDocument: true, includePickles: true, includeSource: true,
  });
  const pickles = gherkin.flatMap(message => message.pickle ? [message.pickle] : []);
  const messages: Envelope[] = [...gherkin];
  const runId = 'run';
  messages.push({ testRunStarted: { id: runId, timestamp } });
  for (const [executionIndex, execution] of executions.entries()) {
    const pickle = pickles[execution.pickleIndex]!;
    const id = `case-${executionIndex}`;
    const testSteps = pickle.steps.map(step => ({ id: `step-${step.id}`, pickleStepId: step.id }));
    messages.push({ testCase: { id, pickleId: pickle.id, testSteps, testRunStartedId: runId } });
    for (const [attempt, status] of execution.attempts.entries()) {
      const startedId = `${id}-${attempt}`;
      messages.push({ testCaseStarted: { id: startedId, testCaseId: id, attempt, timestamp } });
      for (const step of testSteps) messages.push({ testStepFinished: {
        testCaseStartedId: startedId, testStepId: step.id, testStepResult: { status, duration: timestamp }, timestamp,
      } });
      messages.push({ testCaseFinished: {
        testCaseStartedId: startedId, willBeRetried: attempt < execution.attempts.length - 1 || execution.incomplete === true, timestamp,
      } });
    }
  }
  messages.push({ testRunFinished: { success: true, testRunStartedId: runId, timestamp } });
  writeFileSync(join(directory, 'test-results/cucumber.ndjson'), messages.map(message => JSON.stringify(message)).join('\n') + '\n');
}

function run(directory: string, script = 'scripts/spec-coverage.ts') {
  return spawnSync(process.execPath, ['--import', 'tsx', join(root, script)], { cwd: directory, encoding: 'utf8', timeout: 15000 });
}

function report(directory: string) {
  return JSON.parse(readFileSync(join(directory, 'reports/spec-coverage.json'), 'utf8'));
}

describe('Gherkin acceptance gate', () => {
  it('discovers a newly added unbound scenario without an allowlist and fails execution', () => {
    const result = run(fixture(), 'scripts/run-bdd.mjs');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('undefined');
  });

  it('rejects missing direct executions even when a regression is linked', () => {
    const directory = fixture();
    writeCucumberMessages(directory, []);
    const result = run(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Missing Gherkin execution: BT_Z01 features/test.feature:4');
  });

  it('rejects duplicate scenario identities', () => {
    const directory = fixture();
    const source = readFileSync(join(directory, featureUri), 'utf8');
    writeFileSync(join(directory, 'features/duplicate.feature'), source);
    const result = run(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Duplicate scenario identity: BT_Z01');
  });

  it('rejects an exclusion tag absent from the explicit scenario registry', () => {
    const directory = fixture(plainScenario.replace('@BT_Z01', '@BT_Z01 @manual_browser'));
    writeFileSync(join(directory, 'features/acceptance-gaps.json'), JSON.stringify({ manual_browser: { reason: 'fixture', ids: ['BT_Z02'] } }));
    const result = run(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Acceptance gap registration/tag mismatch: BT_Z01');
  });

  it('counts actual feature files and directly executed examples', () => {
    const directory = fixture(hostRetryOutline, 'BT_L211');
    writeCucumberMessages(directory, [{ pickleIndex: 0, attempts: [PASSED] }, { pickleIndex: 1, attempts: [PASSED] }]);
    const result = run(directory);
    expect(result.status).toBe(0);
    expect(report(directory).totals).toMatchObject({ features: 1, definitions: 1, cases: 2, directlyExecutedGherkinCasesPassed: 2, deferredCases: 0 });
    expect(report(directory).scenarios[0].gherkinCases).toMatchObject([
      { examplesLine: 7, rowLine: 9, example: { 诊断: 'pending' }, status: 'passed' },
      { examplesLine: 7, rowLine: 10, example: { 诊断: 'required' }, status: 'passed' },
    ]);
  });

  it('rejects two passed recordings of pending while the required BT_L211 example is missing', () => {
    const directory = fixture(hostRetryOutline, 'BT_L211');
    writeCucumberMessages(directory, [{ pickleIndex: 0, attempts: [PASSED] }, { pickleIndex: 0, attempts: [PASSED] }]);
    const result = run(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Duplicate Gherkin execution: BT_L211 features/test.feature:9 {"诊断":"pending"}');
    expect(result.stderr).toContain('Missing Gherkin execution: BT_L211 features/test.feature:10 {"诊断":"required"}');
  });

  it('rejects a BT_L211 Examples table with required replaced by a second pending even when both execute', () => {
    const directory = fixture(hostRetryOutline.replace('| required |', '| pending |'), 'BT_L211');
    writeCucumberMessages(directory, [{ pickleIndex: 0, attempts: [PASSED] }, { pickleIndex: 1, attempts: [PASSED] }]);
    const result = run(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Duplicate Gherkin Examples row: BT_L211 features/test.feature:10 {"诊断":"pending"} repeats line 9');
  });

  it('counts a failed attempt followed by a successful retry once and preserves both results', () => {
    const directory = fixture();
    writeCucumberMessages(directory, [{ pickleIndex: 0, attempts: [FAILED, PASSED] }]);
    const result = run(directory);
    expect(result.status).toBe(0);
    expect(report(directory).totals.directlyExecutedGherkinCasesPassed).toBe(1);
    expect(report(directory).scenarios[0].gherkinCases[0].attempts).toMatchObject([
      { number: 0, status: 'failed', willBeRetried: true, nonPassingSteps: [{ status: FAILED }, { status: FAILED }, { status: FAILED }] },
      { number: 1, status: 'passed', willBeRetried: false, nonPassingSteps: [] },
    ]);
  });

  it.each([[FAILED, 'failed'], [SKIPPED, 'skipped']] as const)('rejects a %s final result after a retry', (status, diagnostic) => {
    const directory = fixture();
    writeCucumberMessages(directory, [{ pickleIndex: 0, attempts: [FAILED, status] }]);
    const result = run(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Gherkin execution ${diagnostic}: BT_Z01 features/test.feature:4`);
  });

  it('rejects an unfinished retry chain even when its only recorded steps passed', () => {
    const directory = fixture();
    writeCucumberMessages(directory, [{ pickleIndex: 0, attempts: [PASSED], incomplete: true }]);
    const result = run(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Incomplete Gherkin execution: BT_Z01 features/test.feature:4');
  });
});
