import { z } from 'zod';
import { assertType, expectTypeOf } from 'vitest';
import {
  createCancellation,
  createHost,
  definePlugin,
  type ErrorSnapshot,
  type InstallationDeclaration,
  type InstallationSnapshot,
} from 'dougong';
import {
  createPlatform,
  defineManifest,
  importPlugin,
  memoryLoader,
  PlatformError,
  type PermissionDeniedError,
  type ActivationBlocker,
  type Artifact,
  type ArtifactOrigin,
  type Authorizer,
  type ManifestInput,
  type Platform,
  type PlatformOptions,
  type PlatformSnapshot,
  type Registration,
  type RegistrationSnapshot,
} from '@dougongjs/platform';

expectTypeOf(new PlatformError('PLATFORM_BUSY', 'occupied').code).toEqualTypeOf<'PLATFORM_BUSY'>();
expectTypeOf<PermissionDeniedError['code']>().toEqualTypeOf<'PERMISSION_DENIED'>();

// @ts-expect-error Denials must throw or reject so a false result cannot open admission.
assertType<Authorizer>(() => false);

const policy = {
  allowed: true,
  check(this: { allowed: boolean }) {
    if (!this.allowed) throw new Error('Admission denied');
  },
};
// @ts-expect-error An unbound method cannot require a receiver.
assertType<Authorizer>(policy.check);
assertType<Authorizer>(policy.check.bind(policy));

expectTypeOf<PlatformSnapshot['registrations'][string]>().toEqualTypeOf<
  RegistrationSnapshot | undefined
>();

expectTypeOf<ActivationBlocker['code']>().toEqualTypeOf<
  | 'REGISTRATION_DEPENDENCY_MISSING'
  | 'REGISTRATION_DEPENDENCY_INCOMPATIBLE'
  | 'REGISTRATION_DEPENDENCY_INACTIVE'
  | 'REGISTRATION_CYCLE'
>();
// @ts-expect-error Module loading is deferred beyond the metadata preview.
assertType<ActivationBlocker['code']>('MODULE_LOAD_FAILED');
// @ts-expect-error Module validation is deferred beyond the metadata preview.
assertType<ActivationBlocker['code']>('MODULE_INVALID');
// @ts-expect-error Permission admission is deferred beyond the metadata preview.
assertType<ActivationBlocker['code']>('PERMISSION_DENIED');
// @ts-expect-error Command admission failures are not delivery dependency blockers.
assertType<ActivationBlocker['code']>('PLATFORM_BUSY');

const plugin = definePlugin({ name: 'types', setup() {} });
// @ts-expect-error memoryLoader takes declarations produced by Core.
memoryLoader([['module', { default: plugin }]]);
const platform = createPlatform({
  id: 'types',
  host: createHost(),
  apiVersion: '1.0.0',
  load: memoryLoader([['module', plugin]]),
});
expectTypeOf<'onError'>().not.toExtend<keyof PlatformOptions<unknown>>();

const declaration = {
  name: plugin.name,
  version: '1.0.0',
  activation: ['startup'],
  permissions: ['read'],
} as const;
const manifest: ManifestInput = defineManifest(declaration);
expectTypeOf<ManifestInput['dependencies']>().toEqualTypeOf<
  Readonly<Record<string, string>> | undefined
>();

const artifact: Artifact<string> = platform.catalog.add({
  revision: 'release-1',
  manifest,
  reference: 'module',
});

assertType<Promise<readonly [Registration<string>]>>(platform.select([artifact]));
expectTypeOf(platform.select([])).toEqualTypeOf<Promise<readonly []>>();
const artifacts: ReadonlyArray<Artifact<string>> = [artifact];
expectTypeOf(platform.select(artifacts)).toEqualTypeOf<
  Promise<ReadonlyArray<Registration<string>>>
>();

// @ts-expect-error Selection accepts one complete batch, including singleton requests.
platform.select(artifact);

// @ts-expect-error Copying the complete public Artifact cannot transfer Catalog identity.
platform.select([{ ...artifact }]);

function verifyRegistrationIdentity(registration: Registration<string>) {
  // @ts-expect-error A copied Registration has no Platform authority.
  platform.activate([{ ...registration }]);
  const fields = {
    id: registration.id,
    name: registration.name,
    selectedArtifact: registration.selectedArtifact,
    installation: registration.installation,
    snapshot: registration.snapshot,
  } satisfies Readonly<Registration<string>>;
  // @ts-expect-error Even every public field together does not identify the issued Registration.
  platform.activate([fields]);
}
void verifyRegistrationIdentity;

const importReference = new URL('data:text/javascript,export default 42');
importPlugin(importReference.href, createCancellation().signal);
// @ts-expect-error Import references must capture their string value before deferred loading.
importPlugin(importReference, createCancellation().signal);
const importPlatform = createPlatform({
  id: 'import-types',
  host: createHost(),
  apiVersion: '1.0.0',
  load: importPlugin,
});
const importArtifact = importPlatform.catalog.add({
  revision: 'import-release-1',
  manifest,
  reference: importReference.href,
});
expectTypeOf(importArtifact).toEqualTypeOf<Artifact<string>>();
importPlatform.catalog.add({
  revision: 'import-release-2',
  manifest,
  // @ts-expect-error Catalog must not infer a mutable URL reference from importPlugin.
  reference: importReference,
});

// @ts-expect-error A string Loader cannot accept arbitrary reference values.
assertType<Platform<unknown>>(platform);

platform.catalog.add({
  revision: 'bad',
  manifest: { name: 'types', version: '1.0.0' },
  // @ts-expect-error Catalog references must match the selected Loader.
  reference: 42,
});

// @ts-expect-error Artifact revisions are immutable and required.
platform.catalog.add({ manifest: { name: 'types', version: '1.0.0' }, reference: 'module' });

// @ts-expect-error Selection is distinct from activation; ambiguous updates no longer exist.
platform.register(artifact);

// @ts-expect-error The standard asynchronous release protocol is the only disposal entry.
platform.dispose();

async function usePlatform() {
  await using owned = createPlatform({
    id: 'scope',
    host: createHost(),
    apiVersion: '1.0.0',
    load: memoryLoader<string>([]),
  });
  const [selected] = await owned.select([
    owned.catalog.add({
      revision: 'r1',
      manifest: { name: 'scope', version: '1.0.0' },
      reference: 'module',
    }),
  ]);
  owned.preview([selected], { remove: [] });
  await owned.activate([selected], { signal: createCancellation().signal, remove: [] });
  // @ts-expect-error Removal is an activation option, not a second command.
  void owned.remove;
}

void usePlatform;

const defaultSchema = z.number().default(42);
const optionalSchema = z.string().optional();
const transformSchema = z.string().transform(Number);
const defaulted = definePlugin({
  name: 'initial.defaulted',
  configuration: defaultSchema,
  setup(_context, value) {
    expectTypeOf(value).toEqualTypeOf<z.output<typeof defaultSchema>>();
  },
});
const optional = definePlugin({
  name: 'initial.optional',
  configuration: optionalSchema,
  setup(_context, value) {
    expectTypeOf(value).toEqualTypeOf<string | undefined>();
  },
});
const transformed = definePlugin({
  name: 'initial.transformed',
  configuration: transformSchema,
  setup(_context, value) {
    expectTypeOf(value).toEqualTypeOf<number>();
  },
});

expectTypeOf<InstallationDeclaration<typeof defaulted>['configuration']>().toEqualTypeOf<
  z.input<typeof defaultSchema>
>();
expectTypeOf<InstallationDeclaration<typeof transformed>['configuration']>().toEqualTypeOf<
  z.input<typeof transformSchema>
>();
const change = createHost().change();
change.install('defaulted', { plugin: defaulted });
change.install('explicit-default', { plugin: defaulted, configuration: undefined });
change.install('configured', { plugin: defaulted, configuration: 7 });
change.install('optional', { plugin: optional });
change.install('text', { plugin: optional, configuration: 'text' });
change.install('transformed', { plugin: transformed, configuration: '42' });
// @ts-expect-error A default permits omission without accepting a different input type.
change.install('wrong-default', { plugin: defaulted, configuration: '42' });
// @ts-expect-error Transform output cannot substitute for the declared input.
change.install('wrong-transform', { plugin: transformed, configuration: 42 });
// @ts-expect-error Transform input is required.
change.install('missing-transform', { plugin: transformed });

function inspectRegistrationSnapshot(
  snapshot: RegistrationSnapshot,
  failure: ErrorSnapshot,
  registration: Registration<string>,
) {
  expectTypeOf(snapshot.execution).toEqualTypeOf<InstallationSnapshot['status'] | undefined>();
  if (snapshot.status === 'installed') {
    expectTypeOf(snapshot.error).toEqualTypeOf<undefined>();
    expectTypeOf(snapshot.activeOrigin).toEqualTypeOf<ArtifactOrigin>();
    expectTypeOf(snapshot.execution).toEqualTypeOf<
      Exclude<InstallationSnapshot['status'], 'quarantined'>
    >();
  } else if (snapshot.status === 'failed') {
    expectTypeOf(snapshot.error).toEqualTypeOf<ErrorSnapshot>();
  } else if (snapshot.status === 'selected') {
    expectTypeOf(snapshot.error).toEqualTypeOf<undefined>();
  } else if (snapshot.status === 'quarantined') {
    expectTypeOf(snapshot.execution).toEqualTypeOf<'quarantined'>();
    expectTypeOf(snapshot.activeOrigin).toEqualTypeOf<ArtifactOrigin | undefined>();
    expectTypeOf(snapshot.error).toEqualTypeOf<ErrorSnapshot | undefined>();
  } else {
    expectTypeOf(snapshot.error).toEqualTypeOf<ErrorSnapshot | undefined>();
  }
  if (snapshot.execution === 'quarantined') {
    expectTypeOf(snapshot.status).toEqualTypeOf<'quarantined'>();
  }
  if (snapshot.execution === undefined) {
    expectTypeOf(snapshot.activeOrigin).toEqualTypeOf<undefined>();
  }
  const current = registration.snapshot;
  expectTypeOf(current).toEqualTypeOf<RegistrationSnapshot | undefined>();
  if (current?.status === 'failed') {
    expectTypeOf(current.error).toEqualTypeOf<ErrorSnapshot>();
  }
  for (const status of ['activating', 'removing'] as const) {
    assertType<RegistrationSnapshot>({
      ...snapshot,
      status,
      execution: 'running',
      error: failure,
    });
    assertType<RegistrationSnapshot>({
      ...snapshot,
      status,
      execution: 'running',
      error: undefined,
    });
  }
  const activeOrigin: ArtifactOrigin = {
    kind: 'artifact',
    platformId: 'types',
    revision: artifact.origin.revision,
    manifest: artifact.origin.manifest,
  };
  const installed = {
    ...snapshot,
    activeOrigin,
    status: 'installed',
    error: undefined,
  } as const;
  for (const execution of ['stopped', 'running', 'changing'] as const) {
    assertType<RegistrationSnapshot>({ ...installed, execution });
  }
  const failed: RegistrationSnapshot = {
    ...snapshot,
    activeOrigin,
    status: 'failed',
    execution: 'running',
    error: failure,
  };
  const selected: RegistrationSnapshot = {
    ...snapshot,
    activeOrigin,
    status: 'selected',
    execution: 'running',
    error: undefined,
  };
  const quarantined: RegistrationSnapshot = {
    ...snapshot,
    activeOrigin,
    status: 'quarantined',
    execution: 'quarantined',
    error: failure,
  };
  assertType<RegistrationSnapshot>({
    ...quarantined,
    activeOrigin: undefined,
    error: undefined,
  });
  assertType<RegistrationSnapshot>({ ...selected, activeOrigin: undefined });
  assertType<RegistrationSnapshot>({
    ...selected,
    activeOrigin: undefined,
    execution: undefined,
  });
  void [failed, selected, quarantined];

  // @ts-expect-error Failed snapshots always carry the recorded failure.
  assertType<RegistrationSnapshot>({ ...failed, error: undefined });
  // @ts-expect-error Healthy selections cannot retain an activation failure.
  assertType<RegistrationSnapshot>({ ...selected, error: failure });
  // @ts-expect-error An installed selection has no unresolved activation failure.
  assertType<RegistrationSnapshot>({
    ...installed,
    execution: 'running',
    error: failure,
  });
  // @ts-expect-error A matching installed selection always has committed origin data.
  assertType<RegistrationSnapshot>({
    ...installed,
    execution: 'running',
    activeOrigin: undefined,
  });
  // @ts-expect-error A matching installed selection always has committed execution state.
  assertType<RegistrationSnapshot>({ ...installed, execution: undefined });
  // @ts-expect-error Quarantined execution has its own Registration status.
  assertType<RegistrationSnapshot>({ ...installed, execution: 'quarantined' });
  // @ts-expect-error Quarantined execution cannot retain selected status.
  assertType<RegistrationSnapshot>({ ...selected, execution: 'quarantined' });
  // @ts-expect-error Quarantined execution takes precedence over a recorded activation failure.
  assertType<RegistrationSnapshot>({ ...failed, execution: 'quarantined' });
  // @ts-expect-error Quarantined execution takes precedence over an activation operation.
  assertType<RegistrationSnapshot>({ ...quarantined, status: 'activating' });
  // @ts-expect-error Quarantined execution takes precedence over a removal operation.
  assertType<RegistrationSnapshot>({ ...quarantined, status: 'removing' });
  // @ts-expect-error Quarantined status requires a quarantined Core execution.
  assertType<RegistrationSnapshot>({ ...quarantined, execution: 'running' });
  // @ts-expect-error An absent Core execution cannot be quarantined.
  assertType<RegistrationSnapshot>({
    ...quarantined,
    activeOrigin: undefined,
    execution: undefined,
  });
  // @ts-expect-error An absent Core installation cannot supply a committed Artifact origin.
  assertType<RegistrationSnapshot>({ ...selected, execution: undefined });
  // @ts-expect-error Removed identities are absent from the current registration snapshot.
  assertType<RegistrationSnapshot>({ ...snapshot, status: 'removed' });
  // @ts-expect-error A pending identity is not committed execution.
  assertType<RegistrationSnapshot>({ ...snapshot, execution: 'pending' });
  // @ts-expect-error A removed identity is not committed execution.
  assertType<RegistrationSnapshot>({ ...snapshot, execution: 'removed' });
}
void inspectRegistrationSnapshot;

function verifyFrozenOutputMembers(platform: Platform<URL>, replacement: never) {
  // @ts-expect-error Catalog operations belong to a frozen facade.
  platform.catalog.get = replacement;
  // @ts-expect-error Platform operations belong to a frozen facade.
  platform.select = replacement;
}
void verifyFrozenOutputMembers;
