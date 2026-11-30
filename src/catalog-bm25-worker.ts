import { parentPort, workerData } from 'node:worker_threads';
import type { CatalogRecallQuery } from './catalog-bm25.js';
import type { CliCatalogEntry } from './cli-catalog.js';

// The source runner uses native type stripping in its worker and production uses the compiled module.
const modulePath = import.meta.url.endsWith('.ts') ? './catalog-bm25.ts' : './catalog-bm25.js';
const { CatalogBm25Index } = await import(modulePath) as typeof import('./catalog-bm25.js');
const index = new CatalogBm25Index(workerData as CliCatalogEntry[]);
const port = parentPort!;
port.on('close', () => index.close());
port.on('message', ({ id, input, limit }: { id: number; input: CatalogRecallQuery; limit: number }) => {
  try {
    port.postMessage({ id, matches: index.recall(input, limit).matches });
  } catch {
    port.postMessage({ id });
  }
});
port.postMessage({ ready: true });
