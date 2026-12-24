/**
 * Pure client-side draft logic for dsh-tool-lazy.
 *
 * Keeping every mutation in plain functions makes drag/drop ordering, conflict
 * detection, and validation testable without a DOM.
 */
import type {
  GenerationSettings,
  GroupLoading,
  PresetBinding,
  ToolGroup,
  ToolLazyConfig,
  ToolScheme,
} from "../schema.js";

export interface PresetInfo {
  id: string;
  title: string;
  description?: string;
}

export interface HeatStat {
  name: string;
  n: number;
  sessions: number;
  last: number;
}

export interface SnapshotData {
  revision: number;
  config: ToolLazyConfig;
  presets: PresetInfo[];
  tools: Array<{ name: string; description?: string }>;
  presetTools: Record<string, Array<{ name: string; description?: string }>>;
  generation?: { default?: { provider: string; model: string; reasoningEffort?: string } };
  knownTools?: string[];
  stats?: { source: string };
  diagnostics?: Array<{
    sessionId?: string;
    presetId?: string;
    hidden: string[];
    opened: string[];
  }>;
  schema?: { version: number; loading: string[] };
}

export function cloneConfig<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function loadDraft(snapshot: { config: ToolLazyConfig; revision: number }): {
  draft: ToolLazyConfig;
  revision: number;
} {
  return { draft: cloneConfig(snapshot.config), revision: snapshot.revision };
}

export function updateGeneration(
  draft: ToolLazyConfig,
  field: keyof GenerationSettings,
  value: string,
): ToolLazyConfig {
  const settings = { ...draft.settings };
  const generation = { ...settings.generation };
  if (value.trim()) generation[field] = value;
  else delete generation[field];
  if (Object.keys(generation).length > 0) settings.generation = generation;
  else delete settings.generation;
  return { ...draft, settings };
}

/** 留空与 0 含义不同。非法输入保留在表单中，不交给 Host 静默取整。 */
export function updateRetention(draft: ToolLazyConfig, raw: string): ToolLazyConfig | undefined {
  const settings = { ...draft.settings };
  const value = raw.trim();
  if (!value) delete settings.keepAfterCompaction;
  else if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
    settings.keepAfterCompaction = Number(value);
  else return undefined;
  return { ...draft, settings };
}

export function parsePromptSections(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,，\n]/)
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ];
}

export function presetChoices(snapshot: SnapshotData): PresetInfo[] {
  const available = new Set(snapshot.presets.map((p) => p.id));
  const saved = Object.keys(snapshot.config.presets).filter((id) => !available.has(id));
  return [...snapshot.presets, ...saved.map((id) => ({ id, title: id }))];
}

export function newId(prefix: string, taken: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const id = `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
    if (!taken.has(id)) return id;
  }
  return `${prefix}-${Date.now().toString(36)}`;
}

export function addScheme(
  draft: ToolLazyConfig,
  title?: string,
): { config: ToolLazyConfig; schemeId: string } {
  const ids = new Set(draft.schemes.map((scheme) => scheme.id));
  const schemeId = newId("s", ids);
  const next = cloneConfig(draft);
  next.schemes.push({
    id: schemeId,
    title: title ?? `Scheme ${next.schemes.length + 1}`,
    groups: [],
  });
  return { config: next, schemeId };
}

export function removeScheme(draft: ToolLazyConfig, schemeId: string): ToolLazyConfig {
  const next = cloneConfig(draft);
  next.schemes = next.schemes.filter((scheme) => scheme.id !== schemeId);
  for (const binding of Object.values(next.presets)) {
    if (binding.schemeId === schemeId) {
      delete binding.schemeId;
    }
  }
  return next;
}

export function schemeById(
  draft: ToolLazyConfig,
  schemeId: string | undefined | null,
): ToolScheme | undefined {
  if (schemeId === undefined || schemeId === null) return undefined;
  return draft.schemes.find((scheme) => scheme.id === schemeId);
}

export function bindingOf(draft: ToolLazyConfig, presetId: string): PresetBinding {
  return draft.presets[presetId] ?? {};
}

export function ensureBinding(draft: ToolLazyConfig, presetId: string): void {
  if (draft.presets[presetId] === undefined) draft.presets[presetId] = {};
}

export function setPresetScheme(
  draft: ToolLazyConfig,
  presetId: string,
  schemeId: string | undefined,
): ToolLazyConfig {
  const next = cloneConfig(draft);
  const binding = next.presets[presetId] ?? {};
  if (schemeId === undefined) {
    delete binding.schemeId;
  } else {
    binding.schemeId = schemeId;
  }
  next.presets[presetId] = binding;
  return next;
}

export function updateScheme(
  draft: ToolLazyConfig,
  schemeId: string,
  patch: Partial<Pick<ToolScheme, "title" | "description">>,
): ToolLazyConfig {
  const next = cloneConfig(draft);
  const scheme = next.schemes.find((item) => item.id === schemeId);
  if (scheme === undefined) return next;
  if (patch.title !== undefined) scheme.title = patch.title;
  if (patch.description !== undefined) {
    if (patch.description.trim().length === 0) delete scheme.description;
    else scheme.description = patch.description;
  }
  return next;
}

export function addGroup(
  draft: ToolLazyConfig,
  schemeId: string,
  title?: string,
  toolNames: string[] = [],
): { config: ToolLazyConfig; groupId: string } {
  const next = cloneConfig(draft);
  const scheme = next.schemes.find((item) => item.id === schemeId);
  if (scheme === undefined) return { config: next, groupId: "" };
  const ids = new Set(scheme.groups.map((group) => group.id));
  const groupId = newId("g", ids);
  const takenTitles = new Set(scheme.groups.map((group) => group.title.trim().toLowerCase()));
  let candidate = title ?? "Group";
  let suffix = 2;
  while (takenTitles.has(candidate.trim().toLowerCase())) {
    candidate = `${title ?? "Group"} ${suffix}`;
    suffix += 1;
  }
  scheme.groups.push({
    id: groupId,
    title: candidate,
    loading: "ondemand",
    toolNames: [...new Set(toolNames)],
  });
  return { config: next, groupId };
}

export function removeGroup(
  draft: ToolLazyConfig,
  schemeId: string,
  groupId: string,
): ToolLazyConfig {
  const next = cloneConfig(draft);
  const scheme = next.schemes.find((item) => item.id === schemeId);
  if (scheme === undefined) return next;
  scheme.groups = scheme.groups.filter((group) => group.id !== groupId);
  return next;
}

export function updateGroup(
  draft: ToolLazyConfig,
  schemeId: string,
  groupId: string,
  patch: Partial<Pick<ToolGroup, "title" | "description" | "loading" | "promptSections">>,
): ToolLazyConfig {
  const next = cloneConfig(draft);
  const scheme = next.schemes.find((item) => item.id === schemeId);
  const group = scheme?.groups.find((item) => item.id === groupId);
  if (scheme === undefined || group === undefined) return next;
  if (patch.title !== undefined) group.title = patch.title;
  if (patch.loading !== undefined) group.loading = patch.loading;
  if (patch.description !== undefined) {
    if (patch.description.trim().length === 0) delete group.description;
    else group.description = patch.description;
  }
  if ("promptSections" in patch) {
    if (patch.promptSections === undefined) delete group.promptSections;
    else group.promptSections = [...patch.promptSections];
  }
  return next;
}

export function reorderGroups(
  draft: ToolLazyConfig,
  schemeId: string,
  groupIds: string[],
): ToolLazyConfig {
  const next = cloneConfig(draft);
  const scheme = next.schemes.find((item) => item.id === schemeId);
  if (scheme === undefined) return next;
  const byId = new Map(scheme.groups.map((group) => [group.id, group]));
  const ordered: ToolGroup[] = [];
  for (const id of groupIds) {
    const group = byId.get(id);
    if (group !== undefined) {
      ordered.push(group);
      byId.delete(id);
    }
  }
  for (const remaining of byId.values()) ordered.push(remaining);
  scheme.groups = ordered;
  return next;
}

/** Move a tool from wherever it is to a target group (or ungrouped). */
export function moveTool(
  draft: ToolLazyConfig,
  schemeId: string,
  toolName: string,
  targetGroupId: string | undefined,
  index?: number,
): ToolLazyConfig {
  const next = cloneConfig(draft);
  const scheme = next.schemes.find((item) => item.id === schemeId);
  if (scheme === undefined) return next;
  const target = scheme.groups.find((group) => group.id === targetGroupId);
  if (targetGroupId !== undefined && !target) return draft;
  for (const group of scheme.groups) {
    const position = group.toolNames.indexOf(toolName);
    if (position >= 0) {
      group.toolNames.splice(position, 1);
      if (group !== target && group.disabledTools) {
        group.disabledTools = group.disabledTools.filter((name) => name !== toolName);
        if (!group.disabledTools.length) delete group.disabledTools;
      }
    }
  }
  if (!target) return next;
  const insertion =
    index === undefined || index < 0 || index > target.toolNames.length
      ? target.toolNames.length
      : index;
  target.toolNames.splice(insertion, 0, toolName);
  return next;
}

export function removeToolsFromGroups(
  draft: ToolLazyConfig,
  schemeId: string,
  toolNames: readonly string[],
): ToolLazyConfig {
  let next = draft;
  for (const toolName of toolNames) next = moveTool(next, schemeId, toolName, undefined);
  return next;
}

export interface MissingCleanupScope {
  schemeId: string;
  groupId: string;
  /** 省略时清理该组全部不可用工具；指定时只清理该工具。 */
  toolName?: string;
}

/**
 * 只清理当前草稿中的不可用工具，保留空分组、组选项与其他工具。
 * 指定 scope 时只改动对应方案分组，不波及其他组里的同名工具。
 */
export function clearMissingTools(
  draft: ToolLazyConfig,
  knownTools: ReadonlySet<string>,
  scope?: MissingCleanupScope,
): ToolLazyConfig {
  const missing = new Set<string>();
  for (const scheme of draft.schemes) {
    if (scope !== undefined && scheme.id !== scope.schemeId) continue;
    for (const group of scheme.groups) {
      if (scope !== undefined && group.id !== scope.groupId) continue;
      for (const name of group.toolNames) {
        if (knownTools.has(name)) continue;
        if (scope?.toolName !== undefined && name !== scope.toolName) continue;
        missing.add(name);
      }
    }
  }
  if (missing.size === 0) return draft;
  const next = cloneConfig(draft);
  for (const scheme of next.schemes) {
    if (scope !== undefined && scheme.id !== scope.schemeId) continue;
    for (const group of scheme.groups) {
      if (scope !== undefined && group.id !== scope.groupId) continue;
      group.toolNames = group.toolNames.filter((name) => !missing.has(name));
      if (group.disabledTools !== undefined) {
        group.disabledTools = group.disabledTools.filter((name) => !missing.has(name));
        if (group.disabledTools.length === 0) delete group.disabledTools;
      }
    }
  }
  return next;
}

export function addToolToGroup(
  draft: ToolLazyConfig,
  schemeId: string,
  groupId: string,
  toolName: string,
): ToolLazyConfig {
  const scheme = schemeById(draft, schemeId);
  const group = scheme?.groups.find((item) => item.id === groupId);
  if (group === undefined) return draft;
  if (group.toolNames.includes(toolName)) return draft;
  return moveTool(draft, schemeId, toolName, groupId);
}

export function toggleGroupToolDisabled(
  draft: ToolLazyConfig,
  schemeId: string,
  groupId: string,
  toolName: string,
): ToolLazyConfig {
  const next = cloneConfig(draft);
  const scheme = next.schemes.find((item) => item.id === schemeId);
  const group = scheme?.groups.find((item) => item.id === groupId);
  if (group === undefined || !group.toolNames.includes(toolName)) return next;
  const set = new Set(group.disabledTools ?? []);
  if (set.has(toolName)) set.delete(toolName);
  else set.add(toolName);
  if (set.size === 0) delete group.disabledTools;
  else group.disabledTools = [...set];
  return next;
}

/** Apply an AI-generated scheme onto a scheme draft, replacing groups. */
export function applyGeneratedScheme(
  draft: ToolLazyConfig,
  schemeId: string,
  generated: {
    title?: string;
    description?: string;
    groups: Array<{ title: string; description?: string; toolNames: string[] }>;
  },
  options: { replaceExisting: boolean },
): ToolLazyConfig {
  const next = cloneConfig(draft);
  const scheme = next.schemes.find((item) => item.id === schemeId);
  if (scheme === undefined) return next;
  if (options.replaceExisting && generated.title !== undefined && generated.title.trim().length > 0)
    scheme.title = generated.title.trim();
  if (options.replaceExisting && generated.description !== undefined) {
    const description = generated.description.trim();
    if (description.length === 0) delete scheme.description;
    else scheme.description = description;
  }
  const existingIds = new Set(scheme.groups.map((group) => group.id));
  const existingTitles = new Set(
    options.replaceExisting ? [] : scheme.groups.map((group) => group.title.trim().toLowerCase()),
  );
  const claimed = new Set<string>();
  if (!options.replaceExisting) {
    for (const group of scheme.groups) for (const name of group.toolNames) claimed.add(name);
  }
  const groups: ToolGroup[] = options.replaceExisting ? [] : [...scheme.groups];
  for (const entry of generated.groups) {
    const toolNames = [...new Set(entry.toolNames)].filter((name) => !claimed.has(name));
    if (toolNames.length === 0) continue;
    for (const name of toolNames) claimed.add(name);
    let title = entry.title.trim() || "Group";
    let suffix = 2;
    while (existingTitles.has(title.toLowerCase())) {
      title = `${entry.title.trim() || "Group"} ${suffix}`;
      suffix += 1;
    }
    existingTitles.add(title.toLowerCase());
    groups.push({
      id: newId("g", existingIds),
      title,
      description:
        entry.description === undefined || entry.description.trim().length === 0
          ? title
          : entry.description.trim(),
      loading: "ondemand",
      toolNames,
    });
    existingIds.add(groups[groups.length - 1].id);
  }
  if (groups.length === (options.replaceExisting ? 0 : scheme.groups.length)) return draft;
  scheme.groups = groups;
  return next;
}

export interface DraftIssue {
  schemeId?: string;
  groupId?: string;
  path: string;
  message: string;
}

export interface GroupedToolView {
  name: string;
  groupId?: string;
  loading?: GroupLoading;
  disabledInGroup?: boolean;
}

/** Map tool name to its current group in a scheme. */
export function groupedTools(
  scheme: ToolScheme | undefined,
): Map<string, { groupId: string; loading: GroupLoading; disabledInGroup: boolean }> {
  const out = new Map<
    string,
    { groupId: string; loading: GroupLoading; disabledInGroup: boolean }
  >();
  if (scheme === undefined) return out;
  for (const group of scheme.groups) {
    for (const name of group.toolNames) {
      out.set(name, {
        groupId: group.id,
        loading: group.loading,
        disabledInGroup: (group.disabledTools ?? []).includes(name),
      });
    }
  }
  return out;
}

/** Loading/reachability counts for a scheme across all known tools. */
export interface SchemeStats {
  /** All known tools (grouped or not). */
  total: number;
  /** Tools that belong to a group of the scheme. */
  grouped: number;
  /** Grouped tools that stay visible. */
  always: number;
  /** Grouped tools shown after open_tool_group opens their group. */
  ondemand: number;
  /** Grouped tools in off groups. */
  off: number;
  /** Grouped tools disabled inside their group. */
  groupDisabled: number;
  /** Known tools outside every group; they stay resident. */
  loose: number;
  /** always + ondemand + loose. */
  effective: number;
  /** off + groupDisabled. */
  inactive: number;
}

export function schemeStats(
  scheme: ToolScheme | undefined,
  allToolNames: Iterable<string>,
): SchemeStats {
  const all = new Set(allToolNames);
  const grouped = new Set<string>();
  let always = 0;
  let ondemand = 0;
  let off = 0;
  let groupDisabled = 0;
  if (scheme !== undefined) {
    for (const group of scheme.groups) {
      const disabled = new Set(group.disabledTools ?? []);
      for (const name of group.toolNames) {
        if (grouped.has(name)) continue;
        grouped.add(name);
        if (disabled.has(name)) groupDisabled += 1;
        else if (group.loading === "always") always += 1;
        else if (group.loading === "off") off += 1;
        else ondemand += 1;
      }
    }
  }
  let loose = 0;
  for (const name of all) if (!grouped.has(name)) loose += 1;
  return {
    total: all.size,
    grouped: grouped.size,
    always,
    ondemand,
    off,
    groupDisabled,
    loose,
    effective: always + ondemand + loose,
    inactive: off + groupDisabled,
  };
}

/**
 * Client-side mirror of the Host validation so the save button can explain
 * problems before a request is sent.
 */
export function validateDraft(
  draft: ToolLazyConfig,
  _knownTools?: ReadonlySet<string>,
): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const schemeIds = new Set<string>();
  const schemeTitles = new Set<string>();
  for (const scheme of draft.schemes) {
    if (schemeIds.has(scheme.id))
      issues.push({
        schemeId: scheme.id,
        path: `scheme:${scheme.id}`,
        message: "duplicate scheme id",
      });
    schemeIds.add(scheme.id);
    const titleKey = scheme.title.trim().toLowerCase();
    if (titleKey.length === 0)
      issues.push({
        schemeId: scheme.id,
        path: `scheme:${scheme.id}:title`,
        message: "scheme title is required",
      });
    if (schemeTitles.has(titleKey))
      issues.push({
        schemeId: scheme.id,
        path: `scheme:${scheme.id}:title`,
        message: "duplicate scheme title",
      });
    schemeTitles.add(titleKey);
    const groupIds = new Set<string>();
    const groupTitles = new Set<string>();
    const assigned = new Map<string, string>();
    for (const group of scheme.groups) {
      const location = { schemeId: scheme.id, groupId: group.id };
      if (groupIds.has(group.id))
        issues.push({ ...location, path: `group:${group.id}`, message: "duplicate group id" });
      groupIds.add(group.id);
      const groupTitleKey = group.title.trim().toLowerCase();
      if (groupTitleKey.length === 0)
        issues.push({
          ...location,
          path: `group:${group.id}:title`,
          message: "group title is required",
        });
      if (groupTitles.has(groupTitleKey))
        issues.push({
          ...location,
          path: `group:${group.id}:title`,
          message: "duplicate group title",
        });
      groupTitles.add(groupTitleKey);
      if ((group.description ?? "").trim().length === 0)
        issues.push({
          ...location,
          path: `group:${group.id}:description`,
          message: "group description is required",
        });
      if (group.toolNames.length === 0) {
        issues.push({ ...location, path: `group:${group.id}`, message: "group has no tools" });
      }
      for (const toolName of group.toolNames) {
        const previous = assigned.get(toolName);
        if (previous !== undefined) {
          issues.push({
            ...location,
            path: `group:${group.id}`,
            message: `tool "${toolName}" is already in group "${previous}"`,
          });
        } else {
          assigned.set(toolName, group.title);
        }
      }
      for (const disabled of group.disabledTools ?? []) {
        if (!group.toolNames.includes(disabled)) {
          issues.push({
            ...location,
            path: `group:${group.id}`,
            message: `disabled tool "${disabled}" does not belong to this group`,
          });
        }
      }
    }
  }
  for (const presetId of Object.keys(draft.presets)) {
    const binding = draft.presets[presetId];
    if (binding.schemeId === undefined || binding.schemeId === null) continue;
    const scheme = draft.schemes.find((item) => item.id === binding.schemeId);
    if (scheme === undefined) {
      issues.push({
        path: `preset:${presetId}`,
        message: `scheme "${binding.schemeId}" does not exist`,
      });
    }
  }
  return issues;
}

/** Drag-start payload shared by tool and group drags. */
export type DragPayload =
  | { kind: "tool"; toolName: string; fromGroupId?: string; fromPool?: boolean }
  | { kind: "group"; groupId: string };

export function encodeDrag(payload: DragPayload): string {
  return JSON.stringify(payload);
}

export function decodeDrag(data: string): DragPayload | undefined {
  try {
    const parsed = JSON.parse(data) as Record<string, unknown>;
    if (parsed.kind === "tool" && typeof parsed.toolName === "string") {
      return {
        kind: "tool",
        toolName: parsed.toolName,
        ...(typeof parsed.fromGroupId === "string" ? { fromGroupId: parsed.fromGroupId } : {}),
        fromPool: parsed.fromPool === true,
      };
    }
    if (parsed.kind === "group" && typeof parsed.groupId === "string") {
      return { kind: "group", groupId: parsed.groupId };
    }
  } catch {
    // ignore invalid payloads
  }
  return undefined;
}
