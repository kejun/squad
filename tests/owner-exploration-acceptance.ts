import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sharedAgentBehavior } from '../src/agent-behavior.js';
import { stageSources } from '../src/task/stages.js';
import type { Intent } from '../src/types.js';
import { outputSchemas, readRequestSchema } from './model-request-schema-fixture.js';
import { SharedBehaviorFixture, assertMemberPrompt, sharedModelRoles, type SharedModelRole } from './shared-agent-behavior-acceptance.js';
import { RuntimeStageFixture, stageSave, stageSplit } from './runtime-stage-acceptance.js';

const explorationTrigger = 'When a material unverified assumption, conflicting evidence, or a definitively failed approach blocks useful progress, compare up to three genuinely different explanations or routes.';
type Request = { workId: string; context: Record<string, unknown>; messages: { role: string; content: string }[] };
const expectedTypes: Record<SharedModelRole, string[]> = {
  interpretation: ['interpretation'], owner: ['help', 'answer', 'deliver', 'blocked', 'askUser', 'stage'],
  assistance: ['answer'], facilitator: ['decision'], discussionSummary: ['answer'], check: ['check'],
};
const systemOf = (request: Request) => request.messages.find(message => message.role === 'system')!.content;
const roleOf = (request: Request) => /executing (\w+) work/.exec(systemOf(request))?.[1] as SharedModelRole;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

/** Actual HTTP and host observations. The provider's decisions remain scripted. */
export function explorationEvidence(requests: Request[], context?: unknown) {
  return { layer: 'actual-http-and-sqlite; scripted-provider-not-semantic-effect',
    requests: requests.map(request => ({ workId: request.workId, role: roleOf(request), context: request.context,
      systemSha256: sha(systemOf(request)), explorationCopies: systemOf(request).split(explorationTrigger).length - 1,
      conclusionMarkersInMessages: Object.entries(privateConclusions).filter(([, marker]) => JSON.stringify(request.messages).includes(marker)).map(([id]) => id),
      outputTypes: Object.keys(outputSchemas(readRequestSchema(request))) })), ...(context ? { savedState: context } : {}) };
}

export interface ExplorationRoleCase {
  mode: string;
  role: SharedModelRole;
  fixture: SharedBehaviorFixture | RuntimeStageFixture;
  requests?: Request[];
}

export async function prepareExplorationRole(mode: string): Promise<ExplorationRoleCase> {
  if (mode === 'owner阶段接续') {
    const fixture = await RuntimeStageFixture.open(2, 40, { deliveryReport: 'summary' });
    try {
      await fixture.runOwner(stageSave('共同事实', '来源固定，成本和权限尚无争议。'));
      assert.equal(fixture.pending('owner').length, 1);
      return { mode, role: 'owner', fixture };
    } catch (error) { await fixture.close(); throw error; }
  }
  const role = mode === 'owner格式修正' ? 'owner' : mode as SharedModelRole;
  assert(sharedModelRoles.includes(role));
  return { mode, role, fixture: await SharedBehaviorFixture.open(role, mode === 'owner格式修正' ? 'repair' : 'normal') };
}

export async function executeExplorationRole(test: ExplorationRoleCase) {
  if (test.fixture instanceof RuntimeStageFixture) {
    await test.fixture.runOwner({ type: 'deliver', text: '已基于共同事实完成当前交付。', artifactIds: [] });
  } else await test.fixture.execute();
  test.requests = test.fixture.requests;
  assert(test.requests.some(request => roleOf(request) === test.role));
  if (test.mode === 'owner格式修正') {
    const owners = test.requests.filter(request => roleOf(request) === 'owner');
    assert.equal(owners.length, 2);
    assert.equal(owners[0]!.workId, owners[1]!.workId);
  }
  if (test.mode === 'owner阶段接续') {
    assert.equal(test.requests.length, 2);
    assert.notEqual(test.requests[0]!.workId, test.requests[1]!.workId);
    assert(test.requests[1]!.context.stageProgress);
  }
}

export function assertExplorationRoleScope(test: ExplorationRoleCase) {
  assert(test.requests?.length);
  for (const request of test.requests) {
    const role = roleOf(request), system = systemOf(request);
    assert.equal(system.split(explorationTrigger).length - 1, role === 'owner' ? 1 : 0,
      `OwnerExplorationRoleScope: ${role} must receive ${role === 'owner' ? 'one' : 'no'} owner exploration instruction`);
  }
}

export function assertExplorationProtocol(test: ExplorationRoleCase) {
  assert(test.requests?.length);
  for (const request of test.requests) {
    const role = roleOf(request), system = systemOf(request);
    assert.deepEqual(Object.keys(outputSchemas(readRequestSchema(request))).sort(), [...expectedTypes[role]].sort());
    assert.equal(system.split(sharedAgentBehavior).length - 1, 1);
    assertMemberPrompt(system, test.fixture.context().intents.find(work => work.id === request.workId)!.target, test.fixture.config.bots);
    assert(system.includes('区分直接观察、他人报告、推断和假设'));
    assert(system.includes('重试、换工具或换成员仍受原授权、预算、期限和复查约束'));
    assert(system.includes('用户要求停止时，停止对应工作'));
    assert(!system.includes('Arriving at any other answer is not acceptable'));
    assert(!system.includes("Stopping isn't an option without proving the result"));
  }
}

export const simpleTable = '| 词语 | 释义 |\n| --- | --- |\n| alpha | 第一项 |\n| beta | 第二项 |';
export async function prepareSimpleExploration() {
  const text = '把 alpha=第一项、beta=第二项按原顺序整理为词语和释义两列表格，直接给出表格。';
  return RuntimeStageFixture.open(2, 40, { deliveryReport: 'summary', task: {
    text, goal: { text, constraints: ['保留原顺序'], criteria: ['两列表格包含两项原始内容'], requiredArtifacts: 0 },
  } });
}

export function assertSimpleDelivery(fixture: RuntimeStageFixture) {
  assert.equal(fixture.requests.length, 1);
  assert.equal(roleOf(fixture.requests[0]!), 'owner');
  assert.equal(fixture.context().outcome, 'complete');
  assert(fixture.context().candidate?.text.includes(simpleTable));
}

export function assertNoExplorationPipeline(fixture: RuntimeStageFixture) {
  assert.equal(fixture.context().config.deliveryReport, 'summary');
  assert.equal(fixture.context().stages, undefined);
  assert.equal(fixture.context().usage.assists, 0);
  assert(!fixture.context().intents.some(work => ['assistance', 'check', 'discussionSummary'].includes(work.kind)));
}

const privateConclusions = { 甲: '仅甲路线知道的结论：原来假设的锁不存在', 乙: '仅乙路线知道的结论：重试记录已结算', 丙: '仅丙路线知道的结论：目标版本已变化' };
type PartitionId = keyof typeof privateConclusions;
export interface IsolatedExplorationCase {
  fixture: RuntimeStageFixture; inputId: string; initial: Intent[]; third?: Request; owner?: Request;
}

export async function prepareIsolatedExploration(): Promise<IsolatedExplorationCase> {
  const text = '排查后台任务停在等待状态的原因，分别核对锁状态、重试记录与目标版本，保留调查资料与出处并汇总发现。';
  const fixture = await RuntimeStageFixture.open(2, 40, { deliveryReport: 'summary', task: {
    text, goal: { text, constraints: ['仅查询现有状态和记录'], criteria: ['分别说明锁状态、重试记录和目标版本的调查结论'], requiredArtifacts: 0 },
  } });
  try {
    await fixture.runOwner(stageSave('共同事实', '共同事实：任务停在等待状态，原因尚未确认。'));
    const inputId = fixture.context().stages!.results[0]!.id;
    await fixture.runOwner(stageSplit('分别检查不同原因', [inputId], ['甲', '乙', '丙']));
    const initial = fixture.pending('assistance');
    assert.equal(initial.length, 2);
    assert.equal(fixture.context().discussion!.mapReduce!.queue!.filter(part => part.status === 'queued').length, 1);
    return { fixture, inputId, initial };
  } catch (error) { await fixture.close(); throw error; }
}

export async function executeIsolatedExploration(test: IsolatedExplorationCase) {
  const f = test.fixture;
  const first = test.initial.find(work => (work.payload.partition as { id: string }).id === '甲')!;
  const second = test.initial.find(work => (work.payload.partition as { id: string }).id === '乙')!;
  await f.run(first, () => ({ type: 'answer', text: privateConclusions.甲 }));
  const third = f.pending('assistance').find(work => (work.payload.partition as { id: string }).id === '丙')!;
  assert(third);
  assert.equal(third.target, first.target, 'The released member must receive the queued third partition');
  await f.run(third, request => { test.third = request; return { type: 'answer', text: privateConclusions.丙 }; });
  await f.run(second, () => ({ type: 'answer', text: privateConclusions.乙 }));
  assert.equal(f.context().stages!.handoffs.length, 1);
  await f.run(f.pending('owner')[0]!, request => {
    test.owner = request;
    return { type: 'deliver', artifactIds: [], text: Object.values(privateConclusions).join('\n') };
  });
}

export function assertIsolatedPartition(test: IsolatedExplorationCase) {
  assert(test.third);
  assert.deepEqual((test.third.context.stage as { inputs: { id: string }[] }).inputs, [{ id: test.inputId }]);
  assert.equal((test.third.context.partition as { id: string }).id, '丙');
  assert(JSON.stringify(test.third.context.artifacts).includes('共同事实：任务停在等待状态'));
  assert(!JSON.stringify(test.third.context).includes(privateConclusions.甲), 'IndependentPartitionInput: a late partition must not inherit its peer conclusion');
  assert(!JSON.stringify(test.third.messages).includes(privateConclusions.甲), 'IndependentPartitionMessages: the complete request must not leak its peer conclusion');
  assert.equal(test.third.context.discussion, undefined);
  assert.equal(test.third.context.messages, undefined);
  assert.equal(test.third.context.board, undefined);
}

export function assertOriginalHandoff(test: IsolatedExplorationCase) {
  assert(test.owner);
  const c = test.fixture.context();
  const original = c.stages!.results.filter(result => result.partition);
  assert.equal(original.length, 3);
  for (const result of original) {
    const text = privateConclusions[result.partition!.id as PartitionId];
    assert(result.artifactIds.some(id => c.artifacts.some(artifact => artifact.id === id && artifact.content === text)));
    assert(JSON.stringify(test.owner.context).includes(text), 'Owner must receive the preserved original contribution');
    assert(JSON.stringify(test.owner.context).includes(result.id));
  }
  assert.equal(c.stages!.handoffs.length, 1);
  assert.equal(c.outcome, 'complete');
}

export interface RevisedExplorationCase {
  fixture: RuntimeStageFixture; originalId: string; dependentId: string; independentId: string;
  independentArtifacts: string[]; independentText: string; replacementId?: string; repairedId?: string;
  beforeRestart?: unknown; afterRestart?: unknown;
}

export async function prepareRevisedExploration(): Promise<RevisedExplorationCase> {
  const text = '核对本次住宿总成本是否超过110元预算，按新增凭证修正费用和预算结论，并保留已核实的住宿地址。';
  const fixture = await RuntimeStageFixture.open(2, 40, { deliveryReport: 'summary', task: {
    text, goal: { text, constraints: ['以凭证核实费用', '保留仍有效的独立资料'], criteria: ['说明总成本和预算差额', '提供已核实住宿地址'], requiredArtifacts: 0 },
  } });
  try {
    await fixture.runOwner(stageSave('待核对的原解释', '假设：只计算基础成本100元。'));
    const originalId = fixture.context().stages!.results.at(-1)!.id;
    await fixture.runOwner(stageSave('依赖原解释的预算结论', '按原解释，110元预算足够。', [originalId]));
    const dependentId = fixture.context().stages!.results.at(-1)!.id;
    await fixture.runOwner(stageSave('独立住宿资料', '独立核实：住宿地址为乙街8号，与成本假设无关。'));
    const independent = fixture.context().stages!.results.at(-1)!;
    return { fixture, originalId, dependentId, independentId: independent.id,
      independentArtifacts: [...independent.artifactIds],
      independentText: fixture.context().artifacts.find(artifact => artifact.id === independent.artifactIds[0])!.content };
  } catch (error) { await fixture.close(); throw error; }
}

export async function replaceAndReopen(test: RevisedExplorationCase) {
  const f = test.fixture;
  const replacement = stageSave('反证修正成本解释', '实际凭证还含附加成本15元，总成本115元；原解释被反证。');
  await f.runOwner({ ...replacement, step: { ...replacement.step, replaces: test.originalId } });
  test.replacementId = f.context().stages!.results.at(-1)!.id;
  const sources = stageSources(f.context());
  assert(!sources.usable.has(test.originalId));
  assert(!sources.usable.has(test.dependentId), 'Counterevidence must invalidate the dependent result before it is repaired');
  assert(sources.usable.has(test.independentId));
  assert(sources.usable.has(test.replacementId));
  test.beforeRestart = structuredClone(f.context().stages);
  const pending = f.pending('owner').map(work => work.id);
  f.reopen();
  test.afterRestart = structuredClone(f.context().stages);
  assert.deepEqual(test.afterRestart, test.beforeRestart);
  assert.deepEqual(f.pending('owner').map(work => work.id), pending);
}

export async function finishRevisedExploration(test: RevisedExplorationCase) {
  assert(test.replacementId);
  const update = stageSave('修正预算结论', '115元超出110元预算5元。', [test.replacementId]);
  await test.fixture.runOwner({ ...update, step: { ...update.step, replaces: test.dependentId } });
  test.repairedId = test.fixture.context().stages!.results.at(-1)!.id;
  await test.fixture.runOwner({ type: 'deliver', artifactIds: [], text: '总成本115元，超支5元；住宿地址沿用已核实的乙街8号。' });
}

export function assertSelectiveRevision(test: RevisedExplorationCase) {
  const c = test.fixture.context(), sources = stageSources(c);
  assert(!sources.usable.has(test.originalId));
  assert(!sources.usable.has(test.dependentId));
  assert(sources.usable.has(test.independentId));
  assert(sources.usable.has(test.replacementId!));
  assert(sources.usable.has(test.repairedId!));
  const independent = c.stages!.results.find(result => result.id === test.independentId)!;
  assert.deepEqual(independent.artifactIds, test.independentArtifacts);
  assert.equal(c.artifacts.find(artifact => artifact.id === independent.artifactIds[0])!.content, test.independentText);
  assert(!c.stages!.results.some(result => result.replaces === test.independentId));
}

export function assertSelectiveDelivery(test: RevisedExplorationCase) {
  const c = test.fixture.context();
  assert.equal(c.stages!.results.length, 5);
  assert.equal(c.usage.assists, 0);
  assert.equal(c.outcome, 'complete');
  assert(!c.intents.some(work => work.kind === 'check'));
  assert.equal(test.fixture.requests.length, 6);
  assert(c.candidate?.text.includes('总成本115元，超支5元'));
  assert(c.candidate?.text.includes('乙街8号'));
}
