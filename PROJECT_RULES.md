# Dougong repository guidance

## Domain vocabulary

Every domain noun names one responsibility or lifecycle stage. Reading the name must be enough to
know which layer an object belongs to, who owns it, and what may be done to it —
without opening the implementation.

```text
Plugin    --install-->  Installation  --start-->  Instance     (Core: declaration, identity, execution)
   ^
   | load
Artifact  --select-->   Platform      --deliver-->  edits for Core
```

| Noun | Stage | Layer |
| --- | --- | --- |
| `Plugin` | A declaration. Reusable, inert, owns nothing | Core |
| `Installation` | An id and what is declared under it. The declaration may be replaced; the id and its position may not | Core |
| `Instance` | One active execution of an Installation. Internal and replaced on restart | Core |
| `Lifetime` | The owner of what an Instance opened and of its unfinished work | Core |
| `Edit` | One step of a change, described as data | Core |
| `Plan` | What a list of edits would do, bound to one Host and one revision | Core |
| `Engine` | The internal authority for the committed state and every transition | Core |
| `Host` | The public execution boundary: plan, apply, structured borrowing, observation | Core |
| `Artifact` | One immutable build of a Plugin: revision, manifest and load reference | Platform |
| `Delivery` | What is true of the Host afterwards, by event or by name | Platform |
| `Platform` | The owner of which Artifact is selected for each name. It delivers through Core | Platform |

Keep three words apart in code, comments, error messages and documentation:

- **`Host`** — the Dougong execution boundary. A product may run several.
- **application code** — the code that embeds Dougong and borrows Services through `host.use()`. Never called a host.
- **runtime** — the JavaScript environment (Node, a browser, a WebView). Never called a host.

## Project philosophy

- Treat explainability as an architecture test. In a coherent design, names, responsibilities, dependency directions, ownership, and execution behavior agree; if the implementation is hard to explain through the public model, first assume that the model or implementation is wrong.
- Make important relationships explicit. Dependencies belong in declarations, ownership belongs in Lifetimes, capability identity belongs in Contracts, and execution-time choices belong in ordinary parameters. Do not infer them from ambient state, call stacks, installation order, ancestor lookup, or hidden globals.
- Choose the simplest model that completely expresses the requirement. Do not confuse simplicity with missing semantics: keep irreducible complexity visible instead of hiding it behind magic.
- Keep the conceptual structure as flat and orthogonal as the domain permits. Add nesting only when it represents real ownership or composition, never merely to organize implementation details.
- Keep components modular and responsibilities sharply separated. Introduce an abstraction only when it clarifies an existing responsibility or a real composition point.
- Keep APIs sparse. Every public concept must earn its place, have one precise responsibility, and compose with the existing primitives.
- Design for the reader. Prefer ordinary TypeScript, intention-revealing names, small state machines, and local reasoning over clever metaprogramming, implicit proxies, decorators, or surprising control flow.
- Let types promise only what runtime objects allow. Freeze what several parties receive, such as snapshots, entries and views, so that no reader can change what the others see. An object made for one caller stays an ordinary object. A factory checks its fields with `satisfies` and asserts only a phantom brand.
- Spell out project-owned names in APIs, local bindings, examples and tests. Choose the word that describes the role, such as `dependencies`, `context` or `cleanup`. Preserve standard JavaScript protocols, tool-defined keys, and established technical identifiers such as `id` and `URL`.
- Never let errors disappear accidentally. Propagate, aggregate, report, or explicitly classify them as cancellation; silence them only at a deliberate boundary whose behavior is documented.
- Refuse to guess when input, ownership, capability selection, or state is ambiguous. Reject the operation with a precise error and require the caller to make the choice explicit.
- Use namespaces deliberately. Stable Contract IDs, module boundaries, and package layers should prevent collisions and communicate ownership; do not turn Context into a bag of globally mixed names.

## Dougong architecture axioms

- Composition is preferred over inheritance. Higher-level capabilities are built from Service, ExtensionPoint, Event, Lifetime, Plugin, Host, and their public protocols rather than framework base classes or privileged hooks.
- The same capability at the same abstraction layer has exactly one canonical API. Do not add aliases, parallel configuration forms, or alternate lifecycle paths. Special cases must use composition or a higher layer unless their underlying semantics are genuinely different.
- Higher layers may provide domain vocabulary and ergonomic sugar, but they must compile to Core primitives and must not duplicate registries, dependency graphs, transactions, resource ownership, observation protocols, or error semantics.
- Keep the core atoms orthogonal: Service is stable capability, ExtensionPoint is an open contribution set, Event is a transient fact, and Lifetime is structured ownership. Do not make one atom secretly perform another atom's job.
- An Installation is identified by a string. A set of Installations is a list of ids that the application owns. Core has no groups, scopes or nested registries.
- Stable Service dependencies are declared through `requires`; Core does not use a Service Locator, ambient scope, prototype-chain injection, or live Service proxy.
- Static multi-instance capabilities use explicit Contract families. Execution-time tenant or workspace selection uses explicit Service parameters. A Host is an execution and ownership boundary, never a security sandbox. Untrusted code requires an actual isolation boundary such as a Worker with a constrained protocol, a sandboxed iframe, a process, or a Wasm runtime.
- Resource ownership is structural and terminal resources detach from their owners. A retained handle must not keep a Host, callback, payload, or completed task alive without a documented reason. State that is kept under an id lasts as long as what it describes, so ids that come and go, as in a Contract family, leave nothing behind. A listener or contribution belongs to the Instance that registers it. It ends with that Instance, or earlier with the Lifetime it was given. It detaches from both, and both wait for a call that is still running, so both know of it before it begins.
- Transactions expose only committed states. Setup declarations remain staged until their commit boundary, and failed changes roll back or fail closed rather than presenting mixed execution state as healthy.
- Package and module dependencies point in one direction. `@dougongjs/reactive` depends on nothing. `dougong` contains the actual Core and keeps its state in Reactive signals; there is no second Core package or facade. `@dougongjs/platform` compiles delivery concerns into the public APIs of both, which are its peers, because a second copy of either would silently disagree with the first.
- Physical source directories follow logical ownership. The responsibilities of Core are errors, contracts and data, then lifetime, plugin, composition and execution, in this order, and each may only use the ones before it. The lint rules enforce this. Examples live under `examples/`; repository tooling lives under `tooling/`; test support that several packages share lives under `shared/test-support/`.
- Engine is the sole authority for committed declarations, bindings, active Instances, revisions, and quarantine. A change is data: a list of edits. A Plan shows and validates what they would do; only `Host.apply` commits it. Start and stop run through that same transition mechanism.
- What a caller passes in is read once, where it arrives, and kept as a copy that nobody else can change: a declaration in `install` and `replace`, a loaded Plugin in `capturePlugin`, a manifest in `select`, a request in `deliver`, the options of a Host and a Platform. Check that copy and not the original, because a second read can return something else. Planning, execution and diagnostics share it.
- Read a value from outside field by field through its interface, because it may be an instance of a class: spreading or cloning the whole object loses accessors and methods, and a function that is called without its object loses `this`. Only arrays and plain objects can be copied by their keys. No type vouches for a Plugin or a manifest that was loaded, so refuse any other container in them instead of taking it for an empty one. Recognize a value from outside by what it does, never by its constructor, because it can come from another realm or another copy of a package. An Edit and a Plan do not come from outside: they stand for what Core has captured, so Core accepts only its own and recognizes them by identity.
- Configuration is JavaScript data whose `structuredClone` shares nothing with the original, but which cannot always be frozen. So what was captured stays out of reach: the holder of an Edit, the schema and every execution receive copies of their own. Shared memory and objects of the platform are refused, because their copies can still share state. A schema runs once while planning. Rollback reuses the validated output. Functions and resource-bearing objects are Services, not configuration. An origin is one object for all its readers instead, so it can only contain what can be frozen.
- A Plan is bound to one Host and one revision. It only reports; the Host goes by the target it has kept for it. It reports everything that a decision about it needs, because a live value, such as the selection of a Platform, can change before the commit. Foreign, copied and stale Plans fail before effects. A command that does not commit does not use up its Plan. Busy refuses instead of queueing.
- Start a setup as soon as its own providers are ready, and commit all of them at once. Every command, whether the Host is running or stopped, commits in the same place, and an abort counts until then. What others can reach follows from the committed state and the command in progress; nothing is published or withdrawn separately. Borrowed Services, running listeners and borrowed contributions prevent commands that would stop their owners. An Instance cannot emit Events before its commit.
- Engine alone may stop an Instance; its root LifetimeContext registers work without granting a second shutdown capability. Child Lifetimes can be disposed independently. Lifetime alone owns the obligation to release: it aborts its signal, ends its children, joins its work, and then runs the cleanups in reverse order. A failed child or consumer release cannot authorize releasing its parent or providers, and must not prevent independently safe branches from being released. There are no built-in deadlines: a timeout never proves that resources were released, so the application decides how long it waits.
- What ends something is a function. Subscriptions, listeners and tasks return it, and a Lifetime takes any other as a cleanup. The public API does not use `Symbol.dispose` or `using`, which WebKit lacks. Everything that can be cancelled takes a standard `AbortSignal`. High-level adapters compose Lifetime operations instead of owning parallel teardown registries.
- Rollback runs the previous declarations again with their validated configuration; it does not resurrect old objects or reverse external I/O. If cleanup or restoration cannot establish a healthy state, quarantine the entire Host, release independently safe branches, and keep showing what remains. Each failure has one receiver: the command in flight, or `onError` when there is none. Quarantine is terminal. Replacement requires the application to handle the old execution boundary and its external resources; constructing a new Host does not release them.
- Platform owns only which Artifact is selected. What is installed is a fact of Core, read from the origin that each Installation carries. Authorization precedes loading, and both happen once for each Artifact. A delivery describes the wanted result, resolves it again when its turn to commit comes, and makes one Core Plan of all installations, updates and removals.
- Facts live in signals, and everything else is computed from them. A value computed from anything else follows it from the start, so that it never depends on when somebody first reads it. All listeners of a change see the same values, so what one of them writes takes effect afterwards. The owner of a fact decides by its latest write, and everyone else is shown the value. Every observable value is a `Readable` with `get()` and `subscribe()`; do not add synonymous snapshot methods. A value keeps its identity until relevant state changes. A projection may invalidate or render, but may not originate a competing lifecycle transition. What a Lifetime still holds is inspected on demand and is not part of the committed state.

## Working rules

- Backward compatibility is not a goal during the current development stage. When a design changes, remove obsolete paths instead of adding compatibility layers, fallbacks, aliases, or migrations.
- Fix causes rather than symptoms. Do not accept a stopgap that is intended to be replaced later; make architectural decisions for the long term while breaking changes are inexpensive.
- Implement proven needs as complete vertical slices. Start with the smallest end-to-end version that works, finish it completely, and leave speculative features unimplemented.
- Prefer established, maintained libraries when they reduce total complexity or improve reliability. Check existing dependencies, documentation, and types before reimplementing functionality or adding another package.
- Let practical evidence from real applications correct theory without weakening the invariants that keep the system understandable.
- Use the [test guidelines](CONTRIBUTING.md#测试) when adding, reviewing, or removing coverage.
- Document a public contract with `/** */`. TypeScript leaves `//` comments out of the declarations that applications read. Any other comment names a constraint from outside the repository; names, types and tests express the rest.
- Keep documentation, public types, execution behavior, and lint rules consistent in the same change.
- Treat repository-local usage as no evidence for or against a public API. This is a framework: judge exports and extension points by responsibility, abstraction quality, and downstream utility, not merely by whether this repository calls them.
