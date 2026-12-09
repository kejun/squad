import { resourceIdentity, type ResourceIdentity } from '../resource-acquisition.js';
import type { TaskContext } from '../types.js';
import type { ReadPrerequisitePath } from './read-prerequisite.js';

/** Only explicit resource identities are used; prose does not invent document or file identities. */
export function partitionResources(c: TaskContext, partitionId: string): ResourceIdentity[] {
  if (c.goal.partitionResources) {
    const mapped = c.goal.partitionResources[partitionId] ?? [];
    return mapped.flatMap(resource => resourceIdentity(resource) ?? []);
  }
  const part = c.discussion?.mapReduce?.partitions.find(item => item.id === partitionId);
  if (part?.sourceIndices) return (c.discussion?.mapReduce?.sourceRequirements?.[partitionId] ?? []).map(item => item.resource);
  const urls = `${part?.objective ?? ''}\n${part?.expectedOutput ?? ''}`.match(/https?:\/\/[^\s<>"'`，。；、）)]+/g) ?? [];
  return [...new Set(urls)].flatMap(url => {
    try { return [{ kind: 'url' as const, url: new URL(url).href }]; } catch { return []; }
  });
}

export function partitionReadPaths(c: TaskContext, partitionId: string): ReadPrerequisitePath[] {
  const resources = partitionResources(c, partitionId);
  if (!resources.length) return [];
  return (c.readingPaths ?? []).filter(path => resources.every(resource =>
    resource.kind === 'url' ? !!path.urlPrefix && resource.url.startsWith(path.urlPrefix)
      : resource.kind === 'document' && resource.service === path.service));
}
