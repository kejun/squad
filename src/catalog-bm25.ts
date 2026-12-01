import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { CliCatalogEntry, CliUsageMetadata } from './cli-catalog.js';

export type CatalogMatchChannel = 'name' | 'bm25';

export interface CatalogRecallMatch {
  entry: CliCatalogEntry;
  channels: CatalogMatchChannel[];
  matchedTerms: string[];
}

export interface CatalogRecallQuery { query?: string; terms?: string[]; commands?: string[] }
interface RecallResult { matches: CatalogRecallMatch[]; unregisteredNames: string[]; recallTerms: string[]; queried: boolean }

const genericDescriptionMarkers = [
  '已在有效 PATH 发现可执行命令；用途资料未知',
  '按所引资料核对参数',
  '当前只有包级说明',
];
const commandPattern = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stop = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'with', 'from', 'is', 'are', 'please', 'use', 'https', 'http']);

function boilerplate(value: string): boolean {
  return genericDescriptionMarkers.some(marker => value.includes(marker));
}

/** Unknown-purpose entries can match by command name, independently of the usage index. */
export function isGenericCatalogUsage(entry: CliCatalogEntry): boolean {
  return boilerplate(entry.description);
}

/** Command-specific local documentation takes precedence over a public catalog summary. */
export function clidexDescription(usage: CliUsageMetadata): string | undefined {
  const local = usage.documentation;
  return local?.state === 'unknown' || local?.scope === 'package' ? usage.clidex?.description : undefined;
}

export function cliUsageSupplement(usage: CliUsageMetadata): { description: string; source: 'clidex' | 'private' } | undefined {
  const description = clidexDescription(usage);
  if (description) return { description, source: 'clidex' };
  if (usage.privateUsage && (usage.documentation?.state === 'unknown' || usage.documentation?.scope === 'package'))
    return { description: usage.privateUsage.description, source: 'private' };
}

export function privateCliSearchTerms(usage: CliUsageMetadata): string[] {
  return usage.privateUsage ? [usage.privateUsage.description, ...(usage.privateUsage.aliases ?? [])] : [];
}

function searchableText(entry: CliCatalogEntry): string {
  const description = cliUsageSupplement(entry)?.description;
  const supplements = entry.discovery?.flatMap(({ usage }) => usage
    ? [clidexDescription(usage), usage.clidex?.alias, ...privateCliSearchTerms(usage)] : []) ?? [];
  const purpose = isGenericCatalogUsage(entry) && !description ? [] : [description ?? entry.description,
    ...(entry.scenarios ?? []).filter(scenario => !boilerplate(scenario)), ...(entry.domains ?? []), ...(entry.requirements ?? [])];
  const privateTerms = privateCliSearchTerms(entry).filter(term => term !== description);
  return [...purpose, ...new Set([entry.clidex?.alias, ...privateTerms, ...supplements])].join(' ');
}

function segmentTerms(text: string): string[] {
  const terms: string[] = [];
  for (const word of segmenter.segment(text.toLowerCase())) {
    if (word.isWordLike && word.segment.length >= 2 && word.segment.length <= 128 && !stop.has(word.segment))
      terms.push(word.segment);
  }
  return terms;
}

function ftsQuery(terms: string[]): string {
  return terms.map(term => `"${term.replaceAll('"', '""')}"`).join(' OR ');
}

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

function nameMatches(byCommand: ReadonlyMap<string, CliCatalogEntry>, commands: string[] = []) {
  const names = new Set(commands.map(name => name.trim()).filter(name => commandPattern.test(name)));
  const matches = new Map<string, CatalogRecallMatch>();
  const unregisteredNames: string[] = [];
  for (const name of names) {
    const entry = byCommand.get(name);
    if (entry) matches.set(name, { entry, channels: ['name'], matchedTerms: [name] });
    else unregisteredNames.push(name);
  }
  return { matches, unregisteredNames, queried: names.size > 0 };
}

/** Immutable corpus. Queries share the index, with independent name and ranked usage matches. */
export class CatalogBm25Index {
  private readonly db: DatabaseSync;
  private readonly search: StatementSync;
  private readonly records: { entry: CliCatalogEntry; terms: Set<string> }[];
  private readonly byCommand: Map<string, CliCatalogEntry>;

  constructor(entries: readonly CliCatalogEntry[]) {
    const sorted = [...entries].sort((a, b) => compare(a.command, b.command));
    this.byCommand = new Map(sorted.map(entry => [entry.command, entry]));
    this.db = new DatabaseSync(':memory:');
    try {
      this.db.exec("CREATE VIRTUAL TABLE catalog_fts USING fts5(body, tokenize='unicode61'); BEGIN");
      const insert = this.db.prepare('INSERT INTO catalog_fts(rowid, body) VALUES (?, ?)');
      this.records = sorted.map((entry, index) => {
        // Index frequency per field occurrence. A Set is used only to project the matched query words.
        const terms = segmentTerms(searchableText(entry));
        insert.run(index + 1, terms.join(' '));
        return { entry, terms: new Set(terms) };
      });
      this.db.exec('COMMIT');
      this.search = this.db.prepare('SELECT rowid FROM catalog_fts WHERE catalog_fts MATCH ? ORDER BY rank, rowid LIMIT ?');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  recall(input: CatalogRecallQuery = {}, limit = -1): RecallResult {
    const recallTerms = [...new Set([
      ...segmentTerms(input.query ?? ''),
      ...(input.terms ?? []).flatMap(segmentTerms),
    ])];
    const { matches, unregisteredNames, queried } = nameMatches(this.byCommand, input.commands);
    if (recallTerms.length) {
      const ranked = this.search.all(ftsQuery(recallTerms), limit < 0 ? limit : limit + matches.size) as { rowid: number }[];
      for (const { rowid } of ranked) {
        const row = this.records[rowid - 1]!;
        const matchedTerms = recallTerms.filter(term => row.terms.has(term));
        const match = matches.get(row.entry.command);
        if (match) {
          match.channels.push('bm25');
          match.matchedTerms = [...new Set([...match.matchedTerms, ...matchedTerms])];
        } else matches.set(row.entry.command, { entry: row.entry, channels: ['bm25'], matchedTerms });
      }
    }
    const ranked = [...matches.values()];
    return { matches: limit < 0 ? ranked : ranked.slice(0, limit), unregisteredNames, recallTerms,
      queried: queried || recallTerms.length > 0 };
  }

  close(): void { this.db.close(); }
}

export function recallCatalogEntries(entries: readonly CliCatalogEntry[], input: CatalogRecallQuery): RecallResult {
  if (!input.query?.trim() && !input.terms?.some(term => term.trim())) {
    const { matches, unregisteredNames, queried } = nameMatches(new Map(entries.map(entry => [entry.command, entry])), input.commands);
    return { matches: [...matches.values()], unregisteredNames, recallTerms: [], queried };
  }
  const index = new CatalogBm25Index(entries);
  try { return index.recall(input); }
  finally { index.close(); }
}
