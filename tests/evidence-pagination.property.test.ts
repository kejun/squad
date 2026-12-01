import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LocalModel } from './local-model-fixture.js';
import { LocalFixture } from './local-tools-fixture.js';
import { assertPages, runPageSequence } from './evidence-pagination-acceptance.js';
import { describe, it } from 'vitest';
import { verifyVisibility, verifyPagedCharges, verifyReadClaimFence } from './evidence-pagination-model-fixture.js';
import { checkHostRoutes, checkPageTrace } from './evidence-pagination-properties.js';
import { verifyEvidenceContinuation } from './evidence-continuation-model-fixture.js';

describe('[BT_L125–BT_L129] 宿主工具与证据分页性质', () => {
  it('[BT_L148] 宿主选定的页位置跨恢复保持，停止及未授权请求不读取', verifyEvidenceContinuation);
  it.each([false, true])('协助者访问自己的来源，其他来源取决于分工授权 %s', verifyVisibility);
  it.each(['stdout', 'stderr'] as const)('已保存的 %s 页重复领取不重复扣额', stream => verifyPagedCharges(stream, 4));
  it.each(Array.from({ length: 20 }, (_, seed) => seed))('种子 %i 的 Unicode 分页、复读和错误顺序保持原文与额度', checkPageTrace);
  it('宿主专用命令直接选宿主，双端通用程序和无关路径不受目录描述影响', checkHostRoutes);
  it.each(['stop', 'deadline'] as const)('零扣费的重复页也必须遵守 %s', verifyReadClaimFence);
  it('未登记程序仅存在于宿主 PATH 时，旧沙箱意图也不能直接启动', async () => {
    const f = await LocalFixture.create('方案师', true, false, { runtimeOptions: { cliCatalog: [] } });
    const oldPath = process.env.PATH;
    try {
      const executable = 'squad-host-only-fixture';
      await writeFile(join(f.root, executable), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      process.env.PATH = f.root + ':' + oldPath;
      const model = new LocalModel();
      const action = { type: 'runCli', executable, args: ['保持原参数'], execution: 'sandbox' } as const;
      assert(model.request({ ...action, args: [...action.args] }).ok);
      assert(model.claim().ok);
      const queued = model.c.intents[0]!.localOperations![0]!;
      const next = f.runtime.routeCli(queued.action);
      assert(next.type === 'runCli' && next.execution === 'host' && next.reason);
      assert.deepEqual(next.args, action.args);
      const old = await f.runtime.execute(model.work, queued, new AbortController().signal, () => assert.fail('旧沙箱意图启动了进程'));
      assert.equal(old.result.code, 'HOST_EXECUTION_REQUIRED');
      assert.equal(old.result.data.started, false);
      assert.equal(f.backend.calls.length, 0);
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      await f.close();
    }
  });
  const cursors = [null, '', 4000, '8000', ' ', false, ['cursor'], { offset: 8000 }, 'f'.repeat(64) + ':4000'];
  const cursorNeedsRewrite = [false, true, true, true, true, true, true, true, false];
  it.each(cursors.map((_, i) => i))('适配器对畸形或未签发游标组合 %i 能归还进度并有界收尾', async index => {
    const next = (index + 3) % cursors.length;
    const expectedRepairs = Number(cursorNeedsRewrite[index]) + Number(cursorNeedsRewrite[next]);
    const f = await LocalFixture.create('方案师', true, false, { ordinaryLimit: 40, retriesLimit: expectedRepairs });
    try {
      const ignore = index % 2 === 1;
      await runPageSequence(f, ignore, cursors[index], cursors[next]);
      assertPages(f, expectedRepairs);
      assert.equal(f.requests.length, (ignore ? 9 : 8) + expectedRepairs);
      assert.equal(!!f.h.context().candidate, !ignore);
    } finally { await f.close(); }
  });
  it('剩余额度不足时收尾不产生模型请求', async () => {
    const f = await LocalFixture.create('方案师', true, false, { ordinaryLimit: 12 });
    try {
      await runPageSequence(f, true);
      assertPages(f);
      assert.equal(f.requests.length, 8);
      assert.equal(f.h.context().usage.ordinary, 12);
      assert.equal(f.h.context().candidate, null);
    } finally { await f.close(); }
  });
});
