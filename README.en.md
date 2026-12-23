# Dougong

[简体中文](./README.md) · English

Dougong divides a TypeScript application into plugins. A plugin declares what it needs and what it provides. The Host starts plugins in dependency order, and closes what they opened when it stops or replaces them. A change either takes effect as a whole or leaves everything as it was.

| Package | Content |
| --- | --- |
| `dougong` | Plugins, the Host, changes and the lifetime of resources. `dougong/contracts` provides Contracts alone |
| `@dougongjs/reactive` | Signals, computed values and batched updates |
| `@dougongjs/platform` | Selects, authorizes and loads plugins that are not bundled with the application |

[Getting started](https://tangerg.github.io/dougong/en/guide/getting-started) · [Core concepts](https://tangerg.github.io/dougong/en/guide/concepts) · [Examples](https://tangerg.github.io/dougong/en/examples) · [Upgrading](https://tangerg.github.io/dougong/en/guide/upgrading) · [Contributing (Chinese)](./CONTRIBUTING.md)

MIT License.
