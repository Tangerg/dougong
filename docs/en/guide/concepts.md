# Core concepts

Every fact has exactly one owner; other objects hold references or produce read-only projections.

| Concept | Fact it owns |
| --- | --- |
| Service | One capability protocol under a stable identity |
| ExtensionPoint | An open set of contributions; readers own ordering and selection |
| Event | The payload protocol of one transient broadcast; emit waits for listeners |
| Plugin | Configuration schema, requirements, provisions and setup |
| Installation | A stable installation identity; status and origin are read-only Engine projections |
| Instance | The Services and Lifetime produced by one setup run |
| ChangeSet | Declaration intent that has not been planned |
| Plan | An immutable execution plan for one `stateRevision` |
| Engine | Committed declarations, configuration, origins, bindings, generations and transitions |
| Lifetime | Resources, subtrees, tasks, acquisitions and borrows in use |
| Catalog | Available immutable Artifacts |
| Registration | The Artifact the user selected |

After a plugin declares `requires: { storage: STORAGE }`, setup uses the bound Service through `context.dependencies.storage`. `lifetime`, `events`, `contributions`, `metadata` and `logger` are the context's entries for their own responsibilities and do not share a level with dependency aliases.

Required Services are composed topologically; `optional(service)` is `undefined` without a provider. Replacing a provider rebuilds the affected consumers so references stay stable within each generation.

A Group expresses installation ownership and bulk removal; a Lifetime expresses ownership of runtime resources. Neither replaces the other. Host and Platform diagnostics are derived views; notification counts and task counts never produce a second state version.
