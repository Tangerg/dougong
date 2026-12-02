import { dirname, resolve } from "node:path";
import typescript from "typescript";

export function compilerOptions(configurationFile, overrides) {
  const path = resolve(configurationFile);
  const source = typescript.readJsonConfigFile(path, typescript.sys.readFile);
  const configuration = typescript.parseJsonSourceFileConfigFileContent(
    source,
    typescript.sys,
    dirname(path),
    overrides,
    path,
  );
  if (configuration.errors.length)
    throw new Error(
      configuration.errors
        .map((error) => typescript.flattenDiagnosticMessageText(error.messageText, "\n"))
        .join("\n"),
    );
  return configuration.options;
}
