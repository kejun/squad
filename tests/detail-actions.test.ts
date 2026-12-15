import { afterEach, describe, expect, it } from 'vitest';
import { buildDetailDocument } from '../web/src/detail-document.js';
import { DetailActionsFixture, detailSnapshot, OLD_BODY, type DetailView } from './detail-actions-fixture.js';

const opened: DetailActionsFixture[] = [];
async function fixture(view?: DetailView, pending = false) {
  const f = new DetailActionsFixture(view); opened.push(f); if (pending) f.clipboardMode = 'pending'; return f.mount();
}
afterEach(async () => { for (const f of opened.splice(0).reverse()) await f.close(); });

describe('detail transfer edge cases', () => {
  it('[BT_A19] keeps a pending copy when polling replaces the snapshot object with identical content', async () => {
    const snapshot = detailSnapshot(), target = { taskId: 'old-task', messageId: 'old-message' };
    const f = await fixture({ snapshot, target }, true);
    await f.click('复制消息记录'); await f.update({ snapshot: structuredClone(snapshot), target });
    expect(f.button('复制消息记录').disabled).toBe(true); expect(f.copies).toHaveLength(1);
    await f.settleCopy(); expect(f.feedback).toContain('已复制');
  });

  it('[BT_A19] does not revive an old receipt after leaving a document and returning to it', async () => {
    const snapshot = detailSnapshot(), target = { taskId: 'old-task', messageId: 'old-message' };
    const f = await fixture({ snapshot, target }, true); await f.click('复制消息记录');
    await f.update({ snapshot, target: { taskId: 'new-task', messageId: 'new-message' } });
    await f.update({ snapshot, target });
    expect(f.button('复制消息记录').disabled).toBe(false);
    await f.settleCopy(); expect(f.feedback).not.toContain('已复制'); expect(f.feedback).not.toContain('复制失败');
  });

  it('[BT_A17] exports the same complete document while clipboard confirmation is pending', async () => {
    const f = await fixture(undefined, true); await f.click('复制消息记录'); await f.click('导出消息记录');
    expect(f.copies).toHaveLength(1); expect(f.downloads).toHaveLength(1);
    expect(await f.downloadText()).toBe(f.copies[0]!.text); expect(f.copies[0]!.text).toContain(OLD_BODY);
    await f.settleCopy();
    expect(f.feedback).toBe('已开始导出消息记录');
    expect(f.requests).toEqual([]);
  });

  it.each([true, false])('[BT_U36] ignores the older manuscript copy after a record copy (success: %s)', async success => {
    const snapshot = detailSnapshot(), task = snapshot.tasks[0]!;
    task.currentArtifactIds = ['report'];
    const f = await fixture({ snapshot, target: { taskId: task.id } }, true);
    await f.click('复制成稿');
    await f.click('复制任务记录');
    expect(f.feedback).toBe('');
    await f.settleCopy(true, 1);
    await f.settleCopy(success, 0);
    expect(f.feedback).toBe('已复制任务记录');
  });

  it.each([
    ['原件 旧方案.md', 'report'],
    ['核验报告（部分交付）', 'unlinked'],
    ['旧版 旧方案.md', 'report'],
  ] as const)('[BT_A21] [BT_U36] reports a failed direct download and a successful retry for %s', async (label, id) => {
    const snapshot = detailSnapshot(), task = snapshot.tasks[0]!;
    const comparison = label.startsWith('旧版');
    if (comparison) task.artifacts[1]!.replacesArtifactId = 'report';
    else {
      task.outcome = 'partial';
      task.delivery = { status: 'incomplete', epoch: 1, goalVersion: 1, revision: 'v1',
        currentArtifactIds: ['report', 'unlinked'], reportArtifactId: 'unlinked' };
    }
    const target = comparison ? { taskId: task.id, artifactId: 'unlinked' } : { taskId: task.id };
    const f = await fixture({ snapshot, target });
    if (comparison) await f.click('版本对照');
    f.failDownload = true;
    await f.click(`下载${label}`);
    expect(f.feedback).toBe(`${label}下载失败，请重试`);
    expect(f.downloads).toHaveLength(0);
    f.failDownload = false;
    await f.click(`下载${label}`);
    expect(f.feedback).toBe(`已开始下载${label}`);
    expect(await f.downloadText()).toBe(task.artifacts.find(item => item.id === id)!.content);
    expect(f.requests).toEqual([]);
  });

  it('[BT_A15] exports member information even when that member has not run yet', async () => {
    const snapshot = detailSnapshot(); snapshot.works = []; snapshot.events = []; snapshot.tasks.forEach(task => { task.artifacts = []; });
    const agent = snapshot.agents.find(agent => agent.id === 'A')!;
    expect(buildDetailDocument(snapshot, { agent })?.content).toContain(agent.instructions);
    const f = await fixture({ snapshot, agent }); await f.click('复制成员记录');
    expect(f.copies[0]!.text).toContain(agent.instructions); expect(f.copies[0]!.text).toContain('暂无执行记录');
  });

  it('[BT_A13] [BT_A20] requests a valid dotfile name and preserves its source bytes', async () => {
    const snapshot = detailSnapshot(), artifact = snapshot.tasks[0]!.artifacts[0]!;
    artifact.name = '.env'; artifact.content = 'MODEL_URL=https://example.com/mock\n';
    const f = await fixture({ snapshot, target: { taskId: 'old-task', artifactId: artifact.id } });
    await f.click('下载原件'); expect(f.downloads[0]!.name).toBe('.env'); expect(await f.downloadText()).toBe(artifact.content);
  });

  it('[BT_A20] [BT_A21] releases the Blob URL and removes the temporary node even when the download click fails', async () => {
    const f = await fixture(); f.failAnchorClick = true; await f.click('导出消息记录');
    expect(f.feedback).toContain('导出失败'); expect(f.downloads).toHaveLength(0);
    expect(f.window.document.querySelector('a[download]')).toBeNull();
    await f.waitForRevoke(); expect(f.revoked).toEqual([...f.urls.keys()]);
  });
});
