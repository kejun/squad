import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { canObserveSkillCatalog } from '../src/task/tool-guidance.js';
import { websiteIntent } from './internal-okr-model-fixture.js';
import { CapacityModel } from './map-capacity-model-fixture.js';

const catalogId = '1'.repeat(64);
const interpreting = () => new CapacityModel(input => { input.skillCatalogId = catalogId; });

/** BT_Y225, BT_Y226, BT_Y229 and BT_Y231 retain their existing task-state boundaries. */
export function intentToolDiscoveryModelGate() {
  const trace = interpreting();
  assert.equal(canObserveSkillCatalog(trace.context, trace.work, 0, trace.context.config), false);
  trace.claim();
  trace.consume();
  assert.equal(canObserveSkillCatalog(trace.context, trace.work, trace.sequence, trace.context.config), true);
  const denied = trace.send({ type: 'LOCAL_REQUEST', intentId: trace.work.id, operationId: 'unexpected',
    parentAttempt: trace.work.attempt, fence: trace.work, namespace: 'a'.repeat(64), requestHash: 'b'.repeat(64),
    workspaceId: 'workspace', messages: [], action: { type: 'runCli', executable: 'test', args: [] } });
  assert.equal(denied.code, 'LOCAL_TOOLS_NOT_ALLOWED');
  assert.equal(trace.context.usage.ordinary, 1);
  assert.deepEqual(trace.work.localOperations ?? [], []);
  assert.equal(trace.context.skillCatalogId, catalogId);

  assert(trace.interpret(websiteIntent).ok);
  const owner = trace.pending('owner')[0]!;
  assert(owner);
  assert.deepEqual((owner.payload.inputIntents as { spec: unknown }[])[0]?.spec, websiteIntent);
  assert(trace.send({ type: 'CLAIM', intentId: owner.id }).ok);
  const claimedOwner = trace.context.intents.find(work => work.id === owner.id)!;
  assert.equal(canObserveSkillCatalog(trace.context, claimedOwner, trace.sequence, trace.context.config), true);

  const stopped = interpreting();
  stopped.claim();
  stopped.consume();
  assert(stopped.send({ type: 'STOP' }).ok);
  assert.equal(canObserveSkillCatalog(stopped.context, stopped.work, stopped.sequence, stopped.context.config), false);

  const revoked = interpreting();
  revoked.claim();
  revoked.consume();
  const config = structuredClone(revoked.context.config);
  config.localTools = { enabled: false };
  assert.equal(canObserveSkillCatalog(revoked.context, revoked.work, revoked.sequence, config), false);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) intentToolDiscoveryModelGate();
