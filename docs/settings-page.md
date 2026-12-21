# 设置页

设置页注册在 `settings.section`，id `tool-lazy`，order 26，中英双语（`src/client/i18n.ts`）。代码在 `src/client/`。

## 布局

从上到下：

1. **头部**：标题与说明、未保存提示、`重新加载`、`保存`。
2. **提示区**：加载失败、保存成功、保存失败（409 冲突带重新加载按钮、422 校验问题列表）、实时校验问题、无预设提示。
3. **主区域**（始终上下排布）：
   - 上方「Agent 预设」：每个预设一张卡片，显示名称与「应用方案」下拉（`不应用方案（使用全部工具）` 即不绑定）。绑定方案的卡片底色为完整宿主底色、边框混入强调色；未绑定的卡片背景更淡、标题弱化。面板底部有说明文字。
   - 下方「分组方案」：`共 N 个方案` 与 `＋ 新建方案`；方案卡片包含名称、描述、编辑/删除、分组 chips（颜色点表示加载方式）、`生效 N / 总数` 与 `已分组 N / 总数`、分段进度条与图例（分组常驻 / 按需 / 未分组 / 关闭 / 组内禁用，为 0 的项省略；无分组时显示“方案暂无分组”），底部显示绑定该方案的预设标签或“未被 Agent 预设使用”。
4. **工具热度**（折叠面板）：来源（自动 / 本地 / dsh-context）、时间范围（7 天 / 30 天 / 全部）、刷新、总调用次数、逐工具次数（悬停显示会话数）与 AI 模型提示。

网格列宽使用 `minmax(min(100%, …), 1fr)`，窄容器不溢出；≤980px 时预设卡片列宽降到 160px。

## 编辑弹窗

点击「编辑」或新建方案后打开原生 `<dialog>`（初始 `showModal`）：

- **顶部**：方案标题输入、描述输入、`N 个分组` / `已分组 x / 全部 y` / `应用后生效 N`；`AI 自动分组`、`完成`、`✕`。
- **AI 预览区**：建议 chip（标题 + 工具数，悬停显示描述与工具名）、`替换现有分组`、`追加为新分组`、`放弃建议`；错误显示提示。
- **主体 80/20 分栏**（≤900px 单列）：
  - 左列分组：**默认全部折叠**（只显示分组头），点折叠按钮展开；握柄拖拽重排、折叠按钮（`aria-expanded`）、标题输入、分段单选加载方式（原生 radio，`role=radiogroup`）、工具数徽标、删除、`AI 命名`；分组描述必填且空时自动展开缺失分组并阻止关闭、标红、聚焦并滚动到第一个缺失项；新建分组会自动展开并聚焦标题；工具行含名称、调用次数（来自热度）、描述（最多两行、超出滚动）、`在分组中禁用/启用`、`移出分组`、`移动到…`、拖拽排序；组底有添加工具下拉。
  - 右列「全部工具」：计数 `(筛选/总数)`、搜索、说明、可滚动列表；每项显示名称、调用次数、加载状态小标、两行描述；已分组项变灰；可拖入分组或拖回右列移出。
- **关闭**：`完成`、`✕`、Esc、点击遮罩都会走 `requestCloseEditor()`，有分组描述为空时只高亮并报错不关闭。
- **AI 自动分组**：把方案内已有工具（没有则用全部已知工具）发给 `/suggest`，返回后先预览；替换模式整组替换，追加模式只追加尚未分组的工具并跳过空组，同名分组自动加序号；生成的分组描述为空时回退为标题。

## 确认与保存

- 删除方案/分组使用 `<dialog>` 确认；删除被绑定的方案会提示受影响预设。
- 草稿保存在前端状态；有未保存修改时 `重新加载` 需二次确认。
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
