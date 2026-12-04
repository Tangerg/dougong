# Repository checks and releases

Run `pnpm check` before committing. It checks generated files, types, lint, formatting, tests and coverage, unused code and architecture. It then builds and runs the examples, verifies the published API and packed consumers, and builds the documentation. Install browsers with `pnpm exec playwright install` before the first run. Linux CI uses `pnpm exec playwright install --with-deps`.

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

## Verify a source change

- After changing package `exports`, shared protocols or the runtime baseline, run `pnpm generate` and verify the generated copies with `pnpm check:generated`. Runtime versions are defined in `tooling/runtime-baseline.mjs`.
- `pnpm check:architecture` checks module cycles, dependency direction and the source rules above. `pnpm examples` builds the workspace packages and runs the examples. [Engineering architecture diagrams](https://github.com/Tangerg/dougong/blob/main/engineering/architecture-map.md)
- After building, run `pnpm check:api` to verify distribution declarations, bilingual export and error-code references, and site navigation. `pnpm check:consumer` installs real tarballs in an isolated application and checks entry points and disposal protocols in Node, Chromium, Firefox and WebKit. It also exercises browsers with native disposal symbols removed.
- `pnpm docs:build` builds both locales and checks documentation links. Update both homepages and navigation when adding or removing pages. Keep the two most recent released versions in the upgrade guide. Older versions are available by Git tag. [Upgrade guide](../guide/upgrading.md)

The test suite enforces these coverage floors per package. [Testing guidelines](https://github.com/Tangerg/dougong/blob/main/engineering/testing.md)

<<< ../../../vitest.config.ts#coverage-floors

## Publish and resume an interrupted release

1. Use Linux or macOS and the repository's Node and pnpm versions. Put Git 2.48 or later, npm and pnpm on PATH. Start with a clean checkout of `main` matching the target branch on `origin`. Configure registry access and credentials for each package.
2. Set `VERSION` to the intended version and run `pnpm release "$VERSION" --tag=latest --dry-run`. Use the intended channel for a prerelease, for example `--tag=next`. If you omit the command-line tag, each package must declare `publishConfig.tag`. A dry run runs the full checks at the target version and retains the consumer-tested archives for inspection.
3. To publish, use the same version and channel and remove `--dry-run`. The release process reads each package back from its registry and verifies the contents and distribution tag before recording and pushing the Git release.
4. If an upload is interrupted, inspect the registry, remote refs and local checkout. Versions the registry accepted remain published. Retry with the original version and channel so the release tool can verify existing packages first. If it reports a process group, retained archive directory or index, establish the process and Git state before touching those files and resuming. [Release implementation](https://github.com/Tangerg/dougong/tree/main/tooling/release)
