#!/usr/bin/env node

// The reference pages must name every public export, and the error tables must list exactly the
// codes the source throws. Both are read from source, so the check needs no build.
import { globSync, readFileSync } from 'node:fs';
import typescript from 'typescript';
import { compilerOptions } from './architecture/compiler-options.mjs';
import { publishedDirectories, workspaceSourceEntrypoints } from './packages.mjs';

const referencePages = {
  dougong: ['reference/core-api.md', 'reference/errors.md'],
  'dougong/contracts': ['reference/core-api.md'],
  'dougong/advanced': ['reference/core-api.md'],
  '@dougongjs/platform': ['reference/platform.md', 'reference/errors.md'],
  '@dougongjs/reactive': ['guide/reactive.md'],
};
const locales = ['docs/', 'docs/en/'];

const program = typescript.createProgram(
  publishedDirectories.flatMap((directory) => globSync(`${directory}/src/**/*.ts`)),
  compilerOptions('tsconfig.base.json', { noEmit: true }),
);
const checker = program.getTypeChecker();
const entrypoints = workspaceSourceEntrypoints(process.cwd());
const failures = [];

function codeFragments(markdown) {
  const fences = [...markdown.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].map(([, code]) => code);
  const prose = markdown.replace(/^```[^\n]*\n[\s\S]*?^```/gm, '');
  return [...fences, ...[...prose.matchAll(/`([^`\n]+)`/g)].map(([, code]) => code)];
}

for (const [specifier, entrypoint] of entrypoints) {
  const pages = referencePages[specifier];
  if (!pages) {
    failures.push(`${specifier}: no reference pages assigned in tooling/check-documentation.mjs`);
    continue;
  }
  const exported = checker
    .getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(entrypoint)))
    .map(({ name }) => name);
  for (const locale of locales) {
    const documented = new Set(
      pages
        .flatMap((page) => codeFragments(readFileSync(locale + page, 'utf8')))
        .flatMap((code) => code.match(/[$A-Z_a-z][$\w]*/g) ?? []),
    );
    for (const name of exported)
      if (!documented.has(name))
        failures.push(`${locale}: ${specifier} export '${name}' is undocumented`);
  }
}

// A code is a string literal type passed to the DougongError constructor or one of its subclasses.
const errorClass = checker
  .getExportsOfModule(
    checker.getSymbolAtLocation(program.getSourceFile(entrypoints.get('dougong'))),
  )
  .find(({ name }) => name === 'DougongError');
const errorSymbol = checker.getAliasedSymbol(errorClass);
const isErrorType = (type) => {
  const symbol = type.getSymbol();
  if (!symbol) return false;
  if (symbol === errorSymbol) return true;
  const declared = checker.getDeclaredTypeOfSymbol(symbol);
  return declared.isClassOrInterface() && declared.getBaseTypes().some(isErrorType);
};
const sourceCodes = new Set();
const collect = (type) => {
  if (type.isStringLiteral()) sourceCodes.add(type.value);
  else if (type.isUnion()) type.types.forEach(collect);
};
const visit = (node) => {
  if (typescript.isNewExpression(node)) {
    const type = checker.getTypeAtLocation(node);
    const code = isErrorType(type) && checker.getPropertyOfType(type, 'code');
    if (code) collect(checker.getTypeOfSymbolAtLocation(code, node));
  } else if (
    typescript.isCallExpression(node)
    && node.expression.kind === typescript.SyntaxKind.SuperKeyword
    && checker.getResolvedSignature(node)?.declaration?.parent === errorSymbol.valueDeclaration
    && node.arguments[0]
  )
    collect(checker.getTypeAtLocation(node.arguments[0]));
  typescript.forEachChild(node, visit);
};
for (const file of program.getRootFileNames()) visit(program.getSourceFile(file));

for (const locale of locales) {
  const table = readFileSync(`${locale}reference/errors.md`, 'utf8');
  const documented = new Set(
    [...table.matchAll(/^\| `([A-Z][A-Z_]+)` \|/gm)].map(([, code]) => code),
  );
  for (const code of sourceCodes)
    if (!documented.has(code))
      failures.push(`${locale}reference/errors.md: '${code}' is undocumented`);
  for (const code of documented)
    if (!sourceCodes.has(code))
      failures.push(`${locale}reference/errors.md: no source throws '${code}'`);
}

if (failures.length) {
  console.error(
    `Documentation check failed:\n${failures.map((failure) => `  - ${failure}`).join('\n')}`,
  );
  process.exit(1);
}
console.log(
  `Documentation OK: ${entrypoints.size} public entrypoints and ${sourceCodes.size} error codes`,
);
