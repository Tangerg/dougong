# Runnable examples

```sh
pnpm examples
pnpm examples:benchmark
```

All examples live in root-level `examples/src` and consume public package entrypoints. The benchmark compares startup for independent plugins and a dependency chain, then measures start, stop and Platform activation for 2000 independent plugins. It also times registering one listener in each of 4000 child Lifetimes and reading a computed value with 2000 inputs after each of 20000 unrelated writes. Each run checks event delivery and computed results. Use the timings to compare revisions.

## Stage 1 · Atoms {#stage-1}

- [01 · Service and stable borrowing](https://github.com/Tangerg/dougong/blob/main/examples/src/01-service.ts)
- [02 · Events and contributions](https://github.com/Tangerg/dougong/blob/main/examples/src/02-extension-event.ts)
- [03 · Structured resources](https://github.com/Tangerg/dougong/blob/main/examples/src/03-lifetime.ts)
- [04 · Reactive generations](https://github.com/Tangerg/dougong/blob/main/examples/src/04-reactive.ts)

## Stage 2 · Composition {#stage-2}

- [05 · Configuration and failure](https://github.com/Tangerg/dougong/blob/main/examples/src/05-configuration-failure.ts)
- [06 · Contracts and groups](https://github.com/Tangerg/dougong/blob/main/examples/src/06-contracts-groups.ts)
- [07 · Read-only diagnostics](https://github.com/Tangerg/dougong/blob/main/examples/src/07-diagnostics.ts)
- [08 · External code and lazy activation](https://github.com/Tangerg/dougong/blob/main/examples/src/08-platform.ts)

## Stage 3 · Applications {#stage-3}

- [09 · Planet media application](https://github.com/Tangerg/dougong/blob/main/examples/src/09-planet.ts)
- [10 · Lynx workbench](https://github.com/Tangerg/dougong/blob/main/examples/src/10-lynx.ts)
- [11 · Declarative deployment](https://github.com/Tangerg/dougong/blob/main/examples/src/11-declarative-plan.ts)
- [12 · Module-graph invalidation](https://github.com/Tangerg/dougong/blob/main/examples/src/12-hot-module-replacement.ts)

Declarative deployment processes complete requests in submission order. Each request selects a set of Artifacts and uses one activation for installations and removals. A loader, authorizer or setup callback must avoid waiting for a later request in the same queue. [Deployment controller source](https://github.com/Tangerg/dougong/blob/main/examples/src/deployment-controller.ts)
