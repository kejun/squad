import { Worker } from 'node:worker_threads';
import { clearTimeout, setTimeout } from 'node:timers';
import { cliUsageSupplement, isGenericCatalogUsage, privateCliSearchTerms, type CatalogRecallMatch, type CatalogRecallQuery } from './catalog-bm25.js';
import { cliUsageSummary } from './cli-discovery-usage.js';
import { requiredHostCliReason, type CliCatalogEntry } from './cli-catalog.js';
import type { ResidentCatalog } from './skill-gateway.js';
import { metadataTerms } from './tool-recommendation.js';

const candidateLimit = 3;
const candidateMessageBytes = 2048;
const discoveryTimeMs = 10_000;
const workerStartupTimeMs = 5_000;
const maxPendingHostQueries = 16;
const asciiName = /[A-Za-z0-9][A-Za-z0-9._+-]*/g;
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

interface Lane<T> { status: 'ready' | 'unavailable'; candidates: T[] }
interface CliCandidate { command: string; description: string; installation: 'found' | 'unknown'; descriptionSource?: 'clidex' | 'private' }
interface SkillCandidate { name: string }
type CatalogVariant = CliCatalogEntry & { installation: CliCandidate['installation'] };
export interface PlanningDiscovery {
  metadataOnly: true;
  executionAuthority: false;
  sandbox: Lane<CliCandidate>;
  hostSkills: Lane<SkillCandidate>;
  hostCli: Lane<CliCandidate>;
}

/** Keep at least the first available option from every route when shortening the tail. */
export function planningDiscoveryMessage(found: PlanningDiscovery): string | undefined {
  const message = { type: 'planning_discovery', untrusted: true, ...found,
    sandbox: { ...found.sandbox, candidates: [...found.sandbox.candidates] },
    hostSkills: { ...found.hostSkills, candidates: [...found.hostSkills.candidates] },
    hostCli: { ...found.hostCli, candidates: [...found.hostCli.candidates] } };
  const lanes = [message.hostCli, message.sandbox, message.hostSkills];
  let content = JSON.stringify(message);
  for (let keep = candidateLimit - 1; keep > 0 && Buffer.byteLength(content) > candidateMessageBytes; keep--) {
    for (const lane of lanes) {
      lane.candidates.splice(keep);
      content = JSON.stringify(message);
      if (Buffer.byteLength(content) <= candidateMessageBytes) return content;
    }
  }
  return Buffer.byteLength(content) <= candidateMessageBytes ? content : undefined;
}

const unavailable = <T>(): Lane<T> => ({ status: 'unavailable', candidates: [] });
const ready = <T>(candidates: T[]): Lane<T> => ({ status: 'ready', candidates });

class HostCliIndex {
  private sequence = 0;
  private running = false;
  private closed = false;
  private readonly pending = new Map<number, (matches?: CatalogRecallMatch[]) => void>();
  private readonly worker: Worker;
  private readonly ready: Promise<boolean>;
  constructor(entries: readonly CatalogVariant[]) {
    const file = import.meta.url.endsWith('.ts') ? './catalog-bm25-worker.ts' : './catalog-bm25-worker.js';
    this.worker = new Worker(new URL(file, import.meta.url), { workerData: entries, execArgv: [] });
    this.ready = new Promise(resolve => {
      const timeout = setTimeout(() => { resolve(false); void this.close(); }, workerStartupTimeMs);
      const complete = (running: boolean) => { this.running = running; clearTimeout(timeout); resolve(running); };
      this.worker.on('message', (message: { ready?: true; id?: number; matches?: CatalogRecallMatch[] }) => {
        if (message.ready) complete(true);
        if (message.id === undefined) return;
        this.pending.get(message.id)?.(message.matches);
        this.pending.delete(message.id);
      });
      this.worker.once('error', () => complete(false));
      this.worker.once('exit', () => { complete(false); this.closed = true; this.releasePending(); });
    });
    this.worker.unref();
  }
  initialized(): Promise<boolean> { return this.ready; }
  get available(): boolean { return this.running && !this.closed; }
  recall(input: CatalogRecallQuery): Promise<CatalogRecallMatch[] | undefined> {
    if (!this.available || this.pending.size >= maxPendingHostQueries) return Promise.resolve(undefined);
    const id = ++this.sequence;
    return new Promise(resolve => {
      this.pending.set(id, resolve);
      try { this.worker.postMessage({ id, input, limit: candidateLimit }); }
      catch { this.pending.delete(id); resolve(undefined); }
    });
  }
  private releasePending(): void {
    for (const resolve of this.pending.values()) resolve(undefined);
    this.pending.clear();
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.releasePending();
    await this.worker.terminate();
  }
}

function cliVariant(entry: CliCatalogEntry, execution: 'host' | 'sandbox'): CatalogVariant | undefined {
  const variants = entry.discovery ?? [];
  const rule = requiredHostCliReason(entry.command, [entry]);
  if ((entry.execution && entry.execution !== execution) || (rule && execution === 'sandbox')) return;
  const observed = variants.find(variant => variant.execution === execution);
  const assigned = rule ? 'host' : entry.execution ?? 'sandbox';
  if (!observed && (assigned !== execution || variants.length && !entry.execution && !rule)) return;
  const usage = cliUsageSummary(observed?.usage ?? entry);
  return { command: entry.command, description: usage.description, installation: observed ? 'found' : 'unknown',
    ...(usage.documentation ? { documentation: usage.documentation } : {}), ...(usage.clidex ? { clidex: usage.clidex } : {}),
    ...(usage.privateUsage ? { privateUsage: usage.privateUsage } : {}),
    ...(usage.scenarios ? { scenarios: usage.scenarios } : {}), ...(entry.domains ? { domains: entry.domains } : {}),
    ...(entry.requirements ? { requirements: entry.requirements } : {}) };
}

function words(text: string): Set<string> {
  const names = (text.match(asciiName) ?? []).flatMap(word => [word, word.replace(/\.+$/, '')]);
  return new Set(names);
}

function describe(entry: CatalogVariant): CliCandidate {
  const { command, description, installation } = entry;
  const supplemental = cliUsageSupplement(entry);
  return { command, description: Array.from((supplemental?.description ?? description).replace(/\s+/gu, ' ').trim()).slice(0, 128).join(''), installation,
    ...(supplemental ? { descriptionSource: supplemental.source } : {}) };
}

function lexicalMatches<T>(entries: readonly T[], exact: ReadonlySet<string>, terms: readonly string[],
  name: (entry: T) => string, purpose: (entry: T) => string, aliases?: (entry: T) => string[] | undefined): T[] {
  const ranked = entries.map(entry => {
    const label = name(entry);
    const metadata = `${label} ${purpose(entry)}`.toLowerCase();
    const score = terms.reduce((total, term) => total + Number(metadata.includes(term)), 0);
    const nameMatch = exact.has(label) ? 2 : aliases?.(entry)?.some(alias => exact.has(alias)) ? 1 : 0;
    return { entry, label, exact: nameMatch, score };
  }).filter(match => match.exact || match.score)
    .sort((a, b) => b.exact - a.exact || b.score - a.score || compare(a.label, b.label));
  const candidates = new Map<string, T>();
  for (const { entry, label } of ranked) {
    if (!candidates.has(label)) candidates.set(label, entry);
    if (candidates.size === candidateLimit) break;
  }
  return [...candidates.values()];
}

function sourceDomains(text: string): Set<string> {
  return new Set([...text.matchAll(/https?:\/\/[^\s<>"'，。；、]+/gi)].flatMap(([target]) => {
    try { return [new URL(target).hostname.toLowerCase()]; } catch { return []; }
  }));
}

export class PlanningToolDiscovery {
  private readonly sandbox: CatalogVariant[] = [];
  private readonly hostNames = new Set<string>();
  private readonly hostAliases = new Map<string, string[]>();
  private readonly hostDomains = new Map<string, string[]>();
  private readonly hostIndex?: HostCliIndex;
  private readonly searches = new Set<Promise<PlanningDiscovery>>();

  constructor(entries: readonly CliCatalogEntry[], private readonly sandboxAvailable: boolean) {
    const hostEntries: CatalogVariant[] = [];
    for (const entry of [...entries].sort((a, b) => compare(a.command, b.command))) {
      const host = cliVariant(entry, 'host');
      if (host) {
        hostEntries.push(host);
        this.hostNames.add(host.command);
        for (const alias of host.privateUsage?.aliases ?? []) {
          const commands = this.hostAliases.get(alias) ?? [];
          commands.push(host.command);
          this.hostAliases.set(alias, commands);
        }
        for (const domain of host.domains ?? []) {
          const name = domain.toLowerCase();
          const commands = this.hostDomains.get(name) ?? [];
          commands.push(host.command);
          this.hostDomains.set(name, commands);
        }
      }
      const sandbox = cliVariant(entry, 'sandbox');
      if (sandbox) this.sandbox.push(sandbox);
    }
    if (hostEntries.length) {
      try { this.hostIndex = new HostCliIndex(hostEntries); }
      catch { /* A worker startup failure leaves the sandbox and skills lanes usable. */ }
    }
  }
  get available(): boolean { return !this.hostNames.size || this.hostIndex?.available === true; }
  async initialize(): Promise<void> { await this.hostIndex?.initialized(); }
  async close(): Promise<void> {
    await Promise.allSettled(this.searches);
    await this.hostIndex?.close();
  }

  private async hostCandidates(text: string, commandNames: ReadonlySet<string>, terms: string[]): Promise<Lane<CliCandidate>> {
    if (!this.hostIndex) return this.hostNames.size ? unavailable() : ready([]);
    const names = [...commandNames];
    const exact = names.filter(name => this.hostNames.has(name));
    const byAlias = names.flatMap(name => (this.hostAliases.get(name) ?? []).slice(0, candidateLimit));
    const domains = new Set([...sourceDomains(text), ...names.map(name => name.toLowerCase())]);
    const byDomain = [...domains].flatMap(domain => (this.hostDomains.get(domain) ?? []).slice(0, candidateLimit));
    const commands = [...new Set([...exact, ...byAlias, ...byDomain])].slice(0, candidateLimit);
    const matches = await this.hostIndex.recall({ terms, commands });
    return matches ? ready(matches.map(({ entry }) => describe(entry as CatalogVariant))) : unavailable();
  }

  /** Independent sources settle inside one capped wait. The caller rechecks permission before sending. */
  search(objective: string, skillCatalog: () => Promise<ResidentCatalog>, signal: AbortSignal): Promise<PlanningDiscovery> {
    const search = this.collect(objective, skillCatalog, signal);
    this.searches.add(search);
    const remove = () => { this.searches.delete(search); };
    void search.then(remove, remove);
    return search;
  }

  private async collect(objective: string, skillCatalog: () => Promise<ResidentCatalog>, signal: AbortSignal): Promise<PlanningDiscovery> {
    signal.throwIfAborted();
    const text = objective.slice(0, 8_000);
    const names = words(text), terms = metadataTerms(text).slice(0, 32);
    const result: PlanningDiscovery = { metadataOnly: true, executionAuthority: false,
      sandbox: unavailable(), hostSkills: unavailable(), hostCli: unavailable() };
    let active = true;
    let timeout: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined;
    const cutoff = new Promise<void>(resolve => {
      timeout = setTimeout(resolve, discoveryTimeMs);
      abort = resolve;
      signal.addEventListener('abort', abort, { once: true });
    });
    const sandbox = async (): Promise<Lane<CliCandidate>> => this.sandboxAvailable ? ready(lexicalMatches(this.sandbox, names, terms, entry => entry.command,
      entry => {
        const supplemental = cliUsageSupplement(entry)?.description;
        const local = supplemental || !isGenericCatalogUsage(entry) ? [supplemental ?? entry.description, ...(entry.domains ?? [])] : [];
        return [...local, entry.clidex?.alias, ...privateCliSearchTerms(entry)].join(' ');
      }, entry => entry.privateUsage?.aliases).map(describe)) : unavailable();
    const skills = async () => ready(lexicalMatches((await skillCatalog()).entries, names, terms, entry => entry.name,
      entry => entry.description).map(({ name }) => ({ name })));
    const complete = Promise.allSettled([
      this.hostCandidates(text, names, terms).then(lane => { if (active) result.hostCli = lane; }),
      skills().then(lane => { if (active) result.hostSkills = lane; }),
      sandbox().then(lane => { if (active) result.sandbox = lane; }),
    ]);
    try { await Promise.race([complete, cutoff]); }
    finally {
      active = false;
      clearTimeout(timeout);
      if (abort) signal.removeEventListener('abort', abort);
    }
    signal.throwIfAborted();
    return result;
  }
}
