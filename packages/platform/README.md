# @dougongjs/platform

External artifact selection, admission and lazy activation compiled into Dougong plans.

Read the [upgrade guide](https://tangerg.github.io/dougong/en/guide/upgrading) for migration steps and release notes for your target version.

Platform owns available artifacts and the user's selected targets. Dougong owns committed
installations, their source information, running generations and resources. Platform uses
only the public `dougong` and `dougong/advanced` protocols.

## A complete lifecycle

```ts
import { asyncDisposeSymbol, createHost, definePlugin, service } from "dougong";
import { createPlatform, memoryLoader } from "@dougongjs/platform";

const COUNTER = service<{ value: number }>("example/counter");
const counter = definePlugin({
  name: "example.counter",
  provides: { counter: COUNTER },
  setup() {
    return { counter: { value: 1 } };
  },
});
const host = createHost();
try {
  await host.start();
  const platform = createPlatform({
    id: "extensions",
    host,
    apiVersion: "1.0.0",
    load: memoryLoader([["counter-v1", counter]]),
  });
  try {
    const artifact = platform.catalog.add({
      revision: "counter-build-1",
      manifest: { name: counter.name, version: "1.0.0" },
      reference: "counter-v1",
    });
    const [registration] = await platform.select([artifact]);

    const preview = platform.preview([registration]);
    if (preview.blockers.length === 0) {
      await platform.activate([registration]);
    }

    console.log(await host.use(COUNTER, counter => counter.value));
  } finally {
    await platform[asyncDisposeSymbol]();
  }
} finally {
  await host[asyncDisposeSymbol]();
}
```

`select` accepts a complete batch of targets without loading or running code. It captures
the input when submitted and checks every Artifact's Catalog identity, availability and
unique name again when admitted. Invalid batches change no selections. The returned frozen
Registration array preserves input order, and all selections are visible before observers
or cancellation callbacks run. An empty batch changes nothing; omitted Registrations remain
selected until explicitly removed. `activate` loads the complete
selected dependency closure and submits one Core plan. `preview("startup")` previews and `activate("startup")` activates all
matching roots in the same way. Module loading and configuration validation remain explicit
deferred checks in the metadata-only preview.

The example disposes Platform before Host using the exported disposal key across supported runtimes.
`await using` additionally requires a compatible runtime or compiler and the disposal symbols
expected by its helpers. Exporting a disposal key does not install global `Symbol` properties.

## Availability, selection and committed source

| Fact | Owner | Public projection |
| --- | --- | --- |
| Available artifact revisions | Catalog | `catalog.get(name, revision)` and `catalog.list()` |
| Selected target | Registration | `registration.selectedArtifact`, `registration.snapshot?.selectionRevision` |
| Committed implementation source | Core Engine | `registration.snapshot?.activeOrigin` |
| Execution generation | Core Engine | `installation.status` and Host inspection |
| Last activation failure | Registration | `registration.snapshot?.error` |

An artifact revision cannot be reused within its Catalog, even after removal. Removing an
available artifact does not remove selected or committed source data. A URL or loader
reference is a location, not a verified content digest. The selected Loader owns reference
resolution and any integrity guarantees it advertises.

Use `platform.registrations()` to enumerate the current Registration handles for commands.
The frozen array captures membership at the time of the call; removed handles never acquire
authority over later selections. Read `registration.snapshot` for the same frozen object as
`platform.diagnostics.get().registrations[registration.name]`. Both return `undefined` after removal.
Artifact and Registration handles are issued by their Catalog and Platform. Their nominal
types reject ordinary object construction; runtime identity checks still enforce ownership
by the current instance. Platform snapshots materialize when read or observed, retain
identity when unchanged and do not notify observers for unrelated Core activity.

Module caching follows Artifact reachability. A withdrawn Artifact which is no longer selected
or otherwise retained does not pin its loaded plugin for the lifetime of the Platform.

Configuration uses Dougong's captured data protocol. Mutating the caller's input after `catalog.add`
cannot change a later activation. Functions and resource instances belong in Service
contracts, not configuration.

To update, add a new revision, select it, then activate the stable Registration. If setup
fails and Core restores the previous graph, `selectedArtifact` remains the new target while
`registration.snapshot?.activeOrigin` identifies the restored source. The failed target is not silently discarded.
A blocked dependency closure records its failure on the affected selections. Preview only reports the blockers.
A stopped Host can contain committed installations; `snapshot.activeOrigin` does not imply that their
Instances are currently running.

Registration keeps the Installation handle it created. It projects that handle only while
Core still recognizes the same committed identity. On that Installation, reuse requires
both the declared revision and the normalized Manifest to agree with the selection. An
externally changed Manifest with the same revision still needs an update. A matching ID or copied origin data cannot
make it adopt another installation. Platforms that collide on an installation ID receive
Core's normal conflict error; removing either Registration cannot remove the other's identity.

Artifact configuration supplies installation or update input. A configuration-only change through
Core leaves the origin intact, so reactivating the same Artifact reuses the Installation without
resetting its current configuration. Add and select a new Artifact revision to deliver a new
configuration; Platform does not own a second runtime configuration to reconcile against Core.

## Atomic deployment changes

```ts
const preview = platform.preview([nextProvider, nextConsumer], {
  remove: [obsoleteProvider],
});

await platform.activate([nextProvider, nextConsumer], {
  remove: [obsoleteProvider],
  signal: controller.signal,
});
```

The final artifact dependency graph is validated before loading. Core receives removals,
updates and additions in one ChangeSet, so a provider can be replaced by a different
installation without an intermediate duplicate or missing binding. A removal on its own passes no
activation roots: `platform.activate([], { remove: [obsoleteProvider] })`.

Concurrent activations share module loading but do not share a caller's cancellation.
Cancelling one waiter cannot cancel a load another waiter still needs. Every operation
captures each involved Registration's selection revision. A late result from an older
selection cannot install itself. Concurrent loads and activations admitted before a final handoff keep their place. While final
configuration validation, authorization, Core application, or disposal cleanup is executing,
a newly requested select or activate rejects with [`PLATFORM_BUSY`](../../docs/en/reference/errors.md).
Disposal cancels unfinished validation and authorization. During Core application or release it rejects with [`PLATFORM_BUSY`](../../docs/en/reference/errors.md).
This avoids waiting for the user callback that made the request. Wait until the outer
operation finishes before issuing another command. Cancellation callbacks can read the complete
new selection, removal batch or disposal phase through handles and diagnostics. Preview and reads remain available
while the Platform is active. A loader must not recursively wait for its own module result.

Cancellation before the Core handoff ends the caller's wait, even for a validator or
authorizer that never settles. A late preparation cannot submit its Plan or overwrite
the selected Registration's last failure. After Core handoff, the caller's signal continues
into `host.apply(plan, signal)`. Core cancels preparation and owns cleanup, actual settlement,
restoration and quarantine; Platform reports that outcome, including cleanup failures.
Once publication commits, late cancellation cannot rewrite success. Dynamic import side
effects are outside Core rollback.

## Admission

```ts
import type { Authorizer } from "@dougongjs/platform";

const authorize: Authorizer = ({ origin, operation }, signal) => {
  signal.throwIfAborted();
  policy.check({
    name: origin.manifest.name,
    revision: origin.revision,
    permissions: origin.manifest.permissions,
    operation,
  });
};
```

Admission receives the Catalog origin and either `load` or `activate`.
An Authorizer approves by returning or resolving with `undefined`. To deny, throw or reject.
If an existing JavaScript policy returns a boolean, change its false branch to throw and
let its true branch return normally. Any non-undefined result is a policy protocol error.
`allowPermissions` creates a policy with a fixed list of granted permission names. The default policy grants none. Loading checks happen after dependency waits and immediately before the
Loader is entered. For a running Host, Platform authorizes each of its Installations in
`plan.report.preparations` using the candidate origin captured by Core. For a stopped Host,
it authorizes staged installations and replacements in operation order. A missing or invalid
origin, an incompatible API range or a denial rejects the whole change before setup. Include the affected Registration in the activation to restore its selected Artifact.
These checks cover the forward deployment. Once Core starts applying the plan, failed setup can
reconstruct the previously committed revisions during rollback, using their prior admission.
Direct Host commands and commands from other Platforms also operate outside this admission hook.

Admission authorizes an attempt. It does not sandbox admitted code or revoke already-started
same-realm JavaScript. `importPlugin` preserves native import caching and does not claim
transitive hot module replacement or cancellation of module evaluation. Use a Loader backed by a real execution
boundary when stronger execution controls are required.

`importPlugin` implements `Loader<string>` and rejects `URL` objects at runtime. Capture a
module specifier with `new URL("./plugin.js", import.meta.url).href` when declaring the Artifact,
before selection or asynchronous admission. A changed target requires a new Artifact revision;
mutating the original URL cannot change the captured string. A new revision does not bypass
native module caching for the same specifier.

Other `Loader<Reference>` implementations may intentionally use opaque object identities.
Platform preserves those identities without deep-cloning them. Their meaning, stable mapping to
artifacts and integrity guarantees remain the corresponding Loader's responsibility.

## Placement and diagnostics

`PlatformOptions.group` can place installations in a committed Group owned by `host`.
Group remains an installation-ownership boundary. Platform checks the Host and Group before
and after load admission. A quarantined Host or a removed Group cannot start module evaluation.
A Registration without a committed Installation can still be removed as metadata. Removal or
Platform disposal that must release committed Installations requires a Core Plan, which a
quarantined Host rejects; Platform retains those ownership obligations.

`platform.diagnostics` follows the Core snapshot protocol. Its reads synchronize against the
current Host snapshot, so an earlier Host observer also sees the current committed source.
Platform sends observer failures to `host.reportError`. Configure `onError` on the Host to
receive failures from all its Platforms. If that callback throws or rejects, the Host log
receives an `AggregateError` containing both failures. The committed result stays available.
Terminal Registration handles and diagnostic views detach from live Host and Loader capabilities.

A failed Core cleanup keeps the Platform's installation ownership and exposes the quarantined
execution state. Core quarantine is terminal for the whole Host. Retrying activation or
recreating Platform cannot restore it, and creating a new Host does not release old resources.
Follow the [Core quarantine procedure](https://tangerg.github.io/dougong/en/guide/transactions#quarantine)
to handle the old execution boundary before a replacement takes over.
