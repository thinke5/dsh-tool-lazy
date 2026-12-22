# 设置页

设置页注册在 `settings.section`，id `tool-lazy`，order 26，中英双语（`src/client/i18n.ts`）。代码在 `src/client/`。

## 布局

从上到下：

1. **头部**：标题与说明、未保存提示、`重新加载`、`保存`。
2. **提示区**：加载失败、保存成功、保存失败（409 冲突带重新加载按钮、422 校验问题列表）、实时校验问题、无预设提示。
3. **AI 与上下文压缩**：折叠时显示草稿选择的模型和保留数量。服务商 ID 与模型 ID 同时填写才覆盖宿主模型，推理强度可选。清空保留数量表示全部保留，0 表示全部关闭。所有设置统一保存后生效。
4. **主区域**：设置页可用宽度达到 790px 时，左栏为 Agent 预设，右侧为分组方案；窄容器上下排列。
   - 预设显示绑定数和方案选择器，支持直接编辑绑定方案；保留配置里有但宿主当前未列出的预设，便于解除失效绑定。
   - 方案显示加载方式分布、生效及分组计数、关联预设。点击分组标签直接定位到该分组。
5. **调用统计**：来源（自动 / 本地 / dsh-context）、时间范围（7 天 / 30 天 / 全部）、刷新、总调用次数与各工具次数。

## 编辑弹窗

点击「编辑」或新建方案后打开原生 `<dialog>`（初始 `showModal`）：

- **顶部**：名称、可选描述、分组和工具数、AI 自动分组、取消、完成编辑。
- **分组区**：支持全部展开或折叠、拖拽重排、加载方式、AI 命名、禁用、移出、跨组移动。添加工具时标明原分组。组内重排保留禁用状态。
- **系统提示段**：按工具自动匹配（省略字段）、不撤回（空数组）、自定义（中英文逗号分隔，空值等同不撤回）。自动模式会显示匹配结果。
- **工具区**：可按名称或描述搜索、只看未分组工具。支持拖拽，也可直接从每个工具的下拉框分配或移出。窄屏时工具区排在分组下方。
- **退出**：完成编辑会校验当前方案并定位问题，仅更新页面草稿；取消、Esc 或点击遮罩时，有改动则确认是否放弃本次编辑，不影响打开前的草稿。
- **AI 自动分组**：把方案内已有工具（没有则用全部已知工具）发给 `/suggest`，返回后先预览；替换模式整组替换，追加模式只追加尚未分组的工具并跳过空组，同名分组自动加序号；生成的分组描述为空时回退为标题。

## 确认与保存

- 删除方案/分组使用 `<dialog>` 确认；删除被绑定的方案会提示受影响预设。
- 保存与重新加载时暂时锁定配置区；即使是 409 冲突后的重新加载，丢弃未保存草稿也需要确认。
- 保存前做与 Host 一致的客户端校验；无改动、保存中、校验不通过时保存按钮禁用。
- 409 冲突显示当前 revision 并提供重新加载；422 逐条显示问题。

## 交互与无障碍

- 拖拽使用原生 HTML5 DnD，MIME `application/x-tool-lazy`，数据为 `DragPayload` JSON（工具带 `fromGroupId`/`fromPool`，分组带 `groupId`）。
- 按钮与输入框带 `aria-label`；分段单选为原生 radio，可键盘切换；折叠按钮维护 `aria-expanded`。
- 编辑弹窗与确认框用原生 `<dialog>`，焦点由浏览器管理。

## 国际化与样式

- `i18n.ts` 的 `zh` 是类型来源，`en: Record<keyof typeof zh, string>` 必须同时补齐。`tr(key, params)` 在宿主 locale 服务缺失时回退中文。
- 文案中用户可见的 “Preset” 统一写“Agent 预设”。
- `styles.css` 全部使用 `.tl_` 前缀，颜色来自宿主语义 token（`--dsw-alias-*`）与 `color-mix`，自定义变量集中在 `.tl_root`：`--tl-line`、`--tl-line-soft`、`--tl-bg`、`--tl-bg-strong`、`--tl-muted`、`--tl-accent`、`--tl-accent-soft`、`--tl-danger`、`--tl-warn`、`--tl-ok` 等；不引入插件主题。
- 样式通过 `style.ts` 的 `ensureStyle()` 在客户端入口注入。

## 客户端草稿模型（client/model.ts）

纯函数集合：`addScheme`、`removeScheme`、`updateScheme`、`addGroup`、`removeGroup`、`updateGroup`、`reorderGroups`、`moveTool`、`addToolToGroup`、`removeToolsFromGroups`、`toggleGroupToolDisabled`、`applyGeneratedScheme`、`setPresetScheme`、`bindingOf`、`groupedTools`、`schemeStats`、`validateDraft`、`loadDraft`、`encodeDrag/decodeDrag`。规则改动需同步 `src/schema.ts` 的 `validateConfig`。
