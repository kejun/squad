import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { session } = await import(pathToFileURL(join(sourceRoot, 'tests/coordination-composition-fixture.ts')).href);
const primary = `cli:${'1'.repeat(64)}`;
const independent = `cli:${'2'.repeat(64)}`;
const account = (name) => `https://www.yuque.com/${name}/book/`;
function inventory() {
  return {
    schemaVersion: 1, catalogVersion: 'read-prerequisite-fixture', observedAt: 0, metadataOnly: true, executionAuthority: false,
    environment: { platform: 'linux', arch: 'x64', sandbox: { available: true }, host: { approvalRequired: true } },
    cli: { catalogVersion: 'fixture', configuration: { state: 'empty', entryCount: 0 }, entries: [] },
    skills: { catalogVersion: 'fixture', complete: true, skills: [], diagnostics: [] },
    refresh: { status: 'current', checkedAt: 0 },
    readPrerequisitePaths: [{ key: primary, kind: 'cli', executable: 'yuque', execution: 'sandbox', urlPrefix: account('first') },
      { key: independent, kind: 'cli', executable: 'yuque', execution: 'sandbox', urlPrefix: account('second') }],
  };
}

export async function createReadPrerequisiteDriver(root, _variant, backend, directory) {
  const s = await session(root, backend, directory, config => {
    config.inputAnalysis = { enabled: true };
    config.models = { default: 'formal', services: { formal: { baseUrl: 'https://invalid.example/v1', model: 'fixture' } } };
    config.limits.workTimeoutMs = 120_000;
  }, inventory);
  const sources = [account('first') + 'pilot', account('first') + 'peer', account('second') + 'independent'];
  const partitions = sources.map((url, index) => ({ id: `part-${index + 1}`, objective: `读取 ${url}`, expectedOutput: '已确认正文' }));
  s.submit({ text: '分别读取三份资料并保留各自出处', goal: { text: sources.join(' '), constraints: [], criteria: ['保留出处'], requiredArtifacts: 0 } });
  const parser = s.claim(s.find('interpretation'));
  assert(s.send({ type: 'CONSUME', intentId: parser.id, attempt: parser.attempt, fence: parser }).ok);
  assert(s.send({ type: 'INTERPRETATION_RESULT', workId: parser.id, attempt: parser.attempt, fence: parser, inputId: parser.payload.input.id,
    spec: { action: 'request', objective: '分别读取资料并合并结果', constraints: [], expectedOutputs: ['有出处的报告'], acceptanceCriteria: ['每份资料均核对'],
      references: [], confidence: 1, clarification: null, decomposition: { kind: 'mapReduce', synthesis: '合并报告并保留出处', partitions } } }).ok);
  const assigned = (position) => s.context().discussion.mapReduce.queue.find(part => part.partitionId === `part-${position}`);
  const initial = s.claim(s.current(assigned(1).workId));
  assert(s.send({ type: 'CONSUME', intentId: initial.id, attempt: initial.attempt, fence: initial }).ok);
  const work = () => s.current(initial.id);
  const engine = () => s.engine();
  const route = () => s.context().discussion.mapReduce.scheduling.readPrerequisites.find(item => item.key === primary);
  const pathClaim = () => assert(engine().claimReadPrerequisitePath(s.room, s.task, work(), primary).ok, 'ReadPathIsolation: pilot owns only the bound account path');
  const request = () => engine().requestLocal(s.room, s.task, work().id, work().attempt,
    { type: 'runCli', executable: 'yuque', execution: 'sandbox', args: ['show', 'doc', 'first/book/pilot'] },
    [{ role: 'assistant', content: 'Bound read' }], 'read-prerequisite-workspace');
  const operation = () => work().localOperations.at(-1);
  const localClaim = () => {
    const { response } = engine().claimLocal(s.room, s.task, work().id, operation().id, work().attempt);
    assert(response.ok, 'ReadRetryAccounting: each separately admitted local execution can be claimed once');
  };
  const physicalStart = () => {
    const op = operation();
    assert(s.send({ type: 'LOCAL_STARTED', intentId: work().id, operationId: op.id, sessionId: op.sessionId,
      workspaceRevision: 'fixture', isolated: true }).ok);
  };
  const record = (ready) => {
    const op = operation();
    const result = ready ? { ok: true, code: 'succeeded', data: { exitCode: 0, stdout: '已验证正文', readPrerequisite: { key: primary, kind: 'ready' } } }
      : { ok: false, code: 'failed', data: { exitCode: 1, stderr: 'device license authorization pending', readPrerequisite: { key: primary, kind: 'device_authorization' } } };
    assert(engine().recordLocalReadResult(s.room, s.task, { type: 'LOCAL_RESULT', at: now, id: `settle:${op.sessionId}`,
      intentId: work().id, operationId: op.id, sessionId: op.sessionId, attempt: work().attempt, result, settled: true, effectsKnown: true }).ok);
  };

  let now = 0, retryAt, recovered = false, recoveredClaim = false, earlyChecked = false;
  const setNow = (value) => { now = value; s.setNow(value); };
  pathClaim();
  request();
  localClaim();
  physicalStart();
  const initialOrdinary = s.context().usage.ordinary;
  const deadline = initial.deadline;
  const phase = () => {
    const state = route().status;
    if (state === 'validating') return 0;
    if (state === 'ready') return 7;
    if (state === 'exhausted') return 8;
    assert.equal(state, 'waiting');
    if (work().readPrerequisiteRetry.status === 'waiting') return work().status === 'pending' ? 2 : 1;
    if (work().localOperations.length === 1) return 3;
    return { queued: 4, claimed: 5, running: 6 }[operation().status];
  };
  const observe = () => ({
    phase: phase(), ordinary: s.context().usage.ordinary - initialOrdinary, retries: s.context().usage.retries,
    due: retryAt !== undefined && now >= retryAt, recovered, recoveredClaim, earlyChecked,
    peerAdmitted: assigned(2).status === 'running', exhaustedPeer: assigned(2).status === 'failed',
    otherAdmitted: engine().pending(s.room, s.task).some(other => other.id === assigned(3).workId),
  });
  const properties = () => {
    const o = observe();
    assert.equal(o.otherAdmitted, true, 'ReadPathIsolation: an independently bound account stays eligible');
    assert.equal(o.peerAdmitted, o.phase === 7, 'ReadPathIsolation: no second same-path dispatch before verified readiness');
    assert.equal(o.exhaustedPeer, o.phase === 8, 'ReadPathIsolation: only an exhausted same-path probe settles the queued peer with a gap');
    assert.equal(work().deadline, deadline, 'ReadRetryAccounting: original deadline remains in force');
    assert.equal(o.retries, Number(o.due), 'ReadRetryAccounting: at most one paid probe claim even after recovery');
    assert.equal(o.ordinary, Number(o.due) + Number(o.phase >= 5), 'ReadRetryAccounting: wait and recovery never debit ordinary budget a second time');
    if (o.phase === 2 && !o.due) {
      assert(!engine().pending(s.room, s.task).some(other => other.id === initial.id),
        'ReadRetryNotBeforeDue: a parked same-path member is not eligible before retryAt');
      assert.equal(engine().nextWake(s.room), retryAt, 'ReadRetryNotBeforeDue: task wakes at the persisted due time');
    }
  };
  const apply = (action) => {
    switch (action) {
      case 'RecordWait':
        record(false);
        retryAt = route().retryAt;
        assert(retryAt - now >= 10_000 && retryAt - now <= 30_000, 'ReadRetryNotBeforeDue: observed device delay within the supported bound');
        break;
      case 'Defer':
        assert(engine().deferReadPrerequisite(s.room, s.task, work(), primary).ok);
        break;
      case 'CheckEarly':
        setNow(retryAt - 1);
        assert.equal(engine().claim(s.room, s.task, initial.id), null, 'ReadRetryNotBeforeDue: no early probe claim');
        earlyChecked = true;
        break;
      case 'RecoverWaiting':
      case 'RecoverClaim': {
        const before = s.context().usage.ordinary;
        s.recoverRoom();
        assert.equal(s.context().usage.ordinary, before, 'ReadRetryAccounting: recovery itself spends nothing');
        assert.equal(route().retryAt, retryAt, 'ReadRetryNotBeforeDue: restart preserves due time');
        recovered = true;
        if (action === 'RecoverClaim') recoveredClaim = true;
        break;
      }
      case 'DueClaim':
        setNow(retryAt);
        s.claim(work());
        break;
      case 'ProbeRequest': request(); break;
      case 'ProbeLocalClaim': localClaim(); break;
      case 'ProbeStarted': physicalStart(); break;
      case 'ReadyReceipt': record(true); break;
      case 'ExhaustedReceipt':
        record(false);
        assert.match(assigned(2).reason ?? '', /语雀设备授权未就绪/, 'ReadPathIsolation: a confirmed persistent failure explains the same-path gap');
        break;
      default: throw new Error(`Unknown ReadPrerequisite action ${action}`);
    }
    properties();
    return observe();
  };
  return { observe, apply, properties, close: s.close };
}
