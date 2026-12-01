# 贡献指南（CONTRIBUTING）

感谢你考虑为 UFOT 做贡献。本项目采用 [Apache License 2.0](LICENSE)，所有
贡献默认按该许可授权。提交 PR 即表示你确认有权提交这些代码，并同意其按
Apache-2.0 发布。

## 开发环境

- Go 1.22+；不需要下载额外的 SDK 或代码生成器。
- 仓库为纯后端；客户端在独立仓库，通过 `docs/client-contract.md` 接入。

## 提交前检查

```sh
gofmt -l server/                  # 必须无输出
go vet ./server/...
go test ./server/... -count=1
```

不要跳过上述任何一步。CI 会重复执行；失败则 PR 不予合并。

## 编码约定

- 遵循标准 Go 惯例：导出符号写文档注释，文件名/包名用小写。
- 注释以英文为主；中文仅限已有设计文档语境，同一文件内保持一致。
- 新依赖必须登记到 `NOTICE` 与 `THIRD_PARTY_LICENSES`，并确认许可证兼容
  Apache-2.0。
- store 包外不得出现 SQL 字符串（`server/internal/data/store` 之外的 SQL
  视为架构违规）。
- 行为变更需同步更新 `CHANGELOG.md` 与相关 `docs/` 文档。

## 提交与 PR

- Commit message 使用 `type(scope): 简述`，例如 `fix(auth): 修复令牌重放判定`。
- PR 描述说明「改了什么、为什么、如何验证」；涉及开关的行为变更注明默认值
  及回滚路径。

## 报告问题

请用 Issue 描述复现步骤、期望与实际行为、版本号。安全漏洞走
[SECURITY.md](SECURITY.md) 的私下渠道，不要公开提交。
