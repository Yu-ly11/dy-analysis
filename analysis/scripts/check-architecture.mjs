import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(directory, entry.name)) : /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path.join(directory, entry.name)] : []);
export function inspectArchitecture() {
  const graph = new Map(), problems = [];
  const files = ['contracts', 'server', 'web'].flatMap(folder => walk(path.join(root, folder)));
  const resolve = (from, specifier) => {
    const base = path.resolve(path.dirname(from), specifier);
    return [base, base + '.ts', base + '.tsx'].find(candidate => files.includes(candidate));
  };
  for (const file of files) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const dependencies = [];
    function edge(specifier, runtime) {
      if (!specifier.startsWith('.')) return;
      const target = resolve(file, specifier);
      if (!target) return;
      const targetRelative = path.relative(root, target).split(path.sep).join('/');
      if (relative.startsWith('contracts/') && !targetRelative.startsWith('contracts/')) problems.push(`${relative}: contracts depend on ${targetRelative}`);
      if (relative.startsWith('web/') && targetRelative.startsWith('server/')) problems.push(`${relative}: frontend imports server code`);
      if (!runtime) return;
      dependencies.push(target);
      if (relative.startsWith('server/modules/') && !relative.endsWith('routes.ts') && !relative.endsWith('run-routes.ts') && !relative.endsWith('template-routes.ts') && (targetRelative.startsWith('server/bootstrap/') || targetRelative.startsWith('server/infrastructure/')) && targetRelative !== 'server/infrastructure/secrets/local.ts') problems.push(`${relative}: application runtime depends directly on ${targetRelative}`);
      if ((relative.startsWith('server/modules/') || relative.startsWith('server/infrastructure/')) && /^server\/(?:db|model|media|agent|script|comparison|settings|transcript|types)\.ts$/.test(targetRelative)) problems.push(`${relative}: internal code uses compatibility entry ${targetRelative}`);
    }
    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = ts.isImportDeclaration(node) ? node.importClause : null;
        const onlyType = node.isTypeOnly || clause?.isTypeOnly || clause?.namedBindings && ts.isNamedImports(clause.namedBindings) && !clause.name && clause.namedBindings.elements.every(element => element.isTypeOnly);
        edge(node.moduleSpecifier.text, !onlyType);
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(node.arguments[0])) edge(node.arguments[0].text, true);
      ts.forEachChild(node, visit);
    }
    visit(source); graph.set(file, dependencies);
  }
  const finished = new Set(), active = new Set(), stack = [];
  function visit(file) {
    if (active.has(file)) { problems.push('Runtime cycle: ' + [...stack.slice(stack.indexOf(file)), file].map(p => path.relative(root, p)).join(' -> ')); return; }
    if (finished.has(file)) return;
    active.add(file); stack.push(file);
    for (const dependency of graph.get(file) || []) visit(dependency);
    stack.pop(); active.delete(file); finished.add(file);
  }
  for (const file of graph.keys()) visit(file);
  return { files: files.length, problems };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = inspectArchitecture(); console.log(JSON.stringify(result, null, 2));
  if (result.problems.length) process.exitCode = 1;
}
