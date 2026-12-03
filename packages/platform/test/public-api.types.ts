import { z } from "zod";
import { expectTypeOf } from "vitest";
import {
  createHost,
  definePlugin,
  type HostOptions,
  type InstallationOptions,
  type InstallationSnapshot,
  type ErrorSnapshot,
} from "dougong";
import {
  createPlatform,
  defineManifest,
  importPlugin,
  memoryLoader,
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
} from "@dougongjs/platform";

// @ts-expect-error Denials must throw or reject so a false result cannot open admission.
const invalidPolicy: Authorizer = () => false;
void invalidPolicy;

const policy = {
  allowed: true,
  check(this: { allowed: boolean }) {
    if (!this.allowed) throw new Error("Admission denied");
  },
};
// @ts-expect-error An unbound method cannot require a receiver.
const unbound: Authorizer = policy.check;
const bound: Authorizer = policy.check.bind(policy);
void unbound;
void bound;

expectTypeOf<PlatformSnapshot["registrations"][string]>().toEqualTypeOf<
  RegistrationSnapshot | undefined
>();

expectTypeOf<ActivationBlocker["code"]>().toEqualTypeOf<
  | "REGISTRATION_DEPENDENCY_MISSING"
  | "REGISTRATION_DEPENDENCY_INCOMPATIBLE"
  | "REGISTRATION_DEPENDENCY_INACTIVE"
  | "REGISTRATION_CYCLE"
>();
// @ts-expect-error Module loading is deferred beyond the metadata preview.
const loadingBlocker: ActivationBlocker["code"] = "MODULE_LOAD_FAILED";
// @ts-expect-error Module validation is deferred beyond the metadata preview.
const validationBlocker: ActivationBlocker["code"] = "MODULE_INVALID";
// @ts-expect-error Permission admission is deferred beyond the metadata preview.
const permissionBlocker: ActivationBlocker["code"] = "PERMISSION_DENIED";
// @ts-expect-error Command admission failures are not delivery dependency blockers.
const busyBlocker: ActivationBlocker["code"] = "PLATFORM_BUSY";
void [loadingBlocker, validationBlocker, permissionBlocker, busyBlocker];

const plugin = definePlugin({ name: "types", setup() {} });
// @ts-expect-error memoryLoader takes declarations produced by Core.
memoryLoader([["module", { default: plugin }]]);
const platform = createPlatform({
  id: "types",
  host: createHost(),
  apiVersion: "1.0.0",
  load: memoryLoader([["module", plugin]]),
  async onError() {},
});
expectTypeOf<NonNullable<PlatformOptions<unknown>["onError"]>>().toEqualTypeOf<
  NonNullable<HostOptions["onError"]>
>();

const declaration = {
  name: plugin.name,
  version: "1.0.0",
  activation: ["startup"],
  permissions: ["read"],
} as const;
const manifest: ManifestInput = defineManifest(declaration);
expectTypeOf<ManifestInput["dependencies"]>().toEqualTypeOf<
  Readonly<Record<string, string>> | undefined
>();

const artifact: Artifact<string> = platform.catalog.add({
  revision: "release-1",
  manifest,
  reference: "module",
});

const registrations: Promise<readonly [Registration<string>]> = platform.select([artifact]);
void registrations;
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
    selectionRevision: registration.selectionRevision,
    activeOrigin: registration.activeOrigin,
    installation: registration.installation,
    status: registration.status,
    error: registration.error,
  } satisfies Readonly<Registration<string>>;
  // @ts-expect-error Even every public field together does not identify the issued Registration.
  platform.activate([fields]);
}
void verifyRegistrationIdentity;

const importReference = new URL("data:text/javascript,export default 42");
importPlugin(importReference.href, new AbortController().signal);
// @ts-expect-error Import references must capture their string value before deferred loading.
importPlugin(importReference, new AbortController().signal);
const importPlatform = createPlatform({
  id: "import-types",
  host: createHost(),
  apiVersion: "1.0.0",
  load: importPlugin,
});
const importArtifact = importPlatform.catalog.add({
  revision: "import-release-1",
  manifest,
  reference: importReference.href,
});
expectTypeOf(importArtifact).toEqualTypeOf<Artifact<string>>();
importPlatform.catalog.add({
  revision: "import-release-2",
  manifest,
  // @ts-expect-error Catalog must not infer a mutable URL reference from importPlugin.
  reference: importReference,
});

// @ts-expect-error A string Loader cannot accept arbitrary reference values.
const unsafePlatform: Platform<unknown> = platform;
void unsafePlatform;

platform.catalog.add({
  revision: "bad",
  manifest: { name: "types", version: "1.0.0" },
  // @ts-expect-error Catalog references must match the selected Loader.
  reference: 42,
});

// @ts-expect-error Artifact revisions are immutable and required.
platform.catalog.add({ manifest: { name: "types", version: "1.0.0" }, reference: "module" });

// @ts-expect-error Selection is distinct from activation; ambiguous updates no longer exist.
platform.register(artifact);

// @ts-expect-error The standard asynchronous release protocol is the only disposal entry.
platform.dispose();

async function usePlatform() {
  await using owned = createPlatform({
    id: "scope",
    host: createHost(),
    apiVersion: "1.0.0",
    load: memoryLoader<string>([]),
  });
  const [selected] = await owned.select([
    owned.catalog.add({
      revision: "r1",
      manifest: { name: "scope", version: "1.0.0" },
      reference: "module",
    }),
  ]);
  owned.preview([selected], { remove: [] });
  await owned.activate([selected], { signal: new AbortController().signal, remove: [] });
  // @ts-expect-error Removal is an activation option, not a second command.
  void owned.remove;
}

void usePlatform;

const defaultSchema = z.number().default(42);
const optionalSchema = z.string().optional();
const transformSchema = z.string().transform(Number);
const defaulted = definePlugin({
  name: "initial.defaulted",
  configuration: defaultSchema,
  setup(_context, value) {
    expectTypeOf(value).toEqualTypeOf<z.output<typeof defaultSchema>>();
  },
});
const optional = definePlugin({
  name: "initial.optional",
  configuration: optionalSchema,
  setup(_context, value) {
    expectTypeOf(value).toEqualTypeOf<string | undefined>();
  },
});
const transformed = definePlugin({
  name: "initial.transformed",
  configuration: transformSchema,
  setup(_context, value) {
    expectTypeOf(value).toEqualTypeOf<number>();
  },
});

expectTypeOf<InstallationOptions<typeof defaulted>["configuration"]>().toEqualTypeOf<
  z.input<typeof defaultSchema>
>();
expectTypeOf<InstallationOptions<typeof transformed>["configuration"]>().toEqualTypeOf<
  z.input<typeof transformSchema>
>();
const change = createHost().change();
change.install(defaulted, { id: "defaulted" });
change.install(defaulted, { id: "explicit-default", configuration: undefined });
change.install(defaulted, { id: "configured", configuration: 7 });
change.install(optional, { id: "optional" });
change.install(optional, { id: "text", configuration: "text" });
change.install(transformed, { id: "transformed", configuration: "42" });
// @ts-expect-error A default permits omission without accepting a different input type.
change.install(defaulted, { id: "wrong-default", configuration: "42" });
// @ts-expect-error Transform output cannot substitute for the declared input.
change.install(transformed, { id: "wrong-transform", configuration: 42 });
// @ts-expect-error Transform input is required.
change.install(transformed, { id: "missing-transform" });

function inspectRegistrationSnapshot(
  snapshot: RegistrationSnapshot,
  failure: ErrorSnapshot,
  registration: Registration<string>,
) {
  expectTypeOf(snapshot.execution).toEqualTypeOf<InstallationSnapshot["status"] | undefined>();
  if (snapshot.status === "installed") {
    expectTypeOf(snapshot.error).toEqualTypeOf<undefined>();
    expectTypeOf(snapshot.activeOrigin).toEqualTypeOf<ArtifactOrigin>();
    expectTypeOf(snapshot.execution).toEqualTypeOf<
      Exclude<InstallationSnapshot["status"], "quarantined">
    >();
  } else if (snapshot.status === "failed") {
    expectTypeOf(snapshot.error).toEqualTypeOf<ErrorSnapshot>();
  } else if (snapshot.status === "selected") {
    expectTypeOf(snapshot.error).toEqualTypeOf<undefined>();
  } else if (snapshot.status === "quarantined") {
    expectTypeOf(snapshot.execution).toEqualTypeOf<"quarantined">();
    expectTypeOf(snapshot.activeOrigin).toEqualTypeOf<ArtifactOrigin | undefined>();
    expectTypeOf(snapshot.error).toEqualTypeOf<ErrorSnapshot | undefined>();
  } else {
    expectTypeOf(snapshot.error).toEqualTypeOf<ErrorSnapshot | undefined>();
  }
  if (snapshot.execution === "quarantined") {
    expectTypeOf(snapshot.status).toEqualTypeOf<"quarantined">();
  }
  if (snapshot.execution === undefined) {
    expectTypeOf(snapshot.activeOrigin).toEqualTypeOf<undefined>();
  }
  if (registration.status === "failed") {
    expectTypeOf(registration.error).toEqualTypeOf<ErrorSnapshot | undefined>();
  }
  for (const status of ["activating", "removing"] as const) {
    const retained: RegistrationSnapshot = {
      ...snapshot,
      status,
      execution: "running",
      error: failure,
    };
    const clear: RegistrationSnapshot = {
      ...snapshot,
      status,
      execution: "running",
      error: undefined,
    };
    void [retained, clear];
  }
  const activeOrigin: ArtifactOrigin = {
    kind: "artifact",
    platformId: "types",
    revision: artifact.origin.revision,
    manifest: artifact.origin.manifest,
  };
  const installed = {
    ...snapshot,
    activeOrigin,
    status: "installed",
    error: undefined,
  } as const;
  for (const execution of ["stopped", "running", "changing"] as const) {
    const healthy: RegistrationSnapshot = { ...installed, execution };
    void healthy;
  }
  const failed: RegistrationSnapshot = {
    ...snapshot,
    activeOrigin,
    status: "failed",
    execution: "running",
    error: failure,
  };
  const selected: RegistrationSnapshot = {
    ...snapshot,
    activeOrigin,
    status: "selected",
    execution: "running",
    error: undefined,
  };
  const quarantined: RegistrationSnapshot = {
    ...snapshot,
    activeOrigin,
    status: "quarantined",
    execution: "quarantined",
    error: failure,
  };
  const quarantineWithoutOrigin: RegistrationSnapshot = {
    ...quarantined,
    activeOrigin: undefined,
    error: undefined,
  };
  const executionWithoutOrigin: RegistrationSnapshot = { ...selected, activeOrigin: undefined };
  const uncommitted: RegistrationSnapshot = {
    ...selected,
    activeOrigin: undefined,
    execution: undefined,
  };
  void [
    failed,
    selected,
    quarantined,
    quarantineWithoutOrigin,
    executionWithoutOrigin,
    uncommitted,
  ];

  // @ts-expect-error Failed snapshots always carry the recorded failure.
  const missingError: RegistrationSnapshot = { ...failed, error: undefined };
  // @ts-expect-error Healthy selections cannot retain an activation failure.
  const selectedError: RegistrationSnapshot = { ...selected, error: failure };
  // @ts-expect-error An installed selection has no unresolved activation failure.
  const installedError: RegistrationSnapshot = {
    ...installed,
    execution: "running",
    error: failure,
  };
  // @ts-expect-error A matching installed selection always has committed origin data.
  const missingOrigin: RegistrationSnapshot = {
    ...installed,
    execution: "running",
    activeOrigin: undefined,
  };
  // @ts-expect-error A matching installed selection always has committed execution state.
  const missingExecution: RegistrationSnapshot = { ...installed, execution: undefined };
  // @ts-expect-error Quarantined execution has its own Registration status.
  const quarantinedInstallation: RegistrationSnapshot = { ...installed, execution: "quarantined" };
  // @ts-expect-error Quarantined execution cannot retain selected status.
  const quarantinedSelection: RegistrationSnapshot = { ...selected, execution: "quarantined" };
  // @ts-expect-error Quarantined execution takes precedence over a recorded activation failure.
  const quarantinedFailure: RegistrationSnapshot = { ...failed, execution: "quarantined" };
  // @ts-expect-error Quarantined execution takes precedence over an activation operation.
  const quarantinedActivation: RegistrationSnapshot = { ...quarantined, status: "activating" };
  // @ts-expect-error Quarantined execution takes precedence over a removal operation.
  const quarantinedRemoval: RegistrationSnapshot = { ...quarantined, status: "removing" };
  // @ts-expect-error Quarantined status requires a quarantined Core execution.
  const runningQuarantine: RegistrationSnapshot = { ...quarantined, execution: "running" };
  // @ts-expect-error An absent Core execution cannot be quarantined.
  const uncommittedQuarantine: RegistrationSnapshot = {
    ...quarantined,
    activeOrigin: undefined,
    execution: undefined,
  };
  // @ts-expect-error An absent Core installation cannot supply a committed Artifact origin.
  const originWithoutExecution: RegistrationSnapshot = { ...selected, execution: undefined };
  // @ts-expect-error Removed identities are absent from the current registration snapshot.
  const removed: RegistrationSnapshot = { ...snapshot, status: "removed" };
  // @ts-expect-error A pending identity is not committed execution.
  const pendingExecution: RegistrationSnapshot = { ...snapshot, execution: "pending" };
  // @ts-expect-error A removed identity is not committed execution.
  const removedExecution: RegistrationSnapshot = { ...snapshot, execution: "removed" };
  void [
    missingError,
    selectedError,
    installedError,
    missingOrigin,
    missingExecution,
    quarantinedInstallation,
    quarantinedSelection,
    quarantinedFailure,
    quarantinedActivation,
    quarantinedRemoval,
    runningQuarantine,
    uncommittedQuarantine,
    originWithoutExecution,
    removed,
    pendingExecution,
    removedExecution,
  ];
}
void inspectRegistrationSnapshot;

function verifyFrozenOutputMembers(platform: Platform<URL>, replacement: never) {
  // @ts-expect-error Catalog operations belong to a frozen facade.
  platform.catalog.get = replacement;
  // @ts-expect-error Platform operations belong to a frozen facade.
  platform.select = replacement;
}
void verifyFrozenOutputMembers;
