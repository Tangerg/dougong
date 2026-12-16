# dougong

The TypeScript plugin composition kernel. This package owns contracts, declarations, immutable plans, execution, resource lifetimes and diagnostic projections.

Read the [upgrade guide](https://tangerg.github.io/dougong/en/guide/upgrading) for migration steps and release notes for your target version.

<!-- #region quickstart -->

```ts
import { asyncDisposeSymbol, createHost, definePlugin } from "dougong";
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
await host[asyncDisposeSymbol]();
```

<!-- #endregion quickstart -->

Use `host.change()`, `host.plan(change)` and `host.apply(plan)` for changes. Use `host.useSync` for a synchronous Service call and `host.use` when the callback may return a Promise. Borrow executable contributions with `ContributionView.use`. A retained contribution exposes its publication as `row.entry` and its borrowed value as `row.value`. Standard resources belong to `context.lifetime`. Declared dependencies live under `context.dependencies`.

Read and observe execution through `host.diagnostics.get()` and `host.diagnostics.subscribe()`. Successful transitions resolve with the state revision and affected installations; failures reject. Cleanup failure retains dependent resources while releasing independently safe branches. It quarantines the whole Host permanently: creating a replacement does not dispose old resources. Follow the [quarantine procedure](https://tangerg.github.io/dougong/en/guide/transactions#quarantine) before takeover.

Import `service`, `optional`, `extensionPoint`, `event` and their contract types from `dougong/contracts`. A module that declares only contracts can use TypeScript with `lib: ["ES2022"]` and `types: []`. The execution API uses Dougong’s `CancellationSignal` and standard disposal protocols. Connect native I/O in application code. See [runtime requirements](https://tangerg.github.io/dougong/en/guide/getting-started#runtime-requirements).

`dougong/advanced` exports snapshot publishing, serial queues and record normalization for adapters. Optional delivery and reactivity live in `@dougongjs/platform` and `@dougongjs/reactive`.

ESM; Node.js `^24.22.0 || >=26.10.0`, Chrome ≥ 119, Edge ≥ 119, Firefox ≥ 124, Safari ≥ 17.4.

[API documentation](https://tangerg.github.io/dougong/en/reference/core-api) · [Architecture](https://tangerg.github.io/dougong/en/reference/architecture)
