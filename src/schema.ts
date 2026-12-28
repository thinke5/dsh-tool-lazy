/**
 * Persisted data model for dsh-tool-lazy.
 *
 * Tools, grouping schemes, and presets are separate entities:
 * - a scheme owns reusable groups;
 * - a preset links to at most one scheme; a tool is disabled inside its group.
 */

export type GroupLoading = "always" | "ondemand" | "off";

export interface ToolGroup {
  id: string;
  title: string;
  description?: string;
  loading: GroupLoading;
  toolNames: string[];
  disabledTools?: string[];
  /**
   * System-prompt section names hidden together with this group while the
   * group is not visible. Omitted means the built-in defaults for its tools;
   * an explicit empty list opts out of those defaults.
   */
  promptSections?: string[];
}

export interface ToolScheme {
  id: string;
  title: string;
  description?: string;
  groups: ToolGroup[];
}

export interface PresetBinding {
  schemeId?: string | null;
}

export interface GenerationSettings {
  provider?: string;
  model?: string;
  reasoningEffort?: string;
}

export interface ToolLazySettings {
  generation?: GenerationSettings;
  /** Keep opened groups after compaction. Empty/omitted keeps all opened groups. */
  keepAfterCompaction?: number;
}

export interface ToolLazyConfig {
  version: 1;
  schemes: ToolScheme[];
  presets: Record<string, PresetBinding>;
  settings: ToolLazySettings;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

/** 配置结构已校验；工具名仅表示可用性，不作为保存错误。 */
export function missingToolNames(
  config: ToolLazyConfig,
  knownTools: ReadonlySet<string>,
): string[] {
  const missing = new Set<string>();
  for (const scheme of config.schemes) {
    for (const group of scheme.groups) {
      for (const name of group.toolNames) {
        if (!knownTools.has(name)) missing.add(name);
      }
    }
  }
  return [...missing];
}

export const CONFIG_VERSION = 1 as const;
export const GROUP_LOADING_VALUES: readonly GroupLoading[] = ["always", "ondemand", "off"];
export const MAX_GROUP_TITLE = 80;
export const MAX_SCHEME_TITLE = 80;
export const MAX_DESCRIPTION = 500;
export const MAX_TOOL_NAME = 200;
export const MAX_PROMPT_SECTION_NAME = 200;

/**
 * Built-in prompt-section defaults keyed by the tools a group contains.
 * A group that ships a tool whose plugin also registers a standalone system
 * prompt section needs that section in its mapping, because tool hiding does
 * not remove separately registered prompt sections. Extend this table when a
 * new tool+section pair should be lazy by default.
 */
export const DEFAULT_PROMPT_SECTIONS: ReadonlyArray<{
  tools: readonly string[];
  sections: readonly string[];
}> = [{ tools: ["cua_run_code", "cua"], sections: ["computer-use:dsh-cua"] }];

/** Built-in prompt sections for a group's tools, in declaration order. */
export function defaultPromptSectionsFor(toolNames: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of DEFAULT_PROMPT_SECTIONS) {
    if (!entry.tools.some((name) => toolNames.includes(name))) continue;
    for (const section of entry.sections) {
      if (seen.has(section)) continue;
      seen.add(section);
      out.push(section);
    }
  }
  return out;
}

export function emptyConfig(): ToolLazyConfig {
  return { version: CONFIG_VERSION, schemes: [], presets: {}, settings: {} };
}

export function cloneConfig<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function newId(prefix: string, taken: ReadonlySet<string> = new Set()): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const id = `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
    if (!taken.has(id)) return id;
  }
  return `${prefix}-${Date.now().toString(36)}`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function trimmed(value: unknown, max: number): string | undefined {
  const raw = stringOf(value);
  if (raw === undefined) return undefined;
  const text = raw.trim();
  if (text.length === 0) return undefined;
  return text.slice(0, max);
}

function uniqueStrings(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    const name = trimmed(entry, max);
    if (name === undefined || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function normalizeGroups(value: unknown): ToolGroup[] {
  if (!Array.isArray(value)) return [];
  const seenTitle = new Set<string>();
  const groups: ToolGroup[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (record === undefined) continue;
    let id = trimmed(record.id, 80);
    if (id === undefined || groups.some((group) => group.id === id))
      id = newId("g", new Set(groups.map((group) => group.id)));
    let title = trimmed(record.title, MAX_GROUP_TITLE) ?? "";
    if (title.length === 0 || seenTitle.has(title)) {
      let n = groups.length + 1;
      while (seenTitle.has(`${title || "Group"} ${n}`)) n += 1;
      title = title.length === 0 ? `Group ${n}` : `${title} ${n}`;
    }
    seenTitle.add(title);
    const loading: GroupLoading =
      record.loading === "always" || record.loading === "off" || record.loading === "ondemand"
        ? record.loading
        : "ondemand";
    const description = trimmed(record.description, MAX_DESCRIPTION);
    const disabledTools = uniqueStrings(record.disabledTools, MAX_TOOL_NAME);
    const promptSections = Array.isArray(record.promptSections)
      ? uniqueStrings(record.promptSections, MAX_PROMPT_SECTION_NAME)
      : undefined;
    groups.push({
      id,
      title,
      ...(description === undefined ? {} : { description }),
      loading,
      toolNames: uniqueStrings(record.toolNames, MAX_TOOL_NAME),
      ...(disabledTools.length > 0 ? { disabledTools } : {}),
      ...(promptSections === undefined ? {} : { promptSections }),
    });
  }
  return groups;
}

function normalizeSchemes(value: unknown): ToolScheme[] {
  if (!Array.isArray(value)) return [];
  const schemes: ToolScheme[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (record === undefined) continue;
    let id = trimmed(record.id, 80);
    if (id === undefined || schemes.some((scheme) => scheme.id === id))
      id = newId("s", new Set(schemes.map((scheme) => scheme.id)));
    const title = trimmed(record.title, MAX_SCHEME_TITLE) ?? `Scheme ${schemes.length + 1}`;
    const description = trimmed(record.description, MAX_DESCRIPTION);
    schemes.push({
      id,
      title,
      ...(description === undefined ? {} : { description }),
      groups: normalizeGroups(record.groups),
    });
  }
  return schemes;
}

function normalizeBinding(value: unknown): PresetBinding {
  const record = asRecord(value);
  if (record === undefined) return {};
  const schemeId = trimmed(record.schemeId, 80);
  return schemeId === undefined ? {} : { schemeId };
}

/** Normalize a standalone preset-id → binding map (from profile YAML). */
export function normalizeBindings(value: unknown): Record<string, PresetBinding> {
  const record = asRecord(value);
  if (record === undefined) return {};
  const out: Record<string, PresetBinding> = {};
  for (const key of Object.keys(record)) {
    const id = key.trim();
    if (id.length === 0 || id.length > 200) continue;
    const binding = normalizeBinding(record[key]);
    if (binding.schemeId !== undefined) out[id] = binding;
  }
  return out;
}

/** Keep only bindings that point at an existing saved scheme. */
export function effectiveBindings(
  bindings: Record<string, PresetBinding>,
  schemes: readonly ToolScheme[],
): Record<string, PresetBinding> {
  const ids = new Set(schemes.map((scheme) => scheme.id));
  const out: Record<string, PresetBinding> = {};
  for (const [id, binding] of Object.entries(bindings)) {
    if (binding.schemeId !== undefined && binding.schemeId !== null && ids.has(binding.schemeId)) {
      out[id] = { schemeId: binding.schemeId };
    }
  }
  return out;
}

/** Combine shared global config with per-profile bindings for the runtime. */
export function withPresetBindings(
  config: ToolLazyConfig,
  bindings: Record<string, PresetBinding>,
): ToolLazyConfig {
  return { ...config, presets: effectiveBindings(bindings, config.schemes) };
}

function normalizeSettings(value: unknown): ToolLazySettings {
  const record = asRecord(value);
  if (record === undefined) return {};
  const out: ToolLazySettings = {};
  const generation = asRecord(record.generation);
  if (generation !== undefined) {
    const provider = trimmed(generation.provider, 120);
    const model = trimmed(generation.model, 160);
    const reasoningEffort = trimmed(generation.reasoningEffort, 80);
    if (provider !== undefined || model !== undefined || reasoningEffort !== undefined) {
      out.generation = {
        ...(provider === undefined ? {} : { provider }),
        ...(model === undefined ? {} : { model }),
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      };
    }
  }
  if (
    typeof record.keepAfterCompaction === "number" &&
    Number.isFinite(record.keepAfterCompaction)
  ) {
    out.keepAfterCompaction = Math.max(0, Math.floor(record.keepAfterCompaction));
  }
  return out;
}

/**
 * Normalize unknown input (for example a hand-edited file) into a valid shape.
 * Normalization never throws and never invents tool assignments.
 */
export function normalizeConfig(value: unknown): ToolLazyConfig {
  const record = asRecord(value);
  if (record === undefined) return emptyConfig();
  return {
    version: CONFIG_VERSION,
    schemes: normalizeSchemes(record.schemes),
    // Preset bindings live in the profile's cordis.patch.yml, never in global JSON.
    presets: {},
    settings: normalizeSettings(record.settings),
  };
}

/**
 * Validate semantic constraints not covered by normalization.
 */
export function validateConfig(
  config: ToolLazyConfig,
  _knownTools?: ReadonlySet<string>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const schemeIds = new Set<string>();
  const schemeTitles = new Set<string>();
  for (const scheme of config.schemes) {
    if (schemeIds.has(scheme.id))
      issues.push({ path: `schemes[${scheme.id}]`, message: "duplicate scheme id" });
    schemeIds.add(scheme.id);
    const titleKey = scheme.title.trim().toLowerCase();
    if (titleKey.length === 0)
      issues.push({ path: `schemes[${scheme.id}].title`, message: "scheme title is required" });
    if (schemeTitles.has(titleKey))
      issues.push({ path: `schemes[${scheme.id}].title`, message: "duplicate scheme title" });
    schemeTitles.add(titleKey);

    const groupIds = new Set<string>();
    const groupTitles = new Set<string>();
    const assigned = new Map<string, string>();
    for (const group of scheme.groups) {
      if (groupIds.has(group.id))
        issues.push({
          path: `schemes[${scheme.id}].groups[${group.id}]`,
          message: "duplicate group id",
        });
      groupIds.add(group.id);
      const titleKeyGroup = group.title.trim().toLowerCase();
      if (titleKeyGroup.length === 0)
        issues.push({
          path: `schemes[${scheme.id}].groups[${group.id}].title`,
          message: "group title is required",
        });
      if (groupTitles.has(titleKeyGroup))
        issues.push({
          path: `schemes[${scheme.id}].groups[${group.id}].title`,
          message: "duplicate group title",
        });
      groupTitles.add(titleKeyGroup);
      if ((group.description ?? "").trim().length === 0)
        issues.push({
          path: `schemes[${scheme.id}].groups[${group.id}].description`,
          message: "group description is required",
        });
      if (group.toolNames.length === 0)
        issues.push({
          path: `schemes[${scheme.id}].groups[${group.id}]`,
          message: "group has no tools",
        });
      for (const toolName of group.toolNames) {
        const previous = assigned.get(toolName);
        if (previous !== undefined) {
          issues.push({
            path: `schemes[${scheme.id}].groups[${group.id}]`,
            message: `tool "${toolName}" is already in group "${previous}"`,
          });
        } else {
          assigned.set(toolName, group.title);
        }
      }
      for (const disabled of group.disabledTools ?? []) {
        if (!group.toolNames.includes(disabled)) {
          issues.push({
            path: `schemes[${scheme.id}].groups[${group.id}].disabledTools`,
            message: `disabled tool "${disabled}" does not belong to this group`,
          });
        }
      }
    }
  }
  return issues;
}

export function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
