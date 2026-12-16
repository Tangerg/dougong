# @dougongjs/platform

Deliver plugins to a Dougong Host. A Catalog stores available Artifact revisions, a Registration records the selected revision, and the Host commits installations. [Upgrade guide](https://tangerg.github.io/dougong/en/guide/upgrading)

## Deliver a plugin

```ts
import { asyncDisposeSymbol, createHost, definePlugin } from "dougong";
import { service } from "dougong/contracts";
import { createPlatform, memoryLoader } from "@dougongjs/platform";

const COUNTER = service<{ value: number }>("example/counter");
const counter = definePlugin({
  name: "example.counter",
  provides: { counter: COUNTER },
  setup: () => ({ counter: { value: 1 } }),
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
    await platform.activate([registration]);
    console.log(await host.use(COUNTER, (service) => service.value));
  } finally {
    await platform[asyncDisposeSymbol]();
  }
} finally {
  await host[asyncDisposeSymbol]();
}
```

To deliver an update, add a new Artifact revision and select it. `registration.selectedArtifact` shows the choice. `registration.snapshot?.activeOrigin` shows what Core actually committed. If a replacement fails and Core restores the previous installation, the two can identify different revisions.

## Activation and removal

- Submit related targets in one `platform.select(artifacts)` call. Use `platform.preview(target)` to inspect dependency blockers. Activation loads and authorizes plugins and validates configuration. A running Host prepares instances before committing. A stopped Host runs setup on its next start.
- `platform.activate(target, { remove, signal })` combines additions, updates and removals in one Core Plan. Use `platform.activate([], { remove: [obsolete] })` for removal alone. Withdrawing an Artifact from the Catalog only removes it from discovery.
- For ES modules, supply `load: importPlugin` and a string module specifier. For fixed grants, supply `authorize: allowPermissions(grants)`. A custom authorizer receives the Artifact origin and the `load` or `activate` phase. Return `undefined` to approve or throw to deny. Applications running untrusted code must supply an isolated executor. [Plugin delivery guide](https://tangerg.github.io/dougong/en/guide/platform)
- Dispose the Platform before its Host. If Core quarantines the Host, inspect its outstanding resources before allowing a replacement to take over. [Quarantine procedure](https://tangerg.github.io/dougong/en/guide/transactions#quarantine)

See the [Platform specification](https://tangerg.github.io/dougong/en/reference/platform) for selection identity, cancellation, diagnostics and error handling.
