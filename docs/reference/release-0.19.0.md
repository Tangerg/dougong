# Dougong 0.19.0

将应用使用的所有 Dougong 包一起升级到 0.19.0。贡献视图现在以 Installation 与 key 标识每项贡献，不再使用转义后的文本 ID。

## 从 0.18.0 升级

- `ContributionView.get()` 返回冻结的 `ContributionEntry` 数组，每项含 `installation` 与 `key`。向 `use(entry, callback)` 和 `retain(entry)` 传入条目；条目的副本指向同一贡献。删除拼接或解析 `installation/key` 文本的代码。[Core API](./core-api.md)
- `retainContributions` 的选择函数接收冻结的 `RetainedContribution` 数组，每项含 `installation`、`key` 与 `value`，并按展示顺序返回要保留的项。`RetainedContributions.get()` 返回这些项；原先读取值的地方改读 `value`。删除在每个贡献值中重复 Installation 或 key 的包装。[Core API](./core-api.md)

升级后运行应用的类型检查和集成测试。

[与 0.18.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.18.0...v0.19.0) · [English release notes](../en/reference/release-0.19.0.md)
