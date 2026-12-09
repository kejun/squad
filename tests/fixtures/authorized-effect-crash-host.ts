import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { LocalRuntime } from '../../src/local-runtime.js';
import { OpenAICompatibleAdapter } from '../../src/model-adapter.js';
import { WebService } from '../../src/web/service.js';
import { hostUntil } from '../host-approval-fixture.js';
import { ControlledProcessBackend, localConfig } from '../local-tools-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';

const [root] = process.argv.slice(2);
assert(root);
const runtime = await LocalRuntime.create({ dataRoot: join(root, 'runtime'), workspaceRoot: join(root, 'source'),
  skillRoots: [], cliCatalog: [], backend: new ControlledProcessBackend() });
const config = localConfig();
const actions = ['revoked', 'authorized'].map(operation => ({ type: 'runCli', executable: resolve('tests/fixtures/effect-ledger-command.mjs'),
  args: [root, operation], execution: 'host',
  reason: '核对隔离的外部操作账本' }));
let requests = 0;
const adapter = new OpenAICompatibleAdapter(config, { transport: async () => {
  const action = actions[requests++];
  assert(action, 'An unsettled physical operation must not reach another model request');
  return modelResponse(action);
} });
const service = new WebService(config, join(root, 'team.sqlite'), adapter, undefined, false, runtime);
await service.ready();
const { id: roomId } = service.createRoom('已领取宿主命令撤权与崩溃恢复');
const taskId = service.submit(roomId, { id: 'authorized-effect-crash', text: '执行隔离账本命令并说明结果' }).taskId!;
const context = () => service.engine.view(roomId, taskId)!.context;

const claimLocal = service.engine.claimLocal.bind(service.engine);
let revokedClaim: { operationId: string; sessionId: string; grantId: string } | undefined;
service.engine.claimLocal = (...args) => {
  const claim = claimLocal(...args);
  const operation = claim.operation;
  if (claim.response.ok && operation?.action.type === 'runCli' && operation.action.args.at(-1) === 'revoked'
    && operation.approval?.sessionGrantId) {
    const persisted = context().intents.flatMap(work => work.localOperations ?? []).find(item => item.id === operation.id);
    assert.equal(persisted?.status, 'claimed');
    const grantId = operation.approval.sessionGrantId;
    assert.equal(context().hostSession?.id, grantId);
    assert(operation.sessionId);
    revokedClaim = { operationId: operation.id, sessionId: operation.sessionId, grantId };
    service.revokeHostSession(roomId, { id: 'revoke-after-claim', taskId, grantId });
    assert.equal(context().hostSession, undefined);
  }
  return claim;
};

const writeJournal = runtime.journal.write.bind(runtime.journal);
runtime.journal.write = async record => {
  const work = context().intents.find(item => item.localOperations?.some(operation => operation.id === record.operationId))!;
  const operation = work.localOperations!.find(item => item.id === record.operationId)!;
  assert(operation.action.type === 'runCli');
  const label = operation.action.args.at(-1);
  if (record.phase === 'spawned') {
    await writeJournal(record);
    assert.equal((await runtime.journal.read(record.sessionId))?.identity?.pid, record.identity?.pid);
    await writeFile(join(root, `journal-spawned-${label}`), 'ready');
    return;
  }
  if (label !== 'authorized' || record.phase !== 'settled' || !record.completion?.result.ok) {
    return writeJournal(record);
  }
  const revokedExecution = revokedClaim;
  assert(revokedExecution && operation.approval?.status === 'approved');
  assert.equal(operation.status, 'running');
  assert.equal(record.completion.result.data.execution, 'host');
  assert.equal(record.completion.result.data.processRecorded, true);
  const revoked = work.localOperations!.find(item => item.id === revokedExecution.operationId)!;
  process.send!({ type: 'barrier', window: 'authorized', hostPid: process.pid, roomId, taskId, workId: work.id,
    operationId: operation.id, sessionId: operation.sessionId, workspaceId: operation.workspaceId,
    completion: record.completion, authorization: { revokedClaim: revokedExecution, revoked, modelRequests: requests } });
  await new Promise<void>(() => {});
};

const approve = async (excluded?: string) => {
  const approval = await hostUntil(() => service.snapshot(roomId).hostApprovals?.find(item => item.operationId !== excluded),
    value => !!value && value.taskId === taskId);
  assert(approval);
  const { workId, operationId, approvalId } = approval;
  service.decideHostApproval(roomId, { id: `approve-${operationId}`, taskId, workId, operationId, approvalId, decision: 'approveSession' });
  return operationId;
};
await approve(await approve());
process.on('message', () => {});
