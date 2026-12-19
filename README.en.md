# Dougong

[简体中文](./README.md) · English

A TypeScript plugin composition kernel with immutable plans, atomic publication, owned resource lifetimes and structured inspection.

Run your first plugin with the [getting started guide](./docs/en/guide/getting-started.md). For an existing application, see the [upgrade guide](./docs/en/guide/upgrading.md).

## Packages

| Package | Responsibility |
| --- | --- |
| `dougong/contracts` | Standalone ES2022 contract declarations |
| `dougong` | Plugin declarations, plans, Host and Lifetime |
| `dougong/advanced` | Public composition primitives for downstream adapters |
| `@dougongjs/platform` | Artifact catalog, selection, admission and activation |
| `@dougongjs/reactive` | Independent signals, Readable bridge and owned observation |

The kernel has one mutation path: `host.change()` → `host.plan(change)` → `host.apply(plan)`. Start and stop use the same execution model. Services and executable contributions are borrowed for the duration of calls. Standard disposable resources belong to a Lifetime. Failed cleanup retains consumers and their dependencies, releases independent branches, and makes the whole Host permanently unavailable. Quarantine has no in-place recovery; replacement requires handling the old execution boundary and external resources. See [Application handling after quarantine](./docs/en/guide/transactions.md#quarantine).

## Development

```sh
pnpm install
pnpm check
pnpm examples
pnpm docs:dev
```

Use a [supported Node.js version](./engineering/runtimes.md) and the pinned pnpm version. Packages ship as ESM. Execution requires `Promise.withResolvers`, `Symbol.dispose` and `Symbol.asyncDispose`. See [runtime requirements](./docs/en/guide/getting-started.md#runtime-requirements) for browser build targets and required APIs.

[Documentation](https://tangerg.github.io/dougong/en/) · [Architecture](./docs/en/reference/architecture.md) · [Examples](./docs/en/examples.md) · [Contributing rules](./AGENTS.md) · [Engineering map](./engineering/architecture-map.md)

MIT License.
