/**
 * Bilingual UI copy for the dsh-tool-lazy settings section.
 *
 * Keys are semantic. The Host locale service owns the active language; `tr`
 * falls back to the Chinese copy when the service is absent or a key is
 * missing, so the page never renders raw keys.
 */
export const LOCALE_NS = "tool-lazy";

export const zh = {
  title: "工具懒加载",
  subtitle:
    "方案与 Agent 预设解耦：方案可以从全部工具里自由编组；Agent 预设选择一个方案后，方案内的工具按「常驻 / 按需 / 关闭」生效，方案之外的未分组工具保持常驻生效。",
  loadingData: "加载中…",
  loadFailed: "加载失败",
  reload: "重新加载",
  reloadNow: "重新加载",
  confirm: "确认",
  cancel: "取消",
  save: "保存",
  saving: "保存中…",
  saved: "已保存",
  unsaved: "有未保存的修改",
  conflict: "配置已在别处被修改（当前版本 {revision}），请重新加载后再试。",
  saveFailed: "保存失败",
  issues: "配置校验未通过",
  discardConfirm: "有未保存的修改，重新加载会丢弃它们。继续吗？",
  noPresets: "当前没有可配置的 Agent 预设",
  presets: "Agent 预设",
  presetsDefaultOn: "默认启用全部工具",
  presetScheme: "应用方案",
  presetSchemeUnbound: "不应用方案（使用全部工具）",
  presetNote:
    "Agent 预设只决定「用哪个方案」。不应用方案时使用全部工具；应用方案后，方案内分组按加载方式生效，未分组工具保持常驻生效。",
  aiModelLine: "AI 模型：{provider} / {model}",
  generationModel: "AI 使用默认生成模型（可在配置文件中指定）。",
  schemes: "分组方案",
  schemesCount: "共 {count} 个方案",
  newScheme: "＋ 新建方案",
  schemeDefaultTitle: "方案 {n}",
  groupDefaultTitle: "分组 {n}",
  noSchemes: "还没有分组方案。",
  newFirstScheme: "新建第一个方案",
  edit: "编辑",
  delete: "删除",
  noDescription: "暂无描述",
  unnamedScheme: "未命名方案",
  noGroups: "还没有分组",
  unusedByPreset: "未被 Agent 预设使用",
  usedByPresetHint: "使用该方案的 Agent 预设",
  summaryEffective: "生效 {effective} / {total}",
  summaryGrouped: "已分组 {grouped} / {total}",
  summaryAria: "生效 {effective}，不生效 {inactive}，共 {total} 个工具",
  summaryTitle:
    "生效 {effective} / {total}：方案中常驻与按需的工具 + 未分组工具（常驻）；关闭分组与组内禁用的工具不生效",
  schemeNoGroups: "方案暂无分组",
  legendAlways: "分组常驻 {count}",
  legendOndemand: "按需 {count}",
  legendLoose: "未分组 {count}",
  legendOff: "关闭 {count}",
  legendGroupDisabled: "组内禁用 {count}",
  deleteSchemeQuestion: "删除方案「{title}」？此操作不可撤销。",
  deleteSchemeBound:
    "方案「{title}」正被 {count} 个 Agent 预设使用（{presets}）。删除后这些 Agent 预设将恢复为使用全部工具。",
  deleteGroupQuestion: "删除分组「{title}」？",
  deleteGroupQuestionTools:
    "删除分组「{title}」？其中的 {count} 个工具会回到未分组状态（保持常驻生效）。",
  deleteSchemeTitle: "删除方案",
  deleteGroupTitle: "删除分组",
  editSchemeAria: "编辑方案 {title}",
  schemeNameLabel: "方案名称",
  schemeNamePlaceholder: "方案名称",
  schemeDescLabel: "方案描述",
  schemeDescPlaceholder: "方案描述（可选）",
  editorGroupsCount: "{count} 个分组",
  editorGroupedCount: "已分组 {grouped} / 全部 {total}",
  editorEffective: "应用后生效 {count}",
  editorDone: "完成",
  editorClose: "关闭编辑弹窗（Esc）",
  editorDescRequired: "请填写分组描述（{title}）",
  statAlways: "常驻 {count}",
  statLoose: "未分组 {count}",
  statOndemand: "按需 {count}",
  statOff: "关闭 {count}",
  statGroupDisabled: "组内禁用 {count}",
  aiOrganize: "AI 自动分组",
  aiOrganizeLoading: "分组中…",
  aiOrganizeHint: "根据方案中的工具生成标题、描述和分组；应用前可以预览。",
  aiLoading: "模型整理中…",
  aiFailed: "模型生成失败",
  aiNoTools: "没有可交给模型的工具。",
  aiPreviewTitle: "AI 建议",
  aiPreviewNoteExisting: "基于方案中已有的 {count} 个工具",
  aiPreviewNoteAll: "方案还没有工具，基于全部 {count} 个工具",
  aiApplyReplace: "替换现有分组",
  aiApplyAppend: "追加为新分组",
  aiCancel: "放弃建议",
  aiApplied: "已应用 AI 建议",
  aiEmptyGroups: "模型没有返回可用的分组。",
  aiNoLlm: "没有可用的 LLM 服务。",
  aiNoModel: "没有配置生成模型，请在设置或配置文件中指定。",
  aiTimeout: "模型请求超时，请重试。",
  aiBadOutput: "模型返回了无法解析的结果。",
  aiDescribeGroup: "AI 命名",
  aiDescribeGroupHint: "根据该分组的工具生成标题和描述。",
  aiDescribeGroupLoading: "命名中…",
  groups: "分组",
  groupsHint: "{groups} 组 · {tools} 个工具",
  addGroup: "＋ 新建分组",
  groupsEmptyHint: "还没有分组：点「＋ 新建分组」，或用顶部的「AI 自动分组」生成示例分组。",
  groupNameLabel: "分组名称",
  groupNamePlaceholder: "未命名分组",
  groupDescriptionLabel: "分组描述",
  groupDescriptionPlaceholder: "分组描述（必填）",
  groupPromptSectionsLabel: "隐藏时一并撤回的系统提示段",
  groupPromptSectionsPlaceholder: "留空使用默认值；例如 computer-use:dsh-cua",
  groupPromptSectionsHint:
    "逗号分隔的系统提示段名（如 computer-use:dsh-cua）。分组隐藏时这些段落会随工具一起撤回；留空按工具名自动套用内置默认映射。",
  groupDescRequired: "分组描述不能为空",
  groupCollapse: "折叠分组 {title}",
  groupExpand: "展开分组 {title}",
  groupGrip: "拖拽重排分组",
  groupLoadingAria: "分组加载方式：{title}",
  groupToolCount: "{count} 个工具",
  groupDelete: "删除",
  groupDeleteAria: "删除分组 {title}",
  groupToolsEmpty: "还没有工具：从右侧拖入，或在下方选择添加。",
  loading: "加载方式",
  loadingAlways: "常驻",
  loadingOndemand: "按需",
  loadingOff: "关闭",
  loadingAlwaysHint: "常驻：模型始终能看到该分组的工具。",
  loadingOndemandHint: "按需：模型调用 tool_list 打开该分组后才可见。",
  loadingOffHint: "关闭：该分组下的工具在该 Agent 预设下不生效。",
  toolGrip: "拖拽移动工具",
  toolCalls: "调用 {n} 次",
  toolCallsTitle: "调用 {n} 次，覆盖 {sessions} 个会话",
  calls: "{n} 次",
  toolDisabledBadge: "已禁用",
  disableInGroup: "在该分组中禁用",
  enableInGroup: "在该分组中启用",
  removeFromGroup: "移出",
  moveToGroup: "移动到…",
  moveToGroupAria: "移动 {tool} 到其他分组",
  addToolPlaceholder: "添加工具到本组…",
  allToolsInGroup: "所有工具都已在本组",
  addToolAria: "添加工具到分组 {title}",
  toolUngrouped: "未分组",
  toolGroupedIn: "已在分组：{group}（{loading}）",
  toolNotGrouped: "未分组工具，保持常驻生效",
  allTools: "全部工具",
  allToolsCount: "（{filtered} / {total}）",
  allToolsNote:
    "方案与 Agent 预设无关，可选任意工具。把工具拖到左侧分组即可加入；未分组的工具保持常驻生效。",
  dropRemoveHint: "松开即可把工具从方案中移出。",
  searchTools: "搜索工具名称或描述",
  noMatches: "没有匹配的工具。",
  noTools: "没有可用工具",
  heatTitle: "调用统计",
  heatSource: "统计来源",
  heatSourceAuto: "自动（优先 dsh-context）",
  heatSourceLocal: "本地统计",
  heatSourceContext: "dsh-context",
  heatRangeLabel: "时间范围",
  heatRange7d: "7 天",
  heatRange30d: "30 天",
  heatRangeAll: "全部",
  heatRefresh: "刷新",
  heatRefreshAria: "刷新热度",
  heatLoading: "热度读取中…",
  heatFailed: "热度读取失败",
  heatContextUnavailable: "未检测到 dsh-context 或接口不可用。",
  localStatsUnavailable: "本地统计未启用（Host 未挂载统计存储）。",
  heatEmpty: "该时间范围内还没有调用记录。",
  heatTotal: "共 {count} 次调用",
  localStatsSource: "本地计数",
  contextStatsSource: "dsh-context",
  issueSchemeTitleRequired: "方案名称不能为空",
  issueSchemeTitleDuplicate: "方案名称重复",
  issueGroupTitleRequired: "分组名称不能为空",
  issueGroupTitleDuplicate: "分组名称重复",
  issueGroupEmpty: "分组不能为空，至少放入一个工具",
  issueGroupDescriptionRequired: "分组描述不能为空",
  issueUnknownTool: "未知工具：{name}",
  issueDuplicateTool: "工具在方案中重复：{name}",
  issueDisabledNotInGroup: "分组内禁用的工具不属于该分组：{name}",
  issueSchemeMissing: "绑定的方案不存在：{id}",
} as const;

export const en: Record<keyof typeof zh, string> = {
  title: "Tool Lazy",
  subtitle:
    "Schemes and agent presets are decoupled: build schemes from every tool; when an agent preset applies a scheme, its groups load always / on demand / off, while ungrouped tools stay resident.",
  loadingData: "Loading…",
  loadFailed: "Failed to load",
  reload: "Reload",
  reloadNow: "Reload now",
  confirm: "Confirm",
  cancel: "Cancel",
  save: "Save",
  saving: "Saving…",
  saved: "Saved",
  unsaved: "Unsaved changes",
  conflict:
    "The configuration was changed elsewhere (current revision {revision}). Reload and try again.",
  saveFailed: "Failed to save",
  issues: "Validation failed",
  discardConfirm: "You have unsaved changes. Reloading discards them. Continue?",
  noPresets: "No agent preset is available",
  presets: "Agent presets",
  presetsDefaultOn: "All tools enabled by default",
  presetScheme: "Applied scheme",
  presetSchemeUnbound: "No scheme (use all tools)",
  presetNote:
    "An agent preset only decides which scheme to apply. Without a scheme all tools are available; with a scheme its groups follow their loading mode and ungrouped tools stay resident.",
  aiModelLine: "AI model: {provider} / {model}",
  generationModel: "AI uses the default generation model (override it in the config file).",
  schemes: "Schemes",
  schemesCount: "{count} schemes",
  newScheme: "+ New scheme",
  schemeDefaultTitle: "Scheme {n}",
  groupDefaultTitle: "Group {n}",
  noSchemes: "No schemes yet.",
  newFirstScheme: "Create the first scheme",
  edit: "Edit",
  delete: "Delete",
  noDescription: "No description",
  unnamedScheme: "Untitled scheme",
  noGroups: "No groups yet",
  unusedByPreset: "Not used by any agent preset",
  usedByPresetHint: "Agent presets using this scheme",
  summaryEffective: "{effective} of {total} effective",
  summaryGrouped: "{grouped} of {total} grouped",
  summaryAria: "{effective} effective, {inactive} inactive, {total} tools total",
  summaryTitle:
    "{effective} of {total} effective: always and on-demand tools of the scheme plus ungrouped tools (resident); off groups and tools disabled in a group are inactive",
  schemeNoGroups: "This scheme has no groups",
  legendAlways: "Group always {count}",
  legendOndemand: "On demand {count}",
  legendLoose: "Ungrouped {count}",
  legendOff: "Off {count}",
  legendGroupDisabled: "Disabled in group {count}",
  deleteSchemeQuestion: 'Delete scheme "{title}"? This cannot be undone.',
  deleteSchemeBound:
    'Scheme "{title}" is used by {count} agent presets ({presets}). They will fall back to using all tools.',
  deleteGroupQuestion: 'Delete group "{title}"?',
  deleteGroupQuestionTools:
    'Delete group "{title}"? Its {count} tools return to ungrouped and stay resident.',
  deleteSchemeTitle: "Delete scheme",
  deleteGroupTitle: "Delete group",
  editSchemeAria: "Edit scheme {title}",
  schemeNameLabel: "Scheme name",
  schemeNamePlaceholder: "Scheme name",
  schemeDescLabel: "Scheme description",
  schemeDescPlaceholder: "Scheme description (optional)",
  editorGroupsCount: "{count} groups",
  editorGroupedCount: "{grouped} of {total} grouped",
  editorEffective: "{count} effective after applying",
  editorDone: "Done",
  editorClose: "Close editor (Esc)",
  editorDescRequired: "Fill in the group description ({title})",
  statAlways: "Always {count}",
  statLoose: "Ungrouped {count}",
  statOndemand: "On demand {count}",
  statOff: "Off {count}",
  statGroupDisabled: "Disabled in group {count}",
  aiOrganize: "AI organize",
  aiOrganizeLoading: "Grouping…",
  aiOrganizeHint:
    "Ask the model for a title, description, and groups based on the scheme tools; preview before applying.",
  aiLoading: "Waiting for the model…",
  aiFailed: "Model request failed",
  aiNoTools: "There are no tools to send to the model.",
  aiPreviewTitle: "AI suggestion",
  aiPreviewNoteExisting: "Based on the {count} tools in the scheme",
  aiPreviewNoteAll: "The scheme has no tools yet; based on all {count} tools",
  aiApplyReplace: "Replace existing groups",
  aiApplyAppend: "Append as new groups",
  aiCancel: "Dismiss",
  aiApplied: "Suggestion applied",
  aiEmptyGroups: "The model returned no usable groups.",
  aiNoLlm: "No LLM service is available.",
  aiNoModel: "No generation model is configured; set one in the settings or config file.",
  aiTimeout: "The model request timed out; try again.",
  aiBadOutput: "The model returned a response that could not be parsed.",
  aiDescribeGroup: "AI name",
  aiDescribeGroupHint: "Generate a title and description from the tools in this group.",
  aiDescribeGroupLoading: "Naming…",
  groups: "Groups",
  groupsHint: "{groups} groups · {tools} tools",
  addGroup: "+ New group",
  groupsEmptyHint:
    "No groups yet: click + New group, or use AI organize above to generate example groups.",
  groupNameLabel: "Group name",
  groupNamePlaceholder: "Untitled group",
  groupDescriptionLabel: "Group description",
  groupDescriptionPlaceholder: "Group description (required)",
  groupPromptSectionsLabel: "Prompt sections retired with this group",
  groupPromptSectionsPlaceholder: "Empty uses defaults; e.g. computer-use:dsh-cua",
  groupPromptSectionsHint:
    "Comma-separated system-prompt section names (e.g. computer-use:dsh-cua). They are retired with the tool when this group is hidden; leave empty to use the built-in defaults for its tools.",
  groupDescRequired: "Group description is required",
  groupCollapse: "Collapse group {title}",
  groupExpand: "Expand group {title}",
  groupGrip: "Drag to reorder groups",
  groupLoadingAria: "Loading mode for group {title}",
  groupToolCount: "{count} tools",
  groupDelete: "Delete",
  groupDeleteAria: "Delete group {title}",
  groupToolsEmpty: "No tools yet: drop them from the right, or pick one below.",
  loading: "Loading mode",
  loadingAlways: "Always",
  loadingOndemand: "On demand",
  loadingOff: "Off",
  loadingAlwaysHint: "Always: the model can always see the tools in this group.",
  loadingOndemandHint: "On demand: hidden until the model calls tool_list for this group.",
  loadingOffHint: "Off: tools in this group are inactive in this agent preset.",
  toolGrip: "Drag to move the tool",
  toolCalls: "Called {n} times",
  toolCallsTitle: "{n} calls across {sessions} sessions",
  calls: "{n} calls",
  toolDisabledBadge: "Disabled",
  disableInGroup: "Disable in this group",
  enableInGroup: "Enable in this group",
  removeFromGroup: "Remove",
  moveToGroup: "Move to…",
  moveToGroupAria: "Move {tool} to another group",
  addToolPlaceholder: "Add a tool to this group…",
  allToolsInGroup: "All tools are already in this group",
  addToolAria: "Add a tool to group {title}",
  toolUngrouped: "Ungrouped",
  toolGroupedIn: "In group: {group} ({loading})",
  toolNotGrouped: "Ungrouped tool; stays resident",
  allTools: "All tools",
  allToolsCount: "({filtered} / {total})",
  allToolsNote:
    "A scheme is independent of agent presets and may use any tool. Drop tools into a group on the left; ungrouped tools stay resident.",
  dropRemoveHint: "Release to remove the tool from the scheme.",
  searchTools: "Search tool names or descriptions",
  noMatches: "No tools match the search.",
  noTools: "No tools available",
  heatTitle: "Call stats",
  heatSource: "Source",
  heatSourceAuto: "Auto (prefer dsh-context)",
  heatSourceLocal: "Local",
  heatSourceContext: "dsh-context",
  heatRangeLabel: "Range",
  heatRange7d: "7 days",
  heatRange30d: "30 days",
  heatRangeAll: "All time",
  heatRefresh: "Refresh",
  heatRefreshAria: "Refresh heat",
  heatLoading: "Loading heat…",
  heatFailed: "Failed to load heat",
  heatContextUnavailable: "dsh-context is not installed or its route is unavailable.",
  localStatsUnavailable: "Local counting is not enabled (the host has no stats store).",
  heatEmpty: "No calls recorded in this range.",
  heatTotal: "{count} calls total",
  localStatsSource: "Local",
  contextStatsSource: "dsh-context",
  issueSchemeTitleRequired: "Scheme title is required",
  issueSchemeTitleDuplicate: "Duplicate scheme title",
  issueGroupTitleRequired: "Group title is required",
  issueGroupTitleDuplicate: "Duplicate group title",
  issueGroupEmpty: "A group cannot be empty; add at least one tool",
  issueGroupDescriptionRequired: "Group description is required",
  issueUnknownTool: "Unknown tool: {name}",
  issueDuplicateTool: "Tool appears in more than one group: {name}",
  issueDisabledNotInGroup: "Disabled tool does not belong to its group: {name}",
  issueSchemeMissing: "Linked scheme does not exist: {id}",
};

export type LocaleKey = keyof typeof zh;

let boundTranslate: ((key: string, params?: Record<string, unknown>) => string) | undefined;
let activeLocale = "zh";
const listeners = new Set<() => void>();

export function bindTranslate(
  translate: ((key: string, params?: Record<string, unknown>) => string) | undefined,
): void {
  boundTranslate = translate;
}

export function setActiveLocale(locale: string | undefined): void {
  const next = locale !== undefined && locale.toLowerCase().startsWith("en") ? "en" : "zh";
  if (next === activeLocale) return;
  activeLocale = next;
  for (const listener of listeners) listener();
}

export function getActiveLocale(): string {
  return activeLocale;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Translate one UI string with fallback to the bundled copy. */
export function tr(key: string, params?: Record<string, string | number>): string {
  let text: string = key;
  if (boundTranslate !== undefined) {
    const translated = boundTranslate(key, params);
    if (typeof translated === "string" && translated.length > 0) text = translated;
  }
  if (text === key) {
    const fallback =
      ((activeLocale === "en" ? en : zh) as Record<string, string>)[key] ??
      (zh as Record<string, string>)[key];
    if (fallback !== undefined) text = fallback;
  }
  if (params !== undefined) {
    text = text.replace(/\{(\w+)\}/g, (match, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
    );
  }
  return text;
}

/** Prompt language id for the Host AI routes. */
export function promptLocale(): "zh" | "en" {
  return activeLocale === "en" ? "en" : "zh";
}
