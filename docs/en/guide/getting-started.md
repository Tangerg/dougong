# Getting started

Dougong is a TypeScript kernel for plugin composition and resource lifetimes. Its main package provides contracts, plugins, explicit plans, Host and Lifetime.

```sh
pnpm add dougong
```

```ts
import { asyncDisposeSymbol, createHost, definePlugin, service } from "dougong";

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
const message = await host.use(GREETER, (service) => service.greet("Dougong"));
await host[asyncDisposeSymbol]();
```

A Service's string ID is its shared identity; its TypeScript parameter describes the value protocol. A Plugin is a reusable declaration, an Installation is a stable position in the application, and an Instance is one running generation. Application code borrows that generation through `host.use`; the borrow ends when the callback's result settles.

Runtime and repository development support <!-- runtime-baseline:start -->Node.js `^24.22.0 || >=26.10.0`, Chrome ≥ 119, Edge ≥ 119, Firefox ≥ 124, Safari ≥ 17.4<!-- runtime-baseline:end -->. Packages are ESM and accept the standard `Symbol.dispose` and `Symbol.asyncDispose` resource protocols. Use the pinned pnpm version.

Add `@dougongjs/platform` for external plugin delivery. Add `@dougongjs/reactive` for signals, observation and cross-copy bridges. Import each capability from its own package.

Continue with [core concepts](./concepts.md) and [writing plugins](./writing-plugins.md).

TypeScript configuration requires the `ES2024`, `DOM` and `ESNext.Disposable` libraries. Published declarations support both Bundler and NodeNext module resolution.

For explicit disposal on a runtime without native disposal symbols, import `disposeSymbol` or `asyncDisposeSymbol` from `dougong`, for example `await host[asyncDisposeSymbol]()`. Packages and adapters use these same keys without modifying the global Symbol.

## Native browser modules

Bundlers such as Vite resolve each package through its `exports`. To serve native modules directly, publish the shipped `dist/` directory and map the package entry points with an import map before the first module script. The example below serves the main package from `/vendor/dougong/`.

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
