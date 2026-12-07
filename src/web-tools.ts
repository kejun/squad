import { createHTTPWebSearch, renderWebSearchResults, WebSearchError, type WebSearchToolInput, type WebSearchToolOutput, type WebSearchProvider } from 'agents/websearch';
import { createDirectWebFetch, windowWebFetchPage, renderWebFetchPage, WebFetchError, type DirectWebFetchOptions, type WebFetchToolInput, type WebFetchToolOutput } from 'agents/webfetch';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { WorkFailure } from './work-failure.js';
import { readModelEnv, type ModelEnvironment } from './model-env.js';
import { resourceIdentity, webHttpDenial, type HostEvidenceReference } from './resource-acquisition.js';
import { retryAfterMilliseconds } from './retry-after.js';
import type { WebReadPrerequisite } from './task/tool-loop.js';
import type { WebToolKind } from './types.js';

export type { WebSearchToolInput, WebSearchToolOutput, WebFetchToolInput, WebFetchToolOutput };
export { renderWebFetchPage };
export interface WebFetchHostCapture {
  url: string; finalUrl: string; status: number; content: string; totalChars: number;
  headers: Record<string, string>; redirects: string[]; pageChars?: number;
}
export interface WebToolResult<T> {
  output: T; text: string; hostCapture?: WebFetchHostCapture; hostEvidence?: HostEvidenceReference; savedPage?: true;
  readyReadPaths?: readonly string[];
}

type CheckReadPath = (key: string) => void;
type WebReadDiagnostic = Pick<WebReadPrerequisite, 'key' | 'retryAfterMs'> & { kind: 'rate_limited' | 'gateway_unavailable' };
export class WebReadPathFailure extends WorkFailure {
  constructor(message: string, readonly diagnostic: WebReadDiagnostic) { super(message, true); }
}

export interface WebTools {
  readPrerequisiteKeys?(tool: WebToolKind, input: WebSearchToolInput | WebFetchToolInput): readonly string[];
  search(input: WebSearchToolInput, signal: AbortSignal, checkReadPath?: CheckReadPath): Promise<WebToolResult<WebSearchToolOutput>>;
  fetch(input: WebFetchToolInput, signal: AbortSignal, checkReadPath?: CheckReadPath): Promise<WebToolResult<WebFetchToolOutput>>;
}
export interface CloudflareWebToolsOptions {
  env?: Record<string, string | undefined>;
  transport?: typeof fetch;
  timeoutMs?: number;
  pageChars?: number;
  maxBytes?: number;
  allowedHosts?: string[];
  clock?: () => number;
}

export const webToolConstraints = { queryMaxLength: 1024, urlMaxLength: 2000, fetchFormats: ['auto', 'raw'] } as const;

export const webSearchResultLimit = 5;

type WebPathKind = WebToolKind | 'web_egress';
function readPathKey(tool: WebPathKind, identity: readonly unknown[]): string {
  return `${tool}:${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
}

function directReadKey(url: string): string | undefined {
  const resource = resourceIdentity({ kind: 'url', url });
  if (resource?.kind === 'url') return readPathKey('web_fetch', ['direct', resource.url.split('#', 1)[0]]);
}

const gatewayUnavailable = (status: number) => status === 502 || status === 503 || status === 504;
const searchConfigurationIssues = new Set(['invalid_web_search_input', 'web_search_unauthorized',
  'web_search_payment_required', 'web_search_byok_not_configured', 'web_search_gateway_not_configured']);

export function windowSavedWebCapture(output: WebFetchToolOutput, body: string, offset: number, pageChars?: number) {
  const { content: _window, offset: firstOffset, nextOffset, ...metadata } = output;
  const storedWindow = (nextOffset ?? output.totalChars) - firstOffset;
  return windowWebFetchPage({ ...metadata, content: body }, { offset,
    pageChars: typeof pageChars === 'number' && Number.isSafeInteger(pageChars) && pageChars > 0 ? pageChars : Math.min(20_000, Math.max(1, storedWindow)) });
}

export function validWebSearchInput(input: unknown): input is WebSearchToolInput {
  return webSearchInputProblems(input).length === 0;
}
export function webSearchInputProblems(input: unknown): string[] {
  if (!input || typeof input !== 'object') return ['query'];
  const { query, limit } = input as WebSearchToolInput;
  const fields: string[] = [];
  if (typeof query !== 'string' || query.trim().length === 0 || query.trim().length > webToolConstraints.queryMaxLength) fields.push('query');
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0)) fields.push('limit');
  return fields;
}
export function validWebFetchInput(input: unknown): input is WebFetchToolInput {
  return webFetchInputProblems(input).length === 0;
}
export function webFetchInputProblems(input: unknown): string[] {
  if (!input || typeof input !== 'object') return ['url'];
  const { url, offset, format } = input as WebFetchToolInput;
  const fields: string[] = [];
  if (typeof url !== 'string' || url.trim().length === 0 || url.trim().length > webToolConstraints.urlMaxLength) fields.push('url');
  if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) fields.push('offset');
  if (format !== undefined && !webToolConstraints.fetchFormats.some(allowed => allowed === format)) fields.push('format');
  return fields;
}

/** Node host for the SDK's public sources. No Worker deployment or model-provider change is required. */
export class CloudflareWebTools implements WebTools {
  private readonly timeoutMs: number;
  private readonly pageChars: number;
  private readonly maxBytes: number;
  private readonly egressKey = readPathKey('web_egress', [hostname(), process.getuid?.()]);
  constructor(private readonly options: CloudflareWebToolsOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.pageChars = options.pageChars ?? 20_000;
    this.maxBytes = options.maxBytes ?? 5_000_000;
    for (const value of [this.timeoutMs, this.pageChars, this.maxBytes]) {
      if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) throw new Error('Invalid web tool limit');
    }
  }
  private get transport() { return this.options.transport ?? globalThis.fetch; }
  private environment(): ModelEnvironment {
    try { return this.options.env ? { ...this.options.env } : readModelEnv(); }
    catch { throw new WorkFailure('WEB_TOOLS_ENV_UNAVAILABLE'); }
  }
  private credentials(env: ModelEnvironment) {
    const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const apiToken = env.CLOUDFLARE_API_TOKEN?.trim();
    if (!accountId || !apiToken) throw new WorkFailure('WEB_TOOLS_NOT_CONFIGURED: set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env');
    if (!/^[a-f0-9]{32}$/i.test(accountId) || /\s/.test(apiToken)) throw new WorkFailure('INVALID_CLOUDFLARE_CREDENTIALS');
    return { accountId, apiToken };
  }
  private searchSettings(env: ModelEnvironment) {
    const provider = env.CLOUDFLARE_WEB_SEARCH_PROVIDER?.trim() as WebSearchProvider | undefined;
    const gateway = env.CLOUDFLARE_AI_GATEWAY_ID?.trim() || 'default';
    const byokAlias = env.CLOUDFLARE_WEB_SEARCH_BYOK_ALIAS?.trim() || undefined;
    if (provider && !['ceramic', 'exa', 'linkup'].includes(provider)) throw new WorkFailure('INVALID_CLOUDFLARE_WEB_SEARCH_PROVIDER');
    if (byokAlias && !/^[A-Za-z0-9_-]{1,64}$/.test(byokAlias)) throw new WorkFailure('INVALID_CLOUDFLARE_WEB_SEARCH_BYOK_ALIAS');
    const credentials = this.credentials(env);
    const path = readPathKey('web_search', [credentials.accountId.toLowerCase(), gateway, provider || null, byokAlias ?? null]);
    return { ...credentials, ...(provider ? { provider } : {}), gateway, ...(byokAlias ? { byokAlias } : {}), path };
  }
  readPrerequisiteKeys(tool: WebToolKind, input: WebSearchToolInput | WebFetchToolInput): readonly string[] {
    if (tool === 'web_fetch') {
      const path = 'url' in input && directReadKey(input.url.trim());
      return path ? [this.egressKey, path] : [];
    }
    try { return [this.egressKey, this.searchSettings(this.environment()).path]; }
    catch { return []; } // The regular operation preserves the configuration diagnostic.
  }
  private async request(tool: WebToolKind, url: Parameters<typeof fetch>[0], init: RequestInit, path: string | undefined, checkReadPath?: CheckReadPath) {
    checkReadPath?.(this.egressKey);
    if (path) checkReadPath?.(path);
    try { return await this.transport(url, init); }
    catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      // ENETDOWN is a host network-interface failure. Destination reachability and timeouts stay request-local.
      if (init.signal?.aborted !== true && [error, cause].some(item => item && typeof item === 'object'
        && 'code' in item && item.code === 'ENETDOWN')) {
        throw new WebReadPathFailure(`${tool}_unavailable`, { key: this.egressKey, kind: 'gateway_unavailable' });
      }
      throw error;
    }
  }
  private diagnostic(response: Response, path: string, gateway: boolean): WebReadDiagnostic | undefined {
    const kind = response.status === 429 ? 'rate_limited' : gateway && gatewayUnavailable(response.status) ? 'gateway_unavailable' : undefined;
    if (!kind) return;
    const retryAfterMs = retryAfterMilliseconds(response.headers.get('retry-after'), (this.options.clock ?? Date.now)());
    return { key: path, kind, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  }
  private async run<T>(operation: 'web_search' | 'web_fetch', signal: AbortSignal, action: (signal: AbortSignal, env: ModelEnvironment) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const combined = AbortSignal.any([signal, deadline]);
    let onAbort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(combined.reason);
      combined.addEventListener('abort', onAbort, { once: true });
    });
    let env: ModelEnvironment = {};
    try {
      env = this.environment();
      const value = await Promise.race([action(combined, env), cancelled]);
      combined.throwIfAborted();
      return value;
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted();
      if (deadline.aborted) throw new WorkFailure(`${operation}_timeout`, true);
      if (error instanceof WorkFailure) throw error;
      // The SDK retains raw provider bodies in errors. Persist only a short, sanitized code.
      if (error instanceof WebSearchError || error instanceof WebFetchError) {
        if (error.cause instanceof WorkFailure) throw error.cause;
        const token = env.CLOUDFLARE_API_TOKEN?.trim();
        const code = /^(?:web_(?:search|fetch)_[a-z_]+|invalid_web_(?:search|fetch)_input)$/.test(error.code)
          && error.code.length <= 80 && !(token && error.code.includes(token)) ? error.code : `${operation}_failed`;
        throw new WorkFailure(`${code} (HTTP ${error.status})`, error.retryable);
      }
      throw new WorkFailure(`${operation}_unavailable`, true);
    } finally { combined.removeEventListener('abort', onAbort); }
  }
  async search(input: WebSearchToolInput, signal: AbortSignal, checkReadPath?: CheckReadPath): Promise<WebToolResult<WebSearchToolOutput>> {
    if (!validWebSearchInput(input)) throw new WorkFailure('invalid_web_search_input');
    return this.run('web_search', signal, async (requestSignal, env) => {
      const { path, ...settings } = this.searchSettings(env);
      let failed: { diagnostic: WebReadDiagnostic; status: number } | undefined;
      const source = createHTTPWebSearch({
        ...settings,
        fetch: async (url, init) => {
          const response = await this.request('web_search', url, { ...init, redirect: 'error' }, path, checkReadPath);
          const diagnostic = this.diagnostic(response, path, true);
          if (diagnostic) failed = { diagnostic, status: response.status };
          return response;
        },
      });
      const limit = Math.min(input.limit ?? webSearchResultLimit, webSearchResultLimit);
      try {
        const response = await source.search({ query: input.query.trim(), limit }, { signal: requestSignal });
        const output: WebSearchToolOutput = { ...response, items: response.items.slice(0, limit), ...(source.provider ? { provider: source.provider } : {}) };
        return { output, text: renderWebSearchResults(output, { maxDescriptionChars: 600 }), readyReadPaths: [path, this.egressKey] };
      } catch (error) {
        if (failed && error instanceof WebSearchError && !searchConfigurationIssues.has(error.code)) {
          const code = failed.diagnostic.kind === 'rate_limited' ? 'web_search_rate_limited' : 'web_search_unavailable';
          throw new WebReadPathFailure(`${code} (HTTP ${failed.status})`, failed.diagnostic);
        }
        throw error;
      }
    });
  }
  async fetch(input: WebFetchToolInput, signal: AbortSignal, checkReadPath?: CheckReadPath): Promise<WebToolResult<WebFetchToolOutput>> {
    if (!validWebFetchInput(input)) throw new WorkFailure('invalid_web_fetch_input');
    return this.run('web_fetch', signal, async (requestSignal, env) => {
      // The direct fetch source only uses binding.toMarkdown. Bridge that method to the documented REST API.
      // Markdown, JSON, raw and plain-text responses do not invoke it and need no credentials.
      const readyReadPaths = new Set<string>();
      const binding = { toMarkdown: async (file: { name: string; blob: Blob }) => {
        const { accountId, apiToken } = this.credentials(env);
        const path = readPathKey('web_fetch', ['markdown', accountId.toLowerCase()]);
        const body = new FormData(); body.append('files', file.blob, file.name);
        const response = await this.request('web_fetch', `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/tomarkdown`, {
          method: 'POST', signal: requestSignal, redirect: 'error', headers: { authorization: `Bearer ${apiToken}` }, body,
        }, path, checkReadPath);
        if (!response.ok) {
          await response.body?.cancel();
          const diagnostic = this.diagnostic(response, path, true);
          if (diagnostic) throw new WebReadPathFailure(`web_fetch_conversion_failed (HTTP ${response.status})`, diagnostic);
          throw new WorkFailure(`web_fetch_conversion_failed (HTTP ${response.status})`, response.status === 429 || response.status >= 500);
        }
        const data = await response.json() as { success?: boolean; result?: { format?: string; data?: string }[] };
        const converted = data?.result?.[0];
        if (data?.success !== true || converted?.format !== 'markdown' || typeof converted.data !== 'string') throw new WorkFailure('web_fetch_conversion_failed');
        readyReadPaths.add(path);
        return { format: 'markdown', data: converted.data };
      } } as DirectWebFetchOptions['binding'];
      const source = createDirectWebFetch({ binding, fetch: async (url, init) => {
        const path = directReadKey(String(url));
        const response = await this.request('web_fetch', url, init ?? {}, path, checkReadPath);
        if (response.ok && path) readyReadPaths.add(path);
        const diagnostic = path && this.diagnostic(response, path, false);
        if (diagnostic) {
          void response.body?.cancel().catch(() => {});
          throw new WebReadPathFailure('web_fetch_rate_limited (HTTP 429)', diagnostic);
        }
        if (!webHttpDenial(response.status)) return response;
        // The SDK preserves the final URL and redirect metadata only when a failed response has a textual body.
        // Supply a private placeholder and remove it before handing the denial to the runner.
        void response.body?.cancel().catch(() => {});
        return new Response('.', { status: response.status, headers: { 'content-type': 'text/plain' } });
      }, maxBytes: this.maxBytes, maxRedirects: 5, ...(this.options.allowedHosts ? { allowedHosts: this.options.allowedHosts } : {}) });
      const fetched = await source.fetch({ url: input.url, ...(input.format ? { format: input.format } : {}) }, { signal: requestSignal });
      const page = webHttpDenial(fetched.status) ? { ...fetched, content: '', totalChars: 0, bytes: 0 } : fetched;
      const output = windowWebFetchPage(page, { offset: input.offset ?? 0, pageChars: this.pageChars });
      return { output, text: renderWebFetchPage(output), ...(fetched.status >= 200 && fetched.status < 300
        ? { readyReadPaths: [...readyReadPaths, this.egressKey] } : {}), hostCapture: { url: page.url, finalUrl: page.finalUrl,
        status: page.status, content: page.content, totalChars: page.totalChars, headers: page.headers, redirects: page.redirects, pageChars: this.pageChars } };
    });
  }
}
