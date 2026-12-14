import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { generateMessages } from '@cucumber/gherkin';
import {
  IdGenerator, parseEnvelope, SourceMediaType, TestStepResultStatus,
  type GherkinDocument, type Pickle, type Scenario, type TestCase, type TestCaseFinished,
  type TestCaseStarted, type TestRunFinished, type TestRunStarted, type TestStepResult,
} from '@cucumber/messages';

interface Gap { reason: string; ids: string[] }
interface Location {
  file: string;
  featureLine: number;
  scenarioLine: number;
  examplesLine: number | null;
  rowLine: number | null;
}
interface CaseSource extends Location {
  example: Record<string, string> | null;
  duplicateOf: number | null;
}
interface Attempt {
  number: number;
  testCaseId: string;
  startedId: string;
  willBeRetried: boolean | null;
  status: 'passed' | 'skipped' | 'failed' | 'incomplete';
  nonPassingSteps: { id: string; status: TestStepResultStatus; message?: string }[];
}
interface CaseResult extends CaseSource {
  id: string;
  name: string;
  status: Attempt['status'] | 'missing' | 'duplicate' | 'deferred';
  attempts: Attempt[];
}
interface Row {
  id: string;
  file: string;
  name: string;
  cases: number;
  passedGherkinCases: number;
  regressionTests: string[];
  deferred: { tag: string; reason: string } | null;
  gherkinCases: CaseResult[];
}

const problems: string[] = [];
const filePath = (uri: string) => relative(process.cwd(), resolve(uri)).split(sep).join('/');
const locationKey = ({ file, featureLine, scenarioLine, examplesLine, rowLine }: Location) =>
  JSON.stringify([file, featureLine, scenarioLine, examplesLine, rowLine]);
const describeCase = ({ file, scenarioLine, rowLine, example }: CaseSource, id: string) =>
  `${id} ${file}:${rowLine ?? scenarioLine}${example ? ` ${JSON.stringify(example)}` : ''}`;

function register<K, V>(map: Map<K, V>, key: K, value: V, kind: string) {
  if (map.has(key)) problems.push(`Duplicate ${kind}: ${key}`);
  else map.set(key, value);
}

function identity(tags: readonly { name: string }[]) {
  const matches = tags.filter(tag => /^@BT_[A-Z]\d+$/.test(tag.name));
  if (matches.length !== 1) throw new Error('Every scenario must have exactly one @BT_* identity');
  return matches[0]!.name.slice(1);
}

function indexDocument({ uri, feature }: GherkinDocument) {
  const sources = new Map<string, { scenarioId: string; source: CaseSource }>();
  const scenarios: Scenario[] = [];
  if (!uri || !feature) return { scenarios, sources };
  for (const child of feature.children) {
    if (child.scenario) scenarios.push(child.scenario);
    for (const ruleChild of child.rule?.children ?? []) if (ruleChild.scenario) scenarios.push(ruleChild.scenario);
  }
  for (const scenario of scenarios) {
    const base = { file: filePath(uri), featureLine: feature.location.line, scenarioLine: scenario.location.line };
    sources.set(scenario.id, { scenarioId: scenario.id, source: { ...base, examplesLine: null, rowLine: null, example: null, duplicateOf: null } });
    for (const examples of scenario.examples) {
      const columns = examples.tableHeader?.cells.map(cell => cell.value) ?? [];
      const firstOccurrence = new Map<string, number>();
      for (const row of examples.tableBody) {
        const values = row.cells.map(cell => cell.value);
        const signature = JSON.stringify(values);
        const duplicateOf = firstOccurrence.get(signature) ?? null;
        if (duplicateOf === null) firstOccurrence.set(signature, row.location.line);
        const example = Object.fromEntries(values.map((value, index) => [columns[index]!, value]));
        sources.set(row.id, {
          scenarioId: scenario.id,
          source: { ...base, examplesLine: examples.location.line, rowLine: row.location.line, example, duplicateOf },
        });
      }
    }
  }
  return { scenarios, sources };
}

type DocumentIndex = ReturnType<typeof indexDocument>;
function caseSource(pickle: Pickle, document: DocumentIndex | undefined) {
  const [scenarioId, rowId] = pickle.astNodeIds;
  const indexed = scenarioId && document?.sources.get(rowId ?? scenarioId);
  if (!indexed || indexed.scenarioId !== scenarioId) throw new Error(`Unresolved Gherkin case: ${pickle.uri} ${pickle.name}`);
  return indexed.source;
}

function caseSignature(pickle: Pickle, source: CaseSource) {
  const tags = pickle.tags.map(tag => tag.name).sort();
  const steps = pickle.steps.map(({ text, argument }) => [text, argument]);
  return JSON.stringify([source.example, pickle.name, tags, steps]);
}

const gaps = JSON.parse(readFileSync('features/acceptance-gaps.json', 'utf8')) as Record<string, Gap>;
const expectedGaps = new Map<string, string>();
for (const [tag, gap] of Object.entries(gaps)) {
  if (!gap.reason?.trim() || !Array.isArray(gap.ids) || !gap.ids.length) throw new Error(`Invalid acceptance gap: ${tag}`);
  for (const id of gap.ids) {
    if (expectedGaps.has(id)) throw new Error(`Duplicate deferred identity: ${id}`);
    expectedGaps.set(id, tag);
  }
}

const rows = new Map<string, Row>();
const definitions = new Set<string>();
const expectedCases = new Map<string, { result: CaseResult; signature: string }>();
const files = readdirSync('features', { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.feature')).sort();
for (const file of files) {
  const path = `features/${file}`;
  const messages = generateMessages(readFileSync(path, 'utf8'), path, SourceMediaType.TEXT_X_CUCUMBER_GHERKIN_PLAIN, {
    newId: IdGenerator.incrementing(), includeGherkinDocument: true, includePickles: true, includeSource: false,
  });
  const errors = messages.filter(message => message.parseError);
  if (errors.length) throw new Error(JSON.stringify(errors));
  const document = messages.find(message => message.gherkinDocument)?.gherkinDocument;
  if (!document) throw new Error(`Missing Gherkin document: ${path}`);
  const indexed = indexDocument(document);
  for (const scenario of indexed.scenarios) {
    const id = identity(scenario.tags);
    if (definitions.has(id)) throw new Error(`Duplicate scenario identity: ${id}`);
    definitions.add(id);
  }
  for (const { pickle } of messages) {
    if (!pickle) continue;
    const id = identity(pickle.tags);
    const excluded = pickle.tags.map(tag => tag.name.slice(1)).filter(tag => Object.hasOwn(gaps, tag));
    const expected = expectedGaps.get(id);
    if (excluded.length > 1 || excluded[0] !== expected) throw new Error(`Acceptance gap registration/tag mismatch: ${id}`);
    const row: Row = rows.get(id) ?? {
      id, file, name: pickle.name, cases: 0, passedGherkinCases: 0, regressionTests: [],
      deferred: expected ? { tag: expected, reason: gaps[expected]!.reason } : null, gherkinCases: [],
    };
    const source = caseSource(pickle, indexed);
    const result: CaseResult = { ...source, id, name: pickle.name, status: row.deferred ? 'deferred' : 'missing', attempts: [] };
    register(expectedCases, locationKey(source), { result, signature: caseSignature(pickle, source) }, 'Gherkin case location');
    row.gherkinCases.push(result);
    row.cases++;
    rows.set(id, row);
  }
}
for (const id of expectedGaps.keys()) if (!rows.has(id)) throw new Error(`Deferred scenario no longer exists: ${id}`);
for (const id of definitions) if (!rows.has(id)) throw new Error(`Scenario has no executable example: ${id}`);

const unit = JSON.parse(readFileSync('test-results/vitest.json', 'utf8')) as { numTotalTests: number; numPassedTests: number; testResults: { assertionResults: { fullName: string; status: string }[] }[] };
if (unit.numTotalTests !== unit.numPassedTests) problems.push('Regression tests did not all pass');
for (const file of unit.testResults) for (const test of file.assertionResults) {
  if (test.status !== 'passed') continue;
  for (const match of test.fullName.matchAll(/\[(BT_[A-Z]\d+)\]/g)) {
    const row = rows.get(match[1]!);
    if (!row) throw new Error(`Regression links unknown scenario: ${match[1]}`);
    row.regressionTests.push(test.fullName);
  }
}

const documents = new Map<string, DocumentIndex>();
const pickles = new Map<string, Pickle>();
const plans = new Map<string, TestCase>();
const starts = new Map<string, TestCaseStarted>();
const finishes = new Map<string, TestCaseFinished>();
const steps = new Map<string, Map<string, TestStepResult>>();
const runsStarted: TestRunStarted[] = [];
const runsFinished: TestRunFinished[] = [];
for (const [lineNumber, line] of readFileSync('test-results/cucumber.ndjson', 'utf8').split('\n').entries()) {
  if (!line.trim()) continue;
  let envelope;
  try {
    envelope = parseEnvelope(line);
  } catch {
    problems.push(`Invalid Cucumber message at line ${lineNumber + 1}`);
    continue;
  }
  const { gherkinDocument, pickle, parseError, testCase, testCaseStarted, testCaseFinished, testStepFinished, testRunStarted, testRunFinished } = envelope;
  if (parseError) problems.push(`Cucumber parse error: ${parseError.message}`);
  if (gherkinDocument?.uri) register(documents, filePath(gherkinDocument.uri), indexDocument(gherkinDocument), 'reported Gherkin document');
  if (pickle) register(pickles, pickle.id, pickle, 'reported pickle');
  if (testCase) register(plans, testCase.id, testCase, 'test case');
  if (testCaseStarted) register(starts, testCaseStarted.id, testCaseStarted, 'test case start');
  if (testCaseFinished) register(finishes, testCaseFinished.testCaseStartedId, testCaseFinished, 'test case finish');
  if (testStepFinished) {
    const { testCaseStartedId, testStepId, testStepResult } = testStepFinished;
    const results = steps.get(testCaseStartedId) ?? new Map();
    register(results, testStepId, testStepResult, `step result in ${testCaseStartedId}`);
    steps.set(testCaseStartedId, results);
  }
  if (testRunStarted) runsStarted.push(testRunStarted);
  if (testRunFinished) runsFinished.push(testRunFinished);
}

const run = runsStarted[0];
if (runsStarted.length !== 1 || runsFinished.length !== 1 || !run?.id || runsFinished[0]?.testRunStartedId !== run.id || !runsFinished[0].success) {
  problems.push('Expected one complete successful Cucumber run');
}
for (const startedId of new Set([...finishes.keys(), ...steps.keys()])) {
  if (!starts.has(startedId)) problems.push(`Cucumber result without test case start: ${startedId}`);
}

for (const start of starts.values()) {
  const plan = plans.get(start.testCaseId);
  const pickle = plan ? pickles.get(plan.pickleId) : undefined;
  if (!plan || !pickle || plan.testRunStartedId !== run?.id) {
    problems.push(`Unresolved Cucumber test case: ${start.testCaseId}`);
    continue;
  }
  const id = identity(pickle.tags);
  const source = caseSource(pickle, documents.get(filePath(pickle.uri)));
  const label = describeCase(source, id);
  const expected = expectedCases.get(locationKey(source));
  if (!expected || expected.signature !== caseSignature(pickle, source) || expected.result.status === 'deferred') {
    problems.push(`Unexpected Gherkin execution: ${label}`);
    continue;
  }
  const finish = finishes.get(start.id);
  const results = steps.get(start.id);
  const plannedPickleSteps = plan.testSteps.flatMap(step => step.pickleStepId ? [step.pickleStepId] : []);
  const nonPassingSteps = plan.testSteps.flatMap(({ id }): Attempt['nonPassingSteps'] => {
    const result = results?.get(id);
    if (!result || result.status === TestStepResultStatus.PASSED) return [];
    return [{ id, status: result.status, ...(result.message ? { message: result.message } : {}) }];
  });
  let status: Attempt['status'] = 'incomplete';
  if (finish && results?.size === plan.testSteps.length && plan.testSteps.every(step => results.has(step.id)) &&
    pickle.steps.length > 0 && plannedPickleSteps.length === pickle.steps.length && pickle.steps.every((step, index) => step.id === plannedPickleSteps[index])) {
    status = 'passed';
    if (nonPassingSteps.length) status = nonPassingSteps.every(step => step.status === TestStepResultStatus.SKIPPED) ? 'skipped' : 'failed';
  }
  expected.result.attempts.push({
    number: start.attempt, testCaseId: plan.id, startedId: start.id, willBeRetried: finish?.willBeRetried ?? null, status, nonPassingSteps,
  });
}

let passedBdd = 0;
for (const { result } of expectedCases.values()) {
  const { attempts, duplicateOf } = result;
  const label = describeCase(result, result.id);
  if (duplicateOf !== null) {
    result.status = 'duplicate';
    problems.push(`Duplicate Gherkin Examples row: ${label} repeats line ${duplicateOf}`);
  } else if (result.status === 'deferred') {
    continue;
  } else if (!attempts.length) {
    problems.push(`Missing Gherkin execution: ${label}`);
  } else {
    attempts.sort((a, b) => a.number - b.number);
    const final = attempts.at(-1)!;
    if (attempts.some(attempt => attempt.testCaseId !== final.testCaseId) || new Set(attempts.map(attempt => attempt.number)).size !== attempts.length) {
      result.status = 'duplicate';
      problems.push(`Duplicate Gherkin execution: ${label}`);
    } else if (attempts.some((attempt, index) => attempt.number !== index || attempt.status === 'incomplete' || attempt.willBeRetried !== (index < attempts.length - 1))) {
      result.status = 'incomplete';
      problems.push(`Incomplete Gherkin execution: ${label}`);
    } else {
      result.status = final.status;
      if (result.status === 'passed') {
        rows.get(result.id)!.passedGherkinCases++;
        passedBdd++;
      } else {
        problems.push(`Gherkin execution ${result.status}: ${label}`);
      }
    }
  }
}

const scenarios = [...rows.values()];
const report = {
  baseline: 'v0.4 plus current implemented features',
  scope: 'XState domain, SQLite recovery, controlled model HTTP, Markdown SSR and Chromium re-entry, Pi Durable recovery and provider cost reporting',
  totals: { features: files.length, definitions: scenarios.length, cases: scenarios.reduce((sum, row) => sum + row.cases, 0),
    regressionTestsPassed: unit.numPassedTests, directlyExecutedGherkinCasesPassed: passedBdd,
    fullyExecutedGherkinDefinitions: scenarios.filter(row => row.cases === row.passedGherkinCases).length,
    definitionsWithLinkedRegressionTests: scenarios.filter(row => row.regressionTests.length > 0).length,
    deferredDefinitions: scenarios.filter(row => row.deferred).length,
    deferredCases: scenarios.filter(row => row.deferred).reduce((sum, row) => sum + row.cases, 0) },
  note: 'Regression links are not direct Gherkin execution. Every non-deferred example must pass; deferred requirements keep their original criteria.',
  problems,
  scenarios,
};
mkdirSync('reports', { recursive: true });
writeFileSync('reports/spec-coverage.json', JSON.stringify(report, null, 2) + '\n');
const table = scenarios.map(row => `| ${row.id} | ${row.name} | ${row.passedGherkinCases}/${row.cases} | ${row.regressionTests.length} | ${row.deferred ? `待验收：${row.deferred.reason}` : row.passedGherkinCases === row.cases ? '直接执行通过' : '执行检查未通过'} |`).join('\n');
const diagnostics = problems.length ? `\n## 执行诊断\n\n${problems.map(problem => `- ${problem}`).join('\n')}\n` : '';
writeFileSync('reports/spec-coverage.md', `# Gherkin 与实现覆盖报告\n\n共有 ${scenarios.length} 个场景定义、${report.totals.cases} 个展开用例。直接执行通过 ${passedBdd} 个，明确待验收 ${report.totals.deferredCases} 个；其余遗漏会令检查失败。另有 ${unit.numPassedTests} 项回归测试通过。\n\n范围：任务内核、群历史与评审、SQLite 恢复、受控模型 HTTP、Markdown 服务端渲染，以及真实 Chromium 直接执行的 BT_U01/U02/U03/U09 原网页契约。BT_D01–D13 使用 Pi Durable 持久后端，BT_D07 还使用真实 Chromium，BT_F06 核对受控提供方费用及未知值。其他浏览器功能以其实际执行入口为准。回归关联不代表场景步骤已执行。\n\n| 编号 | 场景 | Gherkin 通过/用例 | 回归关联数 | 状态与原因 |\n| --- | --- | --- | --- | --- |\n${table}\n${diagnostics}`);
console.log(JSON.stringify(report.totals, null, 2));
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
}
