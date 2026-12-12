import assert from 'node:assert/strict';
import fc from 'fast-check';
import { it } from 'vitest';
import { assertFileConclusion, prepareFileRequirement, submitFileConclusion } from './cli-artifact-model-fixture.js';

const stem = fc.stringMatching(/^[a-z]{1,8}$/);
const drafts = (names: string[]) => names.map(name => ({ name, content: '本月已验收三个项目。' }));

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

// Finish the survey even on a broken build. Replay failures with the same seed for shrinking.
function checkMissingFile(cases: fc.Arbitrary<[string, string, string]>, seed: number) {
  const options = { seed, numRuns: 1_000 };
  const check = ([text, provided, missing]: [string, string, string]) => {
    const model = prepareFileRequirement(text);
    submitFileConclusion(model, drafts([provided]));
    return model.c.outcome === 'partial' && model.c.candidate?.deliveryFindings?.some(
      finding => finding.kind === 'missing_requirement' && finding.reason === `缺少 ${missing}`,
    ) === true;
  };
  const failures = fc.sample(cases, options).filter(input => !check(input));
  if (!failures.length) return;
  fc.assert(fc.property(cases, input => {
    assert(check(input), `${failures.length}/${options.numRuns} 次未正确标记部分交付及缺少项`);
  }), options);
  assert.fail(`未能重放首次失败的输入 ${JSON.stringify(failures[0])}`);
}

it('[BT_A75] 并列指定两个文件名时，只交第二份仍须提示第一份缺失', () => {
  checkMissingFile(fc.tuple(stem, stem, fc.constantFrom('、', '并', '，', '再', '；')).map(([a, b, join]) =>
    [`保存为${a}.md${join}保存为${b}.html`, `${b}.html`, `${a}.md`]), 0xa751);
}, 60_000);

it('[BT_A75] 用户明确要两种格式时，后一个附件指令不能覆盖前一个', () => {
  checkMissingFile(fc.tuple(fc.constantFrom('提供', '生成', '附上'), fc.constantFrom('并', '，', '；'), stem).map(([verb, join, name]) =>
    [`${verb}HTML文件${join}附上Markdown文件`, `${name}.md`, 'HTML 文件']), 0xa752);
}, 60_000);
