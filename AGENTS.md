# 协作约定

- 提交前运行 `pnpm run check`。单测和构建不能验证真实 DSH 中的交互；修改设置页时说明实测范围。
- 不直接导入 `@deepseek-ai/*` 运行时包。通过 `src/dsh.ts` 探测宿主能力，接口缺失时降级。改动工具过滤前先看[运行时约束](docs/architecture.md)。
- 客户端与 Host 只共享纯函数和类型（`src/heat.ts`、`src/schema.ts`），不要把 Node 内置模块带入浏览器。
- 只在 `src/schema.ts` 的 `validateConfig` 中维护业务校验。`src/client/model.ts` 将其重导出为 `validateDraft`；修改规则时在 `tests/clientLogic.test.ts` 补错误定位和一致性用例。
- 文档、注释、界面以简体中文为主。`i18n.ts` 的 `zh`、`en` 同步更新，Preset 统一译为「Agent 预设」。新增交互提供可访问名称，拖拽使用原生 HTML5 DnD，并保留非拖拽操作。
- 修改包名时同步 `cordis.patch.yml` 的 `name` 和浏览器 `ModuleLoader` 的 `id`。内部标识和日志前缀仍用 `dsh-tool-lazy`。
