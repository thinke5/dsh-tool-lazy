/**
 * Resolve a preset's effective tool policy from the config.
 *
 * A preset links to at most one grouping scheme. The scheme owns the groups
 * (always / ondemand / off); individual tools are disabled inside their group.
 * Tools that are not in any group stay resident.
 */
import {
  defaultPromptSectionsFor,
  type PresetBinding,
  type ToolGroup,
  type ToolLazyConfig,
  type ToolScheme,
} from "./schema.js";

/** Tools the plugin itself relies on and must never disable. */
export const PROTECTED_TOOLS: readonly string[] = ["run_code", "open_tool_group"];

export interface EffectiveGroup {
  id: string;
  title: string;
  description?: string;
  loading: "always" | "ondemand" | "off";
  toolNames: string[];
  disabledTools: string[];
  /** Effective system-prompt sections hidden with this group (explicit or default). */
  promptSections: string[];
}

export interface EffectivePolicy {
  presetId: string;
  schemeId?: string;
  schemeTitle?: string;
  /** Every group of the linked scheme, in scheme order. */
  groups: EffectiveGroup[];
}

export interface OnDemandGroup {
  id: string;
  title: string;
  description?: string;
  tools: string[];
}

export interface CatalogEntry {
  id: string;
  title: string;
  description: string;
  tools: string[];
}

function normalizeGroup(group: ToolGroup): EffectiveGroup {
  return {
    id: group.id,
    title: group.title,
    ...(group.description === undefined ? {} : { description: group.description }),
    loading: group.loading,
    toolNames: [...group.toolNames],
    disabledTools: [...(group.disabledTools ?? [])],
    promptSections: [...(group.promptSections ?? defaultPromptSectionsFor(group.toolNames))],
  };
}

/**
 * System-prompt section names that must be hidden for a policy's current group
 * state: every visible group keeps its sections, hidden groups do not. A
 * section listed by any hidden group is suppressed unless another visible
 * group also lists it (visible wins). When registered tools are supplied, a
 * group with no usable registered tool is treated as hidden.
 */
export function hiddenPromptSections(
  policy: EffectivePolicy,
  openedGroupIds: ReadonlySet<string>,
  registeredTools?: ReadonlySet<string>,
): Set<string> {
  const hidden = new Set<string>();
  const visible = new Set<string>();
  for (const group of policy.groups) {
    const usable = group.toolNames.filter(
      (name) =>
        !group.disabledTools.includes(name) &&
        (registeredTools === undefined || registeredTools.has(name)),
    );
    const shown =
      usable.length > 0 &&
      (group.loading === "always" ||
        (group.loading === "ondemand" && openedGroupIds.has(group.id)));
    for (const section of group.promptSections) {
      if (shown) visible.add(section);
      else hidden.add(section);
    }
  }
  for (const section of visible) hidden.delete(section);
  return hidden;
}

export function bindingFor(config: ToolLazyConfig, presetId: string): PresetBinding {
  return config.presets[presetId] ?? {};
}

export function schemeFor(config: ToolLazyConfig, presetId: string): ToolScheme | undefined {
  const binding = bindingFor(config, presetId);
  if (binding.schemeId === undefined || binding.schemeId === null) return undefined;
  return config.schemes.find((scheme) => scheme.id === binding.schemeId);
}

export function resolvePolicy(config: ToolLazyConfig, presetId: string): EffectivePolicy {
  const scheme = schemeFor(config, presetId);
  return {
    presetId,
    ...(scheme === undefined ? {} : { schemeId: scheme.id, schemeTitle: scheme.title }),
    groups: scheme === undefined ? [] : scheme.groups.map(normalizeGroup),
  };
}

/** A copy of the config with protected tools removed from all groups and disabled lists. */
export function protectFromConfig(config: ToolLazyConfig): ToolLazyConfig {
  const clone = JSON.parse(JSON.stringify(config)) as ToolLazyConfig;
  const isProtected = (name: string) => PROTECTED_TOOLS.includes(name);
  for (const scheme of clone.schemes) {
    for (const group of scheme.groups) {
      group.toolNames = group.toolNames.filter((name) => !isProtected(name));
      if (group.disabledTools !== undefined) {
        group.disabledTools = group.disabledTools.filter((name) => !isProtected(name));
        if (group.disabledTools.length === 0) delete group.disabledTools;
      }
    }
  }
  return clone;
}

/** The group a tool belongs to in this policy, or undefined when ungrouped. */
export function groupForTool(
  policy: EffectivePolicy,
  toolName: string,
): EffectiveGroup | undefined {
  return policy.groups.find((group) => group.toolNames.includes(toolName));
}

/**
 * On-demand groups that have at least one usable tool. When registered tools
 * are supplied, only tools currently present in the registry count; a group
 * whose tools all come from a disabled plugin is omitted.
 */
export function onDemandGroups(
  policy: EffectivePolicy,
  registeredTools?: ReadonlySet<string>,
): OnDemandGroup[] {
  const out: OnDemandGroup[] = [];
  for (const group of policy.groups) {
    if (group.loading !== "ondemand") continue;
    const disabled = new Set(group.disabledTools);
    const tools = group.toolNames.filter(
      (name) => !disabled.has(name) && (registeredTools === undefined || registeredTools.has(name)),
    );
    if (tools.length === 0) continue;
    out.push({
      id: group.id,
      title: group.title,
      ...(group.description === undefined ? {} : { description: group.description }),
      tools,
    });
  }
  return out;
}

export function catalogEntriesFromGroups(groups: readonly OnDemandGroup[]): CatalogEntry[] {
  return groups.map((group) => ({
    id: group.id,
    title: group.title,
    description: group.description ?? "",
    tools: [...group.tools],
  }));
}

/** Find an on-demand group by title (case-insensitive) or id. */
export function findOnDemandGroup(
  groups: readonly OnDemandGroup[],
  query: string,
): OnDemandGroup | undefined {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return undefined;
  return (
    groups.find((group) => group.title.toLowerCase() === needle) ??
    groups.find((group) => group.id.toLowerCase() === needle)
  );
}

/**
 * Why a tool is hidden under this policy and opened-group set, or undefined
 * when the tool should remain available.
 */
export function hiddenReason(
  policy: EffectivePolicy,
  toolName: string,
  openedGroupIds: ReadonlySet<string>,
): string | undefined {
  return reasonForGroup(groupForTool(policy, toolName), toolName, openedGroupIds);
}

function reasonForGroup(
  group: EffectiveGroup | undefined,
  toolName: string,
  openedGroupIds: ReadonlySet<string>,
): string | undefined {
  if (group === undefined || PROTECTED_TOOLS.includes(toolName)) return undefined;
  if (group.disabledTools.includes(toolName)) {
    return `tool ${JSON.stringify(toolName)} is disabled in group ${JSON.stringify(group.title)}`;
  }
  if (group.loading === "off") {
    return `tool ${JSON.stringify(toolName)} belongs to group ${JSON.stringify(group.title)} which is turned off`;
  }
  if (group.loading === "ondemand" && !openedGroupIds.has(group.id)) {
    return `tool ${JSON.stringify(toolName)} belongs to on-demand group ${JSON.stringify(group.title)}; call open_tool_group with {"group":"${group.title}"} first`;
  }
  return undefined;
}

/** All tool names hidden under the policy for the opened-group set. */
export function hiddenToolNames(
  policy: EffectivePolicy,
  openedGroupIds: ReadonlySet<string>,
  knownTools: Iterable<string>,
): Set<string> {
  const hidden = new Set<string>();
  const groups = new Map<string, EffectiveGroup>();
  for (const group of policy.groups) {
    for (const name of group.toolNames) if (!groups.has(name)) groups.set(name, group);
  }
  for (const name of knownTools) {
    if (reasonForGroup(groups.get(name), name, openedGroupIds) !== undefined) hidden.add(name);
  }
  return hidden;
}

/** Tools permanently disabled (not merely on-demand and unopened). */
export function disabledToolNames(policy: EffectivePolicy): Set<string> {
  const out = new Set<string>();
  for (const group of policy.groups) {
    for (const toolName of group.toolNames) {
      if (PROTECTED_TOOLS.includes(toolName)) continue;
      if (group.loading === "off" || group.disabledTools.includes(toolName)) out.add(toolName);
    }
  }
  return out;
}

/** Flatten a policy into its display model for the client snapshot. */
export function policySummary(policy: EffectivePolicy) {
  return {
    presetId: policy.presetId,
    ...(policy.schemeId === undefined ? {} : { schemeId: policy.schemeId }),
    ...(policy.schemeTitle === undefined ? {} : { schemeTitle: policy.schemeTitle }),
    groups: policy.groups.map((group) => ({
      id: group.id,
      title: group.title,
      ...(group.description === undefined ? {} : { description: group.description }),
      loading: group.loading,
      toolNames: [...group.toolNames],
      disabledTools: [...group.disabledTools],
      promptSections: [...group.promptSections],
    })),
  };
}
