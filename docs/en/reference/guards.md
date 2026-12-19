# Repository checks and releases

Run `pnpm check` before committing. It checks generated files, types, lint, formatting, tests and coverage, unused code and architecture. It then checks the reference documentation, builds the packages, verifies the packed consumer and builds the documentation site. The examples run with the tests. CI runs `pnpm check` once and runs the tests on the oldest supported release of each Node line.

## Architecture rules

`pnpm check:architecture` reads the TypeScript module graph and checks that:

- No module cycle exists.
- Packages and responsibility directories depend only in the directions declared in the [check script](https://github.com/Tangerg/dougong/blob/main/tooling/architecture/check-architecture.mjs), and production source does not depend on tests or tooling.
- Cross-package imports use public manifest entries, which contain only named re-exports. Only `dougong/contracts` may expose contract declarations. Reactive has no external dependencies.
- Only execution and an existing Lifetime create Lifetime roots. Each fixed Contract ID has one defining location.

Mechanical source rules live in the [oxlint configuration](https://github.com/Tangerg/dougong/blob/main/.oxlintrc.json): explicit `any`, `@ts-ignore` and `@ts-nocheck` are forbidden everywhere, and expected type errors appear only in public-api.types.ts; relative imports in runtime libraries and examples carry explicit extensions; runtime libraries cannot import Node built-ins, log to the console or read `Date.now`, `performance.now` or `Math.random`; and tests import `expectTypeOf` only in public-api.types.ts.

## Verify a source change

- Run `pnpm generate` after changing shared primitives, public entry points or supported runtimes. Verify the results with `pnpm check:generated`. Both copies of the primitives come from `shared/runtime-primitives`. Package `exports` determine the library build entries and the source paths in `tsconfig.base.json`. Tests use those same paths.
- Set supported runtimes in the root `package.json`. Published packages inherit `engines.node`, and CI tests the minimum version of each range. The build uses `browserslist` for browser targets. Both getting-started guides include the generated `engineering/runtimes.md`.
- `pnpm check:architecture` checks the architecture rules above. [Engineering architecture diagrams](https://github.com/Tangerg/dougong/blob/main/engineering/architecture-map.md)
- `pnpm build` builds packages in dependency order. Vite emits JavaScript and `tsc` checks and emits declarations using `tsconfig.library.json`. A type error fails the build and prevents declaration output for the affected package. Platform builds against Core's published types. Run `pnpm --filter @dougongjs/platform... build` to build Platform and its dependencies. Source type checks and tests work without a prior build.
- `pnpm check:docs` checks exports and error codes against both locales. After a build, `pnpm check:consumer` installs the packed tarballs in isolation. It compiles ES2022 contracts with NodeNext and Bundler and loads them in a process lacking execution primitives. It compiles the full application with ES-only types under both module resolution modes and separately with DOM, WebWorker and Node types. Node runs native `using` and an isolated ES realm runs the downlevel TypeScript output. Separate processes verify each entry point with `Promise.withResolvers`, a disposal symbol or `Error.isError` missing. A Vite bundle that imports a single advanced primitive must preserve the runtime checks.
- `pnpm docs:build` builds both locales, checks documentation links and confirms that the navigation in the VitePress configuration lists every page exactly once. Update both homepages and navigation when adding or removing pages. Keep the two most recent released versions in the upgrade guide. Older versions are available by Git tag. [Upgrade guide](../guide/upgrading.md)

The test suite enforces these coverage floors per package. [Testing guidelines](https://github.com/Tangerg/dougong/blob/main/engineering/testing.md)

<<< ../../../vitest.config.ts#coverage-floors

## Publish a release

1. On a clean `main` that matches `origin/main`, run `pnpm release <version>`, for example `pnpm release 0.17.0`. The script runs `pnpm check`, sets the package versions, commits `chore: release <version>`, creates the annotated tag `v<version>` and pushes `main` and the tag atomically.
2. The tag triggers a build. The workflow checks each package in the release list against the tag and publishes those packages through npm trusted publishing with provenance required. Stable versions use `latest`. A prerelease uses its first identifier as the npm channel, so `0.18.0-beta.1` publishes to `beta`. The release command rejects `latest` and identifiers that npm interprets as SemVer ranges, such as `1` and `x`, before creating a commit or tag. [Release workflow](https://github.com/Tangerg/dougong/blob/main/.github/workflows/release.yml)
3. Register the workflow as the trusted publisher of each package on npm. If publishing fails partway, fix the cause and re-run the workflow. `pnpm publish` skips versions that are already published.
