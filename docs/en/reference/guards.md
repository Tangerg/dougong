# Mechanical guards

`pnpm check` runs generated-source verification, source and consumer types, lint, formatting, behavioral tests with per-package coverage, unused-code analysis, circular dependency analysis, responsibility checks, production builds, declaration API verification, Node and browser execution of packed consumers, and documentation builds.

Before the first consumer check, run `pnpm exec playwright install` to install the browsers matching the locked Playwright version. Linux CI uses `pnpm exec playwright install --with-deps` to install their system dependencies as well. Reinstall the matching browsers after updating Playwright.

The browser consumer is built from the inspected tarballs and runs in Chromium, Firefox and WebKit, both in the default runtime environment and with native disposal symbols absent. It checks cancellation, subscription detachment, observation replacement, Platform activation and Host cleanup. The consumer uses the exported disposal keys without depending on a `using` compiler to install global symbols. Build targets still follow the runtime policy; execution of the current browser engines does not claim that every historical minimum browser version has been run.

## Architecture rules

| Rule | Meaning |
| --- | --- |
| `ownership.package` | Each source package declares its responsibility |
| `ownership.module` | Production source belongs to declared responsibility directories and cannot depend on workspace tests or tooling |
| `direction.package` | Package imports follow declared directions |
| `direction.module` | Lower responsibilities do not import higher ones |
| `types.suppressions` | Silent type-check suppression is forbidden |
| `types.precise` | Explicit any is forbidden |
| `callbacks.readonly` | Port and Control callbacks are readonly function properties |
| `tests.types` | Compile-only assertions belong to public-api.types.ts |
| `runtime.portable` | Runtime libraries cannot import Node built-ins through ESM, import-equals or the global CommonJS `require` |
| `exports.public` | Cross-package imports resolve to the manifest's source entrypoints, which contain explicit named re-exports |
| `modules.esm` | Relative source imports carry runtime extensions so emitted declarations support NodeNext |
| `reactive.independent` | Reactive has zero external dependencies |
| `vocabulary.current` | Rejects retired vocabulary in runtime libraries and public APIs; checks project-owned production declarations in runtime libraries, examples and tooling for abbreviated names |
| `logging.port` | Library logging uses the Logger port |
| `policy.explicit` | Library policy does not read ambient clocks or entropy |
| `lifetime.owner` | Lifetime roots belong to execution or an existing tree |
| `contracts.owner` | Fixed Contract IDs have one defining owner |

The vocabulary rule preserves original external API import names and tool protocol fields. Project-owned aliases still require full names. Tests and test fixtures are excluded from production declarations.

## Coverage floors

| Package | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| dougong | 93 | 86 | 96 | 96 |
| platform | 97 | 92 | 100 | 99 |
| reactive | 96 | 89 | 100 | 99 |

Behavioral tests cover atomic publication, planning authority, rollback and quarantine, lifetime obligations, cancellation, cross-copy signals and isolated packed consumers. Guard mutation tests prove prohibited dependency directions fail. API guards inspect emitted declarations including type-only exports, require both languages to document exports and error codes, and validate navigation against real Markdown pages. Generated protocol files have one owner under `tooling/internal`; edit that source and regenerate.

The architecture guard resolves Contract factory symbols, including named aliases and namespace imports. A fixed ID carried by a typed constant or a readonly property is checked against the same declarations. The cycle and layer guards share a module graph resolved by TypeScript. Package boundaries cover re-exports, import types and literal dynamic imports, including no-substitution template literals. API inspection and tarball validation follow each package’s declared `exports`; every public entrypoint, including `dougong/advanced`, must ship its JavaScript and declaration targets.

Release builds and workspace source paths use the same package exports to select entrypoints. Run `pnpm generate:workspace-paths` after changing an export. TypeScript, Vitest and source dependency checks use the generated paths. `pnpm check:generated` rejects stale paths.

The distribution type checks resolve package exports as a NodeNext consumer. Importing a workspace implementation into these compile-only tests fails the TypeScript project boundary.

Core and Platform built-in error protocol values are named constants in their owning error modules, `contracts/errors.ts` and `errors/error-codes.ts`. `PlatformErrorCode` derives from those constants; call sites reference the same definitions. The guard resolves actual error constructor symbols and code types to check the reference tables as a catalogue projection. Import aliases, conditional expressions and derived errors still resolve to the same protocol definitions. Other pages identify error references with Markdown links to that page, such as [`HOST_BUSY`](./errors.md). The guard checks these links, framework error constructions in executable examples, and catalogue completeness. Ordinary technical terms such as `HTTP` and `HEAD`, and application-owned code fields, do not belong to the error-code domain.

`tooling/runtime-baseline.mjs` owns the runtime range. After changing that policy, run `pnpm generate:runtime` to derive manifest constraints and the marked Node and browser version regions in documentation. `pnpm check:generated` and the API guard share that projection implementation when detecting drift. Explanatory prose remains handwritten; missing or repeated markers fail explicitly. CI reads its minimum and current release-line matrix directly. Node and browsers use the same public cancellation composition, without private Node listener options.

The documentation guard resolves effective navigation and Markdown through VitePress, and actual coverage configuration through Vitest. Error codes, retired vocabulary, public exports and tables consume one parsed representation per document. Reference links, valid longer closing fences and decimal thresholds retain their rendered or evaluated meaning. Unused navigation helpers cannot stand in for an active sidebar, and equivalent threshold expressions do not cause false drift reports.

The expected public API lives in `tooling/architecture/public-api.json`. Source checks, emitted declarations and all four ESM entrypoints use the same budget.

Release automation supports Linux and macOS. Install the repository's declared Node and pnpm versions and make Git 2.48 or newer, npm and pnpm directly available on PATH. The Git version is checked before source inspection, manifest writes or uploads. Older reference-transaction hooks also report log-only updates and do not satisfy the release authorization protocol. Other operating systems are rejected before workspace checks. Package managers are launched directly, without a shell. Uploads inherit real terminal descriptors so npm can complete browser-based two-factor authentication; registry queries retain captured output and their process-group deadlines. The interaction regression test uses the system `script` command to create a pseudo-terminal; it is listed as a system binary in Knip rather than an npm dependency.

For a release, the full gate runs on the requested versions. The packed consumer and the release use the same archives: the consumer records their hashes only after the isolated application passes. After the remaining checks finish, release verifies those hashes, the source manifests, the fetched Git commit and the remote tag before the first upload. The release pins the single push destination configured for `origin`. Its main branch must match the fetched commit. Ref reads and pushes use one command-scoped remote with identical `url` and `pushurl` values, without changing persistent configuration. If `insteadOf` would rewrite the captured destination again, the release rejects it before uploading. The uploader rechecks that destination’s branch and tag before each upload and pushes the release record to the same address. Git records the release only if the remote refs still match the preflight. Existing and new registry versions must match the verified file names and contents before Git records the release.

Preflight captures the local source commit SHA before checking ahead, behind and release-recovery conditions against that immutable value. Before changing manifests, each upload and recording the release, it verifies that the checkout still points to that source. If another operation moves the branch, the release stops and preserves that operation’s commit. Checks for an earlier source cannot authorize a different source commit, and the release does not reset the branch.

The release commit is constructed in a private index from the captured source, with that SHA as its explicit parent. Git clean filters and line-ending conversion still apply to manifests; the resulting commit must pass version and file-set verification before any ref changes. Commit construction does not run the checkout's commit or index hooks. The actual ref update uses a command-scoped private `reference-transaction` hook. After Git locks `HEAD` and its resolved target, the hook permits only the verified `refs/heads/main` update from the expected source SHA to the verified commit. Another branch cannot receive that update even when it points to the same SHA as main. The hook source is captured when the release module loads; its executable copy and read-only proof live in a private directory and use the current Node executable.

Recording holds the standard `index.lock`, preserves other files' staged contents, and updates only the manifest entries from the verified commit without writing the worktree. An existing index lock is neither replaced nor removed. The index lock protects index writes and the ref transaction authorizes the actual target; they do not turn multiple concurrent Git commands into a checkout-wide transaction.

After the ref command finishes, recovery reads the explicit main ref. If the command failed and main remains at the source commit, the pending index is discarded and existing source guards decide whether manifests can be restored. If main records the release commit and the checkout still points to main, the index projection finishes, including when the command acknowledgement failed; the completed commit remains available for retrying the original version. If the ref cannot be read, has advanced to another commit, or the checkout has switched, recovery neither publishes the index nor restores old manifests. It retains the prepared index and reports the ref, source SHA, release SHA and retained path. Inspect Git and reconcile that index before resuming publication.

Each package has one registry destination for the release. Resolution follows npm’s precedence: the package scope’s registry, the configured scope’s registry, then the default registry. A `publishConfig` entry overrides the corresponding npm setting. `publishConfig.registry` overrides only the default registry; an existing scope-specific destination still takes precedence. Authentication, version and channel checks, publishing, and tarball readback all pin the resolved destination. Configure credentials separately through npm for that registry.

Each published manifest lists the literal files or directories to ship. Packing must preserve those files, including additional assets outside `dist/`, and cannot introduce other files or metadata. Workspace dependency ranges are resolved to the versions under test; package-manager authoring data and packaging hooks need not ship. The ESM build derives external dependencies and subpaths from each package’s manifest. The declaration check uses TypeScript’s module namespace to distinguish a constructor from a type-only re-export of the same class.

Stable releases and prereleases both require an explicit npm distribution tag for every package. Verify a stable release with `pnpm release 0.7.2 --tag=latest --dry-run`, or a prerelease with `pnpm release 0.7.2-alpha.1 --tag=next --dry-run`; omit `--dry-run` after verification to publish. The CLI tag overrides each package’s `publishConfig.tag`. Without a CLI tag, every package must declare `publishConfig.tag`; the release does not adopt npm's configured default tag. Missing or invalid channels fail before any Git/npm command or manifest write. Channel names start with an ASCII letter or digit and may include letters, digits, dots, underscores and hyphens. SemVer ranges are reserved. Once release inputs are captured, each package's upload, recovery checks and final channel confirmation use that same tag. Resume a partial upload with the same tag. For an unfinished release, the verified archives and every channel's target version must match before Git records the release. Once the remote Git tag exists, later channel moves are valid.

The release session runs Git, npm and pnpm asynchronously, so `SIGINT`, `SIGTERM` and `SIGHUP` can interrupt checks and uploads. Each command owns a POSIX process group. Uploads inherit real terminal descriptors; other commands forward or capture output through session-owned pipes. The first cancellation forwards its signal to the group and starts a two-second cooperative grace period. Another interruption or expiry of that grace period sends `SIGKILL` to the group. Authentication has no deadline before cancellation.

Cancellation prevents further uploads or Git recording. Before restoring manifests or removing archives, the session joins the command and its shared output, then confirms that its process group no longer exists. An interactive leader's exit cannot prove its descendants have stopped. If group termination remains unconfirmed after forced termination and a bounded confirmation wait, cleanup reports the group and retains the stage and manifests for inspection. Confirm that the group has exited before changing those files. The session terminates with the first received signal. This boundary does not manage background processes that deliberately leave the command's process group.

Cancellation that arrives before ref publication still prevents it from starting. Once the short ref-recording step begins, cancellation, including repeated signals, waits for Git to settle, committed manifests to relinquish their restoration obligation, and the index projection to finish or remain available for inspection when the result is uncertain. The original signal propagates after that cleanup, and no tag or push follows. Observing cancellation before the command result therefore cannot discard an unfinished index projection.

Ordinary failures and cancellation share the cleanup entrypoint. Original failures and cleanup failures are reported. Cleanup failures do not change the terminating signal, overwrite another operation's manifests or automatically retry failed restoration. Interrupting an upload leaves its registry outcome unknown; uploaded immutable npm versions remain available. Re-running with the original version and channel inspects the registry before uploading. Git's actual state determines recovery after a completed commit. A successful dry run also retains its archive directory for inspection.

Manifest replacement is one session-owned transaction bound to its captured checkout. Concurrent restoration requests join one attempt. Each file's obligation ends when its original bytes are confirmed or restored, or Git takes ownership of the release commit. A failed source check, failed restoration or moved checkout retains the same unsuccessful outcome for subsequent requests. Another replacement batch or relinquishment cannot overwrite a restoration that has started.

After npm accepts an upload, registry visibility queries and native asynchronous Node timer waits share one monotonic deadline. Each wait is bounded by the smaller of the polling interval and the remaining budget; neither a slow query nor a wait resets the deadline. Each query receives only the remaining budget, and the session forcibly terminates its process group on timeout. The deadline remains active until shared output closes, even if the leader has already exited successfully, and expiry must report a failure. Slow queries and their ordinary descendants cannot extend the total wait. Only an explicit E404 proves that a version is not yet visible. Authentication, network, format and query-timeout failures end observation rather than imply successful publication.
