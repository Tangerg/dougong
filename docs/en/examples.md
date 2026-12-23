# Examples

Every example is a file that you can run. The comment at its end is the output.

| Example | Content |
| --- | --- |
| [01-service](https://github.com/Tangerg/dougong/blob/main/examples/src/01-service.ts) | Provide, require and borrow a Service |
| [02-contributions-and-events](https://github.com/Tangerg/dougong/blob/main/examples/src/02-contributions-and-events.ts) | Collect commands with an extension point and notify with an event |
| [03-lifetime](https://github.com/Tangerg/dougong/blob/main/examples/src/03-lifetime.ts) | End the work first and then close the resources |
| [04-reactive](https://github.com/Tangerg/dougong/blob/main/examples/src/04-reactive.ts) | Open a connection again when its address changes |
| [05-failure](https://github.com/Tangerg/dougong/blob/main/examples/src/05-failure.ts) | Return to the previous state after a change has failed |
| [06-workspaces](https://github.com/Tangerg/dougong/blob/main/examples/src/06-workspaces.ts) | Give every workspace the same plugins and Services of its own |
| [07-diagnostics](https://github.com/Tangerg/dougong/blob/main/examples/src/07-diagnostics.ts) | Show what is installed and what a stop is waiting for |
| [08-platform](https://github.com/Tangerg/dougong/blob/main/examples/src/08-platform.ts) | Load an external plugin when it is needed, and update it |
| [09-player](https://github.com/Tangerg/dougong/blob/main/examples/src/09-player.ts) | A player with several sources, where a new track ends the one before |
| [10-deployment](https://github.com/Tangerg/dougong/blob/main/examples/src/10-deployment.ts) | Deploy a set of plugins from a description and keep the old ones if that fails |

Run them at the root of the repository:

```sh
pnpm install
pnpm examples
pnpm examples:benchmark
```

The last command measures the operations with 100 and with 2,000 plugins.
