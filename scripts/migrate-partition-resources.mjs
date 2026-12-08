import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';

const movedName = 'partitionResources';
const from = 'src/task/map-scheduling.ts';
const to = 'src/task/partition-resources.ts';
const sourcePatterns = ['*.ts', '*.tsx', '*.cts', '*.mts', '*.js', '*.jsx', '*.cjs', '*.mjs'];

const { values } = parseArgs({ options: {
  root: { type: 'string', default: process.cwd() },
  'dry-run': { type: 'boolean' },
  apply: { type: 'boolean' },
} });
if (values.apply && values['dry-run']) throw new Error('Choose --dry-run or --apply.');
const root = resolve(values.root);
const fromFile = resolve(root, from);
const toFile = resolve(root, to);

const rootFiles = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...sourcePatterns], {
  cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
}).split('\0').filter(Boolean).map(file => resolve(root, file)).filter(existsSync))];
const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const compilerOptions = { ...options, allowJs: true, checkJs: false, noEmit: true, types: [],
  module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX };
const sources = new Map(rootFiles.map(file => [file, ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)]));
function namesMovedSymbol(node) {
  return (ts.isIdentifier(node) || ts.isStringLiteral(node)) && node.text === movedName
    || ts.forEachChild(node, namesMovedSymbol) === true;
}
// Every source is scanned, but only candidate bindings need a type checker.
const symbolRoots = [...sources].filter(([, source]) => namesMovedSymbol(source)).map(([file]) => file);
const program = ts.createProgram([...new Set([fromFile, toFile, ...symbolRoots])], compilerOptions);
const checker = program.getTypeChecker();
const printer = ts.createPrinter();
const factory = ts.factory;
const resolutionCache = ts.createModuleResolutionCache(root, ts.createGetCanonicalFileName(ts.sys.useCaseSensitiveFileNames), compilerOptions);

const report = { mode: values.apply ? 'apply' : 'dry-run', files: [], changes: [], conflicts: [], unresolved: [], compatibility: [] };
const edits = new Map();

function coordinate(source, node) {
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { file: relative(root, source.fileName).split(sep).join('/'), line: line + 1, character: character + 1 };
}

function exportedSymbol(path) {
  const source = program.getSourceFile(path);
  const moduleSymbol = source && checker.getSymbolAtLocation(source);
  return moduleSymbol && checker.getExportsOfModule(moduleSymbol).find(symbol => symbol.name === movedName);
}

function declarationOf(symbol) {
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(symbol) : symbol;
}

function resolvedModule(source, specifier) {
  return ts.resolveModuleName(specifier.text, source.fileName, compilerOptions, ts.sys, resolutionCache).resolvedModule?.resolvedFileName;
}

function destinationSpecifier(source, oldSpecifier) {
  const rel = relative(dirname(source.fileName), toFile).split(sep).join('/').replace(/\.ts$/, '.js');
  return factory.createStringLiteral(rel.startsWith('.') ? rel : './' + rel, oldSpecifier.getText(source).startsWith("'"));
}

function note(category, source, node, reason) {
  report[category].push({ ...coordinate(source, node), reason });
}

function replace(source, node, rendered) {
  const pending = edits.get(source) ?? [];
  pending.push({ start: node.getStart(source), end: node.end, rendered });
  edits.set(source, pending);
  report.changes.push(coordinate(source, node));
}

const destination = declarationOf(exportedSymbol(toFile));
const previous = declarationOf(exportedSymbol(fromFile));
if (!destination?.declarations?.some(node => node.getSourceFile().fileName === toFile))
  report.unresolved.push({ file: to, reason: `Missing local declaration for ${movedName}` });
if (previous?.declarations?.length && previous !== destination)
  report.conflicts.push({ file: from, reason: `${movedName} resolves to a different declaration than ${to}` });

function migratedSpecifier(source, specifier) {
  const site = checker.getSymbolAtLocation(specifier.name);
  const declaration = declarationOf(site);
  if (!declaration?.declarations?.length) {
    note('unresolved', source, specifier, `Cannot resolve ${movedName} to its declaration`);
    return false;
  }
  if (declaration !== destination || site?.declarations?.length !== 1) {
    note('conflicts', source, specifier, `Moving ${movedName} would change an existing binding`);
    return false;
  }
  return true;
}

function migrateNamed(source, node, named, oldSpecifier) {
  const moving = named.elements.filter(specifier => (specifier.propertyName ?? specifier.name).text === movedName
    && migratedSpecifier(source, specifier));
  if (moving.length === 0) return;
  const remaining = named.elements.filter(specifier => !moving.includes(specifier));
  const dest = destinationSpecifier(source, oldSpecifier);
  const defaultImport = ts.isImportDeclaration(node) ? node.importClause.name : undefined;
  if (!remaining.length && !defaultImport) {
    replace(source, oldSpecifier, printer.printNode(ts.EmitHint.Unspecified, dest, source));
    return;
  }
  const oldPath = factory.createStringLiteral(oldSpecifier.text, oldSpecifier.getText(source).startsWith("'"));
  const statements = ts.isImportDeclaration(node) ? [
    factory.createImportDeclaration(node.modifiers, factory.createImportClause(node.importClause.isTypeOnly, defaultImport,
      remaining.length ? factory.createNamedImports(remaining) : undefined), oldPath, node.attributes),
    factory.createImportDeclaration(node.modifiers, factory.createImportClause(node.importClause.isTypeOnly, undefined,
      factory.createNamedImports(moving)), dest, node.attributes),
  ] : [
    factory.createExportDeclaration(node.modifiers, node.isTypeOnly, factory.createNamedExports(remaining), oldPath, node.attributes),
    factory.createExportDeclaration(node.modifiers, node.isTypeOnly, factory.createNamedExports(moving), dest, node.attributes),
  ];
  const rendered = statements.map(statement => printer.printNode(ts.EmitHint.Unspecified, statement, source))
    .join('\n').replace(/[ \t]+(?=\r?\n)/g, '');
  replace(source, node, rendered);
}

function scan(source) {
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier;
      const imported = resolvedModule(source, specifier);
      const named = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
      if (imported === fromFile) {
        if (named && (ts.isNamedImports(named) || ts.isNamedExports(named))) migrateNamed(source, node, named, specifier);
        else if (named || ts.isExportDeclaration(node)) note('compatibility', source, node, 'Namespace or star export needs the original path.');
      } else if (!imported && named && 'elements' in named
        && named.elements.some(item => (item.propertyName ?? item.name).text === movedName))
        note('unresolved', source, node, `Cannot resolve module "${specifier.text}" for ${movedName}`);
      return;
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)
      && resolvedModule(source, node.argument.literal) === fromFile) {
      if (node.qualifier && ts.isIdentifier(node.qualifier) && node.qualifier.text === movedName) {
        const target = declarationOf(checker.getSymbolAtLocation(node.qualifier));
        if (target === destination && target) {
          const dest = destinationSpecifier(source, node.argument.literal);
          replace(source, node.argument.literal, printer.printNode(ts.EmitHint.Unspecified, dest, source));
        } else note('unresolved', source, node, `Cannot resolve type reference to ${movedName}`);
      } else if (!node.qualifier) note('compatibility', source, node, 'Module type query needs the original path.');
      return;
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      const [specifier] = node.arguments;
      if (specifier && ts.isStringLiteralLike(specifier) && resolvedModule(source, specifier) === fromFile)
        note('compatibility', source, node, 'Dynamic import or require needs the original path.');
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const specifier = node.moduleReference.expression;
      if (specifier && ts.isStringLiteral(specifier) && resolvedModule(source, specifier) === fromFile)
        note('compatibility', source, node, 'Import assignment needs the original path.');
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

for (const [file, source] of sources) scan(program.getSourceFile(file) ?? source);
report.files = [...edits.keys()].map(source => relative(root, source.fileName).split(sep).join('/'));

if (report.conflicts.length || report.unresolved.length) process.exitCode = 1;
else if (values.apply) {
  for (const source of edits.keys()) {
    if (readFileSync(source.fileName, 'utf8') !== source.text) throw new Error(`File changed during migration: ${source.fileName}`);
  }
  for (const [source, pending] of edits) {
    const updated = pending.sort((a, b) => b.start - a.start).reduce((code, edit) =>
      code.slice(0, edit.start) + edit.rendered + code.slice(edit.end), source.text);
    writeFileSync(source.fileName, updated);
  }
}
console.log(JSON.stringify(report, null, 2));
