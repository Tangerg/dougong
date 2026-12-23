# Architecture and design rationale

Applications declare, plan and commit plugin changes through a Host. Platform compiles artifact selection and admission into that same execution path. Reactive manages values only and can run independently. `observe` in Core rebuilds plugin resources as those values change. [Package and execution diagrams](https://github.com/Tangerg/dougong/blob/main/engineering/architecture-map.md)

## Who owns each fact

| Fact | Owner | How an application uses it |
| --- | --- | --- |
| Committed installations, bindings, running generations and state revision | Engine | Apply an installation change with `host.apply(plan)` and read it through `host.diagnostics.get()` |
| Authority to execute a Plan | The issuing Host | Keep the original Plan for `apply`. Serialize `plan.report` for inspection |
| Tasks, leases, children and release obligations for one execution | Lifetime | Register work through the plugin context. Return a borrow when finished or release owned resources on shutdown. Inspect them with `host.instances.get()` |
| Publication order and identity within one extension point | ContributionStore | `view.get()` lists the publications. `lease.entry` and `row.entry` identify the one actually borrowed |
| Available Artifact revisions | Catalog | Add, look up or withdraw a particular revision |
| Selected Artifact revision | Registration | Change it through `platform.select` and read `selectedArtifact` |
| Origin of the installed Artifact | Engine's installation commit | Read `registration.snapshot?.activeOrigin` |

When activation of a newly selected revision fails, the Registration can point to the new selection while the installed origin still points to the previous revision. An application can show both what the user selected and what is running.

## How plugins obtain capabilities

Declare Service dependencies in `requires`. During setup, `context.dependencies` contains the provider for that generation. Replacing a provider rebuilds affected consumers, keeping each generation's references stable. Application code borrows a Service with `host.useSync` for a synchronous callback or `host.use` until the result settles. Both share the Engine's admission checks and the Lifetime's foreground holds.

An ExtensionPoint exposes an open collection of contributions. Its reader decides what to select and in what order. An Event broadcasts once and waits for participating listeners. A Group owns installations for placement and removal. The application sets admission policy and supplies an isolated execution boundary for untrusted code. [Core concepts](../guide/concepts.md) · [Plugin delivery](../guide/platform.md)

## When a change becomes visible

Planning captures declarations and configuration, validates dependencies and determines impact and order. Execution checks the issuing Host, base revision and consumption state. A foreground borrow on an affected generation rejects the change before execution effects. The Plan can be retried at the same revision. [Busy errors](./errors.md)

A running Host prepares every candidate in dependency order before publishing Service bindings, listeners, contributions and installation origins together. If preparation fails, it cleans up candidates and rebuilds affected generations from previous declarations and validated configuration. The application owns external effects such as network requests and file writes. A stopped Host commits declarations and runs setup on its next start. [Transactions](../guide/transactions.md)

## Shutdown and quarantine {#quarantine}

Shutdown follows the actual bindings of running generations. A consumer can still need its provider during cleanup, so the provider remains until its consumer exits safely. Independent branches can continue to release. A timeout ends the wait and underlying work may still be running. [Lifetime and resources](../guide/lifetime.md)

If release or restoration fails and Engine can no longer guarantee a consistent graph, the entire Host enters the terminal `quarantined` state. Diagnostics continue to record late progress and outstanding obligations. Before handing ownership to a replacement Host, the application must establish that shared files, connections and other external resources are available. [Handling quarantine](../guide/transactions.md#quarantine)
