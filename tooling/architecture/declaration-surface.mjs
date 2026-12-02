import { resolve } from "node:path";
import typescript from "typescript";
import { compilerOptions } from "./compiler-options.mjs";
import { abbreviatedDeclaration, retiredVocabulary } from "./vocabulary.mjs";

const retiredIdentifiers = new Set(retiredVocabulary);

export function inspectDeclarations(entries, shippedFiles) {
  const publicImports = [...entries.keys()];
  const files = new Set([...entries.values(), ...shippedFiles]);
  const options = compilerOptions("tsconfig.dist.json", {
    noEmit: true,
    skipLibCheck: false,
  });
  const host = typescript.createCompilerHost(options);
  const program = typescript.createProgram(
    [...files].map((file) => resolve(file)),
    options,
    host,
  );
  const checker = program.getTypeChecker();
  const failures = [];
  for (const file of files) {
    const source = program.getSourceFile(resolve(file));
    const diagnostics = [
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    ];
    for (const diagnostic of diagnostics)
      failures.push(typescript.formatDiagnostic(diagnostic, host).trimEnd());
    const visit = (node) => {
      const abbreviated = abbreviatedDeclaration(node, publicImports);
      if (abbreviated) failures.push(`${file}: ${abbreviated}`);
      if (typescript.isIdentifier(node) && retiredIdentifiers.has(node.text))
        failures.push(
          `${file}: retired identifier '${node.text}' appears in its declaration surface`,
        );
      if (node.kind === typescript.SyntaxKind.AnyKeyword) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        failures.push(`${file}:${line}: declaration surface contains an any type`);
      }
      typescript.forEachChild(node, visit);
    };
    visit(source);
  }
  const surfaces = new Map();
  for (const [specifier, file] of entries)
    surfaces.set(specifier, declarationSurface(checker, program.getSourceFile(resolve(file))));
  return { surfaces, failures };
}

function declarationSurface(checker, source) {
  const moduleSymbol = checker.getSymbolAtLocation(source);
  if (!moduleSymbol) throw new Error(`${source.fileName} is not a module`);

  // The namespace type excludes type-only re-exports, including aliases of runtime classes.
  const values = new Set(
    checker
      .getTypeOfSymbolAtLocation(moduleSymbol, source)
      .getProperties()
      .map((symbol) => symbol.name),
  );
  const names = checker.getExportsOfModule(moduleSymbol).map((symbol) => symbol.name);
  return { values: [...values].sort(), types: names.filter((name) => !values.has(name)).sort() };
}
