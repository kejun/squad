import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { persistTask, restoreTask } from '../src/task.machine.js';
import { firstPublicationFinding } from './collaborative-publication-model-fixture.js';

export function publicationRepairModel(retries = 30) {
  const { run } = firstPublicationFinding();
  run.context.config.limits.retries = run.context.usage.retries + retries;
  run.context.config.limits.ordinary = 50;
  const work = run.claim(run.pending('owner')[0]!);
  const current = () => run.context.intents.find(item => item.id === work.id)!;
  const consume = () => assert(run.send({ type: 'CONSUME', intentId: work.id, attempt: current().attempt, fence: current() }).ok);
  const fail = (...invalidFields: string[]) => run.send({ type: 'REGENERATE_MODEL_OUTPUT', intentId: work.id,
    attempt: current().attempt, fence: current(), issue: 'invalid_work_output', diagnostic: { invalidFields } });
  return { run, work, fail, current, consume };
}

export function publicationRepairLimitModelGate(alternating: boolean) {
  const { run, current, fail, consume } = publicationRepairModel();
  const attempts = alternating ? 5 : 3;
  const retries = run.context.usage.retries;
  const revision = run.context.candidate!.revision;
  for (let i = 0; i < attempts; i++) {
    consume();
    const response = i % 2 ? fail(...(alternating ? ['summary'] : ['summary', 'text', 'text'])) : fail('text', 'summary');
    assert.equal(response.ok, i < attempts - 1);
    assert.equal(current().outputRepair!.publication!.totalFailures, i + 1);
    assert.equal(current().outputRepair!.publication!.consecutiveFailures, alternating ? 1 : i + 1);
  }
  assert.equal(run.context.reply.code, 'PUBLICATION_REPAIR_EXHAUSTED');
  assert.equal(run.snapshot.value, 'ended');
  assert.equal(run.context.usage.retries, retries + attempts - 1);
  assert.equal(current().outputRepair!.count, attempts - 1);
  assert.equal(run.context.candidate!.revision, revision);
  assert.equal(run.context.candidate!.deliveryIssue?.code, 'PUBLICATION_REPAIR_EXHAUSTED');
  assert.match(run.context.messages.at(-1)!.text, /已停止自动纠错/);
  run.assertPrivate();
}

export function resumePublicationRepair(model: ReturnType<typeof publicationRepairModel>, interruption: string) {
  const { run, work, current, consume, fail } = model;
  const prior = structuredClone(current().outputRepair!.publication);
  if (interruption === '任务恢复') {
    run.snapshot = restoreTask(structuredClone(persistTask(run.snapshot)));
    assert(run.send({ type: 'RECOVER', config: run.context.config }).ok);
  } else {
    assert.equal(interruption, '网络中断');
    consume();
    assert(run.send({ type: 'MODEL_NETWORK_WAIT', intentId: work.id, attempt: work.attempt, fence: work,
      stage: 'request', code: 'MODEL_NETWORK_ERROR' }).ok);
    run.sequence = current().modelRetry!.retryAt!;
  }
  const resumed = run.claim(current());
  assert.equal(resumed.attempt, work.attempt + 1);
  assert.equal(run.send({ type: 'REGENERATE_MODEL_OUTPUT', intentId: work.id, attempt: work.attempt, fence: work,
    issue: 'invalid_work_output', diagnostic: { invalidFields: ['text'] } }).code, 'STALE_ATTEMPT');
  consume();
  if (interruption === '网络中断') {
    assert(run.send({ type: 'MODEL_NETWORK_OK', intentId: work.id, attempt: resumed.attempt, fence: resumed }).ok);
  }
  assert.deepEqual(current().outputRepair!.publication, prior);
  const retries = run.context.usage.retries;
  assert.equal(fail('text').code, 'PUBLICATION_REPAIR_EXHAUSTED');
  assert.equal(run.context.usage.retries, retries);
}

export function publicationRepairInterruptionGate() {
  for (const interruption of ['任务恢复', '网络中断']) {
    const model = publicationRepairModel();
    const { run, work, consume, current, fail } = model;
    consume(); assert(fail('text').ok);
    consume(); assert(run.send({ type: 'REGENERATE_MODEL_OUTPUT', intentId: work.id, attempt: work.attempt,
      fence: work, issue: 'invalid_tool_request' }).ok);
    consume(); assert(fail('text').ok);
    resumePublicationRepair(model, interruption);
    assert.equal(current().outputRepair!.publication!.totalFailures, 3);
    assert.equal(run.snapshot.value, 'ended');
    run.assertPrivate();

    assert(run.send({ type: 'CONTINUE', text: '只修正文' }).ok);
    const manual = run.claim(run.pending('owner')[0]!);
    assert(manual.payload.publicationReviewHandoff);
    assert.equal(manual.outputRepair, undefined);
    for (let i = 1; i <= 3; i++) {
      assert(run.send({ type: 'CONSUME', intentId: manual.id, attempt: manual.attempt, fence: manual }).ok);
      const response = run.send({ type: 'REGENERATE_MODEL_OUTPUT', intentId: manual.id, attempt: manual.attempt,
        fence: manual, issue: 'invalid_json' });
      assert.equal(response.code, i < 3 ? 'OK' : 'PUBLICATION_REPAIR_EXHAUSTED');
    }
    assert.equal(run.snapshot.value, 'ended');
    run.assertPrivate();
    assert(run.send({ type: 'CONTINUE', text: '再修一次' }).ok);
    assert(run.send({ type: 'STOP' }).ok);
    assert.doesNotMatch(run.context.messages.at(-1)!.text, /已停止自动纠错/);
  }
  const { run, fail, consume, current } = publicationRepairModel(1);
  consume(); assert(fail('text').ok);
  consume(); assert.equal(fail('summary').code, 'OUTPUT_REPAIR_EXHAUSTED');
  assert.equal(current().outputRepair!.publication!.totalFailures, 1);
  assert.equal(run.context.usage.retries, run.context.config.limits.retries);
  run.assertPrivate();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  publicationRepairLimitModelGate(false);
  publicationRepairLimitModelGate(true);
  publicationRepairInterruptionGate();
}
