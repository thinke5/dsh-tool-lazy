# 更新日志

## [未发布]

### 按 profile 保存 Agent 预设绑定（不兼容旧绑定）

**升级后请重新选择方案。** Agent 预设与方案的绑定不再保存在全局 `tool-lazy.json` 中，旧配置里的 `config.presets` 会被忽略、不迁移。

- 方案仍在全局共享（草稿 + 手动保存）；预设选择哪个方案按 profile 隔离，保存在当前 profile 的 `cordis.patch.yml` 中插件的 `config.presets` 下。
- 预设方案选择后立即保存，不进入草稿；「保存」按钮只负责方案，移到「分组方案」标题旁。

兼容 DSH 0.4：`engines.dsh` 放宽为 `>=0.3.0-rc.1 <1.0.0-0`。已对照 0.4.1-alpha.1 的 tools、agentPresets、systemPrompt、session 与客户端 slots/locale 接口确认所用宿主 API 仍然可用；0.4.1 移除的 `agentPresets.recompose` 与 Cordis 生命周期变更为 `FiberError`/`fiber.isLive`，本插件未使用这些接口。

**升级前请检查禁用规则。** 旧配置中预设级的 `disabledTools` 会被忽略。请把禁用项移到对应分组；若只有部分预设需要禁用，请为它们单独建方案。旧分组还需补齐描述才能保存。

- 分组可通过 `promptSections` 撤回不再适用的系统提示段，支持[自动匹配和自定义映射](docs/configuration.md)。
- 设置页分开管理 Agent 预设和方案，显示方案使用情况和工具分布。
- 本地挂载包名改为 `@thinke5/dsh-tool-lazy`。

## [0.1.0] - 2026-12-21

首次支持跨预设复用分组方案、按需加载与会话恢复、AI 分组及调用统计，提供 Web 设置页和 HTTP 接口。
