# dougong

Divides a TypeScript application into plugins. A plugin declares what it needs and what it provides. The Host starts plugins in dependency order, and closes what they opened when it stops or replaces them. A change either takes effect as a whole or leaves everything as it was.

<!-- #region quickstart -->

```ts
import { createHost, definePlugin, install } from "dougong";
import { service } from "dougong/contracts";

interface Greeter {
  greet(name: string): string;
}
const Greeter = service<Greeter>("application/greeter");

const greeter = definePlugin({
  name: "greeter",
  provides: { greeter: Greeter },
  setup() {
    return { greeter: { greet: (name) => `Hello, ${name}` } };
  },
});

const host = createHost();
await host.apply(await host.plan([install("greeter", { plugin: greeter })]));
await host.start();
console.log(host.use(Greeter, (service) => service.greet("Dougong"))); // Hello, Dougong
await host.stop();
```

<!-- #endregion quickstart -->

[Documentation](https://tangerg.github.io/dougong/en/) · [Examples](https://tangerg.github.io/dougong/en/examples) · [Core API](https://tangerg.github.io/dougong/en/reference/core-api) · [Upgrading](https://tangerg.github.io/dougong/en/guide/upgrading)
