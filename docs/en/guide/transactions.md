# Changes and failures

```ts
import { configure, install, remove } from "dougong";

const plan = await host.plan([
  remove("formatter"),
  install("linter", { plugin: linter, configuration: { level: "strict" } }),
  configure("cache", { capacity: 128 }),
]);
for (const { installation, kind } of plan.changes) console.log(installation, kind);
await host.apply(plan);
```

A change is a list of edits. They apply in order and are committed together:

| Edit | Effect |
| --- | --- |
| `install(id, declaration)` | Installs a plugin. The declaration contains the `plugin`, its `configuration` and an `origin` that says where it comes from |
| `replace(id, declaration)` | Exchanges the declaration and keeps the id and the position |
| `configure(id, configuration)` | Exchanges only the configuration |
| `remove(id)` | Uninstalls it |

Everyone who reads an `origin` gets the same one, so it can only contain primitives, arrays and plain objects. Anything else throws a `TypeError`. Write a date as a timestamp or as text, for example.

Only these four functions make an edit. An object that was written by hand or copied is refused with a `TypeError`. The same edit can be used several times and for several Hosts.

`host.plan` checks the dependencies and validates configurations. It does not start or stop anything. `plan.changes` lists the Installations that are affected. The `kind` is `installed`, `updated`, `removed` or `restarted`, and `previousOrigin` and `origin` say where the plugin comes from before and after.

`restarted` means that the Installation itself is unchanged, but has to get some of its Services again. Its `causes` list the `contract`, the `previousProvider` and the new `provider` of each. If the two are the same, this provider starts again itself, and its own entry in `changes` tells why.

`host.apply` stops the affected plugins and starts them again as declared. All others keep running. On a stopped Host it only stores the declarations, and the plugins start with the next `start`.

Only the Host that made a plan can apply it. If there has been another commit in the meantime, it is refused with `PLAN_STALE`. Make a new plan in that case.

## One command at a time

`apply`, `start` and `stop` are commands. A Host runs one at a time and does not queue them. If another command is running, or if a plugin that has to stop is [borrowed](./application-code.md#borrow), the new command is refused with `HOST_BUSY` and nothing changes.

## Failure and cancellation {#execution}

If a plugin fails to start, the Host stops what this command has started and runs the affected plugins again as they were declared before. The command rejects with `TRANSITION_FAILED`. Its `cause` is the original error, and `details.failures` tells which Installation each failure comes from. Nothing has been committed, so the same plan can be applied again.

`plan`, `apply` and `start` take an `AbortSignal`. An abort counts until the commit, also while the Host is stopped. The Host returns to its previous state in the same way, and the command rejects with the reason of the abort.

This only concerns the plugins. A request they have sent or a file they have written is not undone.

## Stopping {#stop}

`host.stop()` stops the users of a Service before its provider, and waits until all work has ended and all resources are closed. There is no time limit, because a timeout does not prove that a resource has been released. If you want to limit the waiting, decide how long to wait:

```ts
import { waitForResult } from "dougong";

try {
  await waitForResult(AbortSignal.timeout(5000), () => host.stop());
} catch (error) {
  console.error(error, host.inspect());
}
```

The stop continues after the timeout, and `host.inspect()` shows what it is waiting for.

A Host that is starting cannot be stopped. Abort the `signal` you passed to `start`, and wait until `start` has ended. A plugin must not wait in its own work for a command that stops it, such as an `apply` that replaces it, because the command waits for this work.

## Quarantine {#quarantine}

If a cleanup fails, or if the previous plugins do not start again, the Host cannot return to a healthy state. It is then quarantined: the command rejects with `HOST_QUARANTINED`, all other plugins stop as well, and every later `plan`, `apply` and `start` is refused with the same error.

- `host.stop()` waits until everything that can stop has stopped. Failures in the meantime go to `onError`.
- `host.inspect()` lists what could not be released, and the providers it still uses.

A quarantine cannot be lifted. Record the error and restart the page, the Worker or the process. Before you create a new Host in the same environment, make sure that what remains does not conflict with it.
