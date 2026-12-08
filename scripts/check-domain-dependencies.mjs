import { readFileSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const roots = ['src/task/read-prerequisite.ts', 'src/task/map-scheduling.ts'];
const allowedPackages = new Set(['zod']);

function namedTypesOnly(bindings, options) {
  // With verbatimModuleSyntax, an inline type-only list still emits an empty runtime import/export.
  return !options.verbatimModuleSyntax && bindings && 'elements' in bindings
    && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly);
}

function runtimeMemberLoader(receiver, member) {
  const object = ts.skipOuterExpressions(receiver);
  if (!ts.isIdentifier(object)) return;
  if (member === 'require' && ['module', 'globalThis'].includes(object.text)) return 'require()';
  if (member === 'getBuiltinModule' && object.text === 'process') return 'process.getBuiltinModule()';
}

function runtimeLoader(node) {
  if (node.kind === ts.SyntaxKind.ImportKeyword) return 'import()';
  if (ts.isIdentifier(node) && node.text === 'require' && ts.isInExpressionContext(node)
    && (!ts.isPropertyAccessExpression(node.parent) || node.parent.name !== node)) return 'require()';
  if (ts.isPropertyAccessExpression(node)) return runtimeMemberLoader(node.expression, node.name.text);
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return runtimeMemberLoader(node.expression, node.argumentExpression.text);
  }
}

function destructuredName(node) {
  if (ts.isComputedPropertyName(node)) {
    return ts.isStringLiteralLike(node.expression) ? node.expression.text : undefined;
  }
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
}

function destructuredLoader(node) {
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const declaration = node.parent.parent;
    if ((ts.isVariableDeclaration(declaration) || ts.isParameter(declaration)) && declaration.initializer) {
      return runtimeMemberLoader(declaration.initializer, destructuredName(node.propertyName ?? node.name));
    }
  }
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
    const pattern = node.parent;
    const assignment = pattern.parent;
    if (ts.isObjectLiteralExpression(pattern) && ts.isBinaryExpression(assignment) && assignment.left === pattern
      && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      return runtimeMemberLoader(assignment.right, destructuredName(node.name));
    }
  }
}

function readDependencies(file, options) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), {
    languageVersion: ts.ScriptTarget.Latest,
    impliedNodeFormat: ts.getImpliedNodeFormatForFile(file, undefined, ts.sys, options),
  }, true);
  if (source.isDeclarationFile) throw new Error('Runtime dependency resolves to a declaration file.');
  if (source.parseDiagnostics.length) {
    throw new Error(ts.flattenDiagnosticMessageText(source.parseDiagnostics[0].messageText, '\n'));
  }

  const dependencies = [];
  function record(node, argument, kind) {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const literal = argument && ts.isStringLiteralLike(argument) ? argument : undefined;
    const mode = kind === 'require()' || kind === 'import = require' ? ts.ModuleKind.CommonJS
      : literal && ts.getModeForUsageLocation(source, literal, options);
    dependencies.push({
      line,
      kind,
      specifier: literal?.text,
      mode,
    });
  }

  function visit(node) {
    if (ts.isExpressionWithTypeArguments(node)) {
      const clause = node.parent;
      // Class inheritance evaluates the expression, while implements, interface heritage and type arguments are erased.
      if (!ts.isHeritageClause(clause) || (clause.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(clause.parent))) {
        visit(node.expression);
      }
      return;
    }
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (!clause?.isTypeOnly && (clause?.name || !namedTypesOnly(clause?.namedBindings, options))) {
        record(node, node.moduleSpecifier, 'import');
      }
      return;
    }
    if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && !node.isTypeOnly && !namedTypesOnly(node.exportClause, options)) {
        record(node, node.moduleSpecifier, 'export');
      }
      return;
    }
    if (ts.isImportEqualsDeclaration(node)) {
      if (!node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
        record(node, node.moduleReference.expression, 'import = require');
      }
      return;
    }
    if (ts.isCallExpression(node)) {
      const loader = runtimeLoader(node.expression);
      if (loader) {
        record(node, node.arguments[0], loader);
        for (const argument of node.arguments) visit(argument);
        return;
      }
    }
    const loader = runtimeLoader(node) ?? destructuredLoader(node);
    if (loader) {
      record(node, undefined, `indirect ${loader}`);
      return;
    }
    if (!ts.isTypeNode(node)) ts.forEachChild(node, visit);
  }

  visit(source);
  return dependencies;
}

function verify(repository) {
  const config = ts.getParsedCommandLineOfConfigFile(resolve(repository, 'tsconfig.json'), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: diagnostic => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  });
  if (config.errors.length) throw new Error(ts.flattenDiagnosticMessageText(config.errors[0].messageText, '\n'));
  const { options } = config;
  const cache = ts.createModuleResolutionCache(repository, name => ts.sys.useCaseSensitiveFileNames ? name : name.toLowerCase(), options);
  const dependencies = new Map();
  const errors = [];
  const summaries = [];

  for (const [index, root] of roots.entries()) {
    const rootFile = realpathSync(resolve(repository, root));
    const forbidden = index === 0 ? realpathSync(resolve(repository, roots[1])) : undefined;
    const queue = [{ file: rootFile, chain: [] }];
    const visited = new Set([rootFile]);
    for (const { file, chain } of queue) {
      try {
        if (!dependencies.has(file)) dependencies.set(file, readDependencies(file, options));
      } catch (error) {
        errors.push(`${[...chain, relative(repository, file)].join(' -> ')}: ${error.message}`);
        continue;
      }
      for (const { specifier, mode, line, kind } of dependencies.get(file)) {
        const edge = `${relative(repository, file)}:${line} ${kind}${specifier === undefined ? '' : ` ${JSON.stringify(specifier)}`}`;
        const path = [...chain, edge];
        const reject = reason => errors.push(`${path.join(' -> ')}: ${reason}`);

        if (specifier === undefined) {
          reject('Runtime module specifier must be a literal.');
          continue;
        }
        if (isBuiltin(specifier) || specifier.startsWith('node:')) {
          reject('Node built-in dependencies are forbidden in the task domain.');
          continue;
        }
        const module = ts.resolveModuleName(specifier, file, options, ts.sys, cache, undefined, mode).resolvedModule;
        if (!module) {
          reject('Cannot resolve runtime dependency.');
          continue;
        }
        if (module.isExternalLibraryImport || module.resolvedFileName.split(sep).includes('node_modules')) {
          if (!allowedPackages.has(module.packageId?.name)) reject('External dependency is outside the task domain allowlist.');
          continue;
        }
        const target = realpathSync(module.resolvedFileName);
        const local = relative(repository, target);
        if (local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) {
          reject('Runtime dependency resolves outside the repository.');
          continue;
        }
        if (target === forbidden) {
          reject(`Read prerequisite decisions cannot depend on partition scheduling (${local}).`);
          continue;
        }
        if (!visited.has(target)) {
          visited.add(target);
          queue.push({ file: target, chain: path });
        }
      }
    }
    summaries.push(`${root}: ${visited.size} local runtime module(s) checked`);
  }

  if (errors.length) throw new Error(`Task domain dependency check failed:\n- ${errors.join('\n- ')}`);
  console.log(summaries.join('\n'));
}

try {
  verify(realpathSync(process.cwd()));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
