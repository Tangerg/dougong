import { createHost, definePlugin, type AnyPlugin } from 'dougong';
import { service } from 'dougong/contracts';
import {
  createPlatform,
  memoryLoader,
  type ArtifactInput,
  type ManifestInput,
  type Platform,
  type PlatformSnapshot,
} from '../src';

export const VALUE = service<{ value: number }>('platform-test/value');

export function valuePlugin(name: string, value: number) {
  return definePlugin({ name, provides: { value: VALUE }, setup: () => ({ value: { value } }) });
}

export function emptyPlugin(name: string) {
  return definePlugin({ name, setup() {} });
}

export function fixture(declarations: Iterable<readonly [string, AnyPlugin]> = []) {
  const host = createHost();
  const platform = createPlatform({
    id: 'test',
    host,
    apiVersion: '1.0.0',
    load: memoryLoader(declarations),
  });
  return { host, platform };
}

export function rowOf(snapshot: PlatformSnapshot, name: string) {
  return snapshot.registrations.find((registration) => registration.name === name);
}

export function add<Reference>(
  platform: Platform<Reference>,
  name: string,
  reference: Reference,
  version = '1.0.0',
  options: Partial<ArtifactInput<Reference>> = {},
) {
  return platform.catalog.add({
    revision: version,
    manifest: { name, version },
    reference,
    ...options,
  });
}

export async function select<Reference>(
  platform: Platform<Reference>,
  name: string,
  reference: Reference,
  manifest: Partial<ManifestInput> = {},
) {
  const [registration] = await platform.select([
    add(platform, name, reference, manifest.version ?? '1.0.0', {
      manifest: { name, version: '1.0.0', ...manifest },
    }),
  ]);
  return registration;
}
