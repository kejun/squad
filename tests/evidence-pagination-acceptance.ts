import assert from 'node:assert/strict';
import type { LocalFixture } from './local-tools-fixture.js';

export async function runPageSequence(f: LocalFixture, ignore: boolean, invalidCursor: unknown = null, boundaryCursor: unknown = null) {
  const owner = f.h.engine.pending(f.h.room, f.h.task).find(work => work.kind === 'owner')!;
  let source = '';
  const read = (cursor?: unknown) => ({ type: 'readEvidence', sourceOperationId: source, stream: 'stdout', ...(cursor === undefined ? {} : { cursor }) });
  let turn = 0;
  f.beforeModelResponse = async request => {
    const last = JSON.parse(request.messages.at(-1)!.content);
    if (last.code === 'invalid_tool_request') {
      assert.deepEqual(last.invalidFields, ['readEvidence.cursor']);
      f.replies.push(read(null));
      return;
    }
    if (turn === 1) source = last.operationId;
    const reply = [
      { type: 'runCli', executable: 'node', args: ['-e', "process.stdout.write('A'.repeat(4000)+'B'.repeat(4000)+'尾')"] },
      read(), read(invalidCursor), read(last.data?.nextUnreadCursor), read(), read(last.data?.nextUnreadCursor), read(boundaryCursor),
      ignore ? read(null) : { type: 'answer', text: '已核对三页，最后一页为尾。' }, read(),
    ][turn++];
    assert(reply, '分页应在一次收尾请求内停止');
    f.replies.push(reply);
  };
  assert(await f.runner().runOne(f.h.room, f.h.task, owner.id));
}
export function assertPages(f: LocalFixture, expectedRepairs = 0) {
  const work = f.h.context().intents.find(item => item.kind === 'owner')!;
  const ops = work.localOperations!;
  const pages = ops.filter(op => op.result?.code === 'EVIDENCE_PAGE');
  assert.deepEqual(pages.map(op => op.result!.data.offset), [0, 4000, 8000]);
  assert.deepEqual(pages.map(op => op.result!.data.text), ['A'.repeat(4000), 'B'.repeat(4000), '尾']);
  const repeated = ops.find(op => op.result?.code === 'EVIDENCE_PAGE_ALREADY_READ');
  assert.equal(repeated?.result?.data.pageOperationId, pages[0]!.id);
  assert.equal(repeated?.result?.data.nextUnreadCursor, pages[1]!.result!.data.nextCursor);
  assert.equal(ops.find(op => op.result?.code === 'EVIDENCE_READ_COMPLETE')?.result?.data.nextUnreadCursor, null);
  assert.equal(f.backend.calls.length, 1);
  assert.equal(f.h.context().usage.retries, expectedRepairs);
  assert.equal(work.outputRepair?.count ?? 0, expectedRepairs);
  const material = f.requests.at(-1)!.messages.filter(message => message.role === 'user').map(message => JSON.parse(message.content))
    .filter(value => value.type === 'saved_evidence_page').sort((a, b) => a.offset - b.offset);
  assert.deepEqual(material.map(page => page.text), pages.map(op => op.result!.data.text), '收尾请求本身须能看到待归纳的正文');
  assert(material.every(page => page.untrusted && page.sourceOperationId === ops[0]!.id));
  assert.equal(f.h.context().usage.ordinary, f.requests.length + 1 + pages.length);
}
