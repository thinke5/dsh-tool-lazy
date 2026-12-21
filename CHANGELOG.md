# 更新日志

遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与语义化版本。

## [未发布]

### 移除

- 移除 Agent 预设级禁用工具（`presets[].disabledTools`）：数据模型、Host 校验、策略解析、设置页 UI 与客户端模型均不再支持；旧配置中该字段在读取时被忽略，工具禁用统一由分组内禁用处管理。

### 新增

- 分组可声明 `promptSections`（系统提示段映射）：分组因 `off`、组内全禁用或未打开的 `ondemand` 而不生效时，`system-prompt/assemble` 会把这些段标记为退休，使随工具单独注册的提示段（如 `computer-use:dsh-cua`）也随工具一起退出上下文；省略时按工具名套用内置默认映射（`cua_run_code`/`cua` → `computer-use:dsh-cua`），显式 `[]` 表示不撤回。
- 设置页分组描述必填：Host `validateConfig` 与客户端 `validateDraft` 同时拒绝空描述，旧配置需补描述后保存。
- `schemeStats` 统计每个方案的生效/已分组/常驻/按需/未分组/关闭/组内禁用工具数，用于方案卡片摘要与编辑弹窗统计。

### 变更

- 设置页重做：上方「Agent 预设」卡片（只有应用方案下拉），下方「分组方案」卡片（分组 chips、生效/已分组摘要、分段进度条与图例、被哪些预设使用），编辑弹窗改为 80/20 分栏（左分组、右全部工具），去掉上移/下移按钮，分组加载方式改为分段单选。
- 用户可见文案将「Preset」统一为「Agent 预设」；界面文案改为说明方案与预设解耦、未分组工具保持常驻。
- npm 包名定为 `@thinke5/dsh-tool-lazy`（仅本地构建/挂载，不发布到 npm）；`cordis.patch.yml` 的插件行 `name` 与浏览器 `ModuleLoader` id 同步改为该包名，Host/客户端内部导出名沿用 `dsh-tool-lazy`。

## [0.1.0] - 2026-12-21

首个可用版本。

### 新增

- Host 插件：方案（scheme）与 Preset 解耦，一个 Preset 最多绑定一个方案。
- 分组与加载：`always`（常驻）/ `ondemand`（模型通过 `tool_list` 打开）/ `off`（关闭）；组内禁用工具。
- 运行时：工具 guard 拦截、`tool_list` 发现工具、恢复会话打开的组、Host 能力探测降级。
- HTTP API：`GET /api/tool-lazy/snapshot`、`POST /api/tool-lazy/save`（revision 乐观锁，409 冲突 / 422 校验问题）、`POST /api/tool-lazy/suggest`、`GET /api/tool-lazy/heat`。
- AI 整理：按当前 Preset 工具生成方案标题/描述/分组并预览后替换或追加；按分组工具命名分组。
- 统计：按天分桶记录成功工具调用，支持 7 天 / 30 天 / 全部；可选联动 `dsh-context` 工具 tally，`auto` 优先 dsh-context、不可用回退本地。
- Web 设置页（注册于 `settings.section`，id `tool-lazy`，order 26）：Preset 绑定、方案/分组编辑、拖拽移动工具与重排分组、工具池搜索、AI 预览应用、调用次数与热度面板，中英双语。
- 配置持久化到 `$DSH_HOME/tool-lazy.json`（可用 `DSH_TOOL_LAZY_CONFIG` 覆盖，原子写入），统计存 `$DSH_HOME/tool-lazy-stats.json`（`DSH_TOOL_LAZY_STATS` 覆盖）。
- 工具链：Vite+（`vp check` / `vp test` / `vp pack`），产物 `lib/index.js`、`lib/client.js`；7 个测试文件 74 个用例。

### 已知限制

- 设置页仅经类型检查、单元测试与构建验证，未在真实浏览器中交互实测。
- 依赖 Host 的 `tools.getAll/schemas`、`agentPresets.acquireScope`、`connection.fetch.register` 能力探测；接口变化时会降级。
- 不修改 agent 自身作用域下的工具 `execute`，不删除 prompt section；本地统计只统计启用插件后的成功调用。
- v1 分组加载方式仅支持 `always` / `ondemand` / `off`。
