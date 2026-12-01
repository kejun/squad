import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import { OpenAICompatibleAdapter, WorkRunner } from '../../src/index.js';
import type { WebTools } from '../../src/web-tools.js';
import { Harness } from '../helpers.js';
import { localConfig } from '../local-tools-fixture.js';
import { modelResponse, type CapturedModelRequest } from '../model-regeneration-fixture.js';
import { userMessages } from '../model-request-schema-fixture.js';
import { correctedCliAcceptance } from '../tool-guidance-acceptance.js';
import type { SpecWorld } from './steps.js';

const source = 'https://source.example/required';
const original = 'The authoritative document records the requested value.';
const purpose = '核对原始文档中的目标数据';
const missing = '缺少原文，目前无法给出完整摘要。';
const finished = { type: 'answer', text: original };
const invoke = (name: string, inputs: object, purpose: string) => ({ type: 'invokeSkill', name: `system.${name}`, inputs, purpose });
const fetchSource = invoke('web_fetch', { url: source }, purpose);
const search = (query: string) => invoke('web_search', { query }, '找到能够核实该数据的来源');
const receipt = (request: CapturedModelRequest, type: string) => userMessages(request).find(message => message.type === type);

class DecisionCase {
  readonly h: Harness;
  readonly requests: CapturedModelRequest[] = [];
  readonly replies: unknown[] = [];
  searches = 0;
  fetches = 0;
  skillSearches = 0;
  page = original;
  readonly runner: WorkRunner;

  constructor(ordinary = 30) {
    const config = localConfig();
    config.deliveryReport = 'summary';
    config.limits.ordinary = ordinary;
    this.h = new Harness(config);
    const text = `读取 ${source} 并总结文档`;
    this.h.room = 'tool-decisions';
    const submit = this.h.engine.submit(this.h.room, { id: 'goal', text, goal: { text, constraints: [], criteria: [], requiredArtifacts: 0 } });
    assert(submit.ok && submit.taskId);
    this.h.task = submit.taskId;
    const adapter = new OpenAICompatibleAdapter(config, { clock: () => this.h.now, transport: async (_url, init) => {
      this.requests.push(JSON.parse(String(init?.body)));
      assert(this.replies.length, 'Unexpected model request');
      return modelResponse(this.replies.shift());
    } });
    const web: WebTools = {
      fetch: async ({ url }) => {
        this.fetches++;
        assert.equal(url, source);
        const text = this.page;
        return { text, output: { url, finalUrl: url, status: 200, contentType: 'text/html', via: 'raw', content: text,
          totalChars: text.length, headers: {}, bytes: Buffer.byteLength(text), redirects: [], offset: 0, nextOffset: null } };
      },
      search: async ({ query }) => {
        const number = ++this.searches;
        const item = { url: number === 2 ? source : `https://unrelated.example/result-${number}`, title: `Result ${number}` };
        return { text: JSON.stringify(item), output: { items: [item], metadata: { query, requestId: String(number), latencyMs: 1 } } };
      },
    };
    this.runner = new WorkRunner(this.h.engine, adapter, () => this.h.now, async () => {
      this.skillSearches++;
      return Response.json({ skills: null });
    }, web);
  }

  async run(...replies: unknown[]) {
    this.replies.push(...replies);
    assert(await this.runner.runOne(this.h.room, this.h.task));
    assert.equal(this.replies.length, 0);
  }
}

interface Scenario {
  flow?: DecisionCase;
  cli?: Awaited<ReturnType<typeof correctedCliAcceptance>>;
  status?: string;
}
const scenarios = new WeakMap<SpecWorld, Scenario>();
function state(world: SpecWorld): Scenario {
  const current = scenarios.get(world);
  assert(current);
  return current;
}
const setup = (world: SpecWorld, ordinary?: number) => scenarios.set(world, { flow: new DecisionCase(ordinary) });
function flow(world: SpecWorld): DecisionCase {
  const current = state(world).flow;
  assert(current);
  return current;
}

Given('负责人说明需要网页来源来核对指定事实', function (this: SpecWorld) { setup(this); });
When('网页工具返回该来源', async function (this: SpecWorld) { await flow(this).run(fetchSource, search('supporting record'), finished); });
Then('下一轮模型应同时收到原调用目的和实际结果', function (this: SpecWorld) {
  const current = flow(this);
  assert.partialDeepStrictEqual(receipt(current.requests[1]!, 'web_fetch_result'), { text: original, purpose });
});
Then('后续模型仍能根据压缩后的回执识别调用目的', function (this: SpecWorld) {
  const current = flow(this);
  const compact = receipt(current.requests[2]!, 'web_fetch_result');
  assert.partialDeepStrictEqual(compact, { bodyIncluded: false, purpose });
  assert.equal(compact?.text, undefined);
  assert.equal(current.fetches, 1);
  assert.equal(current.requests.length, 3);
});

Given('已登记的 CLI 因缺少必需参数而失败', function (this: SpecWorld) { scenarios.set(this, {}); });
When('成员用回执核对帮助后补齐参数并重试', async function (this: SpecWorld) { state(this).cli = await correctedCliAcceptance(true); });
Then('成员应得到参数错误诊断和修正调用的成功结果', function (this: SpecWorld) {
  const result = state(this).cli!;
  assert.match(String(result.operations[0]?.result?.data.stderr), /missing required argument: document_id/);
  assert.equal(result.operations.at(-1)?.result?.data.stdout, 'Source doc-1\n');
});

Given('指定文档返回仅含登录提示的网页正文', function (this: SpecWorld) {
  setup(this); flow(this).page = '<main>Sign in to view this document.</main>';
});
When('负责人尝试匿名读取', async function (this: SpecWorld) {
  await flow(this).run(fetchSource, { type: 'answer', text: missing, status: 'failed' });
});
Then('回执应说明需要认证并引导使用该来源的授权读取器', function (this: SpecWorld) {
  const result = receipt(flow(this).requests[1]!, 'web_fetch_result');
  assert.partialDeepStrictEqual(result, { ok: false, code: 'WEB_FETCH_AUTHENTICATION_REQUIRED', acquired: false, purpose });
  assert.match(String(result?.instruction), /authorized reader/);
  assert.equal(result?.text, undefined);
});
Then('必需来源仍应计为未取得', function (this: SpecWorld) {
  assert.partialDeepStrictEqual(receipt(flow(this).requests[1]!, 'required_source_coverage'), { acquired: 0, missing: 1 });
});

Given('负责人使用网页搜索寻找用户要求的来源', function (this: SpecWorld) { setup(this); });
When('多次搜索返回不同的结果且「{word}」', async function (this: SpecWorld, path: string) {
  const current = flow(this);
  if (path === '有机会读到未验证的来源') {
    await current.run(search('same query'), search('same query'), fetchSource, finished);
  } else {
    const searches = Array.from({ length: 8 }, (_, index) => search(`query ${index}`));
    await current.run(...searches, { type: 'answer', text: missing, status: 'failed' });
  }
});
Then('系统应「{word}」', function (this: SpecWorld, expected: string) {
  const current = flow(this);
  const finalizations = current.requests.map(request => receipt(request, 'evidence_read_limit')).filter(item => item !== undefined);
  if (expected === '允许读取新来源并继续工作') {
    assert.equal(current.fetches, 1);
    assert.equal(current.searches, 2);
    assert.equal(finalizations.length, 0);
    assert.equal(current.h.context().outcome, 'complete');
  } else {
    assert.equal(current.fetches, 0);
    assert.equal(current.searches, 8);
    assert.equal(current.requests.length, 9);
    assert.deepEqual(finalizations.map(item => item.reason), ['toolCallStalled']);
  }
});

Given('负责人提交「{word}」且任务仍有未满足要求', function (this: SpecWorld, status: string) {
  setup(this, status === '已无额度且没有成果' ? 1 : undefined);
  state(this).status = status;
});
When('宿主结算本次负责人的回复', async function (this: SpecWorld) {
  const current = flow(this);
  const status = state(this).status;
  const partial = { type: 'answer', text: '已完成目录核对。' + missing, status: 'partial' };
  await current.run(status?.includes('部分') ? { ...partial, artifacts: [{ name: '目录核对.md', content: '已核对的目录清单' }] }
    : { type: 'answer', text: missing, status: 'failed' });
  if (status !== '重规划后仍只取得部分') return;
  await current.run({ type: 'decision', decision: { action: 'replan', reason: missing, plan: '使用获准的另一来源核对' } });
  await current.run(partial);
});
Then('应「{word}」', function (this: SpecWorld, expected: string) {
  const { h } = flow(this);
  const c = h.context();
  switch (expected) {
    case '保留阶段成果并交给协调员选择新路径':
      assert.match(c.candidate?.text ?? '', /已完成目录核对/);
      assert.equal(h.view().phase, 'coordinating');
      break;
    case '保留失败原因并交给协调员选择新路径':
      assert.equal(c.candidate, null);
      assert.equal(c.reason, missing);
      assert.equal(h.view().phase, 'coordinating');
      break;
    case '保留已有成果并以部分完成结算':
      assert.equal(c.outcome, 'partial');
      assert.equal(c.usage.replans, 1);
      assert.match(c.resilience?.frozen?.text ?? '', /缺少原文/);
      assert(c.artifacts.some(artifact => artifact.content === '已核对的目录清单'
        && c.resilience?.frozen?.artifactIds.includes(artifact.id)));
      assert.equal(h.engine.pending(h.room, h.task).filter(work => work.kind === 'facilitator').length, 0);
      break;
    default:
      assert.equal(c.outcome, 'failed');
      assert.equal(c.reason, missing);
  }
});

Given('技能搜索服务返回无法解析的结果', function (this: SpecWorld) { setup(this); });
When('模型收到技能搜索回执后改用网页搜索', async function (this: SpecWorld) {
  await flow(this).run(invoke('findSkills', { query: 'read documents' }, '找可读取原文的技能'), search('document'), finished);
});
Then('应保留技能搜索的错误分类和下一种工具的真实结果', function (this: SpecWorld) {
  const current = flow(this);
  assert.partialDeepStrictEqual(receipt(current.requests[1]!, 'skillSearchResults'),
    { ok: false, code: 'SKILL_SEARCH_INVALID_RESPONSE', purpose: '找可读取原文的技能' });
  assert.match(String(receipt(current.requests[2]!, 'web_search_result')?.text), /Result 1/);
  assert.equal(current.skillSearches, 1);
  assert.equal(current.searches, 1);
});
