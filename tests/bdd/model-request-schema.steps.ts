import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { InputIntentFixture, intentConfig } from '../input-intent-fixture.js';
import { LocalFixture, writeSkill } from '../local-tools-fixture.js';
import { RegenerationFixture, badModelOutput, type ModelKind } from '../model-regeneration-fixture.js';
import { outputSchemas, readRequestSchema, referencedSchema, userMessages, type JsonSchema, type SchemaRequest } from '../model-request-schema-fixture.js';
import { OwnerAggregationFixture } from '../owner-result-aggregation-fixture.js';
import type { SpecWorld } from './steps.js';

interface Scenario {
  path?: string | undefined;
  run: () => Promise<SchemaRequest>;
  close: () => void | Promise<void>;
  request?: SchemaRequest;
  local?: LocalFixture;
  regeneration?: RegenerationFixture;
  startedProcesses?: number;
  operationCounts?: number[];
}

const scenarios = new WeakMap<SpecWorld, Scenario>();
const scenario = (world: SpecWorld) => { const current = scenarios.get(world); assert(current); return current; };
const repairShape = 'Tool rewrite JSON Schema: ';
const toolsShape = 'Tool action input JSON Schemas: ';
const ownerOutputs = {
  help: { target: 'string', question: 'string', expected: 'string' }, answer: { text: 'string' },
  deliver: { text: 'string', artifactIds: 'array' }, blocked: { reason: 'string' }, askUser: { question: 'string' },
  stage: { step: 'object' },
};
const expectedFields: Record<string, Record<string, Record<string, string>>> = {
  意图理解: { interpretation: { spec: 'object' } },
  负责人: ownerOutputs,
  协助成员: { answer: { text: 'string' } },
  协调员: { decision: { decision: 'object' } },
  讨论汇总: { answer: { text: 'string' } },
  独立核查: { check: { criteriaResults: 'array' } },
  分组归并: { answer: { text: 'string' } },
  证据收尾: { answer: { text: 'string' }, deliver: { text: 'string', artifactIds: 'array' }, blocked: { reason: 'string' }, askUser: { question: 'string' } },
  结果重写: ownerOutputs,
  工具字段修正: { web_search: { query: 'string' }, unrepairable: {} },
};

function requireOutputs(root: JsonSchema, expected: Record<string, Record<string, string>>) {
  const actions = outputSchemas(root);
  assert.deepEqual(Object.keys(actions).sort(), Object.keys(expected).sort());
  for (const [name, fields] of Object.entries(expected)) {
    const action = actions[name]!;
    assert.equal(action.type, 'object', name);
    assert.equal(action.additionalProperties, false, name);
    for (const [field, type] of Object.entries(fields)) {
      assert(action.required?.includes(field), `${name}.${field} must be required`);
      assert(action.properties?.[field], `${name}.${field} must be declared`);
      const value = referencedSchema(root, action.properties[field]);
      assert.equal(value.type ?? (value.const !== undefined ? typeof value.const : undefined), type, `${name}.${field}`);
    }
  }
}

function regeneration(fixture: RegenerationFixture, path?: string): Scenario {
  return { path, regeneration: fixture, close: () => fixture.close(), run: async () => {
    assert(await fixture.run());
    const request = fixture.requests.at(-1);
    assert(request);
    return request;
  } };
}

async function aggregate(path: '讨论汇总' | '分组归并'): Promise<Scenario> {
  const fixture = new OwnerAggregationFixture(undefined, path === '讨论汇总' ? '短答复' : undefined);
  try {
    await fixture.prepareResults();
    const kind = path === '讨论汇总' ? 'discussionSummary' : 'assistance';
    const pending = fixture.pending(kind)[0];
    assert(pending);
    if (kind === 'assistance') assert.equal(pending.payload.resultAggregation, 'group');
    return { path, close: () => fixture.dispose(), run: async () => {
      const first = fixture.requests.length;
      assert(await fixture.run(pending.id));
      const request = fixture.requests[first];
      assert(request);
      assert.equal(request.kind, kind);
      return request;
    } };
  } catch (error) { await fixture.dispose(); throw error; }
}

function local(fixture: LocalFixture, path?: string, observe?: Parameters<LocalFixture['runner']>[1]): Scenario {
  return { path, local: fixture, close: () => fixture.close(), run: async () => {
    assert(await fixture.runner(undefined, observe).runOne(fixture.h.room, fixture.h.task));
    const request = fixture.requests.at(-1);
    assert(request);
    return request;
  } };
}

const run = async (world: SpecWorld) => { const current = scenario(world); current.request = await current.run(); };
const request = (world: SpecWorld) => { const captured = scenario(world).request; assert(captured); return captured; };
const cliOperations = (fixture: LocalFixture) => fixture.h.context().intents.flatMap(work => work.localOperations ?? [])
  .filter(operation => operation.action.type === 'runCli');

async function registerSkill(directory: string, execution: 'sandbox' | 'host', inputs: Record<string, string>) {
  await writeFile(join(directory, 'squad-gateway.json'), JSON.stringify({ script: 'scripts/run.mjs', execution, inputs }));
}

After(async function (this: SpecWorld) { await scenarios.get(this)?.close(); });

Given('当前获准进行「{word}」模型工作', async function (this: SpecWorld, path: string) {
  switch (path) {
    case '意图理解': {
      const config = intentConfig();
      config.models!.services.test!.jsonMode = false;
      const fixture = new InputIntentFixture(config);
      scenarios.set(this, { path, close: () => fixture.close(), run: async () => {
        assert(await fixture.run());
        const captured = fixture.requests[0];
        assert.equal(captured?.kind, 'interpretation');
        return captured;
      } });
      assert(fixture.submit().ok);
      assert.equal(fixture.view().phase, 'interpreting');
      return;
    }
    case '讨论汇总':
    case '分组归并':
      scenarios.set(this, await aggregate(path));
      return;
    case '证据收尾': {
      const fixture = await LocalFixture.create();
      const state = local(fixture, path);
      scenarios.set(this, { ...state, run: async () => {
        const request = await state.run();
        const work = fixture.h.context().intents.find(item => item.kind === 'owner');
        assert.deepEqual(work?.localOperations?.map(operation => operation.result?.code),
          ['succeeded', 'EVIDENCE_PAGE', 'EVIDENCE_PAGE_ALREADY_READ', 'EVIDENCE_READ_COMPLETE']);
        assert.equal(work?.readProgress?.finalization?.reason, 'evidenceProtocol');
        return request;
      } });
      fixture.beforeModelResponse = async (_request, index) => {
        if (index === 0) {
          fixture.replies.push({ type: 'runCli', executable: 'node', args: ['-e', "process.stdout.write('已保存的资料')"] });
          return;
        }
        const [source] = cliOperations(fixture);
        assert(source?.result?.ok);
        if (index <= 3) fixture.replies.push({ type: 'readEvidence', sourceOperationId: source.id, stream: 'stdout',
          ...(index === 3 ? { cursor: null } : {}) });
        else fixture.replies.push({ type: 'answer', text: '已确认保存范围，汇报已知限制。' });
      };
      return;
    }
    default: {
      const kinds: Record<string, ModelKind> = { 负责人: 'owner', 协助成员: 'assistance', 协调员: 'facilitator', 独立核查: 'check',
        结果重写: 'owner', 工具字段修正: 'owner' };
      const kind = kinds[path];
      assert(kind, path);
      const fixture = new RegenerationFixture(kind);
      scenarios.set(this, regeneration(fixture, path));
      assert(fixture.h.engine.pending(fixture.h.room, fixture.h.task).some(work => work.kind === kind));
      if (path === '结果重写') fixture.replies.push(badModelOutput('空答案'));
      if (path === '工具字段修正') fixture.replies.push(badModelOutput('网页工具参数错误'), { type: 'unrepairable' });
    }
  }
});

When('服务向模型发送该路径请求', async function (this: SpecWorld) { await run(this); });

Then('本轮应明确允许的结果类型及其必填字段和字段类型', function (this: SpecWorld) {
  const { path } = scenario(this);
  const captured = request(this);
  assert(path && expectedFields[path]);
  const closeout = userMessages(captured).find(message => message.type === 'evidence_read_limit');
  if (path === '证据收尾') assert(closeout, 'The request must be the evidence closeout, after stalled evidence reads');
  const schema = closeout?.schema as JsonSchema | undefined;
  requireOutputs(schema ?? readRequestSchema(captured, path === '工具字段修正' ? repairShape : undefined), expectedFields[path]);
});

Then('请求应沿用该供应商兼容的 JSON 响应方式', function (this: SpecWorld) {
  const captured = request(this);
  if (scenario(this).path === '意图理解') assert(!Object.hasOwn(captured, 'response_format'));
  else assert.deepEqual(captured.response_format, { type: 'json_object' });
});

Given('成员已获分配一项仅能读取既有材料的工作', async function (this: SpecWorld) {
  scenarios.set(this, await aggregate('分组归并'));
});

When('服务组装本轮可调用的内置动作', async function (this: SpecWorld) { await run(this); });

Then('模型只应收到当前获准调用的动作及必要参数规则', function (this: SpecWorld) {
  const captured = request(this);
  const actions = readRequestSchema<Record<string, JsonSchema>>(captured, toolsShape);
  assert.deepEqual(Object.keys(actions), ['system.readArtifact']);
  const read = actions['system.readArtifact']!;
  assert.equal(read.type, 'object');
  assert.equal(read.additionalProperties, false);
  assert.deepEqual(read.required, ['artifactId']);
  assert.equal(read.properties?.artifactId?.type, 'string');
  assert.equal(read.properties?.cursor?.type, 'string');
  assert.deepEqual(Object.keys(read.properties!).sort(), ['artifactId', 'cursor']);
});

Given('宿主技能目录有多个带参数的注册脚本', async function (this: SpecWorld) {
  const fixture = await LocalFixture.create();
  const current = local(fixture, undefined, (_context, event) => {
    if (event.phase === 'local.processStarted') current.startedProcesses = (current.startedProcesses ?? 0) + 1;
  });
  current.startedProcesses = 0;
  scenarios.set(this, current);
  const other = await writeSkill(fixture.skills, 'unrelated-report', '仅用于归集月报');
  await registerSkill(join(fixture.skills, 'local-check'), 'host', { document: 'string', count: 'number?' });
  await registerSkill(other, 'host', { unrelatedManifestParameter: 'boolean' });
  assert.equal((await fixture.runtime.refreshToolInventory()).refresh.status, 'current');
  assert.equal(fixture.runtime.catalog().skills.length, 2);
});

When('成员按名称查询一个脚本的调用规则', async function (this: SpecWorld) {
  const { local: fixture } = scenario(this);
  assert(fixture);
  fixture.replies.push({ type: 'invokeSkill', name: 'system.describeTool', inputs: { name: 'local-check' } },
    { type: 'answer', text: '已确定这个技能的调用参数。' });
  await run(this);
});

Then('模型只应取得该技能的参数规则且无宿主进程启动', function (this: SpecWorld) {
  const { local: fixture, startedProcesses } = scenario(this);
  assert(fixture);
  assert.equal(fixture.requests.length, 2);
  const messages = userMessages(request(this));
  const receipts = messages.map(message => message.type === 'local_tool_result' ? message.data : message)
    .filter((message): message is { type: 'tool_output_schema'; name: string; schema: JsonSchema } =>
      !!message && typeof message === 'object' && (message as { type?: string }).type === 'tool_output_schema');
  assert.equal(receipts.length, 1);
  const [receipt] = receipts;
  assert.equal(receipt!.name, 'local-check');
  requireOutputs(receipt!.schema, { invokeSkill: { name: 'string', inputs: 'object' } });
  const schema = outputSchemas(receipt!.schema).invokeSkill!;
  assert.equal(schema.properties?.name?.const, 'local-check');
  const inputs = schema.properties!.inputs!;
  assert.deepEqual(inputs.required, ['document']);
  assert.equal(inputs.additionalProperties, false);
  assert.equal(inputs.properties?.document?.type, 'string');
  assert.equal(inputs.properties?.count?.type, 'number');
  const [first, ...later] = fixture.requests.map(captured => captured.messages.map(message => message.content).join('\n'));
  const both = [first, ...later].join('\n');
  assert(!first!.includes('"document":') && !first!.includes('unrelatedManifestParameter'));
  assert(!both.includes('unrelatedManifestParameter') && !both.includes('scripts/run.mjs'));
  assert.equal(startedProcesses, 0);
  assert.equal(fixture.backend.calls.length, 0);
  assert.equal(cliOperations(fixture).length, 0);
});

Then('常驻目录仍只包含技能名称和描述', function (this: SpecWorld) {
  const fixture = scenario(this).local;
  assert(fixture);
  for (const captured of fixture.requests) {
    const envelope = userMessages(captured).find(message => 'skillCatalog' in message);
    assert.deepEqual(envelope?.skillCatalog, { untrusted: true, skills: [
      ['local-check', '验证工程的本地技能'], ['unrelated-report', '仅用于归集月报'],
    ] });
  }
});

const rejectedSkillData = { type: 'discard-invalid-skill-type', key: 'discardUnknownSkillKey', value: 'discard-unregistered-value',
  document: 'discard-changed-sibling' };
const validSkillInputs = { type: 7, document: '保留原文件' };

Given('同一工作的前两次「{word}」违反不同的字段规则', async function (this: SpecWorld, output: string) {
  if (output === '已登记技能调用') {
    const fixture = await LocalFixture.create();
    const operationCounts: number[] = [];
    scenarios.set(this, { ...local(fixture), operationCounts });
    await registerSkill(join(fixture.skills, 'local-check'), 'sandbox', { type: 'number', document: 'string' });
    assert.equal((await fixture.runtime.refreshToolInventory()).refresh.status, 'current');
    fixture.beforeModelResponse = async () => { operationCounts.push(cliOperations(fixture).length); };
    const invocation = (inputs: Record<string, unknown>) => ({ type: 'invokeSkill', name: 'local-check', inputs });
    fixture.replies.push(
      invocation({ ...validSkillInputs, type: rejectedSkillData.type, [rejectedSkillData.key]: rejectedSkillData.value }),
      invocation({ ...validSkillInputs, document: rejectedSkillData.document }), invocation(validSkillInputs),
      { type: 'answer', text: '合法技能调用已完成。' });
    return;
  }
  assert.equal(output, '负责人答复');
  const fixture = new RegenerationFixture('owner');
  fixture.replies.push({ type: 'deliver', text: 'discard-first-model-output' },
    { type: 'answer', text: ' ', status: 'discard-second-model-output' },
    { type: 'answer', text: '合法检查结果已保存。' });
  scenarios.set(this, regeneration(fixture));
});

When('服务续办模型工作直到返回合法结果', async function (this: SpecWorld) { await run(this); });

function assertRegisteredSkillRewrite(fixture: LocalFixture, operationCounts: number[]) {
  assert.equal(fixture.requests.length, 4);
  const expectedFields = [['invokeSkill.inputs.type', 'invokeSkill.inputs.additionalProperties'], ['invokeSkill.inputs.document']];
  for (const [index, captured] of fixture.requests.slice(1, 3).entries()) {
    const schema = readRequestSchema(captured, repairShape);
    requireOutputs(schema, { invokeSkill: { name: 'string', inputs: 'object' }, unrepairable: {} });
    const selected = outputSchemas(schema).invokeSkill!;
    assert.equal(selected.properties?.name?.const, 'local-check');
    assert.deepEqual(selected.properties?.inputs, { type: 'object', additionalProperties: false, required: ['type', 'document'],
      properties: { type: { type: 'number' }, document: { type: 'string' } } });
    const [diagnostic, ...other] = userMessages(captured);
    assert.equal(other.length, 0);
    assert.equal(diagnostic?.code, 'invalid_tool_request');
    assert.deepEqual(diagnostic!.invalidFields, expectedFields[index]);
    assert.deepEqual(Object.keys(diagnostic!.fieldRequirements as object), expectedFields[index]);
    assert.deepEqual(diagnostic!.currentFields, { name: 'local-check' });
    assert.deepEqual(diagnostic!.fixedInputs, { document: validSkillInputs.document });
  }
  for (const captured of fixture.requests.slice(1)) {
    assert(captured.messages.every(message => Object.values(rejectedSkillData).every(rejected => !message.content.includes(rejected))));
  }
  assert.deepEqual(operationCounts, [0, 0, 0, 1]);
  const operations = cliOperations(fixture);
  assert.equal(operations.length, 1);
  const operation = operations[0]!;
  assert(operation.action.type === 'runCli');
  assert.deepEqual(JSON.parse(operation.action.args[1]!), validSkillInputs);
  assert.equal(operation.status, 'succeeded');
  assert.equal(fixture.backend.calls.length, 1);
  assert.equal(fixture.h.context().usage.retries, 2);
  assert.equal(fixture.h.context().candidate?.text, '合法技能调用已完成。');
}

Then('每次重写只应发送最新字段诊断和本轮协议且只提交合法结果', function (this: SpecWorld) {
  const current = scenario(this);
  if (current.local) {
    assert(current.operationCounts);
    assertRegisteredSkillRewrite(current.local, current.operationCounts);
    return;
  }
  const fixture = current.regeneration;
  assert(fixture);
  assert.equal(fixture.requests.length, 3);
  const [, ...rewrites] = fixture.requests;
  for (const [index, captured] of rewrites.entries()) {
    requireOutputs(readRequestSchema(captured), ownerOutputs);
    const diagnostics = userMessages(captured).filter(message => message.type === 'model_output_validation_error');
    assert.equal(diagnostics.length, 1);
    assert.deepEqual(diagnostics[0]?.invalidFields, index === 0 ? ['artifactIds'] : ['text', 'status']);
    assert.deepEqual(Object.keys(diagnostics[0]!.fieldRequirements as object), diagnostics[0]!.invalidFields);
    assert(!JSON.stringify(captured).includes('discard-first-model-output') && !JSON.stringify(captured).includes('discard-second-model-output'));
  }
  const context = fixture.h.context();
  assert.equal(context.usage.retries, 2);
  assert.equal(context.trace.filter(event => event.event === 'DELIVER').length, 1);
  assert.equal(context.candidate?.text, '合法检查结果已保存。');
});
