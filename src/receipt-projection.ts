import { codePointLength, savedPageCodePoints } from './saved-page.js';
import { cliOutputTruncated, cliTruncationFlags } from './cli-output.js';
import type { LocalOperation } from './local-operation.js';
import { savedCommandOutput } from './task/evidence.js';
import { hostEvidenceReference, readableWebAcquisition, verifiedResourceAcquisition, webAcquisitionError, type HostAcquisition } from './resource-acquisition.js';
import { cliUsageSupplement } from './catalog-bm25.js';
import type { CliUsageMetadata } from './cli-catalog.js';

export interface ReceiptSources {
  operations: readonly LocalOperation[];
  acquisitions: readonly HostAcquisition[];
  assignedWebAcquisitions?: readonly HostAcquisition[];
  unavailableEvidenceIds?: readonly string[];
}

const replayTypes = new Set(['local_tool_result', 'web_fetch_result', 'web_search_result', 'skillSearchResults']);

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function counted(value: unknown): { capturedContentHash: string; bytes: number; chars: number } | undefined {
  const item = record(value);
  if (!item || typeof item.capturedContentHash !== 'string' || !/^[a-f0-9]{64}$/.test(item.capturedContentHash)) return undefined;
  if (!Number.isSafeInteger(item.bytes) || Number(item.bytes) < 0 || !Number.isSafeInteger(item.chars) || Number(item.chars) < 0) return undefined;
  return { capturedContentHash: item.capturedContentHash, bytes: Number(item.bytes), chars: Number(item.chars) };
}

function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function completeness(operation: LocalOperation): 'failed' | 'missing' | 'truncated' | 'complete' | 'unknown' {
  const result = operation.result!;
  const data = result.data;
  if (!result.ok || operation.status === 'failed') return 'failed';
  if (operation.action.type === 'saveEvidenceArtifact' && result.code === 'EVIDENCE_ARTIFACT_SAVED') return 'complete';
  if (operation.action.type === 'readEvidence') {
    if (data.atSavedBoundary === false) return 'truncated';
    if (data.sourceComplete === true) return 'complete';
    const savedCompleteness = record(data.evidence)?.completeness;
    return savedCompleteness === 'truncated' || savedCompleteness === 'complete' ? savedCompleteness : 'unknown';
  }
  const captured = typeof data.stdout === 'string' || typeof data.text === 'string' || typeof data.content === 'string';
  if (!captured) return 'missing';
  const truncated = operation.action.type === 'runCli' ? cliOutputTruncated(data, 'stdout') : data.truncated;
  if (truncated === true) return 'truncated';
  if (operation.action.type === 'readSkillResource')
    return (operation.action.offset ?? 0) === 0 && data.nextOffset === null ? 'complete' : 'truncated';
  if (truncated === false || data.atSavedBoundary === true) return 'complete';
  if (data.atSavedBoundary === false || typeof data.nextCursor === 'string') return 'truncated';
  return 'unknown';
}

function localCard(operation: LocalOperation): Record<string, unknown> {
  const result = operation.result!;
  if (['discoverHost', 'listSkills'].includes(operation.action.type) && operation.status === 'succeeded'
    && result.ok && result.code === operation.action.type) {
    return { type: 'local_tool_result', untrusted: true, bodyIncluded: false, operationId: operation.id,
      ok: true, code: result.code, data: { persistedMetadataOperationId: operation.id } };
  }
  const data = result.data;
  const streams = record(data.capturedEvidence);
  const stdout = counted(streams?.stdout);
  const stderr = counted(streams?.stderr);
  const hash = typeof data.capturedContentHash === 'string' && /^[a-f0-9]{64}$/.test(data.capturedContentHash)
    ? data.capturedContentHash : stdout?.capturedContentHash ?? (typeof data.hash === 'string' && /^[a-f0-9]{64}$/.test(data.hash) ? data.hash : undefined);
  const execution = operation.action.type === 'runCli' ? operation.action.execution ?? 'sandbox'
    : data.execution === 'host' || data.execution === 'sandbox' ? data.execution : undefined;
  const offset = typeof data.offset === 'number' ? data.offset
    : operation.action.type === 'readSkillResource' ? operation.action.offset ?? 0 : undefined;
  const page = typeof data.content === 'string' ? data.content : typeof data.text === 'string' && typeof data.stdout !== 'string' ? data.text : undefined;
  return { type: 'local_tool_result', untrusted: true, bodyIncluded: false, operationId: operation.id,
    ok: result.ok, code: result.code, completeness: completeness(operation),
    ...(data.artifact ? { artifact: data.artifact } : {}),
    ...(data.artifactStatus === 'CLI_ARTIFACT_UNAVAILABLE' ? { artifactStatus: data.artifactStatus } : {}),
    ...(operation.action.type === 'saveEvidenceArtifact' && data.sourceEvidence ? { sourceEvidence: data.sourceEvidence } : {}),
    ...(operation.action.type === 'readEvidence' ? { sourceOperationId: operation.action.sourceOperationId, stream: operation.action.stream,
      ...(typeof data.pageOperationId === 'string' ? { pageOperationId: data.pageOperationId } : {}),
      ...(data.nextUnreadCursor === null || typeof data.nextUnreadCursor === 'string' ? { nextUnreadCursor: data.nextUnreadCursor } : {}),
      ...(data.startWithoutCursor === true ? { startWithoutCursor: true } : {}) } : {}),
    ...(execution ? { execution } : {}),
    ...(typeof data.exitCode === 'number' ? { exitCode: data.exitCode } : {}),
    ...cliTruncationFlags(data),
    ...(hash ? { capturedContentHash: hash } : {}),
    ...(stdout ? { stdoutBytes: stdout.bytes, stdoutChars: stdout.chars } : {}),
    ...(stderr ? { stderrContentHash: stderr.capturedContentHash, stderrBytes: stderr.bytes, stderrChars: stderr.chars } : {}),
    ...(page ? { chars: Array.from(page).length, bytes: Buffer.byteLength(page) } : {}),
    ...(offset !== undefined ? { offset } : {}),
    ...(typeof data.end === 'number' ? { end: data.end } : {}),
    ...(data.nextCursor === null || typeof data.nextCursor === 'string' ? { nextCursor: data.nextCursor } : {}),
    ...(data.nextOffset === null || typeof data.nextOffset === 'number' ? { nextOffset: data.nextOffset } : {}),
    ...(typeof data.atSavedBoundary === 'boolean' ? { atSavedBoundary: data.atSavedBoundary } : {}),
    ...(savedCommandOutput(data) ?? { atOutputEnd: data.atOutputEnd, outputCompleteness: data.outputCompleteness }),
    ...(typeof data.atSourceEnd === 'boolean' ? { atSourceEnd: data.atSourceEnd } : {}),
    ...(typeof data.sourceComplete === 'boolean' ? { sourceComplete: data.sourceComplete } : {}),
    ...(data.workspaceText ? { workspaceText: data.workspaceText } : {}),
  };
}

function windowIdentity(receipt: HostAcquisition): { offset?: number; totalChars?: number; nextOffset?: number | null } {
  let offset: number | undefined;
  let totalChars: number | undefined;
  let nextOffset: number | null | undefined;
  try {
    const snap = JSON.parse(receipt.sourceSnapshot) as { input?: { offset?: unknown }; output?: { offset?: unknown; totalChars?: unknown; nextOffset?: unknown }; hostCapture?: { totalChars?: unknown } };
    offset = wholeNumber(snap.output?.offset) ?? wholeNumber(snap.input?.offset);
    totalChars = wholeNumber(snap.hostCapture?.totalChars) ?? wholeNumber(snap.output?.totalChars);
    if (snap.output?.nextOffset === null) nextOffset = null;
    else nextOffset = wholeNumber(snap.output?.nextOffset);
  } catch { /* A receipt without a readable window still projects its hash and status. */ }
  return { ...(offset === undefined ? {} : { offset }), ...(totalChars === undefined ? {} : { totalChars }),
    ...(nextOffset === undefined ? {} : { nextOffset }) };
}

function webCard(message: Record<string, unknown>, sources: ReceiptSources, latest = false): Record<string, unknown> | undefined {
  const host = record(message.hostEvidence);
  const evidenceId = typeof host?.evidenceId === 'string' ? host.evidenceId : typeof host?.acquisitionId === 'string' ? host.acquisitionId : undefined;
  const matches = (item: HostAcquisition) => item.id === evidenceId && item.source === 'webFetch';
  const receipt = evidenceId ? sources.acquisitions.find(matches) ?? sources.assignedWebAcquisitions?.find(matches) : undefined;
  if (!receipt) return undefined;
  const rejected = webAcquisitionError(receipt);
  if (latest && !rejected) return undefined;
  const hostEvidence = hostEvidenceReference(receipt);
  if (rejected) return { type: 'web_fetch_result', untrusted: true, bodyIncluded: false, ok: false, code: rejected,
    acquired: false, hostEvidence, status: hostEvidence.status,
    ...(latest && message.code === rejected && typeof message.instruction === 'string' ? { instruction: message.instruction } : {}) };
  const savedWindow = record(message.savedWindow);
  const offset = wholeNumber(savedWindow?.offset), nextOffset = savedWindow?.nextOffset === null ? null : wholeNumber(savedWindow?.nextOffset);
  const window = offset !== undefined && nextOffset !== undefined && savedWindow?.totalChars === receipt.content.length
    ? { offset, nextOffset, totalChars: receipt.content.length } : windowIdentity(receipt);
  return { type: 'web_fetch_result', untrusted: true, bodyIncluded: false, ok: readableWebAcquisition(receipt),
    code: typeof message.code === 'string' ? message.code : 'WEB_FETCH_RESULT',
    hostEvidence, status: receipt.status, complete: receipt.complete, contentHash: receipt.contentHash,
    ...(receipt.requestedResource.kind === 'url' ? { requestedUrl: receipt.requestedResource.url } : {}),
    ...(receipt.resource.kind === 'url' ? { finalUrl: receipt.resource.url } : {}),
    ...window };
}

function receiptCard(message: Record<string, unknown>, sources: ReceiptSources): Record<string, unknown> | undefined {
  if (message.type === 'web_search_result' || message.type === 'skillSearchResults') return undefined;
  if (message.type === 'web_fetch_result') return webCard(message, sources);
  if (message.type !== 'local_tool_result' || typeof message.operationId !== 'string') return undefined;
  const operation = sources.operations.find(item => item.id === message.operationId);
  if (!operation?.result || !['succeeded', 'failed'].includes(operation.status)) return undefined;
  return localCard(operation);
}

function discoverHostForModel(message: Record<string, unknown>): Record<string, unknown> | undefined {
  if (message.type !== 'local_tool_result' || message.code !== 'discoverHost' || message.ok !== true) return undefined;
  const data = record(message.data);
  const skills = record(data?.skills);
  if (!skills || !Array.isArray(skills.skills)) return undefined;
  const cli = record(data?.cli), catalog = record(cli?.catalog);
  const compactCli = cli && catalog && Array.isArray(catalog.entries) ? { ...cli, catalog: { ...catalog,
    entries: catalog.entries.map(value => {
      const entry = record(value);
      const supplemental = entry ? cliUsageSupplement(entry as unknown as CliUsageMetadata) : undefined;
      return { command: entry?.command, description: supplemental?.description ?? entry?.description, domains: entry?.domains, execution: entry?.execution,
        ...(supplemental ? { descriptionSource: supplemental.source } : {}) };
    }) } } : cli;
  return { ...message, data: { ...data, cli: compactCli, skills: { ...skills,
    skills: skills.skills.flatMap(value => {
      const skill = record(value);
      return skill ? [{ skillId: skill.skillId, name: skill.name, description: skill.description }] : [];
    }),
    diagnostics: Array.isArray(skills.diagnostics) ? skills.diagnostics.map(value => ({ code: record(value)?.code })) : [],
  } } };
}

/** Keep the complete fresh body. The operation ID resolves audit details from the original receipt. */
function currentToolBody(message: Record<string, unknown>, sources: ReceiptSources): Record<string, unknown> | undefined {
  if (message.type === 'web_fetch_result') return webCard(message, sources, true);
  if (message.type !== 'local_tool_result') return undefined;
  const data = record(message.data);
  const op = sources.operations.find(item => item.id === message.operationId);
  if (!data || !op?.result) return undefined;
  if (op.action.type === 'runCli' && op.skillBindings?.length) {
    const { stdout, stderr, exitCode, execution, artifact, artifactStatus } = data;
    return { ...message, data: { stdout, stderr, exitCode, ...cliTruncationFlags(data), execution, artifact, artifactStatus } };
  }
  if (op.status !== 'succeeded' || !op.result.ok) return undefined;
  if (op.action.type === 'readWorkspaceText') {
    const { stdout, capturedEvidence: _capturedEvidence, ...page } = op.result.data;
    if (typeof stdout === 'string') return { ...message, data: { ...page, text: Array.from(stdout).slice(0, savedPageCodePoints).join('') } };
  }
  if (op.action.type === 'runCli' && [data.stdout, data.stderr].some(stream => typeof stream === 'string' && stream.length > savedPageCodePoints && codePointLength(stream) > savedPageCodePoints)) {
    const { logId, sessionId, processRecorded, capturedEvidence, invocation, ...body } = data;
    return { ...message, data: body };
  }
  if (op.action.type === 'readEvidence') {
    const evidence = record(data.evidence);
    const output = savedCommandOutput(op.result.data);
    if (evidence && typeof data.offset === 'number' && data.offset > 0) {
      const { logId, sessionId, ...provenance } = evidence;
      return { ...message, data: { ...data, evidence: provenance, ...output } };
    }
    if (output) return { ...message, data: { ...data, ...output } };
  }
  return undefined;
}

function acquisitionReferences(message: Record<string, unknown>, sources: ReceiptSources) {
  const operationId = message.type === 'local_tool_result' ? message.operationId : undefined;
  const evidenceId = message.type === 'web_fetch_result' ? record(message.hostEvidence)?.evidenceId : undefined;
  if (typeof operationId !== 'string' && typeof evidenceId !== 'string') return [];
  return sources.acquisitions.filter(receipt => (receipt.operationId === operationId || receipt.id === evidenceId) && verifiedResourceAcquisition(receipt))
    .slice(0, 8).map(receipt => ({ sourceEvidenceId: receipt.id, contentHash: receipt.contentHash, capturedAt: receipt.at }));
}

/** Replace settled tool results older than the newest one. Messages without a receipt stay unchanged. */
export function projectModelToolResults<T extends { role: string; content: string }>(messages: readonly T[], sources: ReceiptSources | undefined,
  verificationReceiptId?: string): T[] {
  const parsed = messages.map(message => {
    if (message.role !== 'user') return undefined;
    try { return record(JSON.parse(message.content)); } catch { return undefined; }
  });
  const indexes = parsed.flatMap((value, index) => value && replayTypes.has(String(value.type)) ? [index] : []);
  const latest = indexes.at(-1);
  if (latest === undefined) return [...messages];
  const unavailable = sources?.unavailableEvidenceIds?.length ? new Set(sources.unavailableEvidenceIds) : undefined;
  const unavailablePages = unavailable && new Set(sources?.operations.flatMap(operation =>
    operation.action.type === 'readEvidence' && unavailable.has(operation.action.sourceOperationId) ? [operation.id] : []) ?? []);
  return messages.flatMap((message, index) => {
    const result = parsed[index];
    if (!result || !replayTypes.has(String(result.type))) return [message];
    if (verificationReceiptId && result.type === 'local_tool_result' && result.operationId === verificationReceiptId) return [];
    const purpose = typeof result.purpose === 'string' ? { purpose: result.purpose } : {};
    if (result.type === 'local_tool_result' && typeof result.operationId === 'string' && unavailablePages?.has(result.operationId)) {
      return [{ ...message, content: JSON.stringify({ type: 'local_tool_result', untrusted: true, bodyIncluded: false,
        ok: false, code: 'EVIDENCE_UNAVAILABLE', data: {}, operationId: result.operationId, ...purpose }) }];
    }
    const projection = (sources && (index === latest ? currentToolBody(result, sources) : receiptCard(result, sources)))
      ?? discoverHostForModel(result);
    const acquisitions = sources ? acquisitionReferences(result, sources) : [];
    if (!projection && !acquisitions.length) return [message];
    return [{ ...message, content: JSON.stringify({ ...(projection ?? result), ...purpose,
      ...(acquisitions.length ? { sourceAcquisitions: acquisitions } : {}) }) }];
  });
}
