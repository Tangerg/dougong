# Core concepts

| Concept | Meaning |
| --- | --- |
| Contract | An agreement between plugins, identified by its kind and id. It is a Service, an extension point or an Event |
| Service | A capability that one plugin provides and others use. It has one provider at a time |
| Extension point | A place where any number of plugins add entries. The reader decides how to choose and order them |
| Event | A notification that reaches whoever is listening at that moment |
| Plugin | A declaration of what is needed, what is provided and how to start. It holds nothing itself and can be installed several times |
| Installation | A plugin that is installed in a Host under an id |
| Instance | One execution of an Installation. A restart creates a new one |
| Lifetime | Owns what an Instance has opened and the work it has in progress |
| Host | Runs the Installations and carries out changes |
| Plan | What a change is going to do |

## How dependencies work

- Providers start first and stop last. Plugins that do not depend on each other start at the same time.
- A plugin receives its Services when it starts, and they stay the same from then on. When a provider is replaced, the plugins that use it restart with it.
- An extension point is not a dependency. Contributors come and go while its reader keeps running and reads the current entries.
- The application does not belong to any plugin. It borrows a Service for the duration of a call with `host.use`.

## One owner for each fact

| Fact | Owner | Read | Change |
| --- | --- | --- | --- |
| What is installed, who provides what, what is running | Host | `host.diagnostics` | `host.apply`, `start`, `stop` |
| Which resources are open and which work is in progress | Each Lifetime | `host.inspect()` | `defer`, `track`, `spawn`, `child` |
| What an extension point contains | The Instance that added an entry | `get()` | `update` and `remove`, returned by `add` |
| Which build of an external plugin is wanted | Platform | `platform.diagnostics` | `platform.select`, `deselect` |
| The application's own state | Whoever holds the setter | `get()` of the signal | The setter of the signal |

Everything else follows from these facts and is not stored separately. A contribution, for example, is visible exactly while its Instance is committed. There is no separate step that publishes it.

## Boundaries

The Host manages execution and resources. It is not a sandbox. Plugins run in the same environment as the application and can do whatever it can do. Put code you do not trust into a Worker, a process or a sandboxed iframe, and let a plugin communicate with it.
