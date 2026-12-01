import type { CliCatalogEntry, CliUsageMetadata } from './cli-catalog.js';

export interface CliDescriptionInput { command: string; execution: 'host' | 'sandbox' }
export type CliDescription = CliDescriptionInput & { type: 'describeCli' };

/** Public examples stay in the published inventory until a single command is described. */
export function cliUsageSummary<T extends CliUsageMetadata>(usage: T): T {
  if (!usage.clidex?.examples) return usage;
  const { examples: _examples, ...clidex } = usage.clidex;
  return { ...usage, clidex };
}

export function cliDiscoverySummary(entry: CliCatalogEntry): CliCatalogEntry {
  const summary = cliUsageSummary(entry);
  if (!entry.discovery?.some(variant => variant.usage?.clidex?.examples)) return summary;
  return { ...summary, discovery: entry.discovery.map(variant => variant.usage
    ? { ...variant, usage: cliUsageSummary(variant.usage) } : variant) };
}

/** Match the pre-enrichment entry shape, including the shared-usage representation of the automatic catalog. */
export function cliExecutionMetadata(entry: CliCatalogEntry): CliCatalogEntry {
  if (!entry.clidex && !entry.discovery?.some(variant => variant.usage?.clidex)) return entry;
  const { clidex: _clidex, ...local } = entry;
  if (!entry.discovery) return local;
  const base = JSON.stringify([entry.description, entry.scenarios, entry.documentation]);
  return { ...local, discovery: entry.discovery.map(variant => {
    if (!variant.usage) return variant;
    const { usage: { clidex: _supplement, ...usage }, ...identity } = variant;
    return JSON.stringify([usage.description, usage.scenarios, usage.documentation]) === base ? identity : { ...identity, usage };
  }) };
}
