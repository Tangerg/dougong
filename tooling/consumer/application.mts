import {
  createHost,
  DougongError,
  definePlugin,
  extensionPoint,
  describePlugin,
  service,
  isRestoredCancellation,
  type AnyPlugin,
  type ChangeSet,
  type Installation,
  type InstallationDeclaration,
  type PluginAuthoring,
  type PluginContext,
  type Provisions,
  type Requirements,
  type ChildLifetime,
  type LifetimeContext,
  type PlanReport,
} from "dougong";
import {
  captureDataArray,
  capturePluginDeclaration,
  SerialQueue,
  waitForResult,
} from "dougong/advanced";
import { bridge, computed } from "@dougongjs/reactive";
import type * as Reactive from "@dougongjs/reactive";
import { createPlatform, memoryLoader } from "@dougongjs/platform";
import { verifyObservationBoundary } from "./observation-boundary.mjs";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function stage<Plugin extends AnyPlugin>(
  change: ChangeSet,
  id: string,
  declaration: InstallationDeclaration<Plugin>,
): Installation<Plugin> {
  return change.install(id, declaration);
}

const cancellation = new Error("packed caller cancelled");
assert(
  isRestoredCancellation(
    AbortSignal.abort(cancellation),
    new DougongError("TRANSITION_FAILED", "startup cancelled", {
      cause: cancellation,
      details: { outcome: "restored" },
    }),
  ),
  "Packed cancellation classifier lost restored transaction evidence",
);

const GREETING = service<{ greet(name: string): string }>("consumer/greeting");
const ACTIONS = extensionPoint<() => string>("consumer/actions");
const REMOTE = service<{ value: string }>("consumer/remote");
let owner!: LifetimeContext;
let child!: ChildLifetime;
let released = 0;
let setups = 0;
function defineLabeledPlugin<Requires extends Requirements = {}, Provides extends Provisions = {}>(
  declaration: Pick<PluginAuthoring<void, Requires, Provides>, "name" | "requires" | "provides"> & {
    readonly setup: (
      context: PluginContext<NoInfer<Requires>> & { readonly label: string },
    ) => ReturnType<PluginAuthoring<void, Requires, NoInfer<Provides>>["setup"]>;
  },
): AnyPlugin {
  return capturePluginDeclaration({
    ...declaration,
    setup: (context: PluginContext<Requires>) =>
      declaration.setup({ ...context, label: "consumer" }),
  });
}

const greeting = defineLabeledPlugin({
  name: "consumer.greeting",
  provides: { greeting: GREETING },
  setup({ lifetime, contributions, metadata, logger, label }) {
    assert(label === "consumer", "Packed authoring context lost its adapter's value");
    assert(
      metadata.installationId === "greeting" && typeof logger.debug === "function",
      "Packed Plugin context omitted its execution metadata or logger",
    );
    child = lifetime.child("consumer-work");
    contributions.add(ACTIONS, "hello", () => "hello", child);
    setups++;
    owner = lifetime;
    lifetime.use({
      [Symbol.dispose]() {
        released++;
      },
    });
    return { greeting: { greet: (name) => `Hello, ${name}` } };
  },
});
const description = describePlugin(greeting);
assert(
  description.name === greeting.name && description.configuration.status === "schemaAbsent",
  "Packed declaration description differs",
);
assert(
  description.provides[0]?.id === GREETING.id && setups === 0,
  "Description executed setup or lost capability identity",
);
assert(
  JSON.stringify(description).includes("consumer/greeting"),
  "Description is not serializable data",
);
const host = createHost();
const initial = host.change();
stage(initial, "greeting", { plugin: greeting });
await host.apply(await host.plan(initial));
await host.start();
assert(!(Symbol.asyncDispose in owner), "Plugin root can bypass Engine shutdown");
const actions = host.contributions(ACTIONS);
const ids: readonly string[] = actions.get();
assert(
  Object.isFrozen(ids) && ids.length === 1,
  "Contribution discovery must enumerate frozen IDs",
);
assert(
  (await actions.use(ids[0], (run) => run())) === "hello",
  "Cannot borrow a listed contribution",
);
let childReleases = 0;
const connection = {
  name: "connection",
  [Symbol.dispose]() {
    childReleases++;
  },
};
const acquired = await child.acquire(() => connection);
assert(
  acquired === connection,
  "Acquisition delivered a different resource than the owner adopted",
);
await child[Symbol.asyncDispose]();
assert(actions.get().length === 0, "Closing the child must withdraw its contribution");
assert(childReleases === 1, "Acquired resource did not follow its child Lifetime");
assert(
  (await host.use(GREETING, (value) => value.greet("consumer"))) === "Hello, consumer",
  "Packed core cannot provide a borrowed service",
);

const separateCopy = (await import(
  new URL("../node_modules/@fixture/reactive-copy/dist/index.js", import.meta.url).href
)) as typeof Reactive;
const foreign = separateCopy.signal(2);
const local = bridge(owner, foreign);
const doubled = computed(() => local.get() * 2);
assert(doubled.get() === 4, "Initial bridge value differs");
foreign.set(3);
assert(
  doubled.get() === 6,
  "Separate installed reactive copies do not interoperate through bridge",
);

const remote = definePlugin({
  name: "consumer.remote",
  requires: { greeting: GREETING },
  provides: { remote: REMOTE },
  setup({ dependencies }) {
    return { remote: { value: dependencies.greeting.greet("remote") } };
  },
});
const nextRemote = definePlugin({
  name: remote.name,
  provides: { remote: REMOTE },
  setup: () => ({ remote: { value: "replacement" } }),
});
const platform = createPlatform({
  id: "consumer-delivery",
  host,
  apiVersion: "1.0.0",
  load: memoryLoader<string>([
    ["module", remote],
    ["next", nextRemote],
  ]),
});
const [selected] = await platform.select([
  platform.catalog.add({
    revision: "remote-content-1",
    manifest: { name: remote.name, version: "1.0.0" },
    reference: "module",
  }),
]);
const selection = captureDataArray([selected], "Registrations");
assert(
  selection[0] === selected && Object.isFrozen(selection),
  "Data snapshot changed handle identity",
);
const selectedOrigin = selected.selectedArtifact.origin;
assert(
  platform.preview(selection).selections[0]?.origin === selectedOrigin,
  "Packed preview lost the Catalog origin",
);
await platform.activate([selected]);
assert(
  (await host.use(REMOTE, (value) => value.value)) === "Hello, remote",
  "Packed Platform activation did not use the packed core",
);
assert(
  selected.snapshot?.activeOrigin === selectedOrigin &&
    selected.installation?.origin === selectedOrigin,
  "Execution origin did not commit",
);

assert(
  JSON.parse(JSON.stringify(platform.diagnostics.get())).registrations[selected.name]?.name ===
    selected.name && platform.catalog.list().includes(selected.selectedArtifact),
  "Packed Platform collections lost the selected artifact or its diagnostic entry",
);
const registrationSnapshots = platform.diagnostics.get().registrations;
const missing: (typeof registrationSnapshots)[string] = undefined;
assert(
  registrationSnapshots["not-selected"] === missing,
  "A missing diagnostic name must yield undefined",
);
assert(platform.registrations()[0] === selected, "Registration enumeration lost selected identity");
// Selection belongs to Platform. An outstanding Core borrow must keep its committed origin and value together.
const next = platform.catalog.add({
  revision: "remote-content-2",
  manifest: { name: remote.name, version: "2.0.0" },
  reference: "next",
});
const held = Promise.withResolvers<void>();
const using = host.use(REMOTE, async (value) => {
  await held.promise;
  return value.value;
});
try {
  assert(
    (await platform.select([next]))[0] === selected,
    "Reselection changed registration identity",
  );
  const [attempt] = await Promise.allSettled([platform.activate([selected])]);
  assert(
    attempt.status === "rejected" &&
      attempt.reason instanceof DougongError &&
      attempt.reason.code === "HOST_BUSY",
    "Platform replaced a borrowed Core generation",
  );
  assert(
    selected.snapshot?.activeOrigin?.revision === "remote-content-1",
    "Rejected activation advanced active origin",
  );
} finally {
  held.resolve();
}
assert((await using) === "Hello, remote", "Rejected replacement changed a borrowed instance");
await platform.activate([selected]);
const currentOrigin = () => selected.snapshot?.activeOrigin?.revision;
assert(
  currentOrigin() === next.origin.revision &&
    (await host.use(REMOTE, (value) => value.value)) === "replacement",
  "Committed service and delivery origin diverged",
);
const change = host.change();
assert(!("take" in change), "Internal draft control escaped the Host");
const probeInputs: (string | undefined)[] = [];
const probe = definePlugin<string | undefined>({
  name: "consumer.probe",
  setup(_context, input) {
    probeInputs.push(input);
  },
});
const probeInstallation = stage(change, "probe", {
  plugin: probe,
  origin: { kind: "fixture", revision: "probe-1" },
});
const plan = await host.plan(change);
const report: PlanReport = plan.report;
assert(!("blockers" in report), "An executable Plan exposes a permanent empty blocker list");
assert(!("intent" in report), "An explicit change Plan exposes a constant transition intent");
assert(report.baseStateRevision === host.diagnostics.get().stateRevision, "Plan baseline differs");
assert(
  report.bindings.before.length === report.bindings.after.length,
  "Unchanged bindings were not projected before and after",
);
assert(
  report.candidates.action === "prepare" &&
    report.candidates.installations.some(
      ({ id, origin }) => id === "probe" && origin?.revision === "probe-1",
    ),
  "Preparation order omitted the affected installation",
);
assert(
  report.impact.some((entry) => entry.installation === "probe" && entry.kind === "installed"),
  "Plan omitted the installed probe",
);
const operation = report.operations.find((item) => item.kind === "install" && item.id === "probe");
assert(
  operation &&
    "after" in operation &&
    operation.after?.plugin.name === probe.name &&
    operation.after.origin?.revision === "probe-1",
  "Plan declaration provenance is not reviewable",
);
assert(
  JSON.parse(JSON.stringify(report)).operations[0]?.after?.origin?.revision === "probe-1",
  "Plan report serialization omitted the proposed declaration",
);
const applied = await host.apply(plan);
assert(
  applied.stateRevision === host.stateRevision && applied.affectedInstallations.includes("probe"),
  "Packed apply result omitted committed revision or affected installations",
);
assert(!("outcome" in applied), "Constant success tag escaped the packed API");
const configure = host.change();
configure.configure(probeInstallation, "configured");
await host.apply(await host.plan(configure));
assert(probeInstallation.origin?.revision === "probe-1", "Configuration changed the Plugin origin");
const replace = host.change();
replace.replace(probeInstallation, { plugin: probe });
await host.apply(await host.plan(replace));
assert(
  probeInstallation.origin === undefined &&
    probeInputs.length === 3 &&
    probeInputs[0] === undefined &&
    probeInputs[1] === "configured" &&
    probeInputs[2] === undefined,
  "Replacement inherited a previous declaration",
);
const request = new AbortController();
const pendingResult = Promise.withResolvers<string>();
const entered = Promise.withResolvers<AbortSignal>();
const waiting = waitForResult(request.signal, (signal) => {
  entered.resolve(signal);
  return pendingResult.promise;
});
const adapterSignal = await entered.promise;
request.abort("retired");
assert(
  adapterSignal !== request.signal &&
    adapterSignal.aborted &&
    adapterSignal.reason.name === "AbortError",
  "External work received the private cancellation reason",
);
assert(
  (await waiting.catch((reason: unknown) => reason)) === "retired",
  "Wait lost its cancellation reason",
);
pendingResult.reject(new Error("late result"));
assert((await new SerialQueue().run(() => 7)) === 7, "Advanced entrypoint is not executable");
await platform[Symbol.asyncDispose]();
await host[Symbol.asyncDispose]();
assert(released === 1, "Packed resource protocol failed to release exactly once");
assert(
  !("install" in host) && !("get" in host) && !("dispose" in host) && !("inspect" in host),
  "Retired Host mutation or disposal aliases escaped",
);
await verifyObservationBoundary();
console.log(
  "Packed consumer OK: ESM, declarations, plans, resources, Platform and separate reactive copies",
);
