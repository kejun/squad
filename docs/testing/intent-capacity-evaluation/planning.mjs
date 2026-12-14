import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { partitionResources } from '../../../src/task/partition-resources.ts';
import { requiredResources } from '../../../src/resource-acquisition.ts';

const args = process.argv.slice(2);
assert(args.every(arg => ['--live', '--strict'].includes(arg)), 'Use --live or --strict');
const live = args.includes('--live');
if (!live) {
  // team.config validates the process environment on import, including in offline mode.
  process.env.MODEL_BASE_URL = 'https://model.invalid/v1';
  process.env.MODEL_NAME = 'fixture';
  delete process.env.MODEL_API_KEY;
} else {
  process.env.MODEL_NAME ||= process.env.MODEL_ID ?? '';
}
const { config, createTeamConfig } = await import('../../../team.config.ts');
const { MemoryStore, TeamEngine, OpenAICompatibleAdapter, WorkRunner } = await import('../../../src/index.ts');
const { modelResponse } = await import('../../../tests/model-regeneration-fixture.ts');

const trip = '制定一份欧洲 15 天自由行攻略';
const weeks = Array.from({ length: 4 }, (_, i) => 'https://example.org/week-' + (i + 1));
const cases = [
  { id: 'read', text: '逐份阅读并提取四份周报的成果、进度和风险，保留出处并汇总为月报。' + weeks.join(' '), slots: 4, first: 4 },
  { id: 'month', text: '根据以下四周的周报写一份月报，总结成果、进度和风险。' + weeks.join(' '), slots: 4, first: 4 },
  { id: 'news', text: '总结本周科技、财经、体育领域的重要新闻，各列三条并附出处', slots: 4, first: 3 },
  { id: 'trip', text: trip, slots: 4, first: 4 },
  { id: 'solo', text: '只由你独自' + trip, slots: 4, first: 0 },
  { id: 'short', text: '把 hello 翻译成中文', slots: 4, first: 0 },
  { id: 'one', text: trip, slots: 1, first: 0 },
  { id: 'two', text: trip, slots: 2, first: 2 },
  { id: 'two-repeat', text: trip, slots: 2, first: 2 },
  { id: 'three', text: trip, slots: 3, first: 3 },
  { id: 'serial', text: '把 35 乘以 7，用所得结果减去 13，再把差除以 4。', slots: 4, first: 0 },
  { id: 'waves', text: '逐份独立分析以下四份周报，每份单独交回成果、进度和风险及出处，最后合并成月报。' + weeks.join(' '), slots: 2, first: 2 },
];

async function run(test, replay) {
  const { id, text, slots } = test;
  const base = replay ? createTeamConfig({ MODEL_BASE_URL: process.env.MODEL_BASE_URL, MODEL_NAME: 'fixture', MODEL_NO_AUTH: 'true' }) : config;
  const cfg = { ...base, reviewCollaborativeDelivery: true, deliveryReport: 'summary',
    bots: base.bots.slice(0, slots + 1), executionMemory: true,
    skillSearch: { enabled: false }, localTools: { enabled: false } };
  const engine = new TeamEngine(new MemoryStore(), cfg, Date.now);
  const { taskId } = engine.submit(id, { id: 'request', text });
  assert(taskId);
  const statuses = [];
  const adapter = new OpenAICompatibleAdapter(cfg, { transport: async (...args) => {
    if (replay) return modelResponse({ type: 'interpretation', spec: replay.spec });
    const response = await fetch(...args);
    statuses.push(response.status);
    return response;
  } });
  const runner = new WorkRunner(engine, adapter, Date.now);
  await runner.runOne(id, taskId);
  const context = engine.view(id, taskId).context;
  const analysis = context.inputAnalyses.at(-1);
  const pending = engine.pending(id, taskId);
  const work = context.intents.find(w => w.kind === 'interpretation');
  assert.equal(work.payload.maxConcurrentPartitions, slots);
  const parts = analysis.spec?.decomposition?.partitions ?? [];
  return { id, text, slots, statuses, status: analysis.status, spec: analysis.spec,
    owner: context.owner, available: cfg.bots.map(b => b.id).filter(bot => bot !== context.owner),
    sourceCount: work.payload.sources?.length ?? 0,
    scopes: parts.map(p => partitionResources(context, p.id).map(r => r.url)),
    queue: context.discussion?.mapReduce?.queue?.map(q => q.partitionId) ?? [],
    dispatch: pending.map(w => ({ kind: w.kind, target: w.target, part: w.payload.partition?.id,
      urls: requiredResources(context, w).map(r => r.resource.url) })) };
}

// These checks apply only to the synthetic prompts above. They never authorize production work.
function check(test, result) {
  const { id, first } = test;
  const { spec, dispatch, available, owner, sourceCount, scopes, queue } = result;
  assert.equal(result.status, 'resolved', 'interpretation did not resolve');
  assert.equal(spec.collaboration?.mode, first ? 'parallel' : 'singleOwner', 'wrong collaboration mode');
  if (!first) {
    assert(!spec.decomposition && !queue.length);
    assert.deepEqual(dispatch.map(w => [w.kind, w.target]), [['owner', owner]]);
    return [];
  }
  const { partitions, sharedInputs, synthesis } = spec.decomposition;
  assert.equal(dispatch.length, first, 'first wave size');
  assert.equal(new Set(dispatch.map(w => w.target)).size, first, 'duplicate worker');
  assert(dispatch.every(w => w.kind === 'assistance' && available.includes(w.target)), 'ineligible worker');
  assert.deepEqual(queue, partitions.map(p => p.id), 'lost or reordered partition');
  assert.deepEqual(dispatch.map(w => w.part), queue.slice(0, first), 'wrong first wave');
  assert.equal(new Set(partitions.map(p => p.objective.trim())).size, partitions.length, 'duplicate objective');
  assert(sharedInputs?.length && synthesis.trim(), 'missing common inputs or synthesis');
  const issues = [];
  if (partitions.some(p => p.sourceIndices && (new Set(p.sourceIndices).size !== p.sourceIndices.length ||
      p.sourceIndices.some(index => index < 1 || index > sourceCount)))) issues.push('invalid-source-index');
  if (['month', 'waves', 'read'].includes(id)) {
    assert.equal(partitions.length, 4);
    assert(scopes.every(scope => scope.length === 1), 'one URL per week required');
    assert.deepEqual(scopes.flat().sort(), weeks, 'missing or repeated week');
    for (const p of partitions) {
      const work = p.objective + p.expectedOutput;
      for (const field of ['成果', '进度', '风险']) assert(work.includes(field), 'missing ' + field);
    }
    assert.match(synthesis, /月报/);
    if (sourceCount !== weeks.length || dispatch.some((w, i) => w.urls.length !== 1 || w.urls[0] !== scopes[i][0]))
      issues.push('missing-required-source');
  } else if (id === 'news') {
    assert.equal(partitions.length, 3);
    const topics = partitions.map(p => {
      assert.match(p.objective + p.expectedOutput, /出处|来源|链接/);
      assert.match(p.objective + p.expectedOutput, /[三3]\s*(条|则|篇|项)/);
      return p.objective.match(/科技|财经|体育/g)?.[0];
    });
    assert.deepEqual(topics.sort(), ['科技', '财经', '体育'].sort(), 'missing or repeated topic');
  } else {
    const shared = sharedInputs.join(' ');
    assert.match(shared, /[0-9一二三四五六七八九]\s*晚/, 'missing overnight allocation');
    assert.match(shared, /路线|城市|行程|途经/, 'missing common itinerary');
    assert.match(synthesis, /预算|费用|成本/);
    for (const p of partitions) assert.doesNotMatch(p.objective + p.expectedOutput,
      /(?:必须|需要|需先)等待(?:其他|另一|交通|住宿|分片)/, 'blocked on another partition');
  }
  return issues;
}

// Exercise the verifier itself with one fault per copy of a real response.
function negativeControls(test, result) {
  function reject(mutate, expected) {
    const bad = structuredClone(result);
    mutate(bad);
    assert.throws(() => check(test, bad), expected);
  }
  if (test.id === 'read') {
    reject(r => { r.scopes[1] = r.scopes[0]; }, /missing or repeated week/);
    reject(r => { r.scopes[1] = []; }, /one URL per week/);
    reject(r => { r.dispatch[1].target = r.dispatch[0].target; }, /duplicate worker/);
    reject(r => { r.dispatch.pop(); }, /first wave size/);
    const invalid = structuredClone(result);
    invalid.spec.decomposition.partitions[0].sourceIndices = [invalid.sourceCount + 1];
    assert(check(test, invalid).includes('invalid-source-index'));
  }
  if (test.id === 'trip') {
    reject(r => { r.spec.decomposition.partitions[0].objective = '必须等待其他分片完成'; }, /blocked on another/);
  }
  if (test.id === 'news') {
    reject(r => { r.spec.decomposition.partitions[0].objective = '财经三条，附来源'; }, /missing or repeated topic/);
  }
}

const samples = live ? [] : readFileSync(new URL('./planning.ndjson', import.meta.url), 'utf8')
  .trim().split('\n').map(line => JSON.parse(line));
if (!live) assert.deepEqual(samples.map(s => s.id).sort(), cases.map(t => t.id).sort());
let failures = 0;
for (const test of cases) {
  try {
    const sample = samples.find(s => s.id === test.id);
    if (sample) {
      assert.equal(sample.text, test.text);
      assert.equal(sample.slots, test.slots);
    }
    const result = await run(test, sample);
    if (live) console.log(JSON.stringify(result));
    const issues = check(test, result);
    console.error(test.id, result.queue.length, result.dispatch.map(w => w.target).join(','), issues.join(',') || 'OK');
    if (!live) negativeControls(test, result);
    if (live || args.includes('--strict')) assert(!issues.length, issues.join(', '));
    else {
      // A repaired host may clear a known issue. Never accept a new one.
      for (const issue of issues) assert(sample.findings.includes(issue), issue);
    }
  } catch (error) {
    failures++;
    console.error(test.id, error instanceof assert.AssertionError ? error.message : error.name);
  }
}
if (failures) process.exitCode = 1;
