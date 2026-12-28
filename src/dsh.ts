/**
 * Structural interfaces for the DSH host services used by this plugin.
 *
 * The plugin deliberately avoids importing @deepseek-ai packages at runtime so
 * a Host upgrade cannot break module linking; every call is feature-detected.
 */

export interface ToolSchemaLike {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
}

export interface ToolDefinitionLike {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  execute?: (args: unknown, exec: ToolExecutionLike) => unknown;
  output?: unknown;
  [key: string]: unknown;
}

export interface ToolExecutionLike {
  name: string;
  agent?: AgentLike;
  [key: string]: unknown;
}

export interface ToolRootLike {
  getAll(scope?: unknown): readonly ToolDefinitionLike[];
  get?(name: string, scope?: unknown): ToolDefinitionLike | undefined;
  bindings?(scope?: unknown, toolStep?: unknown): readonly ToolDefinitionLike[];
  renderSdk?(toolStep?: unknown): string;
  [key: string]: unknown;
}

export interface ToolRuntimeLike {
  getAll(scope?: unknown): readonly ToolDefinitionLike[];
  schemas?(scope?: unknown): readonly ToolSchemaLike[];
  register?(tool: unknown): () => void;
  guard?(
    guard: (execution: ToolExecutionLike) => string | { reason: string } | undefined,
  ): () => void;
  restrict?(filter: { allow?: string[]; deny?: string[] }): () => void;
  selectBaseRoot?(scope?: unknown): ToolRootLike;
  selectRoot?(scope?: unknown): ToolRootLike;
  definitions?(scope?: unknown): readonly ToolDefinitionLike[];
  [key: string]: unknown;
}

export interface ToolStepLike {
  agent?: AgentLike;
  declarations?: readonly ToolDefinitionLike[];
  [key: string]: unknown;
}

export interface SessionEventLike {
  seq?: number;
  type: string;
  data?: unknown;
  [key: string]: unknown;
}

export interface SessionLike {
  id?: string;
  seq?: number;
  eventAt?(seq: number): SessionEventLike | undefined;
  [key: string]: unknown;
}

export interface AgentLike {
  id?: string;
  ctx?: {
    get?(name: string): unknown;
    on?(event: string, listener: (...args: unknown[]) => unknown): () => void;
  };
  session?: SessionLike;
  [key: string]: unknown;
}

export interface PresetDescriptorLike {
  id: string;
  title?: string;
  name?: string;
  description?: string;
  broken?: string;
  [key: string]: unknown;
}

export interface AgentPresetsLike {
  definitions?:
    | Iterable<PresetDescriptorLike>
    | Record<string, PresetDescriptorLike>
    | (() => Iterable<PresetDescriptorLike>);
  list?(): Iterable<PresetDescriptorLike> | Promise<Iterable<PresetDescriptorLike>>;
  composedPreset?(scope: unknown): string | undefined;
  presetForSession?(session: unknown): string | undefined;
  acquireScope?(id?: string): unknown;
  current?(): string | undefined;
  [key: string]: unknown;
}

export interface AgentRegistryLike {
  list(): AgentLike[];
  [key: string]: unknown;
}

export interface FetchRouteLike {
  path: string;
  methods: readonly string[];
  requestBody: string;
  fetch: (request: Request) => Response | Promise<Response>;
}

export interface ConnectionLike {
  fetch?: {
    register?(route: FetchRouteLike): () => void;
  };
  [key: string]: unknown;
}

export interface ContextLike {
  get(name: string): unknown;
  on?(event: string, listener: (...args: unknown[]) => unknown): () => void;
  effect?(callback: () => () => void, label?: string): unknown;
  [key: string]: unknown;
}

/** 只取模型步骤的实际 PTC 绑定，不用注册名全集代替声明。 */
export function sdkBindingNames(
  tools: ToolRuntimeLike | undefined,
  agent: AgentLike,
  step: unknown,
): string[] | undefined {
  if (!tools || plainRecord(step)?.agent !== agent) return;
  try {
    const root = tools.selectBaseRoot?.(agent) ?? tools.selectRoot?.(agent);
    return root?.bindings?.(agent, step).map((tool) => tool.name);
  } catch {
    return undefined;
  }
}

export function toolSchemasOf(
  tools: ToolRuntimeLike | undefined,
  scope: unknown,
): ToolSchemaLike[] {
  if (tools === undefined) return [];
  try {
    if (typeof tools.schemas === "function") {
      const schemas = tools.schemas(scope);
      if (Array.isArray(schemas)) return schemas;
    }
  } catch {
    // fall through to getAll
  }
  try {
    if (typeof tools.getAll === "function") {
      const all = tools.getAll(scope);
      if (Array.isArray(all))
        return all.map((definition) => ({
          name: definition.name,
          ...(definition.description === undefined ? {} : { description: definition.description }),
          ...(definition.parameters === undefined ? {} : { parameters: definition.parameters }),
        }));
    }
  } catch {
    // ignore
  }
  return [];
}

/**
 * Read the Host's pre-restriction tool-name universe for a scope.
 *
 * `ToolsService.names(scope).known` includes tools that are deliberately
 * absent from the current model view, for example `exit_plan_mode`, which the
 * plan-mode plugin only adds to an Agent after it enters plan mode. The method
 * is private in the Host typings, so probe it as an optional capability and
 * degrade to an empty list when the Host does not expose it.
 */
export function toolNameUniverseOf(tools: ToolRuntimeLike | undefined, scope?: unknown): string[] {
  if (tools === undefined) return [];
  const read: unknown = Reflect.get(tools, "names");
  if (typeof read !== "function") return [];
  try {
    const value: unknown = read.call(tools, scope);
    const record = plainRecord(value);
    const names = record === undefined ? value : (record.known ?? record.restrictable);
    if (names === null || typeof names !== "object") return [];
    const out: string[] = [];
    for (const entry of names as Iterable<unknown>) {
      if (typeof entry === "string" && entry.length > 0) out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

export function presetListOf(presets: AgentPresetsLike | undefined): PresetDescriptorLike[] {
  if (presets === undefined) return [];
  if (typeof presets.list === "function") {
    try {
      const value = presets.list();
      if (
        value !== null &&
        typeof value === "object" &&
        typeof (value as { then?: unknown }).then !== "function"
      ) {
        const out: PresetDescriptorLike[] = [];
        for (const entry of value as Iterable<unknown>) {
          const normalized = descriptorFrom(entry);
          if (normalized !== undefined) out.push(normalized);
        }
        if (out.length > 0) return out;
      }
    } catch {
      // ignore
    }
  }
  return presetListFromDefinitions(presets);
}

/** Async variant for hosts where presets.list() resolves a Promise. */
export async function presetListOfAsync(
  presets: AgentPresetsLike | undefined,
): Promise<PresetDescriptorLike[]> {
  if (presets === undefined) return [];
  if (typeof presets.list === "function") {
    try {
      const value = await presets.list();
      if (
        value !== null &&
        typeof value === "object" &&
        typeof (value as Iterable<unknown>)[Symbol.iterator] === "function"
      ) {
        const out: PresetDescriptorLike[] = [];
        for (const entry of value as Iterable<unknown>) {
          const normalized = descriptorFrom(entry);
          if (normalized !== undefined) out.push(normalized);
        }
        return out;
      }
    } catch {
      // fall through to definitions
    }
  }
  return presetListFromDefinitions(presets);
}

function plainRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function descriptorFrom(value: unknown, fallbackId?: string): PresetDescriptorLike | undefined {
  const record = plainRecord(value);
  if (record === undefined) return undefined;
  // The Host stores { config: { id, name, description }, ... } inside definitions.
  const nested = plainRecord(record.config) ?? record;
  const id = typeof nested.id === "string" ? nested.id : fallbackId;
  if (id === undefined || id.length === 0) return undefined;
  const name =
    typeof nested.name === "string"
      ? nested.name
      : typeof nested.title === "string"
        ? nested.title
        : undefined;
  const description = typeof nested.description === "string" ? nested.description : undefined;
  const broken = nested.broken ?? record.broken;
  return {
    id,
    ...(name === undefined ? {} : { title: name }),
    ...(description === undefined ? {} : { description }),
    ...(typeof broken === "string" ? { broken } : {}),
  };
}

function presetListFromDefinitions(presets: AgentPresetsLike): PresetDescriptorLike[] {
  try {
    const defs = presets.definitions;
    const value = typeof defs === "function" ? defs() : defs;
    if (value === undefined) return [];
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      !(Symbol.iterator in value)
    ) {
      const out: PresetDescriptorLike[] = [];
      for (const [id, descriptor] of Object.entries(value as Record<string, unknown>)) {
        const normalized = descriptorFrom(descriptor, id);
        if (normalized !== undefined) out.push(normalized);
      }
      return out;
    }
    const out: PresetDescriptorLike[] = [];
    for (const entry of value as Iterable<unknown>) {
      const normalized = descriptorFrom(entry);
      if (normalized !== undefined) out.push(normalized);
    }
    return out;
  } catch {
    return [];
  }
}

export function presetIdOfAgent(
  presets: AgentPresetsLike | undefined,
  agent: AgentLike | undefined,
): string | undefined {
  if (agent === undefined) return undefined;
  if (presets !== undefined) {
    try {
      if (typeof presets.composedPreset === "function") {
        const composed = presets.composedPreset(agent.ctx);
        if (typeof composed === "string" && composed.length > 0) return composed;
      }
    } catch {
      // ignore
    }
    try {
      if (typeof presets.presetForSession === "function" && agent.session !== undefined) {
        const declared = presets.presetForSession(agent.session);
        if (typeof declared === "string" && declared.length > 0) return declared;
      }
    } catch {
      // ignore
    }
  }
  const record = agent as Record<string, unknown>;
  for (const key of ["preset", "presetId", "agentPreset"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}
