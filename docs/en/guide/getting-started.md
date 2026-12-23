# Getting started

```sh
npm install dougong
```

This application installs one plugin, borrows the Service it provides, and stops.

<!--@include: ../../../packages/dougong/README.md#quickstart-->

Continue with the [core concepts](./concepts.md) and [writing plugins](./writing-plugins.md), or run the [examples](../examples.md).

## Optional packages

| Package | Purpose |
| --- | --- |
| `@dougongjs/reactive` | Observable values, see [Reactive state](./reactive.md) |
| `@dougongjs/platform` | Selects, authorizes and loads plugins that are not bundled with the application, see [Loading external plugins](./platform.md) |

All packages share one version number. Upgrade them together.

## Runtime requirements

The packages are ES modules and run without a build step wherever ES2024 is supported:

- Node.js 24.22 or 26.10 and later
- Chrome and Edge 119, Firefox 124, Safari 17.4 and later, and WebViews of these versions

`Symbol.dispose` and `using` are not needed. A TypeScript project needs a declaration of `AbortSignal`, which comes with the `DOM` or `WebWorker` library or with `@types/node`.

To work without a bundler, serve the `dist` directory of each package and point an import map at the entry points:

```html
<script type="importmap">
{
  "imports": {
    "dougong": "/vendor/dougong/dist/index.js",
    "dougong/contracts": "/vendor/dougong/dist/contracts.js",
    "@dougongjs/reactive": "/vendor/reactive/dist/index.js",
    "@dougongjs/platform": "/vendor/platform/dist/index.js"
  }
}
</script>
```
