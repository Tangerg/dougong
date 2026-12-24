import { expectTypeOf } from 'vitest';
import type { Host } from 'dougong';
import { createPlatform, importPlugin, type Artifact, type Platform } from '@dougongjs/platform';

interface Location {
  readonly path: string;
}

declare const host: Host;
const options = { id: 'extensions', host, apiVersion: '1.0.0' };
const manifest = { name: 'markdown', version: '1.0.0' };

const byUrl = createPlatform({ ...options, load: importPlugin });
expectTypeOf(byUrl).toEqualTypeOf<Platform<string>>();
byUrl.select({ revision: '1', manifest, reference: 'https://example.com/markdown.js' });
// @ts-expect-error A number is no URL.
byUrl.select({ revision: '1', manifest, reference: 1 });
// @ts-expect-error Every Artifact has a revision.
byUrl.select({ manifest, reference: 'https://example.com/markdown.js' });

const byLocation = createPlatform({
  ...options,
  load: (reference: Location) => import(reference.path),
  authorize(artifact) {
    expectTypeOf(artifact).toEqualTypeOf<Artifact<Location>>();
  },
  configure: (artifact) => artifact.reference.path,
});
expectTypeOf(byLocation.diagnostics.get()[0]!.selected).toEqualTypeOf<
  Artifact<Location> | undefined
>();

// @ts-expect-error A verdict would be ignored. An Authorizer throws to refuse.
createPlatform({ ...options, load: importPlugin, authorize: () => false });
// @ts-expect-error The same is true of a verdict that comes later.
createPlatform({ ...options, load: importPlugin, authorize: async () => false });

const change = byLocation.preview({ event: 'startup' }).changes[0]!;
if (change.kind === 'removed') expectTypeOf(change).not.toHaveProperty('artifact');
else expectTypeOf(change.artifact).toEqualTypeOf<Artifact<Location>>();
