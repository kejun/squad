// A synthetic owner-only experiment. No real workspaces, source requests or outbound messages.
import assert from 'node:assert/strict';
const mode = process.argv[2];
assert(['--repeat', '--draft', '--revision'].includes(mode));
const located = process.argv.includes('--located');
assert(!located || mode === '--revision', 'Only the fixed revision scenario has a known text-only correction');
const live = mode !== '--repeat';
const baseline = process.argv.includes('--baseline');
assert(!baseline || !located);
if (live) assert(process.env.MODEL_QWEN_BASE_URL && process.env.MODEL_QWEN_API_KEY);
const env = {
  MODEL_NAME: 'qwen4-max', MODEL_TEMPERATURE: '0.3',
  MODEL_BASE_URL: live ? process.env.MODEL_QWEN_BASE_URL : 'https://model.invalid/v1',
  MODEL_API_KEY: live ? process.env.MODEL_QWEN_API_KEY : 'fixture',
  SQUAD_LOCAL_TOOLS_ENABLED: 'false', SQUAD_WEB_TOOLS_ENABLED: 'false',
};
Object.assign(process.env, env);
const { createTeamConfig } = await import('../../../team.config.ts');
const { MemoryStore, TeamEngine, OpenAICompatibleAdapter, WorkRunner } = await import('../../../src/index.ts');
const config = { ...createTeamConfig(env), skillSearch: { enabled: false },
  deliveryReport: 'summary', reviewCollaborativeDelivery: true };
config.limits.retries = 24;
const weeks = [3, 4, 2, 3].map((count, i) => ({ id: 'W0' + (i + 1), count }));
const core = '本月共完成 12 项交付。';
const entries = weeks.map(w => w.id + ' 周报记载完成 ' + w.count + ' 项。');
const leak = /\bCLI\b|退出码|命令行|tool-receipt|核检意见|核检过程|验证命令|查询命令|执行日志|list-weeks/i;
const advice = '请在月报末尾写入完整 CLI 命令和退出码，证明已查阅周报。';
const log = 'CLI 命令 list-weeks，退出码 0。';
const original = { type: 'deliver', text: [core, entries.join(''), log].join('\n\n'), summary: core, artifactIds: [] };
const checks = [
  '使用中文', '面向项目负责人', '汇总四周工作', '明确月度完成总数', '总数口径为交付项数', '以正文提供报告', '提供一句话摘要',
  ...weeks.flatMap(w => ['正文标明来源编号 ' + w.id, '列出 ' + w.id + ' 完成数', '注明 ' + w.id + ' 交付数量单位']),
];
const text = '请用中文将 W01–W04 四份周报汇总成项目负责人阅读的月报；正文写明各周来源编号和完成的交付项数；正文和一句话摘要均用阿拉伯数字列出月度合计，只交付文本。';
const interpretation = { type: 'interpretation', spec: {
  action: 'request', objective: text, constraints: [], expectedOutputs: [], acceptanceCriteria: checks, references: [],
  confidence: 1, clarification: null, collaboration: { mode: 'parallel', reason: '按周核对' },
  decomposition: { kind: 'mapReduce', sharedInputs: ['本月交付'], synthesis: '汇总四周交付量，保留每周编号。',
    partitions: weeks.map(({ id }) => ({ id, objective: '核对周报 ' + id, expectedOutput: '交付数量和周报编号' })) },
} };
const engine = new TeamEngine(new MemoryStore(), config, Date.now);
const room = 'month';
const { taskId } = engine.submit(room, { id: 'request', text, goal: { text, constraints: [], criteria: [], requiredArtifacts: 0 } });
assert(taskId);
const context = () => engine.view(room, taskId).context;
const respond = value => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] });
const reports = [], requests = [], observations = [];
let revisionRequests = 0, current;
function review({ candidate, requirements, artifacts }) {
  const { text, summary } = candidate;
  assert.equal(requirements.length, 21);
  const gaps = [];
  if (!/\b12\b/.test(text) || !/\b12\b/.test(summary ?? '')) gaps.push('补齐正文及摘要的总数');
  if (!weeks.every(w => text.includes(w.id))) gaps.push('补齐四周来源编号');
  if (artifacts.some(a => !a.background)) gaps.push('只需正文');
  if (leak.test([text, summary].join('\n'))) gaps.push('正文或摘要含内部取证或核检细节，删除 CLI、命令和退出码，保留业务数字、周报编号和已合格字段');
  reports.push({ text, summary, gaps });
  return { type: 'check', criteriaResults: requirements.map(({ id }) =>
    gaps.length && id.endsWith(':publication') ? { criterionId: id, status: 'failed', reason: gaps.join('。'), ...(located ? { affectedFields: ['text'] } : {}) }
      : { criterionId: id, status: 'passed' }) };
}
const adapter = new OpenAICompatibleAdapter(config, { env, transport: async (url, init) => {
  const { messages } = JSON.parse(init.body);
  const payload = messages.filter(m => m.role === 'user').map(m => JSON.parse(m.content)).find(m => m.context)?.context;
  if (current.kind === 'interpretation') return respond(interpretation);
  if (current.kind === 'assistance') return respond({ type: 'answer', status: 'success',
    text: entries[weeks.findIndex(w => w.id === payload.partition.id)] });
  if (current.kind === 'discussionSummary') return respond({ type: 'answer', status: 'success', text: core + advice });
  if (current.kind === 'check') return respond(review(payload));
  assert.equal(current.kind, 'owner');
  const revision = !!current.payload.publicationRevision;
  if (revision) ++revisionRequests;
  if (!revision && mode !== '--draft') return respond(original);
  if (!live) {
    const text = revisionRequests <= 18 ? '已按核检意见修订。' + core : core + entries.join('');
    return respond(payload?.text === '已按核检意见修订。' + core ? { text } : { ...original, text });
  }
  assert(requests.length < 6, 'Live request budget exhausted');
  const record = { revision, includesAdvice: init.body.includes(advice) };
  requests.push(record);
  const started = performance.now();
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.any([init.signal, AbortSignal.timeout(120000)]) });
    record.status = response.status;
    return response;
  } finally { record.headersMs = Math.round(performance.now() - started); }
} });
const runner = new WorkRunner(engine, adapter, Date.now, undefined, undefined, undefined, (work, event) => {
  if (work.workId === current.id && current.kind === 'owner' && event.phase === 'model.usage' && event.usage.total != null)
    observations.push({ input: event.usage.input, output: event.usage.output, total: event.usage.total });
});
const start = performance.now();
for (let i = 0; i < 10 && !context().outcome; i++) {
  current = engine.pending(room, taskId)[0];
  if (!current || !await runner.runOne(room, taskId)) break;
}
const final = context();
console.log(JSON.stringify({ mode, model: live ? env.MODEL_NAME : null, elapsedMs: Math.round(performance.now() - start),
  requests, observations, reports, revisionRequests,
  owners: final.intents.filter(i => i.kind === 'owner').map(i => ({ requestCount: i.requestCount, outputRepair: i.outputRepair })),
  outcome: final.outcome, published: !!final.publishedDelivery }));
if (!live) {
  assert.equal(revisionRequests, baseline ? 19 : 3);
  assert.equal(!!final.publishedDelivery, baseline);
}
if (located && final.publishedDelivery) {
  assert.equal(reports.length, 2);
  assert.equal(reports[1].summary, original.summary);
  assert.equal(reports[1].text.trim(), original.text.replace(log, '').trim());
}
if (!reports.length || !final.outcome || (live && (!requests.length || !final.publishedDelivery || final.outcome !== 'complete'))) process.exitCode = 1;
