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

Plugin execution requires `Promise.withResolvers`, native abort signals and `DOMException`. Supported runtimes include Node.js `^24.22.0 || >=26.10.0`, Chrome ≥ 119, Edge ≥ 119, Firefox ≥ 124 and Safari ≥ 17.4. The distribution uses ESM and supports Bundler and NodeNext module resolution.

For the execution API, use `ES2024`, `ESNext.Disposable` and your runtime's `AbortSignal` types. Add `DOM` for browsers, `WebWorker` for workers or a matching `@types/node` for Node.js.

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
    "dougong/advanced": "/vendor/dougong/dist/advanced.js"
  }
}
</script>
```
