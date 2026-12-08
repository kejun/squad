import { registerHooks } from 'node:module';

// Opt-in controls change the adapter in this process only.
const controls = {
  'omit-completed-source-page': {
    anchor: /if\s*\(\s*operation\.id\s*===\s*excludedId\s*\)\s*return\s*\[\];/g,
    replacement: 'if (operation.id === excludedId || operation.action.type === "readWorkspaceText" && operation.result?.data.atSourceEnd === true) return [];',
  },
  'omit-gap-notice': {
    anchor: /const notice\s*=\s*gaps\(\[\.\.\.missing\]\);/g,
    replacement: 'const notice = [];',
  },
};
const name = process.env.SQUAD_EVIDENCE_PUBLICATION_FAULT;
if (!Object.hasOwn(controls, name)) throw new Error(`Unknown evidence publication control ${name}`);
const { anchor, replacement } = controls[name];
registerHooks({ load(url, context, nextLoad) {
  const loaded = nextLoad(url, context);
  if (!new URL(url).pathname.endsWith('/src/model-adapter.ts')) return loaded;
  const source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString();
  if ([...source.matchAll(anchor)].length !== 1) throw new Error(`Evidence publication mutation anchor drift: ${name}`);
  return { ...loaded, source: source.replace(anchor, replacement) };
} });
