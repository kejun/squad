import { registerHooks } from 'node:module';

// Opt-in test loader: leave the production source and the approval model untouched on disk.
registerHooks({ load(url, context, nextLoad) {
  const loaded = nextLoad(url, context);
  if (!new URL(url).pathname.endsWith('/src/task/evidence.ts')) return loaded;
  const source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString();
  const roleGuard = /return\s+sourceWork\.id\s*===\s*work\.id\s*\|\|\s*!!work\.evidenceRefs\?\.includes\(operationId\)/g;
  if ([...source.matchAll(roleGuard)].length !== 1) throw new Error('Evidence authority mutation anchor drift');
  return { ...loaded, source: source.replace(roleGuard, 'return true') };
} });
