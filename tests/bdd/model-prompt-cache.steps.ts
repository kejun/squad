import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { OpenAICompatibleAdapter, WorkRunner } from '../../src/index.js';
import type { WorkScope } from '../../src/runner.js';
import type { MeasurementRecord } from '../../src/measurement.js';
import { summarizeMeasurements } from '../../src/measurement-report.js';
import { WebService } from '../../src/web/service.js';
import { withFixtureAcceptance } from '../delivery-protocol-fixture.js';
import { Harness } from '../helpers.js';
import { hostUntil } from '../host-approval-fixture.js';
import { LocalFixture, localConfig } from '../local-tools-fixture.js';
import { MapReduceFixture } from '../map-reduce-fixture.js';
import { modelResponse, type CapturedModelRequest } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

type Request = CapturedModelRequest & { prompt_cache_key?: string };

// An isolated provider with a deterministic tokenizer and 128-token cache blocks.
// Only previously submitted, identical prefix tokens on the same route are readable.
function cachedFraction(previous: Request, current: Request) {
  const tokens = (request: Request) => request.messages.flatMap(message =>
    [`<${message.role}>`, ...(message.content.match(/[a-z0-9]+|[\s\S]/giu) ?? []), '<end>']);
  const prior = tokens(previous), next = tokens(current);
  let shared = 0;
  if (previous.prompt_cache_key === current.prompt_cache_key) {
    while (shared < next.length && prior[shared] === next[shared]) shared++;
  }
  return shared >= 1024 ? Math.floor(shared / 128) * 128 / next.length : 0;
}

function userBlocks(request: Request) {
  return request.messages.filter(message => message.role === 'user').map(message => JSON.parse(message.content));
}

interface CacheCase { requests: Request[]; local?: LocalFixture; owner?: Harness; service?: WebService; taskId?: string }
const cases = new WeakMap<SpecWorld, CacheCase>();
const summaries = new WeakMap<SpecWorld, MapReduceFixture[]>();
After(async function (this: SpecWorld) {
  const sample = cases.get(this);
  await sample?.service?.close();
  await sample?.local?.close();
  sample?.owner?.store.close();
  for (const map of summaries.get(this) ?? []) map.close();
});

Given('规划工作命中一个本地技能且需要连续两次查询资料', async function (this: SpecWorld) {
  const local = await LocalFixture.create();
  cases.set(this, { requests: [], local });
});
When('成员收到技能提示并按两轮查询结果完成工作', async function (this: SpecWorld) {
  const sample = cases.get(this)!, local = sample.local!;
  const room = 'cache-test', text = '使用 $local-check 查询两份资料';
  const submitted = local.h.engine.submit(room, { id: 'cache-plan', text, goal: { text, constraints: [], criteria: [], requiredArtifacts: 0 } });
  assert(submitted.ok && submitted.taskId);
  const replies = [{ type: 'web_search', query: '资料甲' }, { type: 'web_search', query: '资料乙' }, { type: 'answer', text: '已取得两份资料' }];
  const adapter = new OpenAICompatibleAdapter(local.h.config, { clock: () => local.h.now, transport: async (_url, init) => {
    sample.requests.push(JSON.parse(String(init?.body)));
    return modelResponse(replies.shift());
  } });
  const runner = new WorkRunner(local.h.engine, adapter, () => local.h.now, undefined, {
    search: async ({ query }) => ({ output: {} as never, text: `${query}的回执` }), fetch: async () => assert.fail('unexpected fetch'),
  }, local.runtime);
  assert(await runner.runOne(room, submitted.taskId));
  assert.equal(sample.requests.length, 3);
});
Then('两次续办都应保留可复用目录并收到当前回执', function (this: SpecWorld) {
  const [first, second, third] = cases.get(this)!.requests;
  assert(userBlocks(first!).some(block => block.type === 'planning_skill_hints'));
  assert(userBlocks(first!).some(block => block.type === 'tool_inventory'));
  const inventoryEnd = first!.messages.findIndex(message => message.content.includes('"type":"tool_inventory"')) + 1;
  assert.deepEqual(second!.messages.slice(0, inventoryEnd), first!.messages.slice(0, inventoryEnd));
  for (const request of [second!, third!]) assert(!userBlocks(request).some(block => block.type === 'planning_skill_hints'));
  assert.match(second!.messages.at(-1)!.content, /资料甲的回执/);
  assert.match(third!.messages.at(-1)!.content, /资料乙的回执/);
});
Then('在受控前缀缓存中两次续办各自应至少命中百分之八十的输入', function (this: SpecWorld) {
  const [first, second, third] = cases.get(this)!.requests;
  const rates = [cachedFraction(first!, second!), cachedFraction(second!, third!)];
  this.attach(JSON.stringify(rates), 'application/json');
  for (const rate of rates) assert(rate >= 0.8, `本次续办前缀命中率 ${rate}`);
});

Given('同一成员在同一模型上有两轮规划且目标版本和已固定的技能有变化', function (this: SpecWorld) {
  const config = localConfig();
  config.models!.services['local-model']!.baseUrl = 'https://api.openai.com/v1';
  cases.set(this, { requests: [], owner: new Harness(config) });
});
When('分别发出两轮规划的首个模型请求', async function (this: SpecWorld) {
  const sample = cases.get(this)!, h = sample.owner!, owner = h.claim('owner');
  const adapter = new OpenAICompatibleAdapter(h.config, { clock: () => h.now, transport: async (_url, init) => {
    sample.requests.push(JSON.parse(String(init?.body)));
    return modelResponse({ type: 'answer', text: '已完成规划' });
  } });
  const unexpected = () => assert.fail('首轮只应发送一次已授权请求');
  const scope: WorkScope = { authorizeAdditionalRequest: unexpected, findSkills: unexpected, webSearch: unexpected, webFetch: unexpected };
  for (const version of [1, 2]) {
    await adapter.execute({ ...owner, id: `${owner.id}-${version}`, goalVersion: version,
      localSkills: [{ skillId: 'local:aaaaaaaaaaaaaaaaaaaa', skillVersion: String(version).repeat(64) }],
      payload: { ...owner.payload, inputIntents: [{ goalVersion: version, spec: { okr: { keyResults: [] } } }] },
    }, new AbortController().signal, scope);
  }
});
Then('两次请求应沿用相同缓存路由且各自只提供本轮固定的技能', function (this: SpecWorld) {
  const [first, second] = cases.get(this)!.requests;
  assert.match(first!.prompt_cache_key!, /^[a-f0-9]{64}$/);
  assert.equal(second!.prompt_cache_key, first!.prompt_cache_key);
  assert.deepEqual(first!.messages[0], second!.messages[0]);
  const inputs = [first!, second!].map(request => userBlocks(request).find(block => block.workId));
  assert.deepEqual(inputs.map(input => input.goalVersion), [1, 2]);
  assert.deepEqual(inputs.map(input => input.pinnedSkills), [
    [{ skillId: 'local:aaaaaaaaaaaaaaaaaaaa', skillVersion: '1'.repeat(64) }],
    [{ skillId: 'local:aaaaaaaaaaaaaaaaaaaa', skillVersion: '2'.repeat(64) }],
  ]);
});
Then('在受控前缀缓存中第二轮规划应至少命中百分之八十的输入', function (this: SpecWorld) {
  const [first, second] = cases.get(this)!.requests;
  const rate = cachedFraction(first!, second!);
  this.attach(JSON.stringify(rate), 'application/json');
  assert(rate >= 0.8, `新一轮规划前缀命中率 ${rate}`);
});

Given('网页服务可访问已注册的本地技能并保存模型用量', async function (this: SpecWorld) {
  const local = await LocalFixture.create();
  const sample: CacheCase = { local, requests: [] };
  cases.set(this, sample);
  const replies = [{ type: 'loadSkill', skillId: local.skillId },
    { type: 'readSkillResource', skillId: local.skillId, path: 'references/guide.md' }, { type: 'answer', text: '已读技能说明' }];
  const config = localConfig();
  const adapter = new OpenAICompatibleAdapter(config, { transport: async (_url, init) => {
    const request: Request = JSON.parse(String(init?.body));
    sample.requests.push(request);
    const check = request.messages[0]!.content.includes('executing check work');
    const output = check ? { type: 'check', passed: true, gaps: [] } : replies.shift();
    const response = await modelResponse(withFixtureAcceptance(output, request)).json();
    return Response.json({ ...response, usage: { prompt_tokens: 2000,
      prompt_tokens_details: { cached_tokens: sample.requests.length === 1 ? 0 : 1600 } } });
  } });
  sample.service = new WebService(config, join(local.root, 'cache.sqlite'), adapter, undefined, false, local.runtime);
  await sample.service.ready();
});
When('用户在网页发起技能任务并完成两次工具读取', async function (this: SpecWorld) {
  const sample = cases.get(this)!, service = sample.service!;
  const room = service.createRoom();
  const submit = service.submit(room.id, { id: 'web-cache-test', text: '使用 $local-check 读取技能说明' });
  assert(submit.ok && submit.taskId);
  sample.taskId = submit.taskId;
  await hostUntil(() => service.engine.view(room.id, submit.taskId!)?.context.outcome, outcome => outcome === 'complete');
});
Then('首次规划应收到技能提示且续办只携带旧工具回执的摘要', function (this: SpecWorld) {
  const { requests, local } = cases.get(this)!;
  const hint = userBlocks(requests[0]!).find(block => block.type === 'planning_skill_hints');
  assert(hint?.bySkillId[local!.skillId]);
  const blocks = userBlocks(requests[2]!);
  assert(!blocks.some(block => block.type === 'planning_skill_hints'));
  const receipts = blocks.filter(block => block.type === 'local_tool_result');
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0].code, 'loadSkill');
  assert.equal(receipts[0].bodyIncluded, false);
  assert.equal(receipts[1].code, 'readSkillResource');
  assert(JSON.stringify(receipts[1]).includes('真实引用资料'));
});
Then('任务的缓存报告应包含网页发起的每次模型传输', function (this: SpecWorld) {
  const sample = cases.get(this)!;
  const db = new DatabaseSync(join(sample.local!.root, 'cache.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare("SELECT detail FROM web_events WHERE taskId = ? AND kind = 'measurement' ORDER BY id").all(sample.taskId!);
    const records = rows.map(row => JSON.parse(String(row.detail)) as MeasurementRecord);
    const cache = summarizeMeasurements(records)[0]!.usage.promptCache;
    assert.equal(cache.requests.length, sample.requests.length);
    assert.deepEqual(cache.requests.map(request => request.hitRate), [0, 0.8, 0.8, 0.8]);
  } finally { db.close(); }
});

const summaryQuestions = ['按数据来源汇总两份材料', '按核验结论汇总两份材料'];
Given('两个讨论汇总使用相同成员成果和不同的当前问题', async function (this: SpecWorld) {
  const maps: MapReduceFixture[] = [];
  summaries.set(this, maps);
  for (const question of summaryQuestions) {
    const map = new MapReduceFixture();
    maps.push(map);
    assert(map.submit(question).ok);
    await map.run();
    await map.beginParallel();
    map.releaseMaps();
    await map.parallel;
    assert.equal(map.pending('discussionSummary').length, 1);
  }
});
When('协调员分别收到这两份汇总工作', async function (this: SpecWorld) {
  for (const map of summaries.get(this)!) assert(await map.run());
});
Then('两次汇总均应收到完整成果与各自问题，且第二次在受控前缀缓存中至少命中百分之八十的输入', function (this: SpecWorld) {
  const requests = summaries.get(this)!.map(map => map.requests.find(request => request.kind === 'discussionSummary')!);
  const contexts = requests.map(request => userBlocks(request).find(block => block.workId).context);
  assert.deepEqual(contexts.map(context => context.discussion.request), summaryQuestions);
  assert.equal(contexts[0].discussion.results.length, 2);
  assert.deepEqual(contexts[1].discussion.results, contexts[0].discussion.results);
  const rate = cachedFraction(requests[0]!, requests[1]!);
  assert(rate >= 0.8, `讨论汇总可复用比例 ${rate}`);
});
