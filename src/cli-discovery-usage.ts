import type { CliCatalogEntry, CliUsageMetadata } from './cli-catalog.js';

export interface CliDescriptionInput { command: string; execution: 'host' | 'sandbox' }
export type CliDescription = CliDescriptionInput & { type: 'describeCli' };

function hasDetails(usage: CliUsageMetadata): boolean {
  return !!(usage.clidex?.examples || usage.privateUsage?.examples || usage.privateUsage?.help);
}

/** Usage details stay in the published inventory until a single command is described. */
export function cliUsageSummary<T extends CliUsageMetadata>(usage: T): T {
  if (!hasDetails(usage)) return usage;
  const { clidex, privateUsage } = usage;
  const { examples: _publicExamples, ...publicSummary } = clidex ?? {};
  const { examples: _privateExamples, help: _help, ...privateSummary } = privateUsage ?? {};
  return { ...usage, ...(clidex ? { clidex: publicSummary } : {}), ...(privateUsage ? { privateUsage: privateSummary } : {}) };
}

export function cliDiscoverySummary(entry: CliCatalogEntry): CliCatalogEntry {
  const summary = cliUsageSummary(entry);
  if (!entry.discovery?.some(variant => variant.usage && hasDetails(variant.usage))) return summary;
  return { ...summary, discovery: entry.discovery.map(variant => variant.usage
    ? { ...variant, usage: cliUsageSummary(variant.usage) } : variant) };
}

/** Match the pre-enrichment entry shape, including the shared-usage representation of the automatic catalog. */
export function cliExecutionMetadata(entry: CliCatalogEntry): CliCatalogEntry {
  if (!entry.clidex && !entry.privateUsage && !entry.discovery?.some(variant => variant.usage?.clidex || variant.usage?.privateUsage)) return entry;
  const { clidex: _clidex, privateUsage: _private, ...local } = entry;
  if (!entry.discovery) return local;
  const base = JSON.stringify([entry.description, entry.scenarios, entry.documentation]);
  return { ...local, discovery: entry.discovery.map(variant => {
    if (!variant.usage) return variant;
    const { usage: { clidex: _publicSupplement, privateUsage: _privateSupplement, ...usage }, ...identity } = variant;
    return JSON.stringify([usage.description, usage.scenarios, usage.documentation]) === base ? identity : { ...identity, usage };
  }) };
}
