# Dougong

Dougong divides a TypeScript application into plugins. A plugin declares what it needs and what it provides. The Host starts plugins in dependency order, and closes what they opened when it stops or replaces them. A change either takes effect as a whole or leaves everything as it was.

- [Getting started](./guide/getting-started.md) · [Core concepts](./guide/concepts.md) · [Examples](./examples.md)
- [Writing plugins](./guide/writing-plugins.md) · [Using a Host](./guide/application-code.md) · [Lifetime and resources](./guide/lifetime.md) · [Changes and failures](./guide/transactions.md)
- [Reactive state](./guide/reactive.md) · [Loading external plugins](./guide/platform.md)
- [Core API](./reference/core-api.md) · [Error codes](./reference/errors.md) · [Upgrading](./guide/upgrading.md)
