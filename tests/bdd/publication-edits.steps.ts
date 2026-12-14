import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import type { AcceptanceCriterion } from '../../src/delivery-acceptance.js';
import type { Artifact, Candidate } from '../../src/types.js';
import { publicationIds } from '../../src/task/delivery.js';
import { InputIntentFixture, intentConfig } from '../input-intent-fixture.js';
import { mapIntent } from '../map-reduce-fixture.js';
import { modelResponse } from '../model-regeneration-fixture.js';
import type { SpecWorld } from './steps.js';

const goal = '请汇总两份周报成一份月报，给出正文、摘要、进度表和附录。';
const log = '运行 fetch，退出码 0。';
const body = '本月交付两项。来源为第一周周报。\n\n来源为第二周周报。';
const summary = '两项按期交付。';
const table = '一组完成集成。\n二组完成验收。';
const appendix = '周报来源清单。';
const longBody = body.repeat(24);
const note = '已按核检意见修订。';
type Edit = { field: string; before?: string; after: string };
interface Example { run: InputIntentFixture; base: Candidate; edits: Edit[]; start: number }
const runs = new WeakMap<SpecWorld, Example>();
const example = (world: SpecWorld) => runs.get(world)!;
const patch = ({ base, edits }: Example) => ({ type: 'deliver', candidateRevision: base.revision, edits });

After(async function (this: SpecWorld) { runs.get(this)?.run.close(); });

async function prepare(world: SpecWorld, location: string, copy?: string) {
  const run = new InputIntentFixture({ ...intentConfig({ ordinary: 40, checks: 6, retries: 8 }),
    deliveryReport: 'summary', reviewCollaborativeDelivery: true }, true);
  const changeText = location.includes('正文') || location === '旧版未定位';
  const changeFile = location.includes('附件');
  const changeSummary = location === '摘要';
  const text = copy ? '请汇总两份周报成一份月报，并提供下载件。' : goal;
  assert(run.submit(text, { goal: { text, constraints: [], criteria: [], requiredArtifacts: copy ? 1 : 2 } }).ok);
  run.response = ({ kind }) => {
    if (kind === 'interpretation') return modelResponse({ type: 'interpretation', spec: { ...mapIntent(), objective: text } });
    if (kind === 'owner' && copy) return modelResponse({ type: 'deliver', text: longBody + log, artifactIds: [],
      ...(copy === '系统生成' ? {} : { artifacts: [{ name: 'result.md', content: longBody }] }) });
    if (kind === 'owner') return modelResponse({ type: 'deliver', text: body + (changeText ? log : ''),
      summary: summary + (changeSummary ? log : ''), artifactIds: [], artifacts: [
        { name: '进度.md', content: table + (changeFile ? log : '') }, { name: '附录.md', content: appendix },
      ] });
    return modelResponse({ type: 'answer', status: 'success', text: '周报已确认。' });
  };
  for (const kind of ['interpretation', 'assistance', 'assistance', 'discussionSummary', 'owner']) {
    assert(await run.run());
    assert.equal(run.requests.at(-1)?.kind, kind);
  }
  const base = run.context().candidate!;
  const edits: Edit[] = [];
  if (changeText) edits.push({ field: 'text', before: log, after: '' });
  if (changeFile) edits.push({ field: base.artifactIds[0]!, before: log, after: '' });
  if (changeSummary) edits.push({ field: 'summary', after: summary });
  run.response = ({ context }) => modelResponse({ type: 'check',
    criteriaResults: (context.requirements as AcceptanceCriterion[]).map(({ id }) => id.endsWith(':publication')
      ? { criterionId: id, status: 'failed', reason: '去除内部取证过程。',
        ...(location === '旧版未定位' ? {} : { affectedFields: edits.map(item => item.field) }) }
      : { criterionId: id, status: 'passed' }) });
  assert(await run.run());
  assert.equal(run.view().phase, 'running');
  run.response = undefined;
  runs.set(world, { run, base, edits, start: run.requests.length });
}
Given('月报只有发布判据未通过且问题位于「{word}」', function (this: SpecWorld, location: string) {
  return prepare(this, location);
});
Given('长月报附带「{word}」的同名文件且仅正文需修订', async function (this: SpecWorld, copy: string) {
  await prepare(this, '正文片段', copy);
  const { run, base } = example(this);
  assert.equal(base.artifactIds.length, 1);
  assert.equal(base.textArtifactId, copy === '系统生成' ? base.artifactIds[0] : undefined);
  run.reopen();
});

When('主笔只提交该版月报的局部修改', async function (this: SpecWorld) {
  const item = example(this);
  item.run.replies.push(patch(item));
  assert(await item.run.run());
  assert.equal(item.run.requests.length - item.start, 1);
});

function verifyCandidate({ run, base, edits }: Example) {
  assert.equal(run.view().phase, 'checking');
  assert.deepEqual(publicationIds(run.context()), []);
  const current = run.context().candidate!;
  assert.notEqual(current.revision, base.revision);
  assert.equal(current.text, body);
  assert.equal(current.summary, summary);
  const [original, unchanged] = base.artifactIds;
  assert(original && unchanged);
  const replaced = edits.some(edit => edit.field === original);
  const files = run.context().artifacts;
  assert.equal(files.find(a => a.id === original)?.content, table + (replaced ? log : ''));
  assert.equal(files.find(a => a.id === unchanged)?.content, appendix);
  assert(current.artifactIds.includes(unchanged));
  assert.equal(current.artifactIds.length, 2);
  const revised = files.find(a => current.artifactIds.includes(a.id) && a.id !== unchanged)!;
  assert.equal(revised.content, table);
  assert.equal(replaced ? revised.replacesArtifactId : revised.id, original);
  assert.equal(files.filter(a => a.replacesArtifactId === original).length, Number(replaced));
}
Then('新候选只改变指定部分并保留原件和未涉及的附件', function (this: SpecWorld) { verifyCandidate(example(this)); });
Then('只有重新核检完整月报通过后才能交给读者', async function (this: SpecWorld) {
  const { run } = example(this);
  const candidate = run.context().candidate!;
  assert(await run.run());
  const check = run.requests.at(-1)!;
  assert.equal(check.kind, 'check');
  assert.equal((check.context.candidate as Candidate).revision, candidate.revision);
  assert.deepEqual((check.context.artifacts as Artifact[]).map(a => a.content).sort(), [table, appendix].sort());
  assert.equal(run.context().outcome, 'complete');
  assert.deepEqual(publicationIds(run.context()), candidate.artifactIds);
});

When('主笔先提交「{word}」的修改再按原文纠正', async function (this: SpecWorld, error: string) {
  const item = example(this);
  const valid = patch(item);
  const change: Record<string, object> = {
    旧版本: { candidateRevision: 'stale' },
    混改摘要: { edits: [...valid.edits, { field: 'summary', after: '另一个摘要' }] },
    混改附件: { edits: [...valid.edits, { field: item.base.artifactIds[1], after: '修改附录' }] },
    重复片段: { edits: [{ field: 'text', before: '来源为', after: '' }] },
    原文不符: { edits: [{ field: 'text', before: '未找到的段落', after: '' }] },
    重叠修改: { edits: [...valid.edits, { field: 'text', before: '退出码', after: '' }] },
    夹带整稿: { text: '覆盖原文', summary, artifactIds: [] },
  };
  assert(change[error]);
  item.run.replies.push({ ...valid, ...change[error] }, valid);
  assert(await item.run.run());
});
Then('错误修改不应产生中间版本或改变其他交付内容', function (this: SpecWorld) {
  const item = example(this);
  assert.equal(item.run.requests.length - item.start, 2);
  for (const request of item.run.requests.slice(item.start))
    assert.equal((request.context.candidate as Candidate).revision, item.base.revision);
  verifyCandidate(item);
});

When('主笔连续两次把返工过程写进正文后仅返回修正正文', async function (this: SpecWorld) {
  const { run, base } = example(this);
  const bad = { type: 'deliver', text: body + note, summary, artifactIds: base.artifactIds };
  run.replies.push(bad, bad, { text: body });
  assert(await run.run());
});
Then('仅纠正请求不再携带上游建议且固定已写好的摘要和附件', function (this: SpecWorld) {
  const item = example(this);
  assert.equal(item.run.requests.length - item.start, 3);
  const request = item.run.requests.at(-1)!;
  assert.deepEqual(Object.keys(request.context).sort(), ['text', 'userInputs']);
  assert.equal(request.context.text, body + note);
  assert.equal(request.messages.length, 2);
  verifyCandidate(item);
});

Then('系统生成的下载副本应随正文更版并接受核检而独立附件应原样保留', async function (this: SpecWorld) {
  const { run, base } = example(this);
  assert.equal(run.view().phase, 'checking');
  const { candidate, artifacts } = run.context();
  assert.equal(candidate!.text, longBody);
  const original = base.artifactIds[0]!;
  const file = artifacts.find(item => candidate!.artifactIds.includes(item.id))!;
  assert.equal(candidate!.artifactIds.length, 1);
  assert.equal(file.name, 'result.md');
  assert.equal(file.content, longBody);
  if (base.textArtifactId) {
    assert.equal(file.replacesArtifactId, original);
    assert.equal(candidate!.textArtifactId, file.id);
    assert.equal(artifacts.find(item => item.id === original)!.content, longBody + log);
  } else assert.equal(file.id, original);
  assert.deepEqual(publicationIds(run.context()), []);
  assert(await run.run());
  const check = run.requests.at(-1)!;
  assert.equal(check.kind, 'check');
  assert.deepEqual((check.context.artifacts as Artifact[]).map(a => a.content), [longBody]);
  assert.deepEqual(publicationIds(run.context()), [file.id]);
});
