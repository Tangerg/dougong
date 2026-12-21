import { formatDiagnostics } from 'typescript/sync';

export function compilerOptions(api, configurationFile) {
  const { errors, options } = api.parseConfigFile(configurationFile);
  if (errors.length) throw new Error(formatDiagnostics(errors, api));
  return options;
}
