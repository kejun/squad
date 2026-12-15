import assert from 'node:assert/strict';
import { createTeamConfig } from '../team.config.ts';
import { fixtureCheck } from './delivery-protocol-fixture.ts';
import { ResilientWorkspaceBrowserFixture } from './resilient-workspace-browser-fixture.mjs';

const name = '11 月产品月报.md';
const report = '# 11 月产品月报\n\n本月交付 12 项改进，整理效率和交付质量均有提升。'
  + '团队把每周整理进度时最常遇到的问题分成两类，分别跟踪月报生成耗时和首轮核检结果。\n\n'
  + '## 协作效率\n\n四份周报可以并行整理。月报生成耗时从 40 分钟降至 25 分钟。'
  + '各组提交周报后即可开始提取数据，主笔在汇总时统一核对跨周重复的项目。\n\n'
  + '## 交付质量\n\n30 份报告中有 27 份通过首轮核检，另外 3 份已补齐来源说明。'
  + '缺失的说明都涉及跨组协作项目，下月会在周报模板中注明各项数据的来源。\n\n'
  + '## 12 月计划\n\n### 移动端\n\n优化手机端的长报告阅读体验。'
  + '重点观察读者从对话打开成稿、查阅指定章节并返回消息的过程，记录需要反复滑动才能找到内容的情形。';

export class WorkspaceReadingMode {
  constructor() {
    const config = createTeamConfig({ MODEL_BASE_URL: 'http://127.0.0.1:1/v1', MODEL_NAME: 'fixture', MODEL_NO_AUTH: 'true' });
    const adapter = { execute: async work => work.kind === 'check' ? fixtureCheck(work.payload.candidate)
      : { type: 'deliver', text: '月报已整理，详见附件。', artifactIds: [], artifacts: [{ name, content: report }] } };
    this.host = new ResilientWorkspaceBrowserFixture('BT_U37', { config, adapter });
  }

  preferences() { return this.host.page.evaluate(() => localStorage.getItem('squad:panel-layout:v1')); }
  button(name) { return this.preview.getByRole('button', { name, exact: true }); }

  async given() {
    await this.host.open();
    const page = this.host.page;
    const room = await this.host.createRoom();
    await this.host.send('整理本月产品进度并交付月报。');
    const snapshot = await this.host.until(() => this.host.get('/rooms/' + room.id),
      res => res.data.tasks[0]?.phase === 'ended', 'monthly report delivered');
    assert.equal(snapshot.data.tasks[0].outcome, 'complete');
    await page.getByRole('log').getByRole('button', { name: '查看 ' + name, exact: true }).click();
    this.preview = page.getByRole('complementary', { name: '报告预览' });
    await this.preview.getByRole('heading', { name: '交付质量' }).waitFor();
    const separator = page.getByRole('separator', { name: '调整详情宽度' });
    const initial = Number(await separator.getAttribute('aria-valuenow'));
    await separator.press('Shift+ArrowLeft');
    this.width = (await this.preview.boundingBox()).width;
    assert(this.width > initial);
    this.saved = await this.host.until(() => this.preferences(),
      value => value && JSON.parse(value).rightWidth === this.width, 'custom width saved');
    this.posts = this.host.posts.length;
  }

  async act() {
    const page = this.host.page;
    const reader = this.preview.locator('.scroll-viewport');
    this.position = await reader.evaluate(el => {
      el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
      return el.scrollTop;
    });
    await this.button('展开阅读').press('Enter');
    await this.button('还原布局').waitFor();
    this.expanded = (await this.preview.boundingBox()).width;
    this.fits = await reader.evaluate(el => el.scrollHeight === el.clientHeight);
    this.chat = (await page.getByRole('main').boundingBox()).width;
    this.during = await this.preferences();
    await this.host.capture('expanded');
    await this.button('还原布局').click();
    await this.button('展开阅读').waitFor();
    this.restored = (await this.preview.boundingBox()).width;
    this.restoredPosition = await reader.evaluate(el => el.scrollTop);
    await page.setViewportSize({ width: 390, height: 844 });
    await this.button('展开阅读').waitFor({ state: 'hidden' });
  }

  async verify() {
    assert(this.expanded >= 600 && this.expanded <= 760 && this.expanded > this.width);
    assert(this.chat >= 360);
    assert.equal(this.during, this.saved);
    assert.equal(this.restored, this.width);
    assert(this.position > 0, '窄栏报告应能滚动到中段');
    assert(this.fits, '展开后应能一屏读完报告');
    assert(Math.abs(this.restoredPosition - this.position) <= 1, '还原窄栏后应回到原阅读位置');
    const page = this.host.page;
    const { x, width, height } = await this.preview.boundingBox();
    assert.equal(x, 0);
    assert.deepEqual({ width, height }, page.viewportSize());
    const headingSize = (level, name) => this.preview.getByRole('heading', { level, name, exact: true })
      .evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert(await headingSize(2, '12 月计划') > await headingSize(3, '移动端'), '报告的二级标题应比三级标题大');
    for (const action of ['复制成稿', '下载成稿', '关闭详情']) {
      const control = await this.button(action).boundingBox();
      assert(control && control.x >= 0 && control.x + control.width <= width, action);
    }
    await this.host.capture('reading-mobile');
    await this.button('返回详情').click();
    const details = page.getByRole('complementary', { name: '结果详情' });
    await details.getByRole('button', { name: '查看 ' + name, exact: true }).waitFor();
    assert((await details.boundingBox()).width < width);
    await page.setViewportSize({ width: 360, height: 640 });
    const header = details.locator('.details-header');
    const title = header.getByText('消息详情', { exact: true });
    const close = header.getByRole('button', { name: '关闭详情' });
    const label = await title.boundingBox();
    const button = await close.boundingBox();
    for (const box of [label, button]) {
      assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 360 && box.y + box.height <= 640,
        '窄屏详情标题和关闭按钮应完整可见');
    }
    assert(label.x + label.width <= button.x && button.width >= 44 && button.height >= 44);
    assert(await header.evaluate(el => el.scrollWidth <= el.clientWidth), '详情标题栏不能横向溢出');
    await close.click();
    assert.equal(await page.locator('.send-hint').isVisible(), false);
    const openReport = page.getByRole('log').getByRole('button', { name: '查看 ' + name, exact: true });
    const focused = el => el === document.activeElement;
    await openReport.click();
    await this.button('关闭详情').click();
    await this.preview.waitFor({ state: 'hidden' });
    assert(await page.getByRole('button', { name: '查看任务详情', exact: true }).evaluate(focused), '关闭报告后焦点应回到详情按钮');
    await openReport.click();
    await this.button('引用到新任务').click();
    await this.preview.waitFor({ state: 'hidden' });
    assert(await page.getByRole('textbox', { name: '群聊消息输入框' }).evaluate(focused), '引用后焦点应回到输入框');
    assert.equal(await this.preferences(), this.saved);
    assert.equal(this.host.posts.length, this.posts);
    this.host.completed.push(this.host.scenario);
  }

  async close() { await this.host.close(); }
}
