import type { LocalAction, LocalOperation, LocalToolResult } from '../local-operation.js';
import { localEnabled, type Intent, type TaskContext } from '../types.js';
import { acquisitionsForOperation, readableWebAcquisition, resourceIdentity, savedAcquisitions, sameResourceIdentity, verifiedResourceAcquisition, type HostAcquisition } from '../resource-acquisition.js';
import { savedContextTextLimit } from '../budget-defaults.js';
import { savedPageCodePoints } from '../saved-page.js';
import { cliOutputTruncated, cliTruncationFlags } from '../cli-output.js';
import type { WebFetchToolOutput } from '../web-tools.js';

export type EvidenceStream = 'stdout' | 'stderr';

type EvidenceOperation = Omit<LocalOperation, 'action'> & { action: LocalOperation['action'] | { type: 'webFetch'; url: string } };
interface EvidenceSource {
  work: Intent;
  operation: EvidenceOperation;
  acquisition?: HostAcquisition;
}

export interface CapturedEvidenceStream {
  capturedContentHash: string;
  bytes: number;
  chars: number;
}

export interface WorkspaceTextSnapshot {
  sourceId: string; sourceVersion: string; path: string;
  start: number; end: number; totalCodePoints: number;
  sourceComplete: boolean; atSourceEnd: boolean; nextStart: number | null;
}

export function workspaceTextSnapshot(operation: EvidenceOperation): WorkspaceTextSnapshot | undefined {
  const result = operation.result;
  if (operation.action.type === 'readWorkspaceText' && result?.ok
    && ['WORKSPACE_TEXT_PAGE', 'WORKSPACE_TEXT_END'].includes(result.code)) return result.data.workspaceText as WorkspaceTextSnapshot | undefined;
}

function settledSources(c: TaskContext, includeResources = false): EvidenceSource[] {
  const local: EvidenceSource[] = c.intents.flatMap(work => work.goalVersion === c.goalVersion
    ? (work.localOperations ?? []).flatMap(operation =>
      (operation.action.type === 'runCli' || operation.action.type === 'readWorkspaceText' || includeResources && operation.action.type === 'readSkillResource')
        && (operation.status === 'succeeded' || operation.status === 'failed') && operation.result
        ? [{ work, operation }] : [])
    : []);
  const web = savedAcquisitions(c).filter(readableWebAcquisition).flatMap(receipt => {
    const work = c.intents.find(item => item.id === receipt.workId);
    if (!work) return [];
    const operation: EvidenceOperation = { id: receipt.id, namespace: 'host-web', requestHash: receipt.requestHash,
      action: { type: 'webFetch', url: receipt.requestedResource.kind === 'url' ? receipt.requestedResource.url : '' },
      status: 'succeeded', parentAttempt: receipt.attempt, attempt: 1, createdAt: receipt.at, finishedAt: receipt.at,
      result: { ok: true, code: 'WEB_FETCH_RESULT', data: { stdout: receipt.content, truncated: !receipt.complete,
        capturedEvidence: receipt.contentHash ? { stdout: { capturedContentHash: receipt.contentHash,
          bytes: new TextEncoder().encode(receipt.content).byteLength, chars: Array.from(receipt.content).length } } : undefined } } };
    return [{ work, operation, acquisition: receipt }];
  });
  return [...local, ...web];
}

/** Project a saved resource page without rereading the filesystem or changing its receipt. */
function capturedData(operation: EvidenceOperation): Record<string, unknown> {
  const data = operation.result!.data;
  if (operation.action.type !== 'readSkillResource' || typeof data.content !== 'string') return data;
  const content = data.content;
  const complete = (operation.action.offset ?? 0) === 0 && data.nextOffset === null;
  return { ...data, stdout: content,
    truncated: !complete,
    // SkillRegistry verifies this whole-file hash before returning the resource.
    capturedEvidence: complete ? { stdout: { capturedContentHash: data.hash,
      bytes: new TextEncoder().encode(content).byteLength, chars: Array.from(content).length } } : undefined };
}

function resourceSnapshot(operation: EvidenceOperation): string | undefined {
  if (operation.action.type === 'readWorkspaceText') return JSON.stringify(workspaceTextSnapshot(operation) ?? null);
  if (operation.action.type !== 'readSkillResource') return undefined;
  const { content, hash, skillVersion, nextOffset } = operation.result!.data;
  return JSON.stringify({ content, hash, skillVersion, skillId: operation.action.skillId, path: operation.action.path,
    offset: operation.action.offset ?? 0, nextOffset, status: operation.status, ok: operation.result!.ok, code: operation.result!.code });
}

export function canReadSourceWork(c: TaskContext, work: Intent, sourceWork: Intent, operationId: string): boolean {
  if (work.goalVersion !== c.goalVersion || work.epoch !== c.epoch) return false;
  if (work.kind === 'assistance') return sourceWork.id === work.id || !!work.evidenceRefs?.includes(operationId);
  return work.kind === 'owner' || work.kind === 'facilitator' || work.kind === 'check';
}

function canSeeEvidence(c: TaskContext, work: Intent, source: EvidenceSource): boolean {
  return canReadSourceWork(c, work, source.work, source.operation.id);
}

export function assignedEvidenceRefs(c: TaskContext, refs: readonly unknown[]): string[] {
  const requested = new Set(refs);
  return settledSources(c).filter(source => requested.has(source.operation.id)).map(source => source.operation.id);
}

export function workEvidenceIds(c: TaskContext, workId: string): string[] {
  return settledSources(c).filter(source => source.work.id === workId).map(source => source.operation.id);
}

export function evidenceSource(c: TaskContext, work: Intent, id: string): EvidenceSource | undefined {
  return settledSources(c).find(source => source.operation.id === id && canSeeEvidence(c, work, source));
}

export function previousEvidenceOwner(c: TaskContext): Intent | undefined {
  return [...c.intents].reverse().find(work => work.kind === 'owner' && !work.discussionId && work.goalVersion === c.goalVersion
    && (work.status === 'done' || work.status === 'cancelled'));
}

function pageSourceId(operation: LocalOperation): string | undefined {
  const { action, result } = operation;
  if (operation.status !== 'succeeded' || !result?.ok) return;
  if (action.type === 'readEvidence' && result.code === 'EVIDENCE_PAGE' && typeof result.data.text === 'string')
    return action.sourceOperationId;
  if (workspaceTextSnapshot(operation) && typeof result.data.stdout === 'string') return operation.id;
}

/** The end of a captured command stream is independent of the original document's boundary. */
export function savedCommandOutput(data?: Record<string, unknown>) {
  const evidence = data?.evidence as { command?: { type?: string }; completeness?: string } | undefined;
  if (evidence?.command?.type !== 'runCli') return;
  const { completeness } = evidence;
  return { outputCompleteness: completeness === 'complete' || completeness === 'truncated' ? completeness : 'unknown',
    atOutputEnd: data?.atSavedBoundary === true && completeness === 'complete' };
}

export function evidencePageForModel(identity: { operationId: string; sourceOperationId: string; stream: EvidenceStream },
  data: Record<string, unknown>, text: string, workspaceText?: WorkspaceTextSnapshot) {
  const { offset, end, nextCursor, atSavedBoundary, atSourceEnd, sourceComplete, capturedContentHash, coverage } = data;
  return { type: 'saved_evidence_page', untrusted: true, ...identity, text, offset, end, nextCursor,
    atSavedBoundary, atSourceEnd, sourceComplete, capturedContentHash, coverage, workspaceText, ...savedCommandOutput(data) };
}

export function savedEvidencePageForModel(operation: LocalOperation) {
  const { action, result } = operation;
  const sourceOperationId = pageSourceId(operation);
  if (!sourceOperationId || !result) return;
  const { text, stdout } = result.data;
  const body = action.type === 'readEvidence' ? String(text) : Array.from(String(stdout)).slice(0, savedPageCodePoints).join('');
  const workspaceText = workspaceTextSnapshot(operation)
    ?? (result.data.evidence as { workspaceText?: WorkspaceTextSnapshot } | undefined)?.workspaceText;
  return evidencePageForModel({ operationId: operation.id, sourceOperationId,
    stream: action.type === 'readEvidence' ? action.stream : 'stdout' }, result.data, body, workspaceText);
}

/** Model projection uses authorized, settled pages and captures without advancing their cursors. */
export function currentEvidencePages(c: TaskContext, work: Intent): LocalOperation[] {
  if (!work.localOperations?.length || !localEnabled(c.config, work.target)) return [];
  const sources = new Set(settledSources(c).filter(source => canSeeEvidence(c, work, source)).map(source => source.operation.id));
  return work.localOperations.filter(operation => {
    const id = operation.action.type === 'runCli' && operation.status === 'succeeded' && operation.result?.ok
      ? operation.id : pageSourceId(operation);
    return id !== undefined && sources.has(id);
  });
}

function resolveHandoffPages(c: TaskContext, work: Intent, pageIds: ReadonlySet<string>): LocalOperation[] {
  if (!pageIds.size || !localEnabled(c.config, work.target)) return [];
  const authorized = new Set(settledSources(c).filter(source => canSeeEvidence(c, work, source)).map(source => source.operation.id));
  return c.intents.flatMap(predecessor => predecessor.goalVersion === work.goalVersion
    ? (predecessor.localOperations ?? []).filter(op => {
      const sourceId = pageIds.has(op.id) ? pageSourceId(op) : undefined;
      return sourceId !== undefined && authorized.has(sourceId);
    }) : []);
}

export function inheritEvidencePages(c: TaskContext, work: Intent, ...predecessors: (Intent | undefined)[]): void {
  const pageIds = new Set(predecessors.flatMap(predecessor => predecessor?.goalVersion === work.goalVersion
    ? [...(predecessor.inheritedEvidencePageIds ?? []), ...(predecessor.localOperations ?? []).map(op => op.id)] : []));
  let remaining = savedContextTextLimit - 2;
  const inherited: string[] = [];
  for (const page of resolveHandoffPages(c, work, pageIds)) {
    const size = JSON.stringify(savedEvidencePageForModel(page)).length + (inherited.length ? 1 : 0);
    if (size > remaining) break;
    inherited.push(page.id);
    remaining -= size;
  }
  if (inherited.length) work.inheritedEvidencePageIds = inherited;
}

export function inheritedEvidencePages(c: TaskContext, work: Intent): LocalOperation[] {
  return resolveHandoffPages(c, work, new Set(work.inheritedEvidencePageIds));
}

type EvidenceRead = Extract<LocalAction, { type: 'readEvidence' }>;

interface SavedWebCapture {
  receipt: HostAcquisition;
  output: WebFetchToolOutput;
  pageChars: number | undefined;
}

/** Match the active work or a specific assigned source, preferring the active work's latest reading. */
export function savedWebCapture(c: TaskContext, work: Intent, url: string, format: 'auto' | 'raw'): SavedWebCapture | undefined {
  const resource = resourceIdentity({ kind: 'url', url });
  if (!resource) return;
  const matches = savedAcquisitions(c).filter(receipt => receipt.source === 'webFetch' && receipt.epoch === c.epoch
    && sameResourceIdentity(receipt.requestedResource, resource));
  const current = matches.filter(receipt => receipt.workId === work.id);
  const assigned = matches.filter(receipt => work.evidenceRefs?.includes(receipt.id));
  for (const receipt of [...current.reverse(), ...assigned.reverse()]) {
    const source = c.intents.find(item => item.id === receipt.workId);
    if (!source || !canReadSourceWork(c, work, source, receipt.id)) continue;
    let snapshot: { input?: { format?: string }; output?: WebFetchToolOutput; hostCapture?: { pageChars?: number } };
    try { snapshot = JSON.parse(receipt.sourceSnapshot); } catch { continue; }
    if (!snapshot?.input || (snapshot.input.format ?? 'auto') !== format) continue;
    if (!readableWebAcquisition(receipt)) return;
    const output = snapshot.output;
    if (!output || output.totalChars !== receipt.content.length || !Number.isSafeInteger(output.offset)
      || !(output.nextOffset === null || Number.isSafeInteger(output.nextOffset))) return;
    return { receipt, output, pageChars: snapshot.hostCapture?.pageChars };
  }
}

/** Resolve a Web request identity only for the existing read authority. Canonical identities take precedence. */
export function canonicalEvidenceRead(c: TaskContext, work: Intent, read: EvidenceRead): EvidenceRead {
  const id = read.sourceOperationId;
  if (c.intents.some(source => source.goalVersion === c.goalVersion && (source.localOperations?.some(op => op.id === id)
    || source.hostAcquisitions?.some(receipt => receipt.id === id)))) return read;
  const matches = savedAcquisitions(c).filter(receipt => receipt.source === 'webFetch' && receipt.operationId === id);
  if (matches.length !== 1) return read;
  const receipt = matches[0]!;
  const source = c.intents.find(item => item.id === receipt.workId);
  if (receipt.epoch !== c.epoch || !source || !canReadSourceWork(c, work, source, receipt.id)
    || !readableWebAcquisition(receipt)) return read;
  return { ...read, sourceOperationId: receipt.id };
}

/** The reducer freezes the first unread position using only authorized, saved pages. */
export function selectEvidenceReadPosition(c: TaskContext, work: Intent, requested: EvidenceRead): EvidenceRead {
  const read = canonicalEvidenceRead(c, work, requested);
  if (read.position !== 'next' || !evidenceSource(c, work, read.sourceOperationId)) return read;
  const { position: _position, ...action } = read;
  const progress = evidencePageFeedback(c, work, { ...action, cursor: null });
  const cursor = progress?.data.nextUnreadCursor;
  return typeof cursor === 'string' || cursor === null ? { ...action, cursor } : action;
}

function sameEvidencePage(op: LocalOperation, read: EvidenceRead) {
  return op.action.type === 'readEvidence' && op.action.sourceOperationId === read.sourceOperationId
    && op.action.stream === read.stream && op.status === 'succeeded' && op.result?.ok && op.result.code === 'EVIDENCE_PAGE';
}

function workspaceFirstPage(op: LocalOperation, read: EvidenceRead): boolean {
  return read.stream === 'stdout' && op.id === read.sourceOperationId && op.status === 'succeeded' && !!workspaceTextSnapshot(op);
}

/** Called after source authorization. Only successful, host-saved pages establish progress. */
export function evidencePageFeedback(c: TaskContext, work: Intent, read: EvidenceRead): LocalToolResult | undefined {
  const pages = new Map<string | undefined, LocalOperation>();
  let initial: LocalOperation | undefined;
  for (const op of [...inheritedEvidencePages(c, work), ...(work.localOperations ?? [])]) {
    if (op.action.type === 'readEvidence' && op.action.cursor !== null && sameEvidencePage(op, read)) {
      pages.set(op.action.cursor, op);
    }
    if (workspaceFirstPage(op, read)) initial = op;
  }
  const previous = read.cursor === null ? undefined : pages.get(read.cursor) ?? (read.cursor === undefined ? initial : undefined);
  if (!previous && read.cursor === undefined) return undefined;
  if (!previous && typeof read.cursor === 'string') {
    // An assigned source may carry a cursor already issued to a different work in this goal.
    const issued = c.intents.some(other => other.goalVersion === c.goalVersion && other.localOperations?.some(op =>
      (sameEvidencePage(op, read) || workspaceFirstPage(op, read)) && op.result!.data.nextCursor === read.cursor));
    if (issued) return undefined;
  }
  let next: string | null | undefined;
  let last: LocalOperation | undefined;
  if (initial) pages.set(undefined, initial);
  while (next !== null && pages.has(next)) {
    last = pages.get(next);
    const cursor: unknown = last!.result!.data.nextCursor;
    pages.delete(next);
    if (cursor !== null && typeof cursor !== 'string') break;
    next = cursor;
  }
  const progress = { sourceOperationId: read.sourceOperationId, stream: read.stream,
    ...(next === undefined ? { startWithoutCursor: true } : { nextUnreadCursor: next }) };
  if (previous) {
    const { capturedContentHash, offset, end, atSavedBoundary, atSourceEnd, sourceComplete } = previous.result!.data;
    return { ok: true, code: 'EVIDENCE_PAGE_ALREADY_READ',
      data: { ...progress, pageOperationId: previous.id, capturedContentHash, offset, end, atSavedBoundary, atSourceEnd, sourceComplete,
        ...savedCommandOutput(previous.result!.data) } };
  }
  const output = savedCommandOutput(last?.result?.data);
  return { ok: false, code: next === null ? 'EVIDENCE_READ_COMPLETE' : 'EVIDENCE_CURSOR_INVALID',
    data: { ...progress, atSavedBoundary: next === null, atSourceEnd: next === null && last?.result?.data.atSourceEnd === true,
      sourceComplete: last?.result?.data.sourceComplete === true,
      ...(output && { ...output, atOutputEnd: next === null && output.atOutputEnd }) } };
}

/** Other already saved material can still move the work forward after a source-local protocol fault. */
export function unreadEvidenceAlternative(c: TaskContext, work: Intent, excluded: string): EvidenceRead | undefined {
  const sources = settledSources(c);
  const stalled = sources.find(source => source.operation.id === excluded && canSeeEvidence(c, work, source));
  const coveredBody = stalled?.operation.action.type === 'runCli' && evidencePageFeedback(c, work, {
    type: 'readEvidence', sourceOperationId: excluded, stream: 'stdout', cursor: null,
  })?.data.nextUnreadCursor === null ? stalled.operation.result?.data.stdout : undefined;
  for (const source of sources) {
    const { operation } = source;
    const stdout = operation.result?.data.stdout;
    if (operation.id === excluded || !canSeeEvidence(c, work, source) || operation.status !== 'succeeded'
      || typeof stdout !== 'string' || !stdout.length || operation.action.type === 'runCli' && stdout === coveredBody) continue;
    const read = { type: 'readEvidence', sourceOperationId: operation.id, stream: 'stdout' } as const;
    const progress = evidencePageFeedback(c, work, { ...read, cursor: null });
    if (progress?.data.nextUnreadCursor !== null) return { ...read, position: 'next' };
  }
}

export function isEvidenceReadStalled(code: string | undefined) {
  return code === 'EVIDENCE_PAGE_ALREADY_READ' || code === 'EVIDENCE_CURSOR_INVALID' || code === 'EVIDENCE_READ_COMPLETE' || code === 'EVIDENCE_UNAVAILABLE';
}

function capturedStream(result: Record<string, unknown>, stream: EvidenceStream): CapturedEvidenceStream | null {
  const streams = result.capturedEvidence;
  if (!streams || typeof streams !== 'object') return null;
  const value = (streams as Partial<Record<EvidenceStream, CapturedEvidenceStream>>)[stream];
  return value && /^[a-f0-9]{64}$/.test(value.capturedContentHash) && Number.isSafeInteger(value.bytes) && value.bytes >= 0
    && Number.isSafeInteger(value.chars) && value.chars >= 0 ? value : null;
}

interface CapturedCliInvocation {
  executable: string; args: string[]; cwd: string; execution: 'sandbox' | 'host'; environmentHash: string;
  stdin?: { path: string; sha256: string; bytes: number };
}
/** Only the runtime's already-redacted receipt can describe an actual invocation. Raw actions are never projected. */
function capturedInvocation(data: Record<string, unknown>): CapturedCliInvocation | null {
  const value = data.invocation;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some(key => !['executable', 'args', 'cwd', 'execution', 'environmentHash', 'stdin'].includes(key))
    || typeof item.executable !== 'string' || !item.executable || typeof item.cwd !== 'string' || !item.cwd
    || !Array.isArray(item.args) || !item.args.every(arg => typeof arg === 'string')
    || !['sandbox', 'host'].includes(String(item.execution)) || typeof item.environmentHash !== 'string'
    || !/^[a-f0-9]{64}$/.test(item.environmentHash)) return null;
  if (item.stdin !== undefined) {
    if (!item.stdin || typeof item.stdin !== 'object' || Array.isArray(item.stdin)) return null;
    const input = item.stdin as Record<string, unknown>;
    if (Object.keys(input).some(key => !['path', 'sha256', 'bytes'].includes(key)) || typeof input.path !== 'string'
      || typeof input.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.sha256)
      || !Number.isSafeInteger(input.bytes) || Number(input.bytes) < 0) return null;
  }
  return structuredClone(value) as CapturedCliInvocation;
}

export function evidenceMetadata(c: TaskContext, source: EvidenceSource) {
  const { work, operation } = source;
  const data = capturedData(operation);
  const resource = operation.action.type === 'readSkillResource' ? operation.action : null;
  const sourceStatus = operation.status === 'succeeded' ? 'succeeded' : 'failed';
  const stdout = capturedStream(data, 'stdout'), stderr = capturedStream(data, 'stderr');
  const streamCompleteness = (stream: EvidenceStream) => {
    if (sourceStatus === 'failed') return 'failed';
    if (typeof data[stream] !== 'string') return 'missing';
    const truncated = cliOutputTruncated(data, stream);
    return truncated === true ? 'truncated' : truncated === false ? 'complete' : 'unknown';
  };
  const acquisitions = source.acquisition ? [source.acquisition]
    : operation.action.type === 'runCli' ? acquisitionsForOperation(c, work, operation as LocalOperation) : [];
  const workspaceText = workspaceTextSnapshot(operation);
  const verifiedWebSource = !!source.acquisition && verifiedResourceAcquisition(source.acquisition);
  const skillSourceEnd = sourceStatus === 'succeeded' && !!resource && data.nextOffset === null;
  const sourceComplete = workspaceText?.sourceComplete ?? (verifiedWebSource || skillSourceEnd && (resource.offset ?? 0) === 0);
  const atSourceEnd = workspaceText?.atSourceEnd ?? (verifiedWebSource || skillSourceEnd);
  return {
    evidenceId: operation.id, taskId: c.taskId, goalVersion: work.goalVersion, sourceWorkId: work.id,
    sourceOperationId: source.acquisition?.operationId ?? operation.id, epoch: work.epoch, sourceRole: work.kind, sourceMember: work.target,
    historicalObservation: work.epoch !== c.epoch, status: sourceStatus, completeness: streamCompleteness('stdout'),
    stderrCompleteness: streamCompleteness('stderr'), sourceComplete, atSourceEnd,
    ...(operation.action.type === 'runCli' ? cliTruncationFlags(data) : {}),
    ...(workspaceText ? { workspaceText } : {}),
    command: { type: operation.action.type, requestHash: operation.requestHash,
      ...(operation.action.type === 'runCli' ? { invocation: capturedInvocation(data) } : {}) },
    validationInputsChanged: operation.action.type === 'runCli' && work.kind === 'check' && typeof data.validationInputsChanged === 'boolean'
      ? data.validationInputsChanged : null,
    execution: operation.action.type === 'runCli' ? operation.action.execution ?? 'sandbox' : null,
    workspaceId: operation.workspaceId ?? null, workspaceRevision: operation.workspaceRevision ?? null,
    exitCode: typeof data.exitCode === 'number' ? data.exitCode : null,
    startedAt: operation.startedAt ?? null, finishedAt: operation.finishedAt ?? null, obtainedAt: operation.finishedAt ?? null,
    sessionId: operation.sessionId ?? null, logId: typeof data.logId === 'string' ? data.logId : null,
    logBytes: typeof data.logBytes === 'number' ? data.logBytes : null,
    capturedContentHash: stdout?.capturedContentHash ?? null, stdoutBytes: stdout?.bytes ?? null, stdoutChars: stdout?.chars ?? null,
    stderrContentHash: stderr?.capturedContentHash ?? null, stderrBytes: stderr?.bytes ?? null, stderrChars: stderr?.chars ?? null,
    resourceId: source.acquisition ? JSON.stringify(source.acquisition.resource) : resource ? `${resource.skillId}:${resource.path}` : null,
    resourceVersion: resource && typeof data.skillVersion === 'string' ? data.skillVersion : null, sourceUpdatedAt: null,
    acquisitions: acquisitions.map(receipt => ({ id: receipt.id, resource: receipt.resource, status: receipt.status,
      ...(receipt.documentId ? { documentId: receipt.documentId } : {}),
      complete: receipt.complete, verifier: receipt.verifier, contentHash: receipt.contentHash, at: receipt.at,
      sourceWorkId: receipt.workId, attempt: receipt.attempt, epoch: receipt.epoch, goalVersion: receipt.goalVersion })),
  };
}

export function evidenceIndex(c: TaskContext, work: Intent) {
  return settledSources(c).filter(source => canSeeEvidence(c, work, source)).map(source => evidenceMetadata(c, source));
}

export interface DeliveryEvidenceRef { id: string; stdoutHash: string | null; stderrHash: string | null; resourceSnapshot?: string; cliSnapshot?: string }
export interface DeliveryEvidenceSource {
  id: string;
  metadata: ReturnType<typeof evidenceMetadata>;
  stdout?: string;
  stderr?: string;
}

export function evidenceMetadataForStream(metadata: DeliveryEvidenceSource['metadata'], stream: EvidenceStream | 'content') {
  return stream === 'stderr' ? { ...metadata, completeness: metadata.stderrCompleteness ?? metadata.completeness } : metadata;
}

function completeCapturedText(completeness: DeliveryEvidenceSource['metadata']['completeness'], hash: string | null, text: unknown) {
  return completeness === 'complete' && hash && typeof text === 'string' ? text : undefined;
}

/** Bind to the exact saved receipt and its captured content, without opening a process or log. */
export function deliveryEvidence(c: TaskContext, work: Intent, refs?: readonly DeliveryEvidenceRef[]) {
  const available = settledSources(c, true).filter(source => (source.operation.action.type === 'webFetch' || localEnabled(c.config, work.target))
    && canSeeEvidence(c, work, source));
  const byId = new Map(available.map(source => [source.operation.id, source]));
  const sources: DeliveryEvidenceSource[] = [];
  const savedRefs: DeliveryEvidenceRef[] = [];
  for (const id of refs?.map(item => item.id) ?? byId.keys()) {
    const source = byId.get(id);
    if (!source) return undefined;
    const metadata = evidenceMetadata(c, source);
    const data = capturedData(source.operation);
    const snapshot = source.acquisition?.snapshot ?? resourceSnapshot(source.operation);
    // Compare-only private identity stays in task context, never in DeliveryEvidenceSource/model materials.
    const cliSnapshot = source.operation.action.type === 'runCli' ? JSON.stringify({ action: source.operation.action,
      requestHash: source.operation.requestHash, invocation: data.invocation ?? null,
      validationInputsChanged: data.validationInputsChanged ?? null,
      stdoutTruncated: data.stdoutTruncated, stderrTruncated: data.stderrTruncated, logTruncated: data.logTruncated }) : undefined;
    const saved = { id, stdoutHash: metadata.capturedContentHash, stderrHash: metadata.stderrContentHash,
      ...(snapshot === undefined ? {} : { resourceSnapshot: snapshot }), ...(cliSnapshot === undefined ? {} : { cliSnapshot }) };
    const expected = refs?.[savedRefs.length];
    if (expected && (expected.stdoutHash !== saved.stdoutHash || expected.stderrHash !== saved.stderrHash)) return undefined;
    if (expected && snapshot !== undefined && expected.resourceSnapshot !== snapshot) return undefined;
    if (expected && expected.cliSnapshot !== saved.cliSnapshot) return undefined;
    const stdout = source.acquisition?.status === 'incomplete' && saved.stdoutHash && typeof data.stdout === 'string'
      ? data.stdout : completeCapturedText(metadata.completeness, saved.stdoutHash, data.stdout);
    const stderr = completeCapturedText(metadata.stderrCompleteness, saved.stderrHash, data.stderr);
    sources.push({ id, metadata, ...(stdout === undefined ? {} : { stdout }), ...(stderr === undefined ? {} : { stderr }) });
    savedRefs.push(saved);
  }
  return { sources, refs: savedRefs };
}

export function deliveryCheckEvidence(c: TaskContext, work: Intent): DeliveryEvidenceSource[] | undefined {
  const fixed = c.deliveryCycle?.evidence && deliveryEvidence(c, work, c.deliveryCycle.evidence);
  if (!fixed) return undefined;
  const ids = new Set(fixed.sources.map(source => source.id));
  const own = deliveryEvidence(c, work)?.sources.filter(source => source.metadata.sourceWorkId === work.id && !ids.has(source.id)) ?? [];
  return [...fixed.sources, ...own];
}
