# @thinke5/dsh-tool-lazy

DeepSeek Harness（DSH 0.3）插件：把工具编成可复用的**分组方案**并绑定到 Agent 预设，让分组按「常驻 / 按需 / 关闭」加载，减少模型每轮看到的工具数量，同时保留随时按需打开一组工具的能力。

## 为什么需要它

Agent 可用的工具一多，系统提示/工具声明就会占用大量上下文，模型也更容易选错工具。这个插件让你：

- 把工具按用途分组，决定哪些组默认可用、哪些组要等模型主动打开、哪些组先关掉；
- 用同一套方案服务多个 Agent 预设，一个预设最多绑定一个方案；
- 在设置页里拖拽整理分组、用 AI 起草标题与描述、查看真实调用次数。

## 核心概念

- **工具（tool）**：Host 提供的可调用能力。
- **分组（group）**：一组工具，带必填描述和加载方式。
- **方案（scheme）**：可复用的分组集合，与 Agent 预设解耦；一个方案可被多个预设使用。
- **加载方式**：`always` 常驻、`ondemand` 按需（模型调用 `tool_list` 打开该组后可用）、`off` 关闭。
- **Agent 预设绑定**：预设选择应用哪个方案；不应用方案时使用全部工具。
- **组内禁用**：在分组里把某个工具标为不可用；工具仍留在组内，移出或移动分组会自动清除。
- **未分组工具**：不属于任何分组的工具始终常驻生效。

生效规则：应用方案后，常驻组、按需组（打开后）和未分组工具生效；关闭的组、组内禁用的工具不生效。没有预设级禁用。

## 模型看到什么

- 不生效的工具不会出现在模型的工具列表里，也无法被直接调用；
- 按需组的目录会通过一条持久的系统提醒消息告诉模型，模型调用 `tool_list({ group: "组名" })` 打开后，该组工具对本会话后续步骤可用；
- 插件自身依赖的 `run_code`、`tool_list` 不会被禁用；
- 已打开的组会从会话记录里恢复，上下文压缩后可按配置只保留最近使用的若干组。

细节见 [docs/architecture.md](docs/architecture.md)。

## 安装与启用

当前仅本地构建/挂载，不发布 npm：

```bash
pnpm install
pnpm run check   # 格式/类型/lint + 单测 + 构建
```

产物在 `lib/`：`lib/index.js`（Host 入口）与 `lib/client.js`（浏览器设置页）。包名 `@thinke5/dsh-tool-lazy`，通过 `cordis.patch.yml` 挂载 Host 插件，并在 DSH 设置页注册 `tool-lazy` 区块（order 26，中英双语）。构建细节见 [docs/development.md](docs/development.md)。

## 使用设置页

1. **Agent 预设**：每个预设一张卡片，选择要应用的方案（或「不应用方案（使用全部工具）」）。绑定方案的卡片底色更明确，未绑定更淡。
2. **分组方案**：查看各方案的分组标签、生效/已分组统计、进度条与图例，以及被哪些预设使用；`＋ 新建方案` 后直接进入编辑。
3. **编辑方案**：左列管理分组（折叠、拖拽重排、标题与必填描述、加载方式、删除、`AI 命名`、添加工具）；工具行可拖拽排序、`在分组中禁用/启用`、`移出分组`、`移动到…`。右列「全部工具」可搜索、拖入分组或拖回移出。
4. **AI 自动分组**：根据方案内工具生成分组建议，预览后选择替换或追加。
5. **保存**：页面使用草稿 + 显式 `保存` 按钮；校验不通过时禁用保存并列出问题，保存冲突（409）会提示重新加载。

设置页交互与文案说明见 [docs/settings-page.md](docs/settings-page.md)。

## AI 整理与调用统计

- AI 整理使用 Host 的默认生成模型，可在配置文件里用 `settings.generation` 指定 `{ provider, model, reasoningEffort? }` 覆盖。
- 调用统计默认记录经过本插件的成功工具调用（按天分桶），也可读取 dsh-context 的工具 tally；设置页热度面板可选来源（自动 / 本地 / dsh-context）与 7 天 / 30 天 / 全部时间范围。

## 数据文件与环境变量

- 配置：`$DSH_HOME/tool-lazy.json`（`DSH_HOME` 未设时为 `~/.dsh/tool-lazy.json`），可用 `DSH_TOOL_LAZY_CONFIG` 指定完整路径；含 `{ revision, config }`，原子写入。
- 本地统计：`$DSH_HOME/tool-lazy-stats.json`，可用 `DSH_TOOL_LAZY_STATS` 覆盖。
- 字段与校验规则见 [docs/configuration.md](docs/configuration.md)，HTTP 接口见 [docs/http-api.md](docs/http-api.md)。

## 已知限制

- 只支持 `always` / `ondemand` / `off` 三种分组加载方式，不支持组内按单个工具设置加载方式。
- 工具禁用只支持分组内禁用，没有 Agent 预设级禁用；旧配置里残留的 `presets[].disabledTools` 读取时会被忽略。
- 分组描述必填；旧配置中空描述的分组需要补全后才能保存。
- 依赖 Host 的 `tools.getAll / schemas`、`agentPresets.acquireScope`、`connection.fetch.register` 等能力探测，Host 升级后接口变化会降级而不是崩溃。
- 工具拦截通过 `guard` 与兼容层实现，不修改 agent 自身作用域的 `execute`，不删除 prompt section。
- 本地统计只统计启用插件后的成功调用，不回溯历史。
- 设置页经过类型检查、76 个单元测试、构建与本地 mock 数据的无头浏览器走查；尚未在真实 Host 中挂载后做完整浏览器交互实测。

## 文档

- [docs/architecture.md](docs/architecture.md)：运行时、策略解析、工具目录注入、会话恢复与兼容层。
- [docs/configuration.md](docs/configuration.md)：配置结构、归一化、校验规则与环境变量。
- [docs/http-api.md](docs/http-api.md)：`/api/tool-lazy/*` 路由与错误码。
- [docs/settings-page.md](docs/settings-page.md)：设置页布局、交互、国际化与样式。
- [docs/development.md](docs/development.md)：开发命令、构建产物、测试与约定。

## 开发

```bash
pnpm test          # 76 个单元测试（7 个文件）
pnpm run typecheck # vp check
pnpm run fmt       # 格式化
pnpm run build     # vp pack
```

更完整的约定见 [AGENTS.md](AGENTS.md) 与 [docs/development.md](docs/development.md)。
