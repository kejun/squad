import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { resolve } from './typescript-loader.mjs';

// Node 26 removed native transformation. Type stripping alone cannot handle
// constructor parameter properties. Keep compilation inside the crash worker.
const root = new URL('../../', import.meta.url).href;
registerHooks({
  resolve,
  load(url, context, nextLoad) {
    if (!url.startsWith(root) || !url.endsWith('.ts') || url.includes('/node_modules/')) {
      return nextLoad(url, context);
    }
    const fileName = fileURLToPath(url);
    const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
      fileName, compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    });
    return { format: 'module', shortCircuit: true, source: outputText };
  },
});
