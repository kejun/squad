import assert from 'node:assert/strict';
import { userMessages, type SchemaRequest } from './model-request-schema-fixture.js';

interface Coverage {
  sourceId: string;
  sourceVersion: string;
  start: number;
  end: number;
  totalCodePoints: number;
  sourceComplete: boolean;
  unit: string;
}

interface Range {
  sourceOperationId: string;
  stream: string;
  offset: number;
  end: number;
  coverage: Coverage;
}

export interface SavedWorkspacePage extends Range {
  operationId: string;
  text: string;
}

type WorkspaceVersion = Pick<Coverage, 'sourceId' | 'sourceVersion' | 'totalCodePoints' | 'sourceComplete'>;
type WirePage = SavedWorkspacePage & { workspaceText?: WorkspaceVersion };

function rangeId({ sourceOperationId, stream, offset, end, coverage }: Range) {
  return `${sourceOperationId} ${coverage.sourceId}@${coverage.sourceVersion} ${stream} [${offset}, ${end})`;
}

function checkWorkspaceVersion(page: SavedWorkspacePage, snapshot: WorkspaceVersion | undefined) {
  if (!snapshot) return;
  const { sourceId, sourceVersion, totalCodePoints, sourceComplete } = snapshot;
  assert.partialDeepStrictEqual(page.coverage, { sourceId, sourceVersion, totalCodePoints, sourceComplete },
    `正文页快照与覆盖信息不匹配：${page.operationId}`);
}

function workspaceReceipts(request: SchemaRequest) {
  const pages: WirePage[] = [];
  const gaps: Range[] = [];
  for (const message of userMessages(request)) {
    if (message.type === 'saved_evidence_page') pages.push(message as unknown as WirePage);
    if (message.type === 'saved_evidence_gaps') {
      assert(Array.isArray(message.ranges) && message.ranges.length, '正文缺口必须列出范围');
      gaps.push(...message.ranges as Range[]);
    }
    const handedOff = (message.context as { savedEvidencePages?: WirePage[] } | undefined)?.savedEvidencePages;
    if (handedOff) pages.push(...handedOff);
    // Tool metadata without a body is not evidence delivered to this model request.
    if (message.type === 'local_tool_result' && (message.code === 'WORKSPACE_TEXT_PAGE' || message.code === 'EVIDENCE_PAGE')) {
      const data = message.data as (Omit<WirePage, 'operationId'> & { stdout?: string;
        evidence?: { sourceOperationId?: string; workspaceText?: WorkspaceVersion } }) | undefined;
      if (typeof data?.text === 'string' || typeof data?.stdout === 'string') {
        assert(!(typeof data.text === 'string' && typeof data.stdout === 'string'), '工具回执重复携带正文');
        const workspaceText = data.workspaceText ?? data.evidence?.workspaceText;
        pages.push({ ...data, operationId: String(message.operationId), text: data.text ?? data.stdout!,
          sourceOperationId: data.evidence?.sourceOperationId ?? String(message.operationId), stream: data.stream ?? 'stdout',
          ...(workspaceText && { workspaceText }) });
      }
    }
  }
  return { pages, gaps };
}

/** Compare only actual wire bodies and notices against the independently prepared saved receipts. */
export function assertWorkspaceEvidenceRequest(request: SchemaRequest, expected: readonly SavedWorkspacePage[], forbiddenText: readonly string[] = []) {
  for (const text of forbiddenText) assert(request.messages.every(message => !message.content.includes(text)), '模型请求包含未获授权的正文');
  const saved = new Map(expected.map(page => [rangeId(page), page]));
  assert.equal(saved.size, expected.length, '预期回执包含重复范围');
  const { pages, gaps } = workspaceReceipts(request);
  const seenPages = new Set<string>();
  const seenGaps = new Set<string>();
  for (const page of pages) {
    assert(page.coverage, `正文页 ${page.operationId} 缺少来源与版本`);
    const id = rangeId(page);
    const receipt = saved.get(id);
    assert(receipt, `正文页不属于已保存且获授权的来源、版本和范围：${id}`);
    assert(!seenPages.has(id), `正文页重复发送：${id}`);
    assert.equal(page.operationId, receipt.operationId, `正文页回执不匹配：${id}`);
    assert.deepEqual(page.coverage, receipt.coverage, `正文页覆盖信息不匹配：${id}`);
    checkWorkspaceVersion(page, page.workspaceText);
    assert.equal(page.text, receipt.text, `正文页内容不匹配：${id}`);
    seenPages.add(id);
  }
  for (const gap of gaps) {
    assert(gap.coverage, `正文缺口 ${gap.sourceOperationId} 缺少来源与版本`);
    const id = rangeId(gap);
    const receipt = saved.get(id);
    assert(receipt, `正文缺口不属于已保存且获授权的来源、版本和范围：${id}`);
    assert(!seenPages.has(id), `同一范围同时发送正文并报告缺口：${id}`);
    assert(!seenGaps.has(id), `正文缺口重复报告：${id}`);
    assert(!('text' in gap || 'stdout' in gap || 'stderr' in gap), `缺口报告含有正文：${id}`);
    assert.deepEqual(gap.coverage, receipt.coverage, `正文缺口覆盖信息不匹配：${id}`);
    seenGaps.add(id);
  }
  const missing = [...saved.keys()].filter(id => !seenPages.has(id) && !seenGaps.has(id));
  assert.equal(missing.length, 0, `既未发送正文也未报告缺口：${missing.join('；')}`);
  return { pages, gaps };
}
