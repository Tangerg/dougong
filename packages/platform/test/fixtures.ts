import type { AnyPlugin, Host } from 'dougong';
import { createPlatform, type ManifestInput, type PlatformOptions } from '@dougongjs/platform';
import { runningHost } from '../../../shared/test-support/hosts';

// An Artifact whose module can be found under `name@revision`.
export function build(name: string, revision = '1', manifest: Partial<ManifestInput> = {}) {
  const version = `${revision}.0.0`;
  return { revision, manifest: { name, version, ...manifest }, reference: `${name}@${revision}` };
}

// Its modules declare Plugins that do nothing, except for the given ones.
export async function runningPlatform({
  modules = {},
  ...options
}: Partial<PlatformOptions<string>> & { readonly modules?: Record<string, unknown> } = {}) {
  const host = options.host ? (options.host as Host) : await runningHost([]);
  const load = (reference: string) => (reference in modules ? modules[reference] : idle(reference));
  const platform = createPlatform({
    id: 'extensions',
    apiVersion: '1.0.0',
    load,
    ...options,
    host,
  });
  return { host, platform };
}

export function idle(name: string): AnyPlugin {
  return { name, setup() {} };
}

// The loaded modules of everything that is installed, in declaration order.
export function installedModules(host: Pick<Host, 'diagnostics'>) {
  return host.diagnostics.get().installations.map(({ pluginName }) => pluginName);
}
