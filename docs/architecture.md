# 架构与运行时

## 模块划分

| 文件                           | 职责                                                                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                 | Host 插件入口：`name = "dsh-tool-lazy"`、`inject = ["agentPresets", "agents", "tools", "systemPrompt"]`；读取配置、启动运行时、注册 `tool_list` 发现工具与 HTTP 路由。 |
| `src/schema.ts`                | 数据模型、`normalizeConfig`、`validateConfig`（Host 校验唯一真源）。                                                                                                   |
| `src/config.ts`                | `ConfigStore`：带 revision 的原子读写（临时文件 + rename），串行化并发保存。                                                                                           |
| `src/policy.ts`                | 从配置解析某个预设的生效策略：分组、组内禁用、`always/ondemand/off`；计算隐藏工具与隐藏原因。                                                                          |
| `src/runtime.ts`               | 每个 agent 的运行时状态：隐藏集合、已打开分组、guard、前缀注入与会话事件处理。                                                                                         |
| `src/registry.ts`              | 对 DSH 0.3 `ToolsService.getAll` 与 PTC root `bindings()/renderSdk()` 的兼容包装，按 agent 隐藏工具。                                                                  |
| `src/catalog.ts`               | 生成按需分组目录消息，按 digest 去重；解析普通调用和 PTC 的分组参数。                                                                                                  |
| `src/dsh.ts`                   | 宿主服务的结构化接口与能力探测辅助（不直接 import `@deepseek-ai/*`）。                                                                                                 |
| `src/suggest.ts`               | AI 建议：方案分组、分组命名；模型选择、流式响应收集、JSON 解析。                                                                                                       |
| `src/stats.ts` / `src/heat.ts` | 本地按天调用计数与 dsh-context tally 解析/合并；`heat.ts` 是浏览器可用的纯函数。                                                                                       |
| `src/routes.ts`                | HTTP `/api/tool-lazy/*`。                                                                                                                                              |
| `src/client/*`                 | 设置页：`App.tsx`、`model.ts`（草稿逻辑与客户端校验）、`api.ts`、`i18n.ts`、`styles.css`、`style.ts`、`index.tsx`。                                                    |

## 策略解析（policy.ts）

`resolvePolicy(config, presetId)` 只依赖该预设绑定的方案：

- `disabledTools`（预设级）已移除；`PresetBinding` 只保留 `schemeId`。
- `EffectivePolicy = { presetId, schemeId?, schemeTitle?, groups }`，每个 `EffectiveGroup` 含 `title/description/loading/toolNames/disabledTools`。
- `hiddenReason(policy, toolName, openedGroupIds)` 的判断顺序：保护工具 → 找所属组 → 不在任何组则可见 → 组内禁用 → `off` 组 → `ondemand` 且未打开 → 其余可见。
- `disabledToolNames(policy)` 返回永久不可用的工具（`off` 组 + 组内禁用 + 受保护工具除外），供诊断/快照使用。
- `onDemandGroups(policy)` 只返回仍有可用工具（去掉组内禁用）的按需组，用于目录与 `tool_list`。
- 受保护工具 `PROTECTED_TOOLS = ["run_code", "tool_list"]` 永不隐藏。

## 运行时（runtime.ts）

`ToolLazyRuntime.start()` 监听 `agent/created`、`agent/disposed`、`tools/change`、`session/event`、`agent/pre-step`、`system-prompt/assemble`，并安装 tools 兼容层。

- `syncState`：按 agent 所属预设解析策略，结合已打开组算出 `hidden`，用 `tools.restrict({ deny })` 与兼容层一起过滤。
- `installGuard`：agent 作用域的 guard，对隐藏工具的直接执行返回原因字符串。
- `registerDiscoveryTool`：全局注册 `tool_list`（参数 `{ group: string }`），由本次调用的 agent 打开组。
- `openGroup`：按标题（大小写不敏感）或 id 查找按需组，记入 `opened` 并刷新隐藏集合。
- `onPreStep`：调用下一个 handler 后，若决策为 `enter`，根据当前按需组与目录历史追加/更新一条 `source.kind = "dsh-tool-lazy-catalog"` 的 user 消息（带 digest 去重；目录为空且从未发布时不注入）。
- `onSystemPromptAssemble`：`system-prompt/assemble` waterfall 中，对 `hiddenPromptSections(policy, opened)` 命中的提示段打上 `retire: true`（`text` 为 `The earlier instructions from <name> no longer apply.`），让 Host 走自身的退休/撤回机制；未命中的段落原样返回。映射来自分组的 `promptSections`，省略时按工具名套用 `DEFAULT_PROMPT_SECTIONS`（`cua_run_code`/`cua` → `computer-use:dsh-cua`）。
- `restoreOpened`：初始化时按顺序回放一次历史；`consumeEvent` 处理回放与实时事件，只有实时事件会记账。
- `compact`：成功的 `compaction/end` 按 `settings.keepAfterCompaction` 保留最近使用的组。每组取成员工具在 `tool/call` 和 `tool/ptc-dispatch` 中最后出现的最大顺序；未配置则全部保留，0 则全部关闭。
- `recordCall`：从 `tool/result`（非错误、非 `run_code`）和 `tool/ptc-dispatch` 记账，写入 `LocalStatsStore`。
- `diagnostics()`：各 agent 的隐藏/已打开工具，供快照返回。

## 兼容层（registry.ts）

`tools.restrict()` 只隐藏继承来的（全局/预设）注册，agent 自身作用域注册的工具仍可见可调。为覆盖所有工具，兼容层在 `ToolsService` 原型与 PTC root 上包装 `getAll(scope)`、`bindings()`、`renderSdk()`，按 owner 共享 hooks；通过 `Symbol.for("dsh-tool-lazy.registry-compat")` 做引用计数，插件热重载不会叠加包装，卸载时还原。

## 会话与目录消息

- 目录只包含 `ondemand` 且至少有一个可用工具的组，格式见 `catalog.ts`，用 `<available_tool_groups>` 包裹。
- 首次发布与后续更新文案不同；更新时告知模型新的完整目录替换旧目录。
- `compaction/end` 后如果保留了组但模型历史被截断，目录重置由 `catalogHistory`/`applyCatalogDecision` 处理（`reset` 参数）。
- 模型消息的 `source` 记录目录 entries，便于从会话日志回放与恢复打开组。

## 会话恢复

普通 `tool_list` 调用按 `callId` 配对成功结果，PTC 分发直接处理成功事件。分组按标题或 id 匹配，忽略大小写。压缩与开组按事件顺序生效，未完成调用可跨越回放与实时事件边界。实时事件无需重新读取历史。

## 测试覆盖点

- `tests/policy.test.ts`：策略解析、隐藏原因、按需组、受保护工具。
- `tests/runtime.test.ts`：隐藏集合、打开组、目录注入与去重、会话恢复、compaction 保留、guard、统计记录。
- `tests/clientLogic.test.ts`：草稿模型、客户端校验与 Host 一致性、API 客户端、schemeStats。
