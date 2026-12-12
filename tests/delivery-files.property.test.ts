import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import fc from 'fast-check';
import { afterEach, it } from 'vitest';
import { assertFileConclusion, prepareFileRequirement, submitFileConclusion } from './cli-artifact-model-fixture.js';

const stem = fc.stringMatching(/^[a-z]{1,8}$/);
const connector = fc.constantFrom('、', '并', '，', '再', '；', '以及', '并且', '和');
const drafts = (names: string[]) => names.map(name => ({ name, content: '本月已验收三个项目。' }));

// Let Vitest flush task updates between synchronous batches of 1,000 state-machine runs.
afterEach(() => setImmediate());

it('[BT_A77] 澄清和引用不撤销附件，最后一次明确取消后只核对新增要求', () => {
  const change = fc.constantFrom('a.md', 'b.html', 'c.md', '改为只发正文', '受众是项目组', '请解释“保存为 old.md”');
  fc.assert(fc.property(fc.array(change, { minLength: 1, maxLength: 8 }), fc.subarray(['a.md', 'b.html', 'c.md']),
    (updates, files) => {
      const model = prepareFileRequirement('保存为 a.md');
      const required = new Set(['a.md']);
      for (const update of updates) {
        const file = update.endsWith('.md') || update.endsWith('.html');
        if (file) required.add(update);
        if (update === '改为只发正文') required.clear();
        assert(model.send({ type: 'USER_INPUT', text: file ? `保存为 ${update}` : update }).ok);
      }
      // The in-flight author must hand over to a fresh owner after user supplements.
      submitFileConclusion(model);
      assert.equal(model.c.outcome, null);
      const next = model.c.intents.find(work => work.kind === 'owner' && work.status === 'pending')!;
      assert(model.send({ type: 'CLAIM', intentId: next.id }).ok);
      model.work = model.c.intents.find(work => work.id === next.id)!;
      submitFileConclusion(model, drafts(files));
      assertFileConclusion(model.c, files, [...required].filter(name => !files.includes(name)).join('、') || undefined);
    }), { seed: 0xa77, numRuns: 1_000 });
}, 90_000);

function checkFiles(text: string, provided: string[], missing: string[]) {
  const model = prepareFileRequirement(text);
  submitFileConclusion(model, drafts(provided));
  assertFileConclusion(model.c, provided, missing.join('、') || undefined);
}

it('[BT_A75] 并列指定两个文件名时，只交第二份仍须提示第一份缺失', () => {
  const cases = fc.tuple(stem, stem, fc.constantFrom('、', '并', '，', '再', '；')).map(([a, b, join]) =>
    [`保存为${a}.md${join}保存为${b}.html`, `${b}.html`, `${a}.md`] as const);
  fc.assert(fc.property(cases, ([text, provided, missing]) => checkFiles(text, [provided], [missing])),
    { seed: 0xa751, numRuns: 1_000 });
}, 60_000);

it('[BT_A75] 用户明确要两种格式时，后一个附件指令不能覆盖前一个', () => {
  const cases = fc.tuple(fc.constantFrom('提供', '生成', '附上'), fc.constantFrom('并', '，', '；'), stem).map(([verb, join, name]) =>
    [`${verb}HTML文件${join}附上Markdown文件`, `${name}.md`, 'HTML 文件'] as const);
  fc.assert(fc.property(cases, ([text, provided, missing]) => checkFiles(text, [provided], [missing])),
    { seed: 0xa752, numRuns: 1_000 });
}, 60_000);

it('[BT_A75] 调换独立指令的顺序和连接方式仍按原要求逐个报告缺项', () => {
  const verb = fc.constantFrom('提供', '生成', '交付', '附上', '附带', '发送');
  const save = fc.constantFrom('保存为', '把结果保存为', '将报告另存为');
  fc.assert(fc.property(verb, verb, save, connector, stem, fc.subarray([0, 1, 2]), (html, md, saveAs, join, name, supplied) => {
    const actions = [
      { text: `${html}HTML文件`, file: 'page.html', label: 'HTML 文件' },
      { text: `${saveAs}${name}.pdf`, file: `${name}.pdf`, label: `${name}.pdf` },
      { text: `${md}Markdown文件`, file: 'draft.md', label: 'Markdown 文件' },
    ];
    const files = supplied.map(index => actions[index]!.file);
    const missing = actions.filter(item => !files.includes(item.file)).map(item => item.label);
    checkFiles(actions.map(item => item.text).join(join), files, missing);
    checkFiles(actions.map(item => item.text).reverse().join('并'), files, [...missing].reverse());
  }), { seed: 0xa753, numRuns: 1_000 });
}, 90_000);

it('[BT_A75] 一个动作列出的多份文件或格式须全部满足，漏交任一份均会提示', () => {
  const list = fc.constantFrom('和', '、', '以及', '及', ' 与 ');
  fc.assert(fc.property(stem, list, fc.boolean(), fc.boolean(), fc.boolean(), (name, join, mdFormat, htmlFormat, second) => {
    const files = [`${name}.md`, `${name}.html`];
    const labels = [mdFormat ? 'Markdown 文件' : files[0]!, htmlFormat ? 'HTML 文件' : files[1]!];
    const request = mdFormat && htmlFormat ? `附上Markdown${join}HTML文件`
      : mdFormat || htmlFormat ? `提供${labels.join(join)}` : `保存为${files.join(join)}`;
    checkFiles(request, [files[Number(second)]!], [labels[Number(!second)]!]);
    checkFiles(request, files, []);
  }), { seed: 0xa754, numRuns: 1_000 });
}, 90_000);

it('[BT_A75] 引文与否定不授权交付，带引号的文件名不被拆开', () => {
  const noise = fc.constantFrom('请解释“提供HTML文件并附上Markdown文件”', '不要保存为a.md并保存为b.html',
    '> 附上 HTML 文件', '```\n保存为a.md和b.html\n```', '请说明如何保存为旧稿.md', '请告诉我如何生成a.md', '请不要提供 a.md');
  fc.assert(fc.property(noise, stem, connector, (prefix, name, join) => {
    const file = `${name}.md${join}附上报告.pdf`;
    checkFiles(`${prefix}\n保存为“${file}”`, [file], []);
    checkFiles(`${prefix}\n保存为“${name}.md和报告.pdf”`, [`${name}.md`, '报告.pdf'], [`${name}.md和报告.pdf`]);
  }), { seed: 0xa755, numRuns: 1_000 });
}, 90_000);

it('[BT_A75] 转换并交付时只核对目标格式，后续独立要求仍然生效', () => {
  const html = { label: 'HTML', file: 'report.html' }, md = { label: 'Markdown', file: 'draft.md' };
  fc.assert(fc.property(fc.boolean(), fc.constantFrom('转为', '转成', '转换成'), connector, stem,
    (toHtml, convert, join, name) => {
      const source = toHtml ? md : html, target = toHtml ? html : md;
      const text = `将${source.label}文件${convert}${target.label}${join}附上文件，并保存为${name}.pdf`;
      checkFiles(text, [source.file, `${name}.pdf`], [`${target.label} 文件`]);
      checkFiles(text, [target.file], [`${name}.pdf`]);
    }), { seed: 0xa756, numRuns: 1_000 });
}, 90_000);

it('[BT_A77] 明确取消只撤销之前的文本要求，后续复合指令从空清单开始', () => {
  fc.assert(fc.property(stem, connector, fc.constantFrom('只发正文', '无需附件', '请不要附上附件'),
    (name, join, waiver) => {
      const text = `提供HTML文件${join}保存为旧稿.md，${waiver}，再保存为${name}.md${join}附上清单.pdf`;
      checkFiles(text, [], [`${name}.md`, '清单.pdf']);
    }), { seed: 0xa771, numRuns: 1_000 });
}, 60_000);
