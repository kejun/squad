import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { session } from './coordination-composition-fixture.js';
import type { TeamEngine } from '../src/engine.js';
import type { HostApproval, LocalOperation, LocalToolResult } from '../src/local-operation.js';
import type { Transaction } from '../src/store.js';
import type { ToolInventorySnapshot } from '../src/tool-inventory.js';
import type { Intent } from '../src/types.js';

export type ShardRetryAction =
  | 'ReachDeadline' | 'ClaimRead' | 'ClaimNetwork' | 'CheckReadBlocked' | 'CheckNetworkBlocked'
  | 'RevokeRead' | 'Recover' | 'ReplayOldRead' | 'ReplayOldNetwork'
  | 'FinishRead' | 'FinishNetwork' | 'FinishPeer';

type Shard = 'pilot' | 'peer' | 'network';
const pathKey = `cli:${'1'.repeat(64)}`;
const urlPrefix = 'https://www.yuque.com/team/book/';
const workspaceId = 'fixture-workspace';
const hostAction = {
  type: 'runCli' as const, executable: 'yuque', execution: 'host' as const,
  args: ['show', 'doc', 'team/book/pilot'], reason: '读取授权资料',
};
const sources: Record<Shard, string> = {
  pilot: urlPrefix + 'pilot',
  peer: urlPrefix + 'peer',
  network: 'https://unrelated.example/network',
};

function inventory(): ToolInventorySnapshot {
  return {
    schemaVersion: 1, catalogVersion: 'combined-fixture', observedAt: 0, metadataOnly: true, executionAuthority: false,
    environment: { platform: 'linux', arch: 'x64', sandbox: { available: true }, host: { approvalRequired: true } },
    cli: { catalogVersion: 'fixture', configuration: { state: 'empty', entryCount: 0 }, entries: [] },
    skills: { catalogVersion: 'fixture', complete: true, skills: [], diagnostics: [] },
    refresh: { status: 'current', checkedAt: 0 },
    readPrerequisitePaths: [{ key: pathKey, kind: 'cli', executable: 'yuque', execution: 'host', urlPrefix }],
  };
}

export async function createShardRetryFixture(root: string, backend: 'memory' | 'sqlite', directory: string) {
  const s = await session(root, backend, directory, config => {
    config.inputAnalysis = { enabled: true };
    config.models = { default: 'formal', services: { formal: { baseUrl: 'https://invalid.example/v1', model: 'fixture' } } };
    config.limits.workTimeoutMs = 120_000;
    config.bots = config.bots.filter(bot => ['A', 'B'].includes(bot.id));
  }, inventory);
  const { room, task } = s;
  let now = 0;
  let recoveryCount = 0;
  let revoked = false;
  let staleReadRejected = 0;
  let staleNetworkRejected = 0;
  const startIdentities = new Set<string>();
  const successfulSettlements = new Set<string>();
  const engine = (): TeamEngine => s.engine();
  const plan = () => s.context().discussion!.mapReduce!;
  const stateOf = (shard: Shard) => plan().queue!.find(part => part.partitionId === shard)!;
  const workOf = (shard: Shard) => {
    const id = stateOf(shard).workId;
    return id ? s.current(id) : undefined;
  };
  const readPath = () => plan().scheduling?.readPrerequisites?.find(state => state.key === pathKey);
  const command = (body: Record<string, unknown>) => {
    const result = s.send(body);
    assert(result.ok, `${body.type}: ${result.code}`);
    return result;
  };
  const consume = (work: Intent) => command({ type: 'CONSUME', intentId: work.id, attempt: work.attempt, fence: work });
  const currentOperation = (work: Intent) => engine().view(room, task)!.context.intents
    .find(item => item.id === work.id)!.localOperations!.at(-1)!;
  const passOnce = (identities: Set<string>, id: string) => {
    assert(!identities.has(id), `ExecutionIdentity: repeated ${id}`);
    identities.add(id);
  };
  const begin = (work: Intent) => {
    assert(engine().beginExecution(room, task, work), 'AllowedWorkProgress: current claimed work gets its first start');
    passOnce(startIdentities, `${work.id}:${work.attempt}`);
    assert(!engine().beginExecution(room, task, work), 'ExecutionIdentity: the same attempt cannot start again');
  };
  const claimLocal = (work: Intent, operation: LocalOperation) => {
    const { response, operation: claimed } = engine().claimLocal(room, task, work.id, operation.id, work.attempt);
    assert(response.ok && claimed, `AuthorizeRead: ${response.code}`);
    return claimed;
  };
  const prepare = (work: Intent) => {
    const operation = engine().requestLocal(room, task, work.id, work.attempt, hostAction,
      [{ role: 'assistant', content: '使用宿主读取' }], workspaceId);
    const claimed = claimLocal(work, operation);
    const approval: HostApproval = {
      id: `approval:${claimed.id}`, digest: 'd'.repeat(64), status: 'pending', expiresAt: now + 15_000,
      plan: { executable: '/usr/bin/yuque', args: hostAction.args, cwd: '/task', workspaceRevision: 'b'.repeat(64),
        executableHash: 'c'.repeat(64), environmentHash: 'e'.repeat(64), host: 'fixture-host', account: 'reader', reason: hostAction.reason },
    };
    command({ type: 'LOCAL_APPROVAL_REQUIRED', intentId: work.id, operationId: claimed.id, sessionId: claimed.sessionId, approval, fence: work });
    return currentOperation(work);
  };
  const approve = (work: Intent, operation: LocalOperation, decision: 'approve' | 'approveSession') => {
    const approval = operation.approval!;
    const result = engine().decideHostApproval(room, task, work.id, operation.id, approval.id, decision, `decide:${approval.id}`);
    assert(result.ok, `AuthorizeRead: ${result.code}`);
    return currentOperation(work);
  };
  const localStarted = (work: Intent, operation: LocalOperation) => ({
    type: 'LOCAL_STARTED', intentId: work.id, operationId: operation.id, sessionId: operation.sessionId,
    workspaceRevision: 'b'.repeat(64), isolated: false,
  });
  const startLocal = (work: Intent, operation: LocalOperation) => {
    const start = localStarted(work, operation);
    command(start);
    passOnce(startIdentities, operation.id);
    assert(!s.send(start).ok, 'ExecutionIdentity: a second launch with the same local identity must fail');
  };
  const localReceipt = (work: Intent, operation: LocalOperation, result: LocalToolResult, id: string) =>
    engine().recordLocalReadResult(room, task, { type: 'LOCAL_RESULT', at: now, id,
      intentId: work.id, operationId: operation.id, sessionId: operation.sessionId!, attempt: work.attempt,
      result, settled: true, effectsKnown: true });
  const readResult = (ready: boolean): LocalToolResult => ({
    ok: ready, code: ready ? 'succeeded' : 'failed',
    data: { exitCode: ready ? 0 : 1, stdout: ready ? '授权路径正文' : '',
      readPrerequisite: { key: pathKey, kind: ready ? 'ready' : 'device_authorization' } },
  });
  const saveLocal = (work: Intent, operation: LocalOperation, result: LocalToolResult) => {
    assert(localReceipt(work, operation, result, `receipt:${operation.id}`).ok, 'LocalSettlement: the first settlement must commit');
    passOnce(successfulSettlements, operation.id);
    assert(!localReceipt(work, operation, result, `replay:${operation.id}`).ok, 'LocalSettlement: a fresh delivery ID cannot settle an already-settled operation');
  };
  const conclusion = (work: Intent, text = '核验完成，保留原分片身份') => ({
    type: 'DISCUSSION_RESULT', discussionId: work.discussionId, workId: work.id, attempt: work.attempt,
    fence: work, status: 'success', text, artifacts: [],
  });
  const finish = (work: Intent) => {
    const result = conclusion(work);
    command(result);
    passOnce(successfulSettlements, `${work.id}:${work.attempt}`);
    assert(!s.send(result).ok, 'ShardSettlement: a fresh delivery ID cannot settle an already-settled attempt');
  };

  const observe = () => {
    const { discussion, usage, hostSession } = s.context();
    const active = (kind: 'pilot' | 'network') => workOf(kind)!.status === 'inflight' ? 1 : stateOf(kind).status === 'succeeded' ? 2 : 0;
    const pending = new Set(engine().pending(room, task).map(work => work.id));
    return {
      due: now === 20_000, read: active('pilot'), network: active('network'),
      peer: stateOf('peer').status === 'succeeded' ? 2 : stateOf('peer').workId ? 1 : 0,
      grant: !!hostSession, readReady: readPath()?.status === 'ready',
      readEligible: pending.has(workOf('pilot')!.id), networkEligible: pending.has(workOf('network')!.id),
      peerEligible: pending.has(workOf('peer')?.id ?? ''),
      ordinary: usage.ordinary - 4, retries: usage.retries,
      readAttempt: workOf('pilot')!.attempt - 1, networkAttempt: workOf('network')!.attempt - 1,
      settled: discussion!.results.length, recoveryCount, revoked, staleReadRejected, staleNetworkRejected,
    };
  };

  try {
    s.submit({ text: '分别读取三份资料并保留各自出处', goal: {
      text: Object.values(sources).join(' '), constraints: [], criteria: ['保留出处'], requiredArtifacts: 0,
    } });
    const parser = s.claim(s.find('interpretation'));
    consume(parser);
    command({ type: 'INTERPRETATION_RESULT', workId: parser.id, attempt: parser.attempt,
      fence: parser, inputId: (parser.payload.input as { id: string }).id,
      spec: { action: 'request', objective: '分别读取资料并合并结果', constraints: [], expectedOutputs: ['有出处的报告'],
        acceptanceCriteria: ['每份资料均核对'], references: [], confidence: 1, clarification: null,
        decomposition: { kind: 'mapReduce', synthesis: '合并报告并保留出处',
          partitions: Object.entries(sources).map(([id, url]) => ({ id, objective: `读取 ${url}`, expectedOutput: '已确认正文' })) },
      },
    });
    assert.equal(plan().concurrency, 1, 'SingleSlot: fixture has exactly one execution slot');
    const firstRead = s.claim(workOf('pilot')!);
    begin(firstRead);
    consume(firstRead);
    const bindRead = (work: Intent) => assert(engine().claimReadPrerequisitePath(room, task, work, pathKey).ok);
    bindRead(firstRead);
    const firstOperation = claimLocal(firstRead, approve(firstRead, prepare(firstRead), 'approveSession'));
    startLocal(firstRead, firstOperation);
    saveLocal(firstRead, firstOperation, readResult(false));
    assert(engine().deferReadPrerequisite(room, task, firstRead, pathKey).ok);
    assert.equal(stateOf('peer').status, 'queued', 'ReadPathIsolation: same-path peer waits while independent work takes the slot');
    const firstNetwork = s.claim(workOf('network')!);
    begin(firstNetwork);
    consume(firstNetwork);
    assert(engine().recordModelNetwork(room, task, { type: 'MODEL_NETWORK_WAIT', id: 'network-wait', at: now,
      intentId: firstNetwork.id, attempt: firstNetwork.attempt, fence: firstNetwork, stage: 'http', code: 'MODEL_HTTP_503', retryAfterMs: 20_000,
    }).ok);
    const savedPath = readPath();
    assert(savedPath?.status === 'waiting');
    assert.equal(savedPath.retryAt, 20_000, 'ReadRetryDeadline: read wait uses the shared controlled deadline');
    assert.equal(workOf('network')!.modelRetry?.retryAt, savedPath.retryAt, 'ContestedDeadline: both retry types actually become due together');
    now = savedPath.retryAt - 1;
    s.setNow(now);
    let priorRead = firstRead;
    const rememberLegacyNetworkDenial = () => {
      const intentId = firstNetwork.id;
      const id = `claim:${intentId}:${firstNetwork.attempt + 1}`;
      const event = { id, intentId, type: 'CLAIM' };
      // Properties are ordered as in the persisted canonical request fingerprint.
      const hash = createHash('sha256').update(JSON.stringify({ event, taskId: task })).digest('hex');
      s.store.transact(room, (tx: Transaction) => tx.remember(id, hash, {
        ok: false, code: 'MODEL_NETWORK_NOT_DUE', detail: 'MODEL_NETWORK_NOT_DUE', taskId: task,
      }));
      const receipt = s.send(event);
      assert.equal(receipt.duplicate, true, 'LegacyRetryReceipt: the old claim key reads a real saved denial');
      assert.equal(receipt.code, 'MODEL_NETWORK_NOT_DUE');
    };
    const apply = (action: ShardRetryAction) => {
      switch (action) {
        case 'ReachDeadline':
          now = 20_000;
          s.setNow(now);
          break;
        case 'ClaimRead':
          s.claim(workOf('pilot')!);
          break;
        case 'ClaimNetwork':
          s.claim(workOf('network')!);
          break;
        case 'CheckReadBlocked':
          assert.equal(engine().claim(room, task, workOf('pilot')!.id), null, 'SingleSlot: read claim requires the free slot and its deadline');
          break;
        case 'CheckNetworkBlocked':
          assert.equal(engine().claim(room, task, workOf('network')!.id), null, 'SingleSlot: network claim requires the free slot and its deadline');
          break;
        case 'Recover':
          if (workOf('pilot')!.status === 'inflight') priorRead = workOf('pilot')!;
          s.recoverRoom();
          recoveryCount++;
          break;
        case 'RevokeRead': {
          const read = workOf('pilot')!;
          begin(read);
          bindRead(read);
          const operation = claimLocal(read, prepare(read));
          assert.equal(operation.approval?.sessionGrantId, s.context().hostSession?.id);
          assert(engine().revokeHostSession(room, task, s.context().hostSession!.id, 'revoke-read').ok);
          assert.equal(s.send(localStarted(read, operation)).code, 'HOST_APPROVAL_REQUIRED', 'RevokedRead: a withdrawn grant cannot start an already-claimed operation');
          assert.equal(currentOperation(read).startedAt, undefined, 'RevokedRead: there is no execution start after withdrawal');
          saveLocal(read, operation, { ok: false, code: 'HOST_APPROVAL_REQUIRED', data: {} });
          revoked = true;
          break;
        }
        case 'ReplayOldRead':
          assert.equal(s.send(conclusion(priorRead, '过期的分片结果')).code, 'STALE_ATTEMPT', 'StaleReadSettlement: an older attempt cannot consume the active read slot');
          assert.equal(localReceipt(firstRead, firstOperation, readResult(true), `late-first-read:${staleReadRejected + 1}`).code, 'LOCAL_SESSION_MISMATCH',
            'StaleReadSettlement: an older tool receipt cannot mark the shared path ready');
          staleReadRejected++;
          break;
        case 'ReplayOldNetwork':
          assert.equal(s.send(conclusion(firstNetwork, '旧模型分片结果')).code, 'STALE_ATTEMPT',
            'StaleNetworkSettlement: an older model attempt cannot occupy the current result slot');
          staleNetworkRejected++;
          break;
        case 'FinishRead': {
          const read = workOf('pilot')!;
          if (engine().executionPhase(room, task, read) !== 'running') begin(read);
          bindRead(read);
          const prepared = prepare(read);
          if (!s.context().hostSession) {
            assert.equal(prepared.status, 'awaitingApproval');
            assert.equal(engine().claimLocal(room, task, read.id, prepared.id, read.attempt).response.ok, false,
              'AuthorizeRead: an invalidated grant requires explicit fresh approval');
          }
          const operation = claimLocal(read, prepared.status === 'awaitingApproval' ? approve(read, prepared, 'approve') : prepared);
          startLocal(read, operation);
          saveLocal(read, operation, readResult(true));
          assert.equal(readPath()?.status, 'ready', 'ReadPathIsolation: the accepted current receipt establishes readiness');
          finish(read);
          break;
        }
        case 'FinishNetwork': {
          const work = workOf('network')!;
          begin(work);
          consume(work);
          assert(engine().recordModelNetwork(room, task, { type: 'MODEL_NETWORK_OK', id: 'network-ok', at: now,
            intentId: work.id, attempt: work.attempt, fence: work }).ok);
          finish(work);
          break;
        }
        case 'FinishPeer': {
          const peer = s.claim(workOf('peer')!);
          begin(peer);
          consume(peer);
          finish(peer);
          break;
        }
      }
      return observe();
    };
    return { apply, observe, rememberLegacyNetworkDenial, close: s.close };
  } catch (error) {
    s.close();
    throw error;
  }
}
