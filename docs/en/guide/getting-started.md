# Getting started

Install Dougong in your application.

```sh
npm install dougong
```

This example starts a plugin, borrows its greeting Service synchronously to get `Hello, Dougong`, then stops the Host. [Example source](https://github.com/Tangerg/dougong/blob/main/packages/dougong/README.md)

<!--@include: ../../../packages/dougong/README.md#quickstart-->

Add `@dougongjs/platform` for external plugin delivery and `@dougongjs/reactive` for signals, observation and cross-copy bridges. Continue with [Core concepts](./concepts.md) and [Writing plugins](./writing-plugins.md).

## Runtime requirements

A module that only declares contracts can import `dougong/contracts` with `lib: ["ES2022"]` and `types: []`. This entry loads no execution runtime.

Plugin execution requires `Promise.withResolvers`. The packages ship as ESM and support Bundler and NodeNext module resolution. These are the [supported runtimes](https://github.com/Tangerg/dougong/blob/main/engineering/runtimes.md).

<!--@include: ../../../engineering/runtimes.md-->

All five entry points work with `lib: ["ES2024", "ESNext.Disposable"]`, `types: []` and `skipLibCheck: false`. Execution needs neither DOM nor Node globals. Dougong owns cancellation. Applications connect [native I/O](./lifetime.md#native-io), [deadlines](./transactions.md#execution) and [logging](../reference/core-api.md#errors) when needed.

Disposal uses the standard `Symbol.dispose` and `Symbol.asyncDispose`. When the runtime lacks built-in disposal symbols, import `disposeSymbol` or `asyncDisposeSymbol` from `dougong` as keys, for example `await host[asyncDisposeSymbol]()`; the global Symbol is never modified.

Run the examples from the repository root.

```sh
pnpm examples
```

## Native browser modules

Bundlers such as Vite resolve each package's `exports` directly. When you host native modules yourself, publish each package's `dist/` directory and map the package entries with an import map before the first module script:

```html
<script type="importmap">
{
  "imports": {
    "dougong": "/vendor/dougong/dist/index.js",
    "dougong/contracts": "/vendor/dougong/dist/contracts.js",
    "dougong/advanced": "/vendor/dougong/dist/advanced.js",
    "@dougongjs/reactive": "/vendor/reactive/dist/index.js",
    "@dougongjs/platform": "/vendor/platform/dist/index.js"
  }
}
</script>
```
