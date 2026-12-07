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
| `callbacks.readonly` | Port and Control callbacks are readonly function properties |
| `exports.public` | Cross-package imports resolve to the manifest's source entrypoints, which contain explicit named re-exports |
| `modules.esm` | Relative source imports carry runtime extensions so emitted declarations support NodeNext |
| `reactive.independent` | Reactive has zero external dependencies |
| `vocabulary.current` | Rejects retired vocabulary in runtime libraries and public APIs; checks project-owned production declarations in runtime libraries, examples and tooling for abbreviated names |
| `lifetime.owner` | Lifetime roots belong to execution or an existing tree |
| `contracts.owner` | Fixed Contract IDs have one defining owner |

Mechanical source rules live in the [oxlint configuration](https://github.com/Tangerg/dougong/blob/main/.oxlintrc.json): explicit `any` is forbidden everywhere; runtime libraries cannot import Node built-ins, log to the console or read `Date.now`, `performance.now` or `Math.random`; and tests import `expectTypeOf` only in public-api.types.ts.

## Verify a source change

- After changing package `exports`, shared protocols or the runtime baseline, run `pnpm generate` and verify the generated copies with `pnpm check:generated`. Runtime versions are defined in `tooling/runtime-baseline.mjs`.
- `pnpm check:architecture` checks module cycles, dependency direction and the source rules above. `pnpm check:examples` builds the workspace packages, runs the example and benchmark commands in separate Node processes, and checks their output. [Engineering architecture diagrams](https://github.com/Tangerg/dougong/blob/main/engineering/architecture-map.md)
- After building, run `pnpm check:api` to verify distribution declarations, bilingual export and error-code references, and that each homepage links every page. `pnpm check:consumer` installs real tarballs in an isolated application and checks entry points and disposal protocols in Node, Chromium, Firefox and WebKit. It also exercises browsers with native disposal symbols removed.
- `pnpm docs:build` builds both locales, checks documentation links and confirms that the navigation in the VitePress configuration lists every page exactly once. Update both homepages and navigation when adding or removing pages. Keep the two most recent released versions in the upgrade guide. Older versions are available by Git tag. [Upgrade guide](../guide/upgrading.md)

The test suite enforces these coverage floors per package. [Testing guidelines](https://github.com/Tangerg/dougong/blob/main/engineering/testing.md)

<<< ../../../vitest.config.ts#coverage-floors

## Publish a release

1. On a clean `main` that matches `origin/main`, run `pnpm release <version>`, for example `pnpm release 0.17.0`. The script runs `pnpm check`, sets the package versions, commits `chore: release <version>`, creates the annotated tag `v<version>` and pushes `main` and the tag atomically.
2. The tag triggers a build. The workflow checks each package in the release list against the tag and publishes those packages through npm trusted publishing with provenance required. Stable versions use `latest`. A prerelease uses its first identifier as the npm channel, so `0.18.0-beta.1` publishes to `beta`. The release command rejects `latest` and identifiers that npm interprets as SemVer ranges, such as `1` and `x`, before creating a commit or tag. [Release workflow](https://github.com/Tangerg/dougong/blob/main/.github/workflows/release.yml)
3. Register the workflow as the trusted publisher of each package on npm. If publishing fails partway, fix the cause and re-run the workflow. `pnpm publish` skips versions that are already published.
