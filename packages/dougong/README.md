# dougong

The TypeScript plugin composition kernel. This package owns contracts, declarations, immutable plans, execution, resource lifetimes and diagnostic projections.

Read the [upgrade guide](https://tangerg.github.io/dougong/en/guide/upgrading) for migration steps and release notes for your target version.

<!-- #region quickstart -->

```ts
import { createHost, definePlugin } from "dougong";
import { service } from "dougong/contracts";

const GREETER = service<{ greet(name: string): string }>("application/greeter");
const greeter = definePlugin({
  name: "application.greeter",
  provides: { greeter: GREETER },
  setup() {
    return { greeter: { greet: (name) => `Hello, ${name}` } };
  },
});
const host = createHost({ name: "application" });
const initial = host.change();
initial.install("greeter", { plugin: greeter });
await host.apply(await host.plan(initial));
await host.start();
const message = host.useSync(GREETER, (service) => service.greet("Dougong"));
await host[Symbol.asyncDispose]();
```

<!-- #endregion quickstart -->

Use `host.change()`, `host.plan(change)` and `host.apply(plan)` for changes. Use `host.useSync` for a synchronous Service call and `host.use` when the callback may return a Promise. Borrow executable contributions with `ContributionView.use`. A retained contribution exposes its publication as `row.entry` and its borrowed value as `row.value`. Standard resources belong to `context.lifetime`. `observe(lifetime, readable, observer)` rebuilds resources each time a value changes. Declared dependencies live under `context.dependencies`.

`host.diagnostics` reports commits and status. `host.instances` reports the resources each Instance still holds. Read either with `get()` and observe it with `subscribe()`. Successful transitions resolve with the state revision and affected installations; failures reject. Cleanup failure retains dependent resources while releasing independently safe branches. It quarantines the whole Host permanently: creating a replacement does not dispose old resources. Follow the [quarantine procedure](https://tangerg.github.io/dougong/en/guide/transactions#quarantine) before takeover.

Import `service`, `optional`, `extensionPoint`, `event` and their contract types from `dougong/contracts`. A module that declares only contracts can use TypeScript with `lib: ["ES2022"]` and `types: []`. The execution API uses Dougong’s `CancellationSignal` and standard disposal protocols. Connect native I/O in application code. See [runtime requirements](https://tangerg.github.io/dougong/en/guide/getting-started#runtime-requirements).

`dougong/advanced` exports snapshot publishing, serial queues and record normalization for adapters. Optional delivery and reactivity live in `@dougongjs/platform` and `@dougongjs/reactive`.

[API documentation](https://tangerg.github.io/dougong/en/reference/core-api) · [Architecture](https://tangerg.github.io/dougong/en/reference/architecture)
