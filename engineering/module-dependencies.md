# 生产模块的直接依赖

由 `pnpm check:architecture --write-map` 从 TypeScript 模块图生成。包含类型依赖，`public` 表示包清单声明的公开入口。

| 模块 | 直接依赖 |
| --- | --- |
| `dougong/composition` | `dougong/contracts`、`dougong/contributions`、`dougong/events`、`dougong/lifetime`、`dougong/primitives` |
| `dougong/contracts` | `dougong/primitives` |
| `dougong/contributions` | `dougong/contracts`、`dougong/lifetime`、`dougong/observation`、`dougong/primitives` |
| `dougong/events` | `dougong/contracts`、`dougong/lifetime` |
| `dougong/execution` | `dougong/composition`、`dougong/contracts`、`dougong/contributions`、`dougong/events`、`dougong/inspection`、`dougong/lifetime`、`dougong/observation`、`dougong/primitives` |
| `dougong/inspection` | `dougong/composition`、`dougong/contracts`、`dougong/lifetime` |
| `dougong/lifetime` | `dougong/contracts`、`dougong/observation`、`dougong/primitives` |
| `dougong/observation` | `dougong/contracts`、`dougong/primitives` |
| `dougong/primitives` | — |
| `dougong/public` | `dougong/composition`、`dougong/contracts`、`dougong/contributions`、`dougong/events`、`dougong/execution`、`dougong/inspection`、`dougong/lifetime`、`dougong/observation`、`dougong/primitives` |
| `examples` | `dougong/public`、`platform/public`、`reactive/public` |
| `platform/activation` | `dougong/public`、`platform/admission`、`platform/artifacts`、`platform/catalog`、`platform/errors`、`platform/loaders` |
| `platform/admission` | `dougong/public`、`platform/artifacts`、`platform/errors` |
| `platform/artifacts` | `dougong/public`、`platform/errors` |
| `platform/catalog` | `dougong/public`、`platform/artifacts`、`platform/errors` |
| `platform/errors` | `dougong/public` |
| `platform/loaders` | `dougong/public` |
| `platform/public` | `platform/activation`、`platform/admission`、`platform/artifacts`、`platform/catalog`、`platform/errors`、`platform/loaders` |
| `reactive/abort` | `reactive/async-result` |
| `reactive/async-result` | — |
| `reactive/bridge` | `reactive/failures`、`reactive/protocol`、`reactive/signals` |
| `reactive/disposal-runtime` | — |
| `reactive/failures` | — |
| `reactive/observe` | `reactive/abort`、`reactive/async-result`、`reactive/failures`、`reactive/protocol` |
| `reactive/protocol` | `reactive/async-result`、`reactive/disposal-runtime` |
| `reactive/public` | `reactive/bridge`、`reactive/observe`、`reactive/protocol`、`reactive/signals` |
| `reactive/signals` | `reactive/async-result`、`reactive/failures`、`reactive/protocol` |
