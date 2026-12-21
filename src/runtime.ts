/**
 * Per-agent runtime for dsh-tool-lazy.
 *
 * Responsibilities:
 *  - resolve the preset's effective policy and hidden tool set;
 *  - add agent-scoped guards and registry compat hooks;
 *  - open on-demand groups via tool_list and restore open groups from the log;
 *  - inject/update the group catalog before each model step;
 *  - count successful tool calls for the local heat fallback.
 */
import {
  catalogEntriesFromGroups,
  disabledToolNames,
  findOnDemandGroup,
  hiddenReason,
  hiddenToolNames,
  onDemandGroups,
  hiddenPromptSections,
  protectFromConfig,
  resolvePolicy,
  type EffectivePolicy,
} from "./policy.js";
import {
  applyCatalogDecision,
  catalogHistory,
  isEnterDecision,
  restoredOpenedGroups,
} from "./catalog.js";
import {
  presetIdOfAgent,
  toolNameUniverseOf,
  type AgentLike,
  type AgentPresetsLike,
  type ContextLike,
  type SessionEventLike,
  type ToolRuntimeLike,
} from "./dsh.js";
import { installToolsCompat, readRawDefinitions } from "./registry.js";
import { PROTECTED_TOOLS } from "./policy.js";
import type { LocalStatsStore } from "./stats.js";
import type { ToolLazyConfig } from "./schema.js";

export const DISCOVERY_TOOL_NAME = "tool_list";
const PROBE_SESSION_ID = "dsh-tool-lazy-probe-internal-v1";

interface AgentState {
  agent: AgentLike;
  presetId?: string;
  hidden: Set<string>;
  opened: Set<string>;
  guard?: () => void;
  restriction?: () => void;
  /** Sorted hidden names the current restriction was built from; skips redundant rewrites. */
  restrictionKey?: string;
  callScanSeq: number;
  pendingCalls: Map<string, string>;
  openedScanSeq: number;
  lastKnownTools: Set<string>;
}

export interface RuntimeOptions {
  ctx: ContextLike;
  presets: () => AgentPresetsLike | undefined;
  tools: () => ToolRuntimeLike | undefined;
  config: () => ToolLazyConfig;
  stats?: LocalStatsStore;
  onNotice?: (message: string) => void;
}

export class ToolLazyRuntime {
  private readonly states = new Map<AgentLike, AgentState>();
  private readonly stateBySession = new Map<string, AgentState>();
  private readonly disposers: Array<() => void> = [];
  private readonly uninstallCompat: Array<() => void> = [];
  private started = false;
  private knownTools = new Set<string>();
  private observedSchemas = new Map<string, Map<string, { name: string; description?: string }>>();
  private refreshing = false;
  private refreshScheduled = false;

  constructor(private readonly options: RuntimeOptions) {}

  private get ctx(): ContextLike {
    return this.options.ctx;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    const tools = this.options.tools();
    if (tools !== undefined) {
      const uninstall = installToolsCompat(
        tools,
        {
          hiddenFor: (scope) => this.hiddenForScope(scope),
          exempt: (scope) => this.isProbeScope(scope),
        },
        this,
      );
      this.uninstallCompat.push(uninstall);
    }
    const on = this.ctx.on?.bind(this.ctx);
    if (on !== undefined) {
      this.disposers.push(
        on("agent/created", (...args: unknown[]) => {
          const agent = asAgent(args[0]);
          if (agent !== undefined) this.observeAgent(agent);
        }),
      );
      this.disposers.push(
        on("agent/disposed", (...args: unknown[]) => {
          const agent = asAgent(args[0]);
          if (agent !== undefined) this.dropAgent(agent);
        }),
      );
      this.disposers.push(on("tools/change", () => this.onToolsChange()));
      this.disposers.push(
        on("session/event", (...args: unknown[]) => {
          const session = args[0] as { id?: string } | undefined;
          const event = args[1] as SessionEventLike | undefined;
          if (event === undefined) return;
          this.onSessionEvent(session?.id, event);
        }),
      );
      this.disposers.push(
        on("agent/pre-step", (payload: unknown, next: unknown) => {
          if (typeof next !== "function") return payload;
          return this.onPreStep(payload, next as () => Promise<unknown>);
        }),
      );
      this.disposers.push(
        on("system-prompt/assemble", (...args: unknown[]) => {
          const next = args[2];
          if (typeof next !== "function") return args[0];
          return this.onSystemPromptAssemble(args[0], args[1], next as () => Promise<unknown>);
        }),
      );
    }
    this.observeExistingAgents();
  }

  dispose(): void {
    for (const state of this.states.values()) {
      state.guard?.();
      state.guard = undefined;
      state.restriction?.();
      state.restriction = undefined;
    }
    this.states.clear();
    this.stateBySession.clear();
    for (const disposer of this.disposers.splice(0)) {
      try {
        disposer();
      } catch {
        // ignore
      }
    }
    for (const uninstall of this.uninstallCompat.splice(0)) {
      try {
        uninstall();
      } catch {
        // ignore
      }
    }
    this.started = false;
  }

  /** Update hidden sets for every live agent after a config or tool change. */
  refresh(): void {
    this.refreshScheduled = true;
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      while (this.refreshScheduled) {
        this.refreshScheduled = false;
        for (const state of Array.from(this.states.values())) this.syncState(state);
      }
    } finally {
      this.refreshing = false;
    }
  }

  private isProbeScope(scope: unknown): boolean {
    if (scope === null || scope === undefined || typeof scope !== "object") return false;
    const record = scope as Record<string, unknown>;
    const id = record.id ?? (record.session as { id?: unknown } | undefined)?.id;
    return id === PROBE_SESSION_ID;
  }

  private observeExistingAgents(): void {
    const agents = this.ctx.get("agents") as { list?(): AgentLike[] } | undefined;
    for (const agent of agents?.list?.() ?? []) this.observeAgent(agent);
  }

  private observeAgent(agent: AgentLike): void {
    const existing = this.states.get(agent);
    if (existing !== undefined) {
      this.syncState(existing);
      return;
    }
    const sessionId = agent.session?.id ?? agent.id;
    const state: AgentState = {
      agent,
      hidden: new Set(),
      opened: new Set(),
      callScanSeq: 0,
      pendingCalls: new Map(),
      openedScanSeq: 0,
      lastKnownTools: new Set(),
    };
    this.states.set(agent, state);
    if (typeof sessionId === "string") this.stateBySession.set(sessionId, state);
    this.restoreOpened(state);
    this.installGuard(state);
    this.syncState(state);
  }

  private dropAgent(agent: AgentLike): void {
    const state = this.states.get(agent);
    if (state === undefined) return;
    state.guard?.();
    state.restriction?.();
    this.states.delete(agent);
    const sessionId = agent.session?.id ?? agent.id;
    if (typeof sessionId === "string" && this.stateBySession.get(sessionId) === state) {
      this.stateBySession.delete(sessionId);
    }
  }

  private restoreOpened(state: AgentState): void {
    const presetId = this.presetIdFor(state.agent);
    const policy = resolvePolicy(this.options.config(), presetId ?? "");
    const groups = onDemandGroups(policy);
    const byTitle = new Map<string, string>();
    for (const group of groups) byTitle.set(group.title.toLowerCase(), group.id);
    const restored = restoredOpenedGroups(state.agent.session, (title) =>
      byTitle.get(title.toLowerCase()),
    );
    for (const id of restored) state.opened.add(id);
    const seq = state.agent.session?.seq ?? 0;
    state.openedScanSeq = seq;
    state.callScanSeq = seq;
  }

  private policyFor(presetId: string | undefined): EffectivePolicy {
    return resolvePolicy(protectFromConfig(this.options.config()), presetId ?? "");
  }

  private presetIdFor(agent: AgentLike): string | undefined {
    return presetIdOfAgent(this.options.presets(), agent);
  }

  private collectKnownTools(agent: AgentLike): Set<string> {
    const known = new Set<string>();
    const scoped = agent.ctx?.get?.("tools") as ToolRuntimeLike | undefined;
    if (scoped !== undefined) {
      for (const definition of readRawDefinitions(scoped, agent)) known.add(definition.name);
    }
    const tools = this.options.tools();
    if (tools !== undefined) {
      for (const definition of readRawDefinitions(tools, agent)) known.add(definition.name);
      // Include progressively disclosed tools (for example exit_plan_mode) so
      // grouping/off policies also govern them before their first appearance.
      for (const name of toolNameUniverseOf(tools, agent)) known.add(name);
    }
    for (const name of this.knownTools) known.add(name);
    return known;
  }

  private syncState(state: AgentState): void {
    const presetId = this.presetIdFor(state.agent);
    if (presetId !== undefined) state.presetId = presetId;
    const policy = this.policyFor(state.presetId);
    const known = this.collectKnownTools(state.agent);
    state.lastKnownTools = known;
    for (const name of known) this.knownTools.add(name);
    const next = hiddenToolNames(policy, state.opened, known);
    state.hidden = next;
    this.applyRestriction(state, next);
  }

  private applyRestriction(state: AgentState, hidden: ReadonlySet<string>): void {
    const scoped = state.agent.ctx?.get?.("tools") as ToolRuntimeLike | undefined;
    if (scoped === undefined || typeof scoped.restrict !== "function") return;
    const deny = [...hidden].filter((name) => !PROTECTED_TOOLS.includes(name)).sort();
    const key = deny.join("\n");
    // restrict() and its disposer emit tools/change synchronously, which calls
    // refresh() again. Only rewrite the restriction when the mask really changed.
    if (state.restrictionKey === key) return;
    state.restrictionKey = key;
    state.restriction?.();
    state.restriction = undefined;
    if (deny.length === 0) return;
    try {
      state.restriction = scoped.restrict({ deny });
    } catch {
      // Some names are own-scope or not inherited; the compat filter and guard still apply.
      state.restrictionKey = undefined;
    }
  }

  private installGuard(state: AgentState): void {
    const scoped = state.agent.ctx?.get?.("tools") as ToolRuntimeLike | undefined;
    if (scoped === undefined || typeof scoped.guard !== "function") return;
    try {
      state.guard = scoped.guard((execution) => {
        const name = execution.name;
        if (!state.hidden.has(name)) return undefined;
        const policy = this.policyFor(state.presetId);
        return (
          hiddenReason(policy, name, state.opened) ??
          `tool ${JSON.stringify(name)} is hidden by dsh-tool-lazy`
        );
      });
    } catch {
      state.guard = undefined;
    }
  }

  private onToolsChange(): void {
    this.refresh();
  }

  /** Called by the tools compat layer for every getAll / bindings read. */
  hiddenForScope(scope: unknown): ReadonlySet<string> | undefined {
    const agent = asAgentFromScope(scope);
    if (agent === undefined) return undefined;
    let state = this.states.get(agent);
    if (state === undefined) {
      this.observeAgent(agent);
      state = this.states.get(agent);
    }
    if (state === undefined) return undefined;
    const presetId = this.presetIdFor(agent);
    if (presetId !== undefined && presetId !== state.presetId) this.syncState(state);
    return state.hidden.size === 0 ? undefined : state.hidden;
  }

  private onSessionEvent(sessionId: string | undefined, event: SessionEventLike): void {
    if (typeof sessionId !== "string") return;
    const state = this.stateBySession.get(sessionId);
    if (state === undefined) return;
    const data = asRecord(event.data);
    if (
      event.type === "tool/call" &&
      data !== undefined &&
      typeof data.callId === "string" &&
      typeof data.name === "string"
    ) {
      state.pendingCalls.set(data.callId, data.name);
    } else if (event.type === "tool/result" && data !== undefined) {
      const message = asRecord(data.message);
      const callId = typeof message?.callId === "string" ? message.callId : undefined;
      if (callId !== undefined) {
        const name = state.pendingCalls.get(callId);
        state.pendingCalls.delete(callId);
        if (name !== undefined && message?.isError !== true && name !== "run_code") {
          this.recordCall(state, name, event);
        }
      }
    } else if (event.type === "tool/ptc-dispatch" && data !== undefined) {
      if (typeof data.name === "string" && data.isError !== true && data.name !== "run_code") {
        this.recordCall(state, data.name, event);
      }
    }
    if (event.type === "compaction/end") {
      this.applyCompaction(event, state);
    }
    if (
      event.type === "tool/call" ||
      event.type === "tool/ptc-dispatch" ||
      event.type === "tool/result"
    ) {
      this.maybeOpenGroup(state);
    }
  }

  private recordCall(state: AgentState, name: string, event: SessionEventLike): void {
    const time = (event as { time?: unknown }).time;
    const timestamp = typeof time === "number" && Number.isFinite(time) ? time : Date.now();
    this.options.stats?.record(name, timestamp, state.agent.session?.id ?? state.agent.id);
  }

  private maybeOpenGroup(state: AgentState): void {
    const session = state.agent.session;
    if (session === undefined) return;
    const from = state.openedScanSeq;
    if ((session.seq ?? 0) <= from) return;
    const policy = this.policyFor(this.presetIdFor(state.agent));
    const groups = onDemandGroups(policy);
    const byTitle = new Map<string, string>();
    for (const group of groups) byTitle.set(group.title.toLowerCase(), group.id);
    const restored = restoredOpenedGroups(session, (title) => byTitle.get(title.toLowerCase()));
    let changed = false;
    for (const id of restored) {
      if (!state.opened.has(id)) {
        state.opened.add(id);
        changed = true;
      }
    }
    state.openedScanSeq = session.seq ?? from;
    if (changed) this.syncState(state);
  }

  /** Register the tool_list discovery tool on the global scope. */
  registerDiscoveryTool(): () => void {
    const tools = this.options.tools();
    if (tools === undefined || typeof tools.register !== "function") return () => undefined;
    const definition = {
      name: DISCOVERY_TOOL_NAME,
      host: "independent",
      description:
        "Open one on-demand tool group by exact title from this session's tool-group catalog. All tools in that group become available for the rest of this session.",
      parameters: {
        type: "object",
        properties: {
          group: {
            type: "string",
            description: "Exact group title from this session's tool-group catalog.",
          },
        },
        required: ["group"],
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: (_args: unknown, value: unknown) => [
          { type: "text", text: JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args: { group?: string }, exec?: { agent?: AgentLike }) => {
        const agent = exec?.agent;
        if (agent === undefined) throw new Error("tool_list requires a calling agent");
        return this.openGroup(agent, args.group);
      },
    };
    try {
      return tools.register(definition);
    } catch {
      return () => undefined;
    }
  }

  openGroup(
    agent: AgentLike,
    groupTitle: string | undefined,
  ): { name: string; tools: string[]; opened: true } {
    let state = this.states.get(agent);
    if (state === undefined) {
      this.observeAgent(agent);
      state = this.states.get(agent);
    }
    if (state === undefined) throw new Error("tool_list could not initialize agent state");
    const policy = this.policyFor(state.presetId);
    const groups = onDemandGroups(policy);
    const query = (groupTitle ?? "").trim();
    const group = findOnDemandGroup(groups, query);
    if (group === undefined) {
      throw new Error(
        `unknown on-demand group ${JSON.stringify(query)}; available groups: ${groups.map((item) => JSON.stringify(item.title)).join(", ") || "(none)"}`,
      );
    }
    state.opened.add(group.id);
    this.syncState(state);
    return { name: group.title, tools: [...group.tools], opened: true };
  }

  /** Hook invoked for every model step; may append a catalog message. */
  async onPreStep(payload: unknown, next: () => Promise<unknown>): Promise<unknown> {
    const decision = await next();
    if (!isEnterDecision(decision)) return decision;
    const agent = asAgent(payload);
    if (agent === undefined) return decision;
    let state = this.states.get(agent);
    if (state === undefined) {
      this.observeAgent(agent);
      state = this.states.get(agent);
    }
    if (state === undefined) return decision;
    const policy = this.policyFor(state.presetId);
    const groups = onDemandGroups(policy);
    const entries = catalogEntriesFromGroups(groups);
    const history = catalogHistory(agent.session);
    return applyCatalogDecision(decision, entries, history);
  }

  /**
   * Retire system-prompt sections mapped to hidden groups after the Host has
   * assembled the presentation. Tool restriction hides the tool schema but
   * not standalone prompt sections registered by the same plugin, so the
   * group's declared sections are withdrawn here (a retire marker requests
   * the Host's own retirement notice; it never drops a section silently).
   */
  async onSystemPromptAssemble(
    assembly: unknown,
    context: unknown,
    next: () => Promise<unknown>,
  ): Promise<unknown> {
    const result = await next();
    const record = asRecord(result);
    if (record === undefined || !Array.isArray(record.sections)) return result;
    const scope = asRecord(context);
    let state: AgentState | undefined;
    const agent = scope?.agent;
    if (agent !== null && typeof agent === "object") state = this.states.get(agent as AgentLike);
    if (state === undefined) {
      const session = asRecord(scope?.session);
      const sessionId = typeof session?.id === "string" ? session.id : undefined;
      if (sessionId !== undefined) state = this.stateBySession.get(sessionId);
    }
    if (state === undefined) return result;
    const policy = this.policyFor(this.presetIdFor(state.agent));
    const hidden = hiddenPromptSections(policy, state.opened);
    if (hidden.size === 0) return result;
    let changed = false;
    const sections = record.sections.map((section) => {
      const entry = asRecord(section);
      if (entry === undefined || typeof entry.name !== "string") return section;
      if (!hidden.has(entry.name) || entry.retire === true) return section;
      changed = true;
      return {
        ...entry,
        retire: true,
        interpolate: false,
        text: `The earlier instructions from ${entry.name} no longer apply.`,
      };
    });
    return changed ? { ...record, sections } : result;
  }

  hiddenForAgent(agent: AgentLike): ReadonlySet<string> {
    return this.states.get(agent)?.hidden ?? new Set();
  }

  openedForAgent(agent: AgentLike): ReadonlySet<string> {
    return this.states.get(agent)?.opened ?? new Set();
  }

  openedForSession(sessionId: string): ReadonlySet<string> {
    return this.stateBySession.get(sessionId)?.opened ?? new Set();
  }

  /** Apply compaction retention: keep at most N opened groups. */
  applyCompaction(event: SessionEventLike, state: AgentState): void {
    if (event.type !== "compaction/end") return;
    const data = asRecord(event.data);
    if (data?.error !== undefined) return;
    const limit = this.options.config().settings.keepAfterCompaction;
    if (limit === undefined) return;
    if (state.opened.size <= limit) return;
    const policy = this.policyFor(this.presetIdFor(state.agent));
    const groups = onDemandGroups(policy);
    const candidates = [...state.opened];
    const recent = new Map<string, number>();
    const session = state.agent.session;
    const total = session?.seq ?? 0;
    for (const group of groups) {
      if (!state.opened.has(group.id)) continue;
      let last = 0;
      for (const toolName of group.tools) {
        for (let seq = 0; seq < total; seq += 1) {
          const ev = asRecord(session?.eventAt?.(seq));
          if (ev?.type !== "tool/call") continue;
          const d = asRecord(ev.data);
          if (d?.name !== toolName) continue;
          last = seq;
        }
      }
      recent.set(group.id, last);
    }
    candidates.sort((a, b) => (recent.get(b) ?? 0) - (recent.get(a) ?? 0));
    state.opened = new Set(candidates.slice(0, limit));
    this.syncState(state);
  }

  diagnostics(): Array<{
    sessionId?: string;
    presetId?: string;
    hidden: string[];
    opened: string[];
  }> {
    return [...this.states.values()].map((state) => ({
      ...(state.agent.session?.id === undefined ? {} : { sessionId: state.agent.session?.id }),
      ...(state.presetId === undefined ? {} : { presetId: state.presetId }),
      hidden: [...state.hidden].sort(),
      opened: [...state.opened].sort(),
    }));
  }

  disabledForPreset(presetId: string): Set<string> {
    return disabledToolNames(this.policyFor(presetId));
  }

  knownToolNames(): string[] {
    return [...this.knownTools].sort();
  }

  observeSchemas(
    presetId: string,
    schemas: ReadonlyArray<{ name: string; description?: string }>,
  ): void {
    let table = this.observedSchemas.get(presetId);
    if (table === undefined) {
      table = new Map();
      this.observedSchemas.set(presetId, table);
    }
    for (const schema of schemas) {
      table.set(schema.name, {
        name: schema.name,
        ...(schema.description === undefined ? {} : { description: schema.description }),
      });
      this.knownTools.add(schema.name);
    }
  }

  observedFor(presetId: string): Array<{ name: string; description?: string }> {
    return [...(this.observedSchemas.get(presetId)?.values() ?? [])];
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asAgent(value: unknown): AgentLike | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const candidate = record.agent ?? record;
  if (
    candidate !== null &&
    typeof candidate === "object" &&
    ("ctx" in (candidate as object) || "session" in (candidate as object))
  ) {
    return candidate as AgentLike;
  }
  return undefined;
}

function asAgentFromScope(scope: unknown): AgentLike | undefined {
  if (
    scope === null ||
    scope === undefined ||
    (typeof scope !== "object" && typeof scope !== "function")
  )
    return undefined;
  const candidate = scope as AgentLike;
  if ("session" in candidate || "ctx" in candidate) return candidate;
  return undefined;
}
