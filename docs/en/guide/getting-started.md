# Getting started

Install Dougong 0.20.0 in your application.

```sh
npm install dougong@0.20.0
```

This code installs and starts a plugin that provides a greeting Service, borrows the Service to get `Hello, Dougong`, and then disposes the Host. [Example source](https://github.com/Tangerg/dougong/blob/v0.20.0/packages/dougong/README.md)

<!--@include: ../../../packages/dougong/README.md#quickstart-->

Add `@dougongjs/platform` for external plugin delivery and `@dougongjs/reactive` for signals, observation and cross-copy bridges. Continue with [Core concepts](./concepts.md) and [Writing plugins](./writing-plugins.md).

## Runtime requirements

Supported: <!-- runtime-baseline:start -->Node.js `^24.22.0 || >=26.10.0`, Chrome ≥ 119, Edge ≥ 119, Firefox ≥ 124, Safari ≥ 17.4<!-- runtime-baseline:end -->. The packages are ESM. TypeScript needs the `ES2024`, `DOM` and `ESNext.Disposable` lib definitions, and the types support both Bundler and NodeNext module resolution.

Disposal uses the standard `Symbol.dispose` and `Symbol.asyncDispose`. When the runtime lacks built-in disposal symbols, import `disposeSymbol` or `asyncDisposeSymbol` from `dougong` as keys, for example `await host[asyncDisposeSymbol]()`; the global Symbol is never modified.

To run the repository examples, check out `v0.20.0` and run at the repository root:

```sh
pnpm install --frozen-lockfile
pnpm examples
```

## Native browser modules

Bundlers such as Vite resolve each package's `exports` directly. When you host native modules yourself, publish each package's `dist/` directory and map the package entries with an import map before the first module script:

```html
<script type="importmap">
{
  "imports": {
    "dougong": "/vendor/dougong/dist/index.js",
    "dougong/advanced": "/vendor/dougong/dist/advanced.js"
  }
}
</script>
```
