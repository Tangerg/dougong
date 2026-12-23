# Runnable examples

```sh
pnpm examples
pnpm examples:benchmark
```

All examples live in root-level `examples/src` and consume public package entrypoints. Use `pnpm examples:benchmark` to compare revisions. The command prints the size and elapsed time for each workload.

- Compare startup for independent plugins and a dependency chain, then measure bulk start, stop and initial Platform activation. Alternate two Artifact revisions at the same version for one Registration and verify the origin of each commit. Measure individual Registration reuse with and without a diagnostics subscriber that checks both status notifications and snapshot identity.
- Repeat preview and activation by event name. Check that each preview matches only the intended Registration and activation reuses the installed revision.
- Submit empty activation targets with a diagnostics subscriber. Check that the snapshot identity and notification count stay unchanged.
- Plan repeated replacements at the end of a running dependency chain. Check that only the leaf appears in the stop order and candidate list, with the requested origin revision on each plan.
- Time planning and committing 2,000 independent installations separately. Then subscribe to Host diagnostics and replace one running installation at a time, checking committed origins, revisions and snapshot identity for an unaffected installation.
- Create and remove an empty Group repeatedly on the same Host. Check revisions and affected installations, then repeat with a diagnostics subscriber that checks delivery and installation snapshot identity.
- Repeatedly capture a configuration array with 10,000 numbers, checking the latest value and the frozen snapshot.
- Register one listener in each child Lifetime, emit an event and check the delivery count.
- Borrow a Service with Host diagnostics subscribed. Compare an idle provider with one holding 10,000 cleanups or 1,600 child scopes, and check both notifications for each borrow.
- Read a computed value with many inputs after each unrelated write, then change one input and check the subscriber result.
- Switch between two computed branches that share 2,000 inputs, checking every delivered value.
- Batch repeated writes to a shared input and check every derived subscriber’s delivery count and result.
- Repeatedly update one contribution in a large extension point and check the notification count, final value and snapshot ID order.

## Stage 1 · Atoms {#stage-1}

- [01 · Service and stable borrowing](https://github.com/Tangerg/dougong/blob/main/examples/src/01-service.ts)
- [02 · Events and contributions](https://github.com/Tangerg/dougong/blob/main/examples/src/02-extension-event.ts)
- [03 · Structured resources](https://github.com/Tangerg/dougong/blob/main/examples/src/03-lifetime.ts)
- [04 · Resources rebuilt for each value](https://github.com/Tangerg/dougong/blob/main/examples/src/04-reactive.ts)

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

Disposing the controller withdraws deployments still queued in the current session with an `AbortError`. Disposal waits for submitted requests to settle. If removal fails, submit fresh requests in the reopened session. See [Platform sessions and disposal](reference/platform.md).
