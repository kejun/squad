import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import fc from 'fast-check';
import { it } from 'vitest';
import { persistTask, restoreTask } from '../src/task.machine.js';
import type { Candidate } from '../src/types.js';
import { CollaborativePublicationModel } from './collaborative-publication-model-fixture.js';
import { fixtureJudgments } from './delivery-protocol-fixture.js';
import { LocalModel } from './local-model-fixture.js';
import { MapModel, modelMapIntent } from './map-model-gate-fixture.js';

const numRuns = process.env.SQUAD_PROPERTY_PROFILE === 'smoke' ? 32 : 1_000;

it('[BT_S19, BT_S21] 分片只接收分给自己的标准，交回顺序不改变汇总范围', async () => {
  const assignments = fc.array(fc.subarray(['alpha', 'beta']), { minLength: 1, maxLength: 8 });
  await fc.assert(fc.asyncProperty(assignments, fc.boolean(), async (targets, reverse) => {
    await setImmediate();
    const model = new MapModel();
    const spec = modelMapIntent();
    const rules = targets.map((_, index) => `核实第${index + 1}项的原始凭据`);
    spec.acceptanceCriteria = rules;
    for (const part of spec.decomposition!.partitions) {
      const refs = rules.filter((_, index) => targets[index]!.includes(part.id));
      if (refs.length) part.criterionRefs = refs;
    }
    model.interpret(spec);
    const works = model.pending('assistance').map(item => model.claim(item));
    assert.equal(works.length, 2);
    for (const work of reverse ? works.reverse() : works) {
      const { id, expectedOutput } = work.payload.partition as { id: string; expectedOutput: string };
      assert.equal(work.payload.expected, expectedOutput);
      assert.deepEqual(work.payload.acceptanceCriteria?.map(item => item.text),
        rules.filter((_, index) => targets[index]!.includes(id)));
      assert(model.answer(work).ok);
      assert.equal(model.pending('check').length, 0);
    }
    assert.equal(model.pending('discussionSummary').length, 1);
    assert(model.answer(model.claim(model.pending('discussionSummary')[0]!)).ok);
    const owner = model.claim(model.pending('owner')[0]!);
    const criteria = owner.payload.acceptanceCriteria!;
    for (const rule of rules) assert.equal(criteria.filter(item => item.text === rule).length, 1);
    assert(model.send({ type: 'DELIVER', workId: owner.id, fence: owner, text: '验收已完成。', artifactIds: [] }).ok);
    assert.deepEqual((model.pending('check')[0]!.payload.candidate as Candidate).acceptance?.criteria, criteria);
  }), { seed: 0x519, numRuns });
}, 120_000);

it('[BT_S20] 更换目标隔离旧主笔，重复或重叠标准在新稿和核检中只出现一次', () => {
  const rule = fc.integer({ min: 1, max: 10 }).map(id => `核对项目${id}的回款`);
  fc.assert(fc.property(fc.array(rule, { maxLength: 5 }), fc.array(rule, { minLength: 1, maxLength: 8 }),
    fc.boolean(), (constraints, criteria, late) => {
      const model = new LocalModel();
      const old = model.work;
      const goal = { text: '核对本月回款', criteria, constraints, requiredArtifacts: 0 };
      assert(model.send({ type: 'USER_INPUT', id: 'new-goal', text: goal.text, goal }).ok);
      const stale = () => model.send({ type: 'DELIVER', workId: old.id, fence: old, attempt: old.attempt,
        text: '旧目标结论', artifactIds: [] });
      if (!late) assert(!stale().ok);
      assert(model.send({ type: 'SETTLE', intentId: old.id }).ok);
      const pending = model.c.intents.find(item => item.kind === 'owner' && item.status === 'pending')!;
      assert(model.send({ type: 'CLAIM', intentId: pending.id }).ok);
      const owner = model.c.intents.find(item => item.id === pending.id)!;
      const frozen = owner.payload.acceptanceCriteria!;
      const expected = new Set([goal.text, ...constraints, ...criteria]);
      assert.deepEqual(new Set(frozen.map(item => item.text)), expected);
      assert.equal(new Set(frozen.map(item => item.id)).size, expected.size);
      assert.equal(frozen.length, expected.size);
      assert(frozen.every(item => item.goalVersion === old.goalVersion + 1 && item.sources.some(source => source.id === 'new-goal')));
      assert.equal(model.c.candidate?.revision, undefined);
      assert(model.send({ type: 'DELIVER', workId: owner.id, fence: owner, attempt: owner.attempt, text: '回款已确认。', artifactIds: [] }).ok);
      if (late) assert(!stale().ok);
      const check = model.c.intents.find(item => item.kind === 'check' && item.status === 'pending')!;
      assert.deepEqual((check.payload.candidate as Candidate).acceptance?.criteria, frozen);
      assert.deepEqual(model.c.candidate?.acceptance?.criteria, frozen);
    }), { seed: 0x520, numRuns });
}, 90_000);

it('[BT_S22, BT_F115, BT_F96] 核检范围取决于实际变更，私下说明和旧版回执均不能发布', async () => {
  const edit = fc.record({
    summary: fc.boolean(), body: fc.boolean(), file: fc.boolean(), batch: fc.nat(9999),
    flaw: fc.constantFrom('omit', 'duplicate', 'unknown'), index: fc.nat(20),
  });
  await fc.assert(fc.asyncProperty(edit, async ({ summary, body, file, batch, flaw, index }) => {
    await setImmediate();
    const run = new CollaborativePublicationModel();
    const owner = run.claim(run.pending('owner')[0]!);
    const original = { name: '清单.md', content: `第${batch}批台账` };
    const text = `本月项目已完成验收。第${batch}批。\n`.repeat(60);
    assert(run.send({ type: 'DELIVER', workId: owner.id, fence: owner, text, summary: '本月验收进展',
      artifactIds: [], artifacts: [original] }).ok);
    const prior = run.context.candidate!;
    const first = run.claimCheck();
    assert(run.review(first, false, '请核对摘要与正文的数量。').ok);
    const writer = run.claim(run.pending('owner')[0]!);
    const notes = `内部交接记录-${batch}`;
    const revised = body ? text + '包含复验。' : text;
    const headline = summary ? `第${batch}批已验收` : '本月验收进展';
    assert(run.send({ type: 'DELIVER', workId: writer.id, fence: writer, text: revised, summary: headline, reviewNotes: notes,
      artifactIds: file ? [] : prior.artifactIds, ...(file ? { artifacts: [
        { ...original, content: '本月复验台账', replacesArtifactId: prior.artifactIds[0]! },
      ] } : {}) }).ok);
    run.snapshot = restoreTask(persistTask(run.snapshot));
    const check = run.claimCheck();
    const current = run.context.candidate!;
    assert.equal(check.payload.summaryChangedFrom, summary && !body && !file ? prior.revision : undefined);
    assert.equal((check.payload.reviewHandoff as { notes: string }).notes, notes);
    assert.deepEqual(current.acceptance?.criteria, writer.payload.acceptanceCriteria);
    assert(!run.review(first, true).ok);
    assert.equal(run.context.messages.some(item => item.kind === 'final'), false);
    const { criteriaResults } = fixtureJudgments(current.acceptance!.criteria);
    const invalid = [...criteriaResults];
    const position = index % invalid.length;
    if (flaw === 'omit') invalid.splice(position, 1);
    if (flaw === 'duplicate') invalid[position] = invalid[(position + 1) % invalid.length]!;
    if (flaw === 'unknown') invalid[position] = { criterionId: 'G0:unknown', status: 'passed' };
    assert(run.send({ type: 'CHECK_RESULT', workId: check.id, fence: check, attempt: check.attempt,
      resultId: 'invalid', candidateRevision: current.revision!, criteriaResults: invalid }).ok);
    assert.equal(run.context.messages.some(item => item.kind === 'final'), false);
    const retry = run.claimCheck();
    assert.deepEqual(retry.payload.candidate, current);
    assert(run.send({ type: 'CHECK_RESULT', workId: retry.id, fence: retry, attempt: retry.attempt,
      resultId: 'corrected', candidateRevision: current.revision!, criteriaResults: criteriaResults.reverse() }).ok);
    const published = run.context.messages.filter(message => message.kind === 'final');
    assert.equal(published.length, 1);
    assert.deepEqual([published[0]!.text, published[0]!.detailText, published[0]!.artifactIds],
      [headline, revised.trim(), current.artifactIds]);
    assert.equal(run.context.publishedDelivery?.revision, current.revision);
    assert(!JSON.stringify([run.context.messages, current, run.context.artifacts]).includes(notes));
  }), { seed: 0x522, numRuns });
}, 180_000);
