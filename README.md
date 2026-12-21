# @thinke5/dsh-tool-lazy

DeepSeek Harness（DSH 0.3）插件：把工具编成可复用的**分组方案（scheme）**，把方案绑定到 **Preset**，让分组按需加载，从而缩小模型每轮看到的工具面；设置页提供拖拽分组、AI 整理标题/描述、实际工具调用次数统计（可选联动 dsh-context）。

## 功能

- **方案与 Preset 分离**：方案只描述分组与加载方式，可被多个 Preset 复用；一个 Preset 最多绑定一个方案，分组内的禁用工具由方案统一管理。
- **工具禁用**：只支持在分组内禁用工具（`groups[].disabledTools`）；不再有 Agent 预设级禁用。旧配置里残留的 `presets[].disabledTools` 会在读取时被忽略。
- **按需加载**：每个分组有 `always`（常驻）/ `ondemand`（按需，模型通过 `tool_list` 打开）/ `off`（关闭）三种加载方式。v1 只支持这三种，且不支持按组内单个工具调 loading。
- **实际调用次数统计**：每次成功执行工具调用记入本地按天分桶的计数（`tool-lazy-stats.json`），设置页可按 7 天 / 30 天 / 全部查看；也可选 dsh-context 的 `overview` 工具 tally 作为来源，`auto` 优先 dsh-context、不可用或为空时回退本地。
- **设置页**：「Agent 预设」卡片（只有应用方案选择器）与「分组方案」卡片（分组 chips、生效/已分组统计、分段进度条与图例、被哪些预设使用）上下排布；编辑弹窗内左列分组（折叠、拖拽重排、标题/描述/加载方式/工具列表/组内启用禁用/移动到…/添加工具），右列「全部工具」（搜索、加载状态、拖入分组或拖回移出）；工具调用徽标与热度面板。
- **AI 整理**：`AI 整理分组` 调模型根据当前 Preset 的工具生成方案标题、描述和分组，先预览再选择“替换现有分组”或“追加为新分组”；`AI 命名` 根据分组内工具生成该分组的标题和描述。
- **安全保存**：客户端先按与 Host 一致的规则校验，保存带 `revision` 乐观锁；冲突返回 409，非法配置返回 422 并逐条展示问题。

## 文件与环境变量

- 配置：`$DSH_HOME/tool-lazy.json`（`DSH_HOME` 未设时为 `~/.dsh/tool-lazy.json`），可用 `DSH_TOOL_LAZY_CONFIG` 指定完整路径。文件含 `{ revision, config }`，原子写入（临时文件 + rename）。
- 本地统计：`$DSH_HOME/tool-lazy-stats.json`，可用 `DSH_TOOL_LAZY_STATS` 覆盖。
- 生成模型：默认取 Host 当前默认模型（`agentDefaultModel.currentSelection()`）；也可在配置文件的 `config.settings.generation` 写 `{ provider, model, reasoningEffort? }`。

## 安装与挂载

1. 包名：`@thinke5/dsh-tool-lazy`（仅本地构建/挂载，当前不发布到 npm）。构建：`pnpm install`，然后 `pnpm run check`（等价于 `vp check && vp test run && vp pack`）或单独 `pnpm run build`。产物在 `lib/`：Host 入口 `lib/index.js`（ESM，`lib/index.d.ts`），浏览器入口 `lib/client.js`（CJS 包装 `window.__ModuleLoader__.load({ id: "@thinke5/dsh-tool-lazy", ... })`，external 仅 `react` / `react-dom`）。
2. Host 插件导出 `name = "dsh-tool-lazy"`、`inject = ["agentPresets", "agents", "tools", "systemPrompt"]`；由 `cordis.patch.yml` 的 bundle patch 挂载，插件行 `name` 与包名一致为 `@thinke5/dsh-tool-lazy`（浏览器 ModuleLoader id 也使用该包名，供客户端模块注册解析）。
3. 客户端导出 `name`、`inject = ["slots", "locale"]`，`package.json` 的 `dsh.client.inject` 声明 `@deepseek-ai/dsh-client-locale`、`@deepseek-ai/dsh-client-ui-settings`、`@deepseek-ai/dsh-client-ui-slots`，向 `settings.section` 注册 id `tool-lazy`、order 26 的设置区块，并提供 `zh` / `en` 文案。

## 设置页用法

- 顶部显示标题与说明、未保存提示、`重新加载` 与 `保存`；下方折叠的「工具热度」面板可选来源（自动 / 本地 / dsh-context）与时间范围（7 天 / 30 天 / 全部）、刷新，并展示总调用次数与逐工具调用次数（悬停显示会话数）及 AI 模型提示。
- 上方「Agent 预设」：每个预设一张卡片，显示名称与「应用方案」下拉（`不应用方案（使用全部工具）` 即不绑定）；卡片没有其他开关，工具禁用统一在方案分组内设置。
- 下方「分组方案」：方案卡片显示名称、描述、编辑/删除、分组 chips（颜色点表示加载方式）、`生效 N / 总数` 与 `已分组 N / 总数`、分段进度条与图例（分组常驻 / 按需 / 未分组 / 关闭 / 组内禁用，为 0 的项省略；未分组工具保持常驻生效，关闭分组和组内禁用的工具不生效），底部标签显示绑定了该方案的预设；`＋ 新建方案` 创建后直接打开编辑弹窗。
- 编辑弹窗：顶部编辑方案名称/描述，显示分组数、已分组数与应用后生效数，提供 `AI 自动分组`、`完成`、`✕`；下方 80/20 分栏。左列为分组卡片：拖握柄重排分组、折叠、标题与**必填**描述（为空时阻止关闭并标红聚焦）、分段选择常驻/按需/关闭、删除分组、`AI 命名`、添加工具下拉；工具行支持拖握柄在组间/组内排序、`在分组中禁用/启用`、`移出分组`、`移动到…` 下拉。右列「全部工具」：搜索、名称与调用次数、加载状态小标，可直接拖入分组或拖回右列移出分组。
- 方案/分组重排与工具移动只支持拖拽（无上移/下移按钮）；保存按钮在无改动、保存中或客户端校验未通过时禁用；`重新加载` 在有未保存修改时会二次确认，保存遇到 409 会提示重新加载。

## AI 行为与错误

- 路由 `POST /api/tool-lazy/suggest`：`mode: "scheme" | "group"`、`locale: "zh" | "en"`、`tools: [{ name, description? }]`，scheme 模式可带 `existing`。
- 错误码映射：`no-llm` / `no-model` → 无模型提示；`suggest/aborted` → 超时；`suggest/tool-call` / `suggest/invalid-json` / `bad-suggestion` → 模型输出无法解析；其他 → `模型生成失败: 消息`。
- 应用 AI 建议时：替换模式用建议分组整体替换现有分组；追加模式只追加建议中**尚未在任何现有分组里**的工具，并跳过没有可用工具的分组；同名分组自动加序号。AI 生成的分组描述为空时会回退为分组标题（分组描述必填）。

## 工具禁用

- 只有 **组内禁用**（`groups[].disabledTools`）：工具仍属于该分组，但在该分组里不可用；移出分组或移动到其他分组时会自动清除禁用记录；分组加载方式设为 `off` 时整组工具都不生效。
- Agent 预设不再有独立的禁用工具列表；旧配置中的 `presets[].disabledTools` 会被读取时忽略，保存后即消失。
- 分组描述必填：Host 校验（422）与客户端草稿校验都会拒绝空描述，旧配置若存在空描述分组需补上描述后才能保存。

## 路由

| 方法与路径                                   | 说明                                                                                                                                |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/tool-lazy/snapshot`                | 返回 `revision`、`config`、Preset 列表、全局工具、各 Preset 的工具目录、`knownTools`、`generation`、`stats.source`、`diagnostics`。 |
| `POST /api/tool-lazy/save`                   | 请求体 `{ revision, config }`；成功 `{ ok, revision, config }`；409 `conflict`；422 `invalid-config` 带 `issues`。                  |
| `POST /api/tool-lazy/suggest`                | 见上；无 LLM 503 `no-llm`、无模型 503 `no-model`、超时 504、模型调用/解析失败 502。                                                 |
| `GET /api/tool-lazy/heat?range=7d\|30d\|all` | 本地计数统计 `{ ok, range, source: "local", entries }`。                                                                            |
| `POST /api/dsh-context/overview`（可选）     | 客户端直接读取 dsh-context 工具 tally；不可用时 `auto` 回退本地、`dsh-context` 显示不可用提示。                                     |

## 已知限制

- 依赖 Host 的 `tools.getAll / schemas`、`agentPresets.acquireScope` 与 `connection.fetch.register`；这些接口在 Host 升级后若变化，会按能力探测降级（例如拿不到 Preset 工具目录时相关区域为空）。
- 工具拦截通过工具的 `guard` 实现，只覆盖插件能观察到的工具执行；不修改 agent 自身作用域里的 `execute`，不删除 prompt section。
- 本地统计只统计经过本插件 guard 的成功调用；历史数据从启用插件后开始，不回溯。
- 设置页通过 `vp check`、76 个单元测试（含模型逻辑、API 与 Host/客户端校验一致性）和 `vp pack` 验证，并在本地 mock 数据下用无头浏览器走查过主要交互；**仍未在真实 Host 中挂载后做浏览器实测**，拖拽、弹窗确认、AI 路由等交互在 Host 中的实际表现仍需手动走查。
- v1 只支持 `always` / `ondemand` / `off` 三种分组加载方式；不支持分组级“按工具”单独设置。

## 开发

- `pnpm test` / `pnpm test:watch`：Vitest（`tests/` 共 7 个文件 76 个用例：schema、policy、config、suggest、stats、runtime、clientLogic）。
- `pnpm run typecheck`：`vp check`（tsc + oxlint + 格式）。
- `pnpm run fmt`：格式化。
- 源码：Host 在 `src/`（`schema / policy / config / suggest / dsh / registry / catalog / runtime / routes / snapshot / index / stats / heat`），客户端在 `src/client/`（`App.tsx`、`model.ts`、`api.ts`、`i18n.ts`、`style.ts`、`styles.css`、`index.tsx`）。
