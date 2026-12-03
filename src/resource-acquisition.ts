import { deliveryVerificationProblem } from './task/verification.js';
import { cliOutputTruncated } from './cli-output.js';
import type { ReadingPattern } from './task/execution-memory.js';
import type { LocalOperation } from './local-operation.js';
import type { Artifact, Intent, TaskContext } from './types.js';

export type ResourceIdentity =
  | { kind: 'url'; url: string }
  | { kind: 'document'; service: string; namespace: string; id: string }
  | { kind: 'file'; workspaceId: string; path: string; revision?: string };
export interface ResourceRequirement { resource: ResourceIdentity; freshness: 'current' | 'saved'; contentHash?: string }
export type AcquisitionStatus = 'acquired' | 'authentication_required' | 'access_denied' | 'resource_mismatch' | 'empty' | 'incomplete' | 'unknown';
export interface AcquisitionVerifier { id: string; version: string }
export interface HostAcquisition {
  id: string; operationId: string; taskId: string; workId: string; attempt: number; epoch: number; goalVersion: number;
  requestHash: string; source: 'runCli' | 'webFetch'; requestedResource: ResourceIdentity; resource: ResourceIdentity;
  /** Present only when a trusted document parser matched this exact original id/slug. */
  documentId?: string;
  status: AcquisitionStatus; content: string; contentHash: string | null; complete: boolean;
  verifier: AcquisitionVerifier | null; at: number; sourceSnapshot: string;
  /** Frozen by the trusted host, compared as data in the browser-compatible state model. */
  snapshot: string;
  configuration?: { id: string; version: string; authentication: 'satisfied' | 'required' | 'unknown' };
  readingPattern?: ReadingPattern;
  authenticationScope?: 'pattern';
  protectedPrefix?: string;
}
export interface AcquisitionEvent { type: 'RECORD_ACQUISITION'; intentId: string; receipt: HostAcquisition }
/** Host tool metadata: the frozen evidence reference differs from a Web request's execution id. */
export interface HostEvidenceReference {
  evidenceId: string; acquisitionId: string; sourceOperationId: string; status: AcquisitionStatus;
}
export function hostEvidenceReference(receipt: HostAcquisition): HostEvidenceReference {
  return { evidenceId: receipt.id, acquisitionId: receipt.id, sourceOperationId: receipt.operationId,
    status: receipt.source === 'webFetch' ? effectiveWebAcquisitionStatus(receipt) : receipt.status };
}

type WebAcquisitionStatusInput = Pick<HostAcquisition, 'status'> & Partial<Pick<HostAcquisition, 'content' | 'complete' | 'sourceSnapshot'>>;

export function webHttpDenial(status: unknown): 'authentication_required' | 'access_denied' | undefined {
  if (status === 401) return 'authentication_required';
  if (status === 403) return 'access_denied';
}

function effectiveWebAcquisitionStatus(receipt: WebAcquisitionStatusInput): AcquisitionStatus {
  if (receipt.status === 'unknown' && receipt.sourceSnapshot) {
    // Older hosts classified textual HTTP errors as unknown before checking the response status.
    try {
      const saved = JSON.parse(receipt.sourceSnapshot) as { hostCapture?: { status?: number }; output?: { status?: number } } | null;
      const denied = webHttpDenial(saved?.hostCapture?.status ?? saved?.output?.status);
      if (denied) return denied;
    } catch { /* Older versions are allowed to omit response metadata. */ }
  }
  // Older snapshots may have committed a denial or login page as acquired.
  if (receipt.status !== 'acquired' || receipt.complete === false || receipt.content === undefined) return receipt.status;
  if (authenticationPage(receipt.content)) return 'authentication_required';
  return webAccessDeniedPage(receipt.content) ? 'access_denied' : receipt.status;
}

export function webAcquisitionError(receipt?: WebAcquisitionStatusInput) {
  switch (receipt && effectiveWebAcquisitionStatus(receipt)) {
    case 'authentication_required': return 'WEB_FETCH_AUTHENTICATION_REQUIRED';
    case 'access_denied': return 'WEB_FETCH_ACCESS_DENIED';
    case 'resource_mismatch': return 'WEB_FETCH_RESOURCE_MISMATCH';
    default: return undefined;
  }
}
export type AcquisitionObservationInput = Omit<HostAcquisition, 'status' | 'snapshot' | 'resource' | 'content' | 'contentHash' | 'verifier'> & {
  resource?: ResourceIdentity; content?: string; contentHash?: string | null; verifier?: AcquisitionVerifier | null;
  executionSucceeded: boolean; httpStatus?: number;
};

const identityText = (value: unknown): value is string => typeof value === 'string' && !!value.trim()
  && value === value.trim() && value.length <= 4096 && !/[\r\n\0]/.test(value);
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function resourceIdentity(value: unknown): ResourceIdentity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const r = value as Record<string, unknown>;
  if (r.kind === 'url' && identityText(r.url)) {
    try { const url = new URL(r.url); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      ? { kind: 'url', url: url.href } : undefined; } catch { return undefined; }
  }
  if (r.kind === 'document' && identityText(r.service) && identityText(r.namespace) && identityText(r.id))
    return { kind: 'document', service: r.service, namespace: r.namespace, id: r.id };
  if (r.kind === 'file' && identityText(r.workspaceId) && identityText(r.path)
    && (r.revision === undefined || identityText(r.revision)))
    return { kind: 'file', workspaceId: r.workspaceId, path: r.path, ...(r.revision === undefined ? {} : { revision: r.revision }) };
  return undefined;
}

export function sameResourceIdentity(a: ResourceIdentity, b: ResourceIdentity): boolean {
  const left = resourceIdentity(a), right = resourceIdentity(b);
  return !!left && !!right && JSON.stringify(left) === JSON.stringify(right);
}

function webRequestUrl(value: unknown): string | undefined {
  const resource = resourceIdentity({ kind: 'url', url: value });
  return resource?.kind === 'url' ? resource.url.split('#', 1)[0] : undefined;
}

function observedResourceMatches(input: Pick<AcquisitionObservationInput, 'source' | 'requestedResource' | 'resource' | 'sourceSnapshot'>): boolean {
  const { source, requestedResource, resource } = input;
  if (!resource) return false;
  if (source !== 'webFetch' || requestedResource.kind !== 'url' || resource.kind !== 'url')
    return sameResourceIdentity(requestedResource, resource);
  const requested = webRequestUrl(requestedResource.url), final = webRequestUrl(resource.url);
  if (!requested || !final) return false;
  if (requested === final) return true;
  try {
    type WebObservation = { url?: unknown; finalUrl?: unknown; redirects?: unknown };
    const saved = JSON.parse(input.sourceSnapshot) as { hostCapture?: WebObservation; output?: WebObservation } | null;
    const capture = saved?.hostCapture ?? saved?.output;
    // The SDK records the URL that issued each redirect, starting with the request URL.
    return !!capture && webRequestUrl(capture.url) === requested && webRequestUrl(capture.finalUrl) === final
      && Array.isArray(capture.redirects) && webRequestUrl(capture.redirects[0]) === requested;
  } catch { return false; }
}

export function operationAcquisitionSnapshot(op: LocalOperation): string {
  return JSON.stringify({ id: op.id, requestHash: op.requestHash, action: op.action,
    parentAttempt: op.parentAttempt, attempt: op.attempt, status: op.status, result: op.result,
    workspaceId: op.workspaceId, workspaceRevision: op.workspaceRevision, sessionId: op.sessionId,
    startedAt: op.startedAt, finishedAt: op.finishedAt, isolated: op.isolated });
}

function receiptSnapshot(receipt: Omit<HostAcquisition, 'snapshot'>): string {
  return JSON.stringify({ id: receipt.id, operationId: receipt.operationId, taskId: receipt.taskId,
    workId: receipt.workId, attempt: receipt.attempt, epoch: receipt.epoch, goalVersion: receipt.goalVersion,
    requestHash: receipt.requestHash, source: receipt.source, requestedResource: resourceIdentity(receipt.requestedResource),
    resource: resourceIdentity(receipt.resource), documentId: receipt.documentId, status: receipt.status, content: receipt.content,
    contentHash: receipt.contentHash, complete: receipt.complete, verifier: receipt.verifier, at: receipt.at,
    sourceSnapshot: receipt.sourceSnapshot, configuration: receipt.configuration, readingPattern: receipt.readingPattern,
    authenticationScope: receipt.authenticationScope, protectedPrefix: receipt.protectedPrefix });
}

/** Conservative content classification. A host verifier still owns resource matching. */
export function authenticationPage(content: string): boolean {
  if (/<(?:title|h1)[^>]*>\s*(?:log\s*in|sign\s*in|登录|登入)(?:\s|<|[-|])/i.test(content)
    || /<input[^>]+type\s*=\s*["']?password/i.test(content)
    || /^\s*(?:#\s*)?(?:authentication required|login required|please (?:log|sign) in|请先登录|需要登录)(?:\b|[，。！!\s])/i.test(content)) return true;
  if (content.length > 4_096) return false;
  const body = content.replace(/<!--[^]*?-->|<(script|style)\b[^>]*>[^]*?<\/\1\s*>/gi, '')
    .replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:please )?(?:(?:log\s*in|sign\s*in) to (?:view|read|access) this (?:document|page|resource)|(?:登录|登入)后(?:查看|阅读|访问)(?:此|该|这篇|本)?(?:文档|页面|资源))[.!。！]?$/i.test(body);
}

/** Recognize standalone access-denial pages without classifying documentation about the error. */
function webAccessDeniedPage(content: string): boolean {
  if (content.length > 4_096) return false;
  const body = content.trim();
  const html = /^<(?:!doctype\s+html|html|head|body|main|div|title|h[12]|p)\b/i.test(body);
  const text = html ? body.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/(?:title|h[12]|p|div|body)\s*>|<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ') : body;
  const [title, ...details] = text.split(/\r?\n/).map(line => line.trim().replace(/^#{1,6}\s+/, '').replace(/\s+/g, ' ')).filter(Boolean);
  const denied = /^(?:access denied|(?:403 )?forbidden|访问被拒绝)[.!。！]?$/i;
  const denialDetail = /^you (?:do not|don't) have permission to access this (?:page|resource)[.!]?$/i;
  return title !== undefined && denied.test(title) && details.every(line => denied.test(line) || denialDetail.test(line));
}

export function yuqueLoginRedirect(requested: ResourceIdentity, final: ResourceIdentity | undefined, redirects: readonly string[]): boolean {
  if (requested.kind !== 'url') return false;
  const initial = new URL(requested.url);
  if (!/(?:^|\.)yuque\.com$/.test(initial.hostname)) return false;
  const destinations = [...redirects, ...(final?.kind === 'url' ? [final.url] : [])];
  return destinations.some(value => {
    const resource = resourceIdentity({ kind: 'url', url: value });
    if (resource?.kind !== 'url' || resource.url === requested.url) return false;
    const destination = new URL(resource.url);
    return /(?:^|\.)yuque\.com$/.test(destination.hostname)
      && /^\/(?:login|sign[-_]?in|users\/sign_in)\/?$/i.test(destination.pathname);
  });
}

function observedStatus(input: AcquisitionObservationInput, content: string): AcquisitionStatus {
  const denied = input.source === 'webFetch' && webHttpDenial(input.httpStatus);
  if (denied) return denied;
  if (input.configuration?.authentication === 'required' || authenticationPage(content)) return 'authentication_required';
  if (!input.executionSucceeded || !input.verifier || !identityText(input.verifier.id) || !identityText(input.verifier.version)) return 'unknown';
  if (!input.resource || !observedResourceMatches(input)) return 'resource_mismatch';
  if (input.documentId !== undefined && (!identityText(input.documentId)
    || input.resource.kind === 'document' && input.resource.id !== input.documentId)) return 'resource_mismatch';
  if (input.source === 'webFetch' && input.complete && webAccessDeniedPage(content)) return 'access_denied';
  if (!content.trim()) return 'empty';
  return input.complete && hash(input.contentHash) ? 'acquired' : 'incomplete';
}

/** Called by trusted host readers, never from parsed model output or CLI self-reported metadata. */
export function observeResourceAcquisition(input: AcquisitionObservationInput): HostAcquisition {
  const { executionSucceeded: _executionSucceeded, httpStatus: _httpStatus, ...identity } = input;
  const content = input.content ?? '';
  const status = observedStatus(input, content);
  const configuration = input.configuration ? { ...input.configuration,
    authentication: status === 'acquired' ? 'satisfied' as const
      : status === 'authentication_required' ? 'required' as const : input.configuration.authentication } : undefined;
  const receipt: Omit<HostAcquisition, 'snapshot'> = { ...identity, resource: input.resource ?? input.requestedResource,
    content, contentHash: input.contentHash ?? null, verifier: input.verifier ?? null, status,
    ...(configuration ? { configuration } : {}) };
  return { ...receipt, snapshot: receiptSnapshot(receipt) };
}

function receiptValid(receipt: HostAcquisition): boolean {
  return !!receipt && typeof receipt === 'object' && identityText(receipt.id) && identityText(receipt.operationId) && identityText(receipt.taskId)
    && identityText(receipt.workId) && hash(receipt.requestHash) && Number.isSafeInteger(receipt.attempt) && receipt.attempt > 0
    && Number.isSafeInteger(receipt.epoch) && receipt.epoch > 0 && Number.isSafeInteger(receipt.goalVersion) && receipt.goalVersion > 0
    && Number.isSafeInteger(receipt.at) && receipt.at >= 0 && !!resourceIdentity(receipt.requestedResource)
    && !!resourceIdentity(receipt.resource) && typeof receipt.content === 'string' && typeof receipt.sourceSnapshot === 'string'
    && (receipt.documentId === undefined || identityText(receipt.documentId))
    && typeof receipt.complete === 'boolean' && ['acquired', 'authentication_required', 'access_denied', 'resource_mismatch', 'empty', 'incomplete', 'unknown'].includes(receipt.status)
    && (receipt.status !== 'access_denied' || receipt.source === 'webFetch')
    && (receipt.contentHash === null || hash(receipt.contentHash))
    && (receipt.verifier === null || !!receipt.verifier && identityText(receipt.verifier.id) && identityText(receipt.verifier.version))
    && receipt.snapshot === receiptSnapshot(receipt);
}

function readingBindingMatches(receipt: HostAcquisition, operation: LocalOperation): boolean {
  if (!receipt.readingPattern) return receipt.authenticationScope === undefined;
  return JSON.stringify(receipt.readingPattern) === JSON.stringify(operation.result?.data.readingPattern)
    && (receipt.authenticationScope === undefined || receipt.authenticationScope === 'pattern'
      && receipt.status === 'authentication_required' && receipt.readingPattern.accountKnown);
}

export function acquisitionEventProblem(c: TaskContext, event: AcquisitionEvent): string | null {
  const work = c.intents.find(item => item.id === event.intentId), receipt = event.receipt;
  if (!work || work.status !== 'inflight' || c.stopped || c.outcome !== null) return 'ACQUISITION_WORK_UNAVAILABLE';
  if (!receiptValid(receipt)) return 'INVALID_ACQUISITION_RECEIPT';
  if (receipt.taskId !== c.taskId || receipt.workId !== work.id || receipt.attempt > work.attempt
    || receipt.epoch !== c.epoch || receipt.goalVersion !== c.goalVersion || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion)
    return 'STALE_ACQUISITION_RECEIPT';
  if (work.hostAcquisitions?.some(item => item.id === receipt.id && item.snapshot !== receipt.snapshot)) return 'ACQUISITION_ID_CONFLICT';
  if (receipt.source === 'runCli') {
    const op = work.localOperations?.find(item => item.id === receipt.operationId);
    if (!op || op.action.type !== 'runCli' || !['succeeded', 'failed'].includes(op.status)
      || op.parentAttempt !== receipt.attempt || op.finishedAt !== receipt.at
      || op.requestHash !== receipt.requestHash || operationAcquisitionSnapshot(op) !== receipt.sourceSnapshot
      || !readingBindingMatches(receipt, op)) return 'ACQUISITION_SOURCE_UNAVAILABLE';
    if (receipt.attempt < work.attempt && (op.status !== 'succeeded' || !op.result?.ok
      || typeof op.result.data.stdout !== 'string' || cliOutputTruncated(op.result.data, 'stdout') !== false)) return 'ACQUISITION_SOURCE_UNAVAILABLE';
    if (receipt.status === 'acquired' && (op.status !== 'succeeded' || !op.result?.ok)) return 'ACQUISITION_SOURCE_UNAVAILABLE';
  } else if (receipt.attempt !== work.attempt || receipt.source !== 'webFetch' || !receipt.operationId.startsWith(`request:${work.id}:${work.attempt}:web_fetch:`)
    || !c.trace.some(item => item.event === 'CONSUME' && item.detail === receipt.operationId))
    return 'ACQUISITION_SOURCE_UNAVAILABLE';
  return null;
}

export function recordAcquisition(c: TaskContext, event: AcquisitionEvent): void {
  const work = c.intents.find(item => item.id === event.intentId)!;
  if (!work.hostAcquisitions?.some(item => item.id === event.receipt.id)) (work.hostAcquisitions ??= []).push(structuredClone(event.receipt));
}

/** Saved observations remain history; their host identity and source must still be intact. */
function matchesSavedOperation(c: TaskContext, work: Intent, op: LocalOperation, receipt: HostAcquisition): boolean {
  return receipt.operationId === op.id && receipt.taskId === c.taskId && receipt.workId === work.id && receipt.requestHash === op.requestHash
    && receipt.goalVersion === work.goalVersion && receipt.epoch === work.epoch && receipt.attempt <= work.attempt
    && receipt.attempt === op.parentAttempt && receipt.at === op.finishedAt && receipt.source === 'runCli' && receiptValid(receipt)
    && receipt.sourceSnapshot === operationAcquisitionSnapshot(op) && readingBindingMatches(receipt, op)
    && (receipt.status !== 'acquired' || op.status === 'succeeded' && op.result?.ok === true);
}

export function acquisitionsForOperation(c: TaskContext, work: Intent, op: LocalOperation): HostAcquisition[] {
  return (work.hostAcquisitions ?? []).filter(receipt => matchesSavedOperation(c, work, op, receipt));
}

export function acquisitionForOperation(c: TaskContext, work: Intent, op: LocalOperation): HostAcquisition | undefined {
  return acquisitionsForOperation(c, work, op)[0];
}

export function verifiedResourceAcquisition(receipt: HostAcquisition): boolean {
  return receiptValid(receipt) && receipt.status === 'acquired' && receipt.complete && !!receipt.content.trim()
    && hash(receipt.contentHash) && !!receipt.verifier && observedResourceMatches(receipt)
    && (receipt.documentId === undefined || receipt.resource.kind !== 'document' || receipt.documentId === receipt.resource.id)
    && (receipt.source !== 'webFetch' || !webAcquisitionError(receipt))
    && !authenticationPage(receipt.content) && receipt.configuration?.authentication !== 'required';
}

export function readableWebAcquisition(receipt: HostAcquisition): boolean {
  return receipt.source === 'webFetch' && (receipt.status === 'acquired' || receipt.status === 'incomplete')
    && !!receipt.content.trim() && observedResourceMatches(receipt) && !webAcquisitionError(receipt);
}

export function verifiedAcquisitionForOperation(c: TaskContext, work: Intent, op: LocalOperation): HostAcquisition | undefined {
  return acquisitionsForOperation(c, work, op).find(verifiedResourceAcquisition);
}

function matchesSavedWebAcquisition(c: TaskContext, work: Intent, receipt: HostAcquisition): boolean {
  return receipt.goalVersion === c.goalVersion && receipt.taskId === c.taskId && receipt.workId === work.id
    && receipt.epoch === work.epoch && receipt.attempt <= work.attempt && receiptValid(receipt);
}

/** Inspect only explicitly referenced Web bodies when restoring saved pages from this goal. */
export function unavailableWebEvidenceIds(c: TaskContext, references: ReadonlySet<string>): string[] {
  if (!references.size) return [];
  const unavailable: string[] = [];
  for (const work of c.intents) for (const receipt of work.hostAcquisitions ?? []) {
    if (receipt.source === 'webFetch' && references.has(receipt.id) && webAcquisitionError(receipt) && matchesSavedWebAcquisition(c, work, receipt))
      unavailable.push(receipt.id);
  }
  return unavailable;
}

export function savedAcquisitions(c: TaskContext, workId?: string): HostAcquisition[] {
  return c.intents.flatMap(work => {
    if (!work.hostAcquisitions?.length || workId !== undefined && work.id !== workId) return [];
    const operations = new Map(work.localOperations?.map(op => [op.id, op] as const));
    return work.hostAcquisitions.filter(receipt => {
      if (receipt.source === 'webFetch') return matchesSavedWebAcquisition(c, work, receipt);
      if (receipt.goalVersion !== c.goalVersion || receipt.taskId !== c.taskId) return false;
      const op = operations.get(receipt.operationId);
      return !!op && matchesSavedOperation(c, work, op, receipt);
    });
  });
}

export function savedResourceAcquisitions(c: TaskContext): HostAcquisition[] {
  return savedAcquisitions(c).filter(verifiedResourceAcquisition);
}

function directText(text: string): string {
  let fenced = false;
  return text.split(/\r?\n/).filter(line => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return false; }
    return !fenced && !/^\s*>/.test(line);
  }).join('\n').replace(/`[^`]*`|“[^”]*”|"[^"\n]*"/g, '');
}

const sourceRequest = /(?:读取|阅读|抓取|获取|下载|访问|汇总|逐篇|逐个|提取|\b(?:read|fetch|retrieve|download|summarize)\b)/i;
const nonSource = /(?:(?:禁止|不要|无需|不必)\s*(?:读取|阅读|抓取|获取|下载|访问)|(?:输出|给出|提供|仅作|只作)\s*(?:(?:一个|一条)\s*)?(?:示例|样例|范例|占位)|\b(?:do not|don't|must not|never)\s+(?:read|fetch|retrieve|download|access)\b|\b(?:example|sample|placeholder)\s+(?:url|address|link)\b)/i;
const sourceUrl = /https?:\/\/[^\s<>"'，。；！？、)\]}]+/g;

function requestedSourceLinks(text: string): string[] {
  let listing = false;
  return text.split(/[。；！？\r\n]+|[.!?;](?=[\t ]+[A-Z])|[，,](?=\s*(?:输出|给出|提供)(?:一个)?(?:示例|样例|范例))/).flatMap(clause => {
    const links = clause.match(sourceUrl) ?? [];
    const prose = clause.replace(sourceUrl, '').trim();
    if (!prose && !links.length) return [];
    const listText = prose.replace(/^(?:[-*+]|\d+[.)])\s*/, '').replace(/\[[^\[\]]*\]\(\)|sha256:[a-f0-9]{64}\b/gi, '');
    const linkList = links.length > 0 && /^[\s,，、]*$/.test(listText);
    listing = !nonSource.test(prose) && (sourceRequest.test(prose) || listing && linkList);
    return listing ? links : [];
  });
}

function explicitRequirements(c: TaskContext): ResourceRequirement[] {
  if (c.goal.resourceRequirements) return c.goal.resourceRequirements.filter(item => !!resourceIdentity(item.resource)
    && ['saved', 'current'].includes(item.freshness) && (item.contentHash === undefined || hash(item.contentHash)));
  const texts = [c.goal.text, ...(c.inputAnalyses ?? []).filter(item => item.goalVersion === c.goalVersion
    && item.status === 'resolved' && item.action !== 'review').map(item => item.rawText)].map(directText);
  return texts.flatMap(text => {
    const urls = requestedSourceLinks(text);
    if (!urls.length) return [];
    const freshness = /(?:重新|最新|刷新|本次|\b(?:refresh|fresh|again|current)\b)/i.test(text) ? 'current' as const : 'saved' as const;
    const pins = pinnedSource(text);
    return urls.flatMap(url => {
      const resource = resourceIdentity({ kind: 'url', url });
      if (!resource) return [];
      const versions = [...new Set(pins.filter(pin => sameResourceIdentity(pin.resource, resource)).map(pin => pin.contentHash))];
      return [{ resource, freshness, ...(versions.length === 1 ? { contentHash: versions[0] } : {}) }];
    });
  });
}

export function requiredResources(c: TaskContext, work?: Intent): ResourceRequirement[] {
  const byId = new Map<string, ResourceRequirement>();
  for (const requirement of explicitRequirements(c)) {
    const key = JSON.stringify(resourceIdentity(requirement.resource)), prior = byId.get(key);
    if (!prior || requirement.freshness === 'current') byId.set(key, requirement);
  }
  for (const resources of Object.values(c.goal.partitionResources ?? {})) for (const value of resources) {
    const resource = resourceIdentity(value);
    if (resource && !byId.has(JSON.stringify(resource))) byId.set(JSON.stringify(resource), { resource, freshness: 'saved' });
  }
  const requirements = [...byId.values()];
  if (!work?.payload.partition) return requirements;
  const partition = work.payload.partition as { id?: string; objective?: string; expectedOutput?: string; sourceIndices?: number[] };
  if (c.goal.partitionResources) return (c.goal.partitionResources[partition.id ?? ''] ?? []).flatMap(value => {
    const resource = resourceIdentity(value), requirement = resource && byId.get(JSON.stringify(resource));
    return requirement ? [requirement] : [];
  });
  if (partition.sourceIndices) return (c.discussion?.mapReduce?.sourceRequirements?.[partition.id ?? ''] ?? [])
    .flatMap(item => byId.get(JSON.stringify(resourceIdentity(item.resource))) ?? []);
  const assignment = `${partition.objective ?? ''}\n${partition.expectedOutput ?? ''}`;
  return requirements.filter(item => item.resource.kind === 'url' && assignment.includes(item.resource.url));
}

export function indexedResources(requirements: readonly ResourceRequirement[], indices: readonly number[]): ResourceRequirement[] {
  if (new Set(indices).size !== indices.length || indices.some(index => !Number.isInteger(index) || index < 1 || index > requirements.length)) return [];
  return indices.map(index => requirements[index - 1]!);
}

function acquisitionMatches(c: TaskContext, receipt: HostAcquisition, requirement: ResourceRequirement, work?: Intent): boolean {
  const { resource } = requirement;
  const url = receipt.source === 'webFetch' && resource.kind === 'url' ? webRequestUrl(resource.url) : undefined;
  const matches = url ? [receipt.requestedResource, receipt.resource].some(item => item.kind === 'url' && webRequestUrl(item.url) === url)
    : sameResourceIdentity(resource, receipt.resource);
  return matches
    && (!requirement.contentHash || requirement.contentHash === receipt.contentHash)
    && (requirement.freshness !== 'current' || receipt.epoch === c.epoch && (!work || receipt.workId === work.id));
}

/** Select original verified observations; reuse never changes their execution identity or capture time. */
export function resourceAcquisitionSources(c: TaskContext, work?: Intent, allowedOperationIds?: readonly string[]): HostAcquisition[] {
  const available = savedResourceAcquisitions(c).filter(receipt => !allowedOperationIds
    || allowedOperationIds.includes(receipt.operationId) || allowedOperationIds.includes(receipt.id));
  const priority = (receipt: HostAcquisition) => Number(receipt.workId === work?.id) * 4
    + Number(receipt.epoch === c.epoch) * 2 + Number(receipt.attempt === work?.attempt);
  const selected = requiredResources(c, work).flatMap(requirement => {
    const receipt = available.filter(item => acquisitionMatches(c, item, requirement, work))
      .sort((a, b) => priority(b) - priority(a) || b.at - a.at || a.id.localeCompare(b.id))[0];
    return receipt ? [receipt] : [];
  });
  return [...new Map(selected.map(receipt => [receipt.id, receipt])).values()];
}

export function missingResourceAcquisitions(c: TaskContext, work?: Intent, allowedOperationIds?: readonly string[]): ResourceRequirement[] {
  const receipts = resourceAcquisitionSources(c, work, allowedOperationIds);
  const round = c.discussion;
  const reused = !work && !allowedOperationIds && round?.goalVersion === c.goalVersion && round.epoch === c.epoch
    ? round.mapReduce?.queue?.flatMap(item => item.reusedSource ?? []) ?? [] : [];
  return requiredResources(c, work).filter(requirement => !receipts.some(receipt => acquisitionMatches(c, receipt, requirement, work))
    && !(requirement.freshness === 'saved' && requirement.contentHash && reused.some(source =>
      source.contentHash === requirement.contentHash && sameResourceIdentity(source.resource, requirement.resource))));
}

export function resourceAcquisitionProblem(c: TaskContext, work?: Intent): string | null {
  return missingResourceAcquisitions(c, work).length ? 'RESOURCE_ACQUISITION_UNVERIFIED' : null;
}

export function requiredSourceCoverage(c: TaskContext) {
  const required = requiredResources(c).length;
  if (!required) return;
  const missing = missingResourceAcquisitions(c);
  return { required, acquired: required - missing.length, missing: missing.length,
    pending: missing.slice(0, 4).map(item => item.resource).filter(resource => JSON.stringify(resource).length <= 512) };
}

/** Verified source acquisition does not independently verify an author's generated artifact. */
export function artifactVerification(c: TaskContext, artifact: Artifact): { status: 'verified' | 'unverified'; reason?: string } {
  if (artifact.goalVersion !== c.goalVersion) return { status: 'unverified', reason: '旧目标文件' };
  const candidate = c.candidate;
  if (candidate?.deliveryIssue?.code === 'RESOURCE_ACQUISITION_UNVERIFIED')
    return { status: 'unverified', reason: candidate.deliveryIssue.detail ?? '必需资源仍缺少可核实的获取凭证' };
  const check = candidate?.revision ? [...c.intents].reverse().find(work => work.kind === 'check' && work.status === 'done'
    && work.goalVersion === c.goalVersion
    && (work.payload.candidate as { revision?: string } | undefined)?.revision === candidate.revision && work.criteriaResults?.length) : undefined;
  const fixed = check?.payload.candidate as { artifactIds?: string[]; acceptance?: { criteria: { id: string }[] } } | undefined;
  const frozen = (check?.payload.artifacts as Artifact[] | undefined)?.find(item => item.id === artifact.id);
  return fixed?.acceptance?.criteria.length === check?.criteriaResults?.length
    && check?.criteriaResults?.every(item => item.status === 'passed' && fixed?.acceptance?.criteria.some(criterion => criterion.id === item.criterionId))
    && fixed?.artifactIds?.includes(artifact.id) && frozen?.content === artifact.content
    && check && !deliveryVerificationProblem(check, true)
    ? { status: 'verified' } : { status: 'unverified', reason: '没有通过绑定此候选及文件的独立完整检查' };
}

export function pinnedSource(text: string): { resource: ResourceIdentity; contentHash: string }[] {
  return [...text.matchAll(/^[ \t]*(https?:\/\/[^\s<>]+)[ \t]+sha256:([a-f0-9]{64})[ \t]*\r?$/gim)].flatMap(match => {
    const resource = resourceIdentity({ kind: 'url', url: match[1] });
    return resource ? [{ resource, contentHash: match[2]!.toLowerCase() }] : [];
  });
}
