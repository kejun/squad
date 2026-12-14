import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { groupResultBytes } from '../../src/task/result-aggregation.ts';
import { savedPageCodePoints } from '../../src/saved-page.ts';
import { MapModel, modelMapIntent } from '../../tests/map-model-gate-fixture.ts';
import { finishPartition } from '../../tests/owner-result-aggregation-model-fixture.ts';

const bytes = value => Buffer.byteLength(JSON.stringify(value));
const outputTokens = 1024;
const largeWindow = 65_000;
const examples = [
  { name: 'legacy', lengths: [9200, 6800], bound: false },
  { name: 'assigned', lengths: [9200, 6800], bound: true },
  { name: 'overlap', lengths: [6700, 6400, 600], bound: true },
  { name: 'saved pages', lengths: [18_000, 6800], bound: true },
  { name: 'publication', lengths: [6700, 6400, 600], bound: true, publication: true },
];

// Run the normal planning, partition settlement, and group/owner scheduling paths.
function handoff(example, memberWindow, ownerWindow) {
  const model = new MapModel(input => {
    input.config.limits.assists = 20;
    if (example.publication) input.config.reviewCollaborativeDelivery = true;
    for (const bot of input.config.bots) bot.model = bot.id === input.owner ? 'owner' : 'member';
    const service = input.config.models.services.test;
    input.config.models.services.owner = { ...service, maxTokens: outputTokens, contextWindowTokens: ownerWindow };
    input.config.models.services.member = { ...service, maxTokens: outputTokens, contextWindowTokens: memberWindow };
  });
  const plan = modelMapIntent();
  const term = '本案"金额𠮷"和换行\n待说明';
  plan.acceptanceCriteria.push(term);
  const parts = plan.decomposition.partitions;
  if (example.lengths.length === 3) parts.push({ ...parts[0], id: 'gamma' });
  if (example.bound) for (const part of parts) part.criterionRefs = [term, '仅使用公开资料'];
  model.interpret(plan);
  for (const length of example.lengths) {
    const work = model.claim(model.pending('assistance')[0]);
    assert(finishPartition(model, work, 'x'.repeat(length)).ok);
  }
  const jobs = model.pending('assistance');
  if (!jobs.length) {
    assert.equal(model.pending('discussionSummary').length, 1);
    return undefined;
  }
  assert.equal(jobs.length, 2);
  for (const job of jobs) assert(finishPartition(model, model.claim(job), '合并结果').ok);
  return { groups: jobs.map(job => job.payload), saved: model.context.artifacts, owner: model.pending('owner')[0].payload };
}

// Price the material observed at the two receiving roles, including UTF-8 and JSON escaping.
// One 256-byte framing allowance and three pages of instructions are reserved per call.
function requiredWindows({ groups, saved, owner }) {
  const reserve = outputTokens + 3 * savedPageCodePoints + 256;
  const member = Math.max(...groups.map(({ goal, request, synthesis, acceptanceCriteria, sources, artifacts }) => {
    let cost = bytes({ goal, request, synthesis, acceptanceCriteria });
    for (const source of sources) {
      const entries = artifacts.filter(item => source.artifactIds.includes(item.id));
      const full = entries.map(entry => ({ ...entry, content: saved.find(item => item.id === entry.id).content }));
      cost += bytes(source) + bytes(full);
      if (entries.some(entry => entry.content === undefined)) {
        cost += 1024 * full.reduce((sum, item) => sum + Math.max(1, Math.ceil([...item.content].length / savedPageCodePoints)), 0);
      }
    }
    return reserve + cost;
  }));
  const { goal, request, synthesis, inputIntents, acceptanceCriteria, inputs, sourceArtifact, partitions } = owner;
  const fixed = bytes({ goal, request, synthesis, inputIntents, acceptanceCriteria, inputs, sourceArtifact, partitions });
  // Root admission requires strictly more than the reserved result and source references.
  const root = reserve + fixed + bytes(owner.groups.flatMap(group => group.sources)) + groups.length * (groupResultBytes + 384) + 1;
  return { member, root };
}

const rows = [];
const isPublication = item => item.sources.some(source => source.kind === 'publication');
for (const example of examples) {
  const material = handoff(example, largeWindow, largeWindow);
  assert(material, example.name);
  const shared = material.owner.acceptanceCriteria.filter(isPublication);
  assert.equal(shared.length, example.publication ? 1 : 0);
  for (const group of material.groups) {
    assert.equal(group.acceptanceCriteria.length, (example.bound ? 2 : 0) + shared.length);
    assert.deepEqual(group.acceptanceCriteria.filter(isPublication), shared);
  }
  if (example.lengths.length === 3) assert(material.groups.some(group => group.sources.length === 2));
  if (example.name === 'saved pages') assert(material.groups.some(group => group.artifacts.some(item => item.content === undefined)));
  for (const [role, minimum] of Object.entries(requiredWindows(material))) {
    const criteria = role === 'member' ? material.groups[0].acceptanceCriteria : material.owner.acceptanceCriteria;
    const omittedBytes = bytes(criteria) - bytes([]);
    const sharedBytes = bytes(criteria) - bytes(criteria.filter(item => !isPublication(item)));
    if (example.publication) assert(sharedBytes > 0);
    for (const window of [minimum - 1, minimum, minimum + 1]) {
      const at = limit => Boolean(handoff(example, role === 'member' ? limit : largeWindow, role === 'root' ? limit : largeWindow));
      // Negative control: observing the real scheduler with this many extra bytes simulates
      // crediting the role for the criteria while the receiver still gets the same material.
      rows.push({ role, window, minimum, admitted: at(window), credited: at(window + omittedBytes),
        ...(example.publication ? { creditedPublication: at(window + sharedBytes) } : {}) });
    }
  }
}

function solve(label, select, badState, expected) {
  const word = number => {
    assert(Number.isInteger(number) && number >= 0 && number < 2 ** 32);
    return '(_ bv' + number + ' 32)';
  };
  const relation = rows.map((row, i) => '(and (= row ' + word(i) + ') (= window ' + word(row.window)
    + ') (= needed ' + word(row.minimum) + ') (= admitted ' + select(row) + '))').join('\n');
  const query = '(set-logic QF_BV)\n' + ['row', 'window', 'needed'].map(key => '(declare-const ' + key + ' (_ BitVec 32))').join('\n')
    + '\n(declare-const admitted Bool)\n(assert (or ' + relation + '))\n(assert ' + badState + ')\n(check-sat)';
  const check = input => execFileSync('z3', ['-in'], { input, encoding: 'utf8', timeout: 10_000 }).trim();
  const result = check(query);
  console.log(label, result === 'sat' ? check(query + '\n(get-value (row window needed admitted))') : result);
  assert.equal(result, expected, label);
}

const underfunded = '(and admitted (bvult window needed))';
solve('Admitted below receiver byte requirement', row => row.admitted, underfunded, 'unsat');
solve('Rejected at funded boundary', row => row.admitted, '(and (not admitted) (bvuge window needed))', 'unsat');
for (const role of ['member', 'root']) {
  solve('Credit omitted criteria to ' + role, row => row.role === role ? row.credited : row.admitted, underfunded, 'sat');
  solve('Credit only the publication criterion to ' + role,
    row => row.role === role ? row.creditedPublication ?? row.admitted : row.admitted, underfunded, 'sat');
}
