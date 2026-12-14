import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { maximumCount } from '../../src/budget-defaults.ts';
import { publicationRepairExhausted, publicationRepairLimits } from '../../src/task/publication-repair.ts';
import { deliveryHost } from '../../tests/delivery-composition-fixture.ts';
import { publicationRepairModel } from '../../tests/publication-repair-limit-model-fixture.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { consecutive, total } = publicationRepairLimits;
assert.deepEqual([consecutive, total], [3, 5], 'Review BT_F121–122 before changing the bounds');

function checkGraph(directory) {
  assert(process.env.TLA2TOOLS_JAR, 'Set TLA2TOOLS_JAR to the pinned v1.7.4 jar');
  const jar = resolve(process.env.TLA2TOOLS_JAR);
  assert.equal(createHash('sha256').update(readFileSync(jar)).digest('hex'),
    '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88');
  const model = join(root, 'specs/tla/PublicationRepair');
  writeFileSync(join(directory, 'PublicationRepair.tla'), readFileSync(model + '.tla'));
  const cfg = readFileSync(model + '.cfg', 'utf8');
  assert(cfg.includes(`SameLimit = ${consecutive} TotalLimit = ${total}`));
  const traces = {};
  for (const [mutation, violation] of Object.entries({
    none: null, skipSame: 'Bounded', skipTotal: 'Accounting', reset: 'Accounting', replay: 'Accounting', late: 'Accounting',
  })) {
    writeFileSync(join(directory, 'check.cfg'), cfg.replace('"none"', JSON.stringify(mutation)));
    const { status, stdout, stderr, error } = spawnSync('java', ['-XX:+UseParallelGC', '-cp', jar, 'tlc2.TLC', '-workers', '1',
      '-coverage', '1', '-config', 'check.cfg', 'PublicationRepair.tla'], { cwd: directory, encoding: 'utf8', timeout: 60_000 });
    if (error) throw error;
    if (violation) {
      assert(status === 12 && stdout.includes('Invariant ' + violation + ' is violated.'), stdout + stderr);
      const history = [...stdout.matchAll(/history = <<([12, ]*)>>/g)].at(-1)[1];
      traces[mutation] = history ? history.split(', ').map(Number) : [];
      const actions = [...stdout.matchAll(/^State \d+: <(\w+) line/gm)].map(match => match[1]);
      console.log(mutation, violation, actions.join(' → '), traces[mutation]);
    } else {
      assert.equal(status, 0, stdout + stderr);
      assert.match(stdout, /Model checking completed. No error has been found/);
      const stats = stdout.match(/\d+ states generated, (\d+) distinct states found, 0 states left on queue/);
      assert.equal(Number(stats?.[1]), 278, 'Review the explored domain or check for incomplete search');
      console.log(stats[0]);
      for (const action of ['Fail', 'Recover', 'Duplicate', 'Stale', 'OK', 'Unknown', 'Cancelled', 'Timeout']) {
        const coverage = stdout.split('\n').find(line => line.startsWith('<' + action + ' line'));
        assert.match(coverage, /: [0-9]+:[1-9][0-9]*$/);
        console.log(coverage);
      }
    }
  }
  return traces;
}

// Observe each reachable (total, streak) at the last free retry and at a
// full ledger. Lift these two classes to all 53-bit used <= cap pairs.
function checkArithmetic() {
  assert.equal(maximumCount, Number.MAX_SAFE_INTEGER);
  const word = n => '(_ bv' + n + ' 53)';
  const rows = [];
  for (let n = 1; n <= total; n++) for (let run = 1; run <= Math.min(n, consecutive); run++) {
    const { run: model, current, fail } = publicationRepairModel();
    for (let i = n - run; i > 0; i--) assert(fail(i % 2 ? 'summary' : 'text').ok);
    for (let i = 1; i < run; i++) assert(fail('text').ok);
    model.context.config.limits.retries = maximumCount;
    model.context.usage.retries = maximumCount;
    assert.equal(fail('text').code, 'OUTPUT_REPAIR_EXHAUSTED');
    assert.equal(model.context.usage.retries, maximumCount);
    model.context.usage.retries--;
    const granted = fail('text').ok;
    assert.equal(model.context.usage.retries, maximumCount - 1 + Number(granted));
    const repair = current().outputRepair.publication;
    assert.deepEqual([repair.totalFailures, repair.consecutiveFailures], [n, run]);
    assert.equal(granted, !publicationRepairExhausted(repair));
    rows.push(`(and (= n ${word(n)}) (= run ${word(run)}) (= allowed ${granted}))`);
  }
  // Negative controls pin both ledger values to the actual XState observations.
  for (const [guard, used] of [['(and free allowed)'], ['free', maximumCount - 1], ['allowed', maximumCount]]) {
    const input = `(set-logic QF_BV)
      (set-option :pp.bv-literals false)
      ${['used', 'cap', 'n', 'run'].map(key => '(declare-const ' + key + ' (_ BitVec 53))').join('\n')}
      (declare-const allowed Bool)
      (assert (or ${rows.join('\n')}))
      (assert (bvule used cap))
      (define-fun free () Bool (bvult used cap))
      (define-fun charged () (_ BitVec 53) (ite ${guard} (bvadd used ${word(1)}) used))
      (assert (or (bvult charged used) (bvugt charged cap)
        (and ${guard} (or (bvuge run ${word(consecutive)}) (bvuge n ${word(total)})))))
      ${used === undefined ? '' : `(assert (and (= cap ${word(maximumCount)}) (= used ${word(used)})))`}
      (check-sat)
      ${used === undefined ? '' : '(get-value (n run used cap charged allowed))'}`;
    const result = execFileSync('z3', ['-in'], { input, encoding: 'utf8', timeout: 10_000 }).trim();
    console.log('Retry guard', guard, result);
    assert.equal(result.split('\n')[0], used === undefined ? 'unsat' : 'sat');
  }
}

// Replay boundary witnesses in the public transaction API. Reopen before or
// after the first failure, then try an obsolete attempt and a duplicate.
async function replay(directory, backend, history, cancel = false) {
  const h = await deliveryHost(root, backend, mkdtempSync(join(directory, backend)), false, true);
  try {
    const owner = h.claim('owner');
    assert(h.send({ type: 'HELP', workId: owner.id, fence: owner, caller: 'A', target: 'B', requestId: 'notes',
      question: 'Collect facts', expected: 'Supporting facts' }).ok);
    const member = h.claim('assistance');
    assert(h.send({ type: 'HELP_RESULT', requestId: 'notes', workId: member.id, fence: member, attempt: member.attempt,
      resultId: 'notes-result', status: 'success', answer: 'Facts' }).ok);
    const check = h.deliver();
    assert(h.consume(check).ok);
    const review = h.bodyFor(check);
    const criterion = review.criteriaResults.find(item => item.criterionId.endsWith(':publication'));
    Object.assign(criterion, { status: 'failed', reason: 'Remove internal handoff details.' });
    assert(h.send(review).ok);
    let work = h.claim('owner');
    assert(work.payload.publicationRevision);
    const revision = h.context().candidate.revision;
    const snapshot = () => {
      const c = h.context();
      assert.equal(c.candidate.revision, revision);
      assert(!c.publishedDelivery);
      return { repair: c.intents.find(i => i.id === work.id).outputRepair?.publication,
        retries: c.usage.retries, ordinary: c.usage.ordinary };
    };
    const initial = snapshot().retries;
    let run = 0;
    for (const [i, key] of history.entries()) {
      const event = { type: 'REGENERATE_MODEL_OUTPUT', issue: 'invalid_work_output', intentId: work.id, attempt: work.attempt,
        id: 'repair-' + i, fence: { epoch: work.epoch, goalVersion: work.goalVersion },
        diagnostic: { invalidFields: [key === 1 ? 'text' : 'summary'] } };
      if (i === (cancel ? 0 : 1)) {
        const prior = snapshot();
        h.reopen();
        h.engine.recover(h.room);
        work = h.claim('owner');
        const resumed = snapshot();
        assert.deepEqual(resumed.repair, prior.repair);
        assert.equal(resumed.retries, prior.retries);
        assert.equal(h.send({ ...event, id: 'stale' }).code, 'STALE_ATTEMPT');
        assert.deepEqual(snapshot(), resumed);
        event.attempt = work.attempt;
      }
      assert(h.consume(work).ok);
      if (cancel && i === history.length - 1) {
        const prior = snapshot();
        assert(h.send({ type: 'STOP' }).ok);
        assert(!h.send(event).ok);
        assert.deepEqual(snapshot(), prior);
        return;
      }
      const before = h.context().usage.ordinary;
      const reply = h.send(event);
      run = history[i - 1] === key ? run + 1 : 1;
      const limit = i === history.length - 1;
      assert.equal(reply.ok, !limit, reply.code);
      if (limit) {
        assert.equal(reply.code, 'PUBLICATION_REPAIR_EXHAUSTED');
        assert.equal(h.context().outcome, 'partial');
        assert.equal(h.context().candidate.deliveryIssue.code, reply.code);
        assert(!h.send({ ...event, id: 'after-limit' }).ok);
        assert(!h.consume(work).ok);
      }
      assert(h.send(event).duplicate);
      const { repair, retries } = snapshot();
      assert.equal(repair.consecutiveFailures, run);
      assert.equal(repair.totalFailures, i + 1);
      assert.equal(retries, initial + i + Number(!limit));
      assert.equal(h.context().usage.ordinary, before);
    }
  } finally {
    h.close();
  }
}

const temp = mkdtempSync(join(tmpdir(), 'publication-repair-'));
try {
  checkArithmetic();
  const traces = checkGraph(temp);
  for (const backend of ['memory', 'sqlite']) {
    await replay(temp, backend, traces.skipSame);
    await replay(temp, backend, traces.skipTotal);
    await replay(temp, backend, traces.skipSame, true);
    console.log(backend, 'replayed both limits, reopen, stale attempt, duplicate and cancellation');
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
