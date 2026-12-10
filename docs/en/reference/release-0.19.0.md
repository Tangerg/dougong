# Dougong 0.19.0

Upgrade all Dougong packages your application uses to 0.19.0 together. Contribution views now name each contribution by its Installation and key instead of an escaped text ID.

## Upgrade from 0.18.0

- `ContributionView.get()` returns frozen `ContributionEntry` records with `installation` and `key`. Pass an entry to `use(entry, callback)` and `retain(entry)`; a copy of an entry names the same contribution. Remove any code that built or parsed `installation/key` text. [Core API](./core-api.md)
- `retainContributions` selectors receive a frozen array of `RetainedContribution` records with `installation`, `key` and `value`, and return the records to keep in display order. `RetainedContributions.get()` returns those records; read `value` where you previously read the bare value. Drop wrappers that repeated the Installation or key inside each contributed value. [Core API](./core-api.md)

After upgrading, run your application's type checks and integration tests.

[Full changes since 0.18.0](https://github.com/Tangerg/dougong/compare/v0.18.0...v0.19.0) · [中文发布说明](../../reference/release-0.19.0.md)
