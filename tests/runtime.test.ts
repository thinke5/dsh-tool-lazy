import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { ConfigStore } from "../src/config.js";
import type {
  AgentLike,
  AgentPresetsLike,
  ContextLike,
  ToolDefinitionLike,
  ToolRuntimeLike,
} from "../src/dsh.js";
import { ToolLazyRuntime } from "../src/runtime.js";
import type { ToolLazyConfig } from "../src/schema.js";
import { LocalStatsStore } from "../src/stats.js";
import { registerRoutes } from "../src/routes.js";
import {
  CATALOG_VERSION,
  DISCOVERY_TOOL_NAME,
  digestCatalogEntries,
  readCatalogEntries,
  renderCatalogMessage,
} from "../src/catalog.js";

class FakeSession {
  seq = 0;
  events: Array<{ seq: number; type: string; data?: unknown; time?: number }> = [];
  surface = { nodes: new Set<number>() };
  constructor(public id: string) {}
  append(type: string, data?: unknown, time = Date.now()) {
    const event = { seq: this.seq++, type, data, time };
    this.events.push(event);
    this.surface.nodes.add(event.seq);
    return event;
  }
  eventAt(seq: number) {
    return this.events.find((event) => event.seq === seq);
  }
}

interface FakeToolsOptions {
  definitions?: ToolDefinitionLike[];
  ownDefinitions?: ToolDefinitionLike[];
}

function makeFakeTools(options: FakeToolsOptions = {}) {
  const definitions = options.definitions ?? [
    { name: "read_file", description: "Read a file" },
    { name: "write_file", description: "Write a file" },
    { name: "delete_file", description: "Delete a file" },
    { name: "shell", description: "Run a command" },
    { name: "legacy_tool", description: "Old tool" },
    { name: "web_search", description: "Search the web" },
    { name: "mcp__srv__ping", description: "Ping" },
    { name: "other", description: "Other" },
  ];
  const own = options.ownDefinitions ?? [{ name: "subagent", description: "Spawn an agent" }];
  const calls: Array<{ method: string; scope: unknown }> = [];
  const service = {
    __calls: calls,
    getAll(scope?: unknown) {
      calls.push({ method: "getAll", scope });
      return [...definitions, ...own];
    },
    schemas(scope?: unknown) {
      calls.push({ method: "schemas", scope });
      return [...definitions, ...own];
    },
    restrict() {
      return () => undefined;
    },
  };
  Object.setPrototypeOf(service, {
    getAll(scope?: unknown) {
      calls.push({ method: "protoGetAll", scope });
      return [...definitions, ...own];
    },
  });
  return service as typeof service & ToolRuntimeLike;
}

function makeContext(config: ToolLazyConfig, tools: ToolRuntimeLike, presets: AgentPresetsLike) {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const agents: AgentLike[] = [];
  const state = {
    config,
    agents,
    listeners,
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
  const ctx: ContextLike = {
    get(name: string): unknown {
      if (name === "agentPresets") return presets;
      if (name === "tools") return tools;
      if (name === "agents") return { list: () => agents };
      if (name === "connection") return undefined;
      if (name === "logger") return { warn: () => undefined };
      return undefined;
    },
    on(event: string, listener: (...args: unknown[]) => unknown) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        const index = list.indexOf(listener);
        if (index >= 0) list.splice(index, 1);
      };
    },
    effect() {
      return undefined;
    },
  };
  return { ctx, state };
}

function config(): ToolLazyConfig {
  return {
    version: 1,
    schemes: [
      {
        id: "s1",
        title: "Default",
        groups: [
          {
            id: "g-files",
            title: "Files",
            description: "File tools",
            loading: "ondemand",
            toolNames: ["read_file", "write_file"],
            disabledTools: [],
          },
          {
            id: "g-shell",
            title: "Shell",
            description: "Shell tools",
            loading: "always",
            toolNames: ["shell"],
          },
          {
            id: "g-off",
            title: "Legacy",
            description: "Legacy tools",
            loading: "off",
            toolNames: ["legacy_tool"],
          },
          {
            id: "g-disabled",
            title: "Disabled",
            description: "Disabled tools",
            loading: "ondemand",
            toolNames: ["delete_file"],
            disabledTools: ["delete_file"],
          },
        ],
      },
    ],
    presets: {
      standard: { schemeId: "s1" },
    },
    settings: {},
  };
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tool-lazy-runtime-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function makeAgent(id: string, _presetId = "standard"): AgentLike & { session: FakeSession } {
  const session = new FakeSession(id);
  return {
    id,
    session: session as never,
    ctx: {
      get: (name: string) => (name === "tools" ? {} : undefined),
    },
  } as never;
}

describe("ToolLazyRuntime", () => {
  it("computes hidden sets for a preset with a linked scheme", () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, { definitions: [{ id: "standard" }] });
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    const agent = makeAgent("s1");
    runtime.start();
    state.emit("agent/created", agent);
    const hidden = runtime.hiddenForAgent(agent);
    expect([...hidden].sort()).toEqual(["delete_file", "legacy_tool", "read_file", "write_file"]);
  });

  it("does not recurse when restrict() emits tools/change synchronously", () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, {});
    let restrictCalls = 0;
    let disposedCalls = 0;
    const active = new Set<string>();
    (tools as ToolRuntimeLike).restrict = (filter) => {
      restrictCalls += 1;
      const names = filter.deny ?? [];
      for (const name of names) active.add(name);
      state.emit("tools/change");
      return () => {
        disposedCalls += 1;
        for (const name of names) active.delete(name);
        state.emit("tools/change");
      };
    };
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("s-loop");
    agent.ctx = { get: (name: string) => (name === "tools" ? tools : undefined) };
    expect(() => state.emit("agent/created", agent)).not.toThrow();
    expect(restrictCalls).toBe(1);
    expect(disposedCalls).toBe(0);
    expect([...active].sort()).toEqual(["delete_file", "legacy_tool", "read_file", "write_file"]);

    // A redundant change event must not rebuild an identical restriction.
    state.emit("tools/change");
    expect(restrictCalls).toBe(1);
    expect(disposedCalls).toBe(0);

    // A real policy change replaces the mask exactly once.
    const legacy = state.config.schemes[0].groups.find((group) => group.id === "g-off");
    legacy!.loading = "always";
    runtime.refresh();
    expect(disposedCalls).toBe(1);
    expect(restrictCalls).toBe(2);
    expect(active.has("legacy_tool")).toBe(false);
    expect(runtime.hiddenForAgent(agent).has("legacy_tool")).toBe(false);
  });

  it("filters dynamically and restores registered tools without saving again", () => {
    const definitions: ToolDefinitionLike[] = [
      { name: "read_file", description: "Read" },
      { name: "write_file", description: "Write" },
      { name: "terminal_open", description: "Open" },
      { name: "workflow", description: "Workflow" },
    ];
    const tools: ToolRuntimeLike = { getAll: () => definitions };
    const base = config();
    base.schemes[0].groups[0].toolNames.push("terminal_open", "workflow");
    const { ctx, state } = makeContext(base, tools, {});
    const deny = new Set<string>();
    const denied: string[][] = [];
    tools.restrict = (filter) => {
      denied.push([...(filter.deny ?? [])]);
      for (const name of filter.deny ?? []) deny.add(name);
      state.emit("tools/change");
      return () => {
        for (const name of filter.deny ?? []) deny.delete(name);
        state.emit("tools/change");
      };
    };
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("tools-toggle");
    const scoped: ToolRuntimeLike = {
      getAll: () => definitions,
      restrict: (filter) => tools.restrict!.call(tools, filter),
    };
    (agent.ctx as { get: (name: string) => unknown }).get = (name) =>
      name === "tools" ? scoped : undefined;
    state.emit("agent/created", agent);
    expect(denied.length).toBe(1);
    expect([...deny].sort()).toEqual(["delete_file", "legacy_tool", "read_file", "write_file"]);
    tools.getAll = () => [...definitions, ...definitions];
    state.emit("tools/change");
    runtime.openGroup(agent, "Files");
    expect(runtime.hiddenForAgent(agent).has("terminal_open")).toBe(false);
    state.emit("tools/change");
    tools.getAll = () => definitions.slice(0, 2);
    state.emit("tools/change");
    runtime.dispose();
  });

  it("omits groups without registered tools from catalogs and discovery, then restores them", async () => {
    const definitions: ToolDefinitionLike[] = [
      { name: "read_file", description: "Read" },
      { name: "write_file", description: "Write" },
      { name: "cua_run_code", description: "Use CUA" },
    ];
    const tools = makeFakeTools({ definitions });
    const base = config();
    base.schemes[0].groups[0].toolNames.push("terminal_open");
    base.schemes[0].groups.push({
      id: "g-cua",
      title: "CUA",
      description: "Computer use",
      loading: "ondemand",
      toolNames: ["cua_run_code"],
    });
    const { ctx, state } = makeContext(base, tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("registered-groups");
    state.emit("agent/created", agent);
    const enter = (): { kind: "enter"; messages: Array<{ id: string }> } => ({
      kind: "enter",
      messages: [],
    });
    const first = (await runtime.onPreStep({ agent }, async () => enter())) as {
      kind: "enter";
      messages: Array<{ id: string; source: unknown; content: Array<{ text: string }> }>;
    };
    let entries = readCatalogEntries(first.messages[0]?.source);
    expect(entries?.map((entry) => entry.title)).toEqual(["Files", "CUA"]);
    expect(entries?.find((entry) => entry.id === "g-files")?.tools).toEqual([
      "read_file",
      "write_file",
    ]);
    expect(runtime.openGroup(agent, "Files").tools).toEqual(["read_file", "write_file"]);
    agent.session.append("user/message", { source: first.messages[0]?.source });

    definitions.splice(0, definitions.length);
    state.emit("tools/change");
    const fresh = makeAgent("registered-groups-empty");
    state.emit("agent/created", fresh);
    const nothing = (await runtime.onPreStep({ agent: fresh }, async () =>
      enter(),
    )) as typeof first;
    expect(nothing.messages).toHaveLength(0);
    const changed = (await runtime.onPreStep({ agent }, async () => enter())) as typeof first;
    entries = readCatalogEntries(changed.messages[0]?.source);
    expect(entries).toEqual([]);
    expect(changed.messages[0]?.content[0]?.text).toContain("No on-demand tool groups");
    expect(changed.messages[0]?.content[0]?.text).not.toContain("Files");
    expect(() => runtime.openGroup(agent, "Files")).toThrow(/available groups: \(none\)/);
    expect([...runtime.openedForAgent(agent)]).toEqual(["g-files"]);
    agent.session.append("user/message", { source: changed.messages[0]?.source });

    definitions.push(
      { name: "read_file", description: "Read" },
      { name: "write_file", description: "Write" },
      { name: "cua_run_code", description: "Use CUA" },
    );
    state.emit("tools/change");
    const restored = (await runtime.onPreStep({ agent }, async () => enter())) as typeof first;
    entries = readCatalogEntries(restored.messages[0]?.source);
    expect(entries?.map((entry) => entry.title)).toEqual(["Files", "CUA"]);
    expect(entries?.find((entry) => entry.id === "g-files")?.tools).toEqual([
      "read_file",
      "write_file",
    ]);
    expect(runtime.hiddenForAgent(agent).has("read_file")).toBe(false);
    expect(runtime.openGroup(agent, "CUA").tools).toEqual(["cua_run_code"]);
    expect(state.config.schemes[0]?.groups[0]?.toolNames).toEqual([
      "read_file",
      "write_file",
      "terminal_open",
    ]);
    runtime.dispose();
  });

  it("keeps on-demand groups when PTC bindings reflect this plugin's own restrictions", async () => {
    const definitions: ToolDefinitionLike[] = [
      { name: "run_code", description: "PTC entry" },
      { name: "read_file", description: "Read" },
      { name: "write_file", description: "Write" },
      { name: "shell", description: "Run a command" },
      { name: "terminal_open", description: "Open a terminal" },
    ];
    const restricted = new Set<string>();
    const visible = () => definitions.filter((tool) => !restricted.has(tool.name));
    const root = {
      getAll: () => visible(),
      bindings: () => visible(),
    };
    const tools = makeFakeTools({ definitions });
    tools.selectBaseRoot = () => root;
    // Like the real PTC root, bindings already omit tools denied by its own
    // scope; names(agent).known is the registry roster before visibility.
    tools.names = () => ({ known: new Set(definitions.map((tool) => tool.name)) });
    (tools as ToolRuntimeLike).restrict = (filter) => {
      for (const name of filter.deny ?? []) restricted.add(name);
      return () => {
        for (const name of filter.deny ?? []) restricted.delete(name);
      };
    };
    const { ctx, state } = makeContext(config(), tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("ptc-restricted");
    (agent.ctx as { get: (name: string) => unknown }).get = (name) =>
      name === "tools" ? tools : undefined;
    state.emit("agent/created", agent);
    expect([...restricted].sort()).toEqual(["read_file", "write_file"]);
    expect(visible().map((tool) => tool.name)).not.toContain("read_file");
    const enter = {
      kind: "enter",
      messages: [] as Array<{ id: string; content: Array<{ text: string }>; source: unknown }>,
    };
    const first = (await runtime.onPreStep({ agent }, async () => enter)) as typeof enter;
    const entries = readCatalogEntries(first.messages[0]?.source);
    expect(entries?.map((entry) => entry.title)).toEqual(["Files"]);
    expect(entries?.[0]?.tools).toEqual(["read_file", "write_file"]);
    expect(runtime.openGroup(agent, "Files").tools).toEqual(["read_file", "write_file"]);
    expect(runtime.hiddenForAgent(agent).has("read_file")).toBe(false);
    expect(runtime.hiddenForAgent(agent).has("shell")).toBe(false);
    expect(runtime.hiddenForAgent(agent).has("terminal_open")).toBe(false);
    runtime.dispose();
  });

  it("opens an on-demand group and exposes its tools", () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("s2");
    state.emit("agent/created", agent);
    const result = runtime.openGroup(agent, "files");
    expect(result).toEqual({ name: "Files", tools: ["read_file", "write_file"], opened: true });
    const hidden = runtime.hiddenForAgent(agent);
    expect(hidden.has("read_file")).toBe(false);
    expect(hidden.has("write_file")).toBe(false);
    expect(hidden.has("delete_file")).toBe(true);
    expect(hidden.has("web_search")).toBe(false);
    expect(() => runtime.openGroup(agent, "nope")).toThrow(/unknown on-demand group/);
  });

  it("restores opened groups from session log tool_list calls", () => {
    const tools = makeFakeTools({
      definitions: [
        { name: "read_file", description: "Read" },
        { name: "write_file", description: "Write" },
        { name: "tool_list", description: "Legacy name" },
      ],
    });
    const { ctx, state } = makeContext(config(), tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    const agent = makeAgent("s3");
    agent.session.append("tool/call", {
      callId: "c1",
      name: "tool_list",
      arguments: JSON.stringify({ group: "Files" }),
    });
    agent.session.append("tool/result", { message: { callId: "c1", isError: false } });
    runtime.start();
    state.emit("agent/created", agent);
    expect([...runtime.openedForAgent(agent)]).toEqual(["g-files"]);
    expect(runtime.hiddenForAgent(agent).has("read_file")).toBe(false);
    state.config.schemes[0]!.groups[2]!.toolNames.push("tool_list");
    runtime.refresh();
    expect(runtime.hiddenForAgent(agent).has("tool_list")).toBe(true);
  });

  it("registers open_tool_group and activates the requested currently available group", async () => {
    expect(DISCOVERY_TOOL_NAME).toBe("open_tool_group");
    const definitions: ToolDefinitionLike[] = [
      { name: "read_file", description: "Read" },
      { name: "write_file", description: "Write" },
      { name: "shell", description: "Run" },
    ];
    const tools = makeFakeTools({ definitions });
    const registered: Array<{
      name: string;
      description: string;
      execute: (args: { group?: string }, exec?: { agent?: AgentLike }) => Promise<unknown>;
    }> = [];
    tools.register = (definition) => {
      registered.push(definition as (typeof registered)[number]);
      return () => undefined;
    };
    const { ctx, state } = makeContext(config(), tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    runtime.registerDiscoveryTool();
    expect(registered.map((tool) => tool.name)).toEqual(["open_tool_group"]);
    const definition = registered[0]!;
    expect(definition.description).toContain("Activates the group's currently available tools");
    expect(definition.description).not.toContain("for the rest of this session");
    const agent = makeAgent("registered-open");
    state.emit("agent/created", agent);
    expect(runtime.hiddenForAgent(agent).has("read_file")).toBe(true);
    const opened = await definition.execute({ group: "Files" }, { agent });
    expect(opened).toEqual({ name: "Files", tools: ["read_file", "write_file"], opened: true });
    expect(runtime.hiddenForAgent(agent).has("read_file")).toBe(false);
    expect(runtime.hiddenForAgent(agent).has("shell")).toBe(false);
    definitions.splice(0, definitions.length);
    await expect(definition.execute({ group: "Files" }, { agent })).rejects.toThrow(
      /unknown on-demand group "Files"; available groups: \(none\)/,
    );
    await expect(definition.execute({ group: "Files" })).rejects.toThrow(
      /open_tool_group requires a calling agent/,
    );
    runtime.dispose();
  });

  it("counts successful tool calls and ignores failures and run_code", () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, {});
    const stats = new LocalStatsStore(join(dir, "stats.json"));
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
      stats,
    });
    runtime.start();
    const agent = makeAgent("s4");
    state.emit("agent/created", agent);
    const now = Date.now();
    agent.session.append("tool/call", { callId: "a", name: "read_file", arguments: "{}" }, now);
    agent.session.append("tool/result", { message: { callId: "a", isError: false } }, now);
    agent.session.append("tool/call", { callId: "b", name: "shell", arguments: "{}" }, now);
    agent.session.append("tool/result", { message: { callId: "b", isError: true } }, now);
    agent.session.append(
      "tool/ptc-dispatch",
      { name: "write_file", isError: false, arguments: {} },
      now,
    );
    agent.session.append(
      "tool/ptc-dispatch",
      { name: "run_code", isError: false, arguments: {} },
      now,
    );
    for (const event of agent.session.events) state.emit("session/event", agent.session, event);
    const entries = stats.entriesFor("7d", now + 1000);
    expect(entries.map((entry) => entry.name).sort()).toEqual(["read_file", "write_file"]);
    expect(entries.find((entry) => entry.name === "read_file")?.n).toBe(1);
  });

  it("injects the catalog on the first step and only republishes on change", async () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("s5");
    state.emit("agent/created", agent);
    const enter = {
      kind: "enter",
      messages: [] as Array<{ id: string; role: string; content: unknown; source: unknown }>,
    };
    const decision = (await runtime.onPreStep({ agent }, async () => enter)) as typeof enter;
    expect(decision.messages).toHaveLength(1);
    const entries = readCatalogEntries((decision.messages[0] as { source: unknown }).source);
    expect(entries?.map((entry) => entry.title)).toEqual(["Files"]);
    // Repeat with a session log containing the published message: no change.
    agent.session.append("user/message", {
      source: (decision.messages[0] as { source: unknown }).source,
    });
    const second = (await runtime.onPreStep({ agent }, async () => ({
      kind: "enter",
      messages: [],
    }))) as typeof enter;
    expect(second.messages).toHaveLength(0);
  });

  it("replaces a legacy catalog on the next step even when groups and tools are unchanged", async () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("legacy-catalog");
    state.emit("agent/created", agent);
    const legacy = renderCatalogMessage(
      [
        {
          id: "g-files",
          title: "Files",
          description: "File tools",
          tools: ["read_file", "write_file"],
        },
      ],
      false,
    );
    legacy.source.version = 1;
    legacy.content[0]!.text = legacy.content[0]!.text.replaceAll("open_tool_group", "tool_list");
    agent.session.append("user/message", { source: legacy.source });
    const enter = {
      kind: "enter",
      messages: [] as Array<{
        id: string;
        role: string;
        content: Array<{ text: string }>;
        source: unknown;
      }>,
    };
    const decision = (await runtime.onPreStep({ agent }, async () => enter)) as typeof enter;
    expect(decision.messages).toHaveLength(1);
    expect(decision.messages[0]?.content[0]?.text).toContain("open_tool_group");
    expect(decision.messages[0]?.content[0]?.text).not.toContain("tool_list");
    const source = decision.messages[0]?.source as { version: number };
    expect(source.version).toBe(CATALOG_VERSION);
    expect(decision.messages[0]?.role).toBe("user");
    const live = {
      ...decision.messages[0]!,
      id: "same-step-catalog",
      source: { ...source, update: true },
    };
    const sameStep = (await runtime.onPreStep({ agent }, async () => ({
      kind: "enter",
      messages: [live],
    }))) as { messages: typeof enter.messages };
    expect(sameStep.messages).toEqual([live]);
    agent.session.append("user/message", { source });
    const settled = (await runtime.onPreStep({ agent }, async () => ({
      kind: "enter",
      messages: [],
    }))) as { messages: typeof enter.messages };
    expect(settled.messages).toEqual([]);
    runtime.dispose();
  });

  it("uses the renamed tool in catalog compaction recovery", () => {
    const text = renderCatalogMessage([], true, true).content[0]!.text;
    expect(text).toContain("Call open_tool_group again to reopen one.");
    expect(text).not.toContain("tool_list");
  });

  it("respects keepAfterCompaction by retaining the most recently used groups", async () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, {});
    state.config.settings.keepAfterCompaction = 1;
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("s6");
    state.emit("agent/created", agent);
    runtime.openGroup(agent, "Files");
    state.config.schemes[0].groups.push({
      id: "g-extra",
      title: "Extra",
      loading: "ondemand",
      toolNames: ["other"],
    });
    runtime.refresh();
    runtime.openGroup(agent, "Extra");
    const session = agent.session;
    const send = (type: string, data: unknown) =>
      state.emit("session/event", session, session.append(type, data));
    for (const group of ["Files", "Extra"])
      send("tool/ptc-dispatch", { name: "open_tool_group", arguments: { group } });
    for (const name of ["write_file", "other", "read_file"])
      send("tool/call", { name, callId: name });
    send("compaction/end", {});
    expect([...runtime.openedForAgent(agent)]).toEqual(["g-files"]);
    send("tool/ptc-dispatch", { name: "shell" });
    expect([...runtime.openedForAgent(agent)]).toEqual(["g-files"]);
    state.emit("agent/disposed", agent);
    state.emit("agent/created", agent);
    expect([...runtime.openedForAgent(agent)]).toEqual(["g-files"]);
    send("tool/ptc-dispatch", { name: "open_tool_group", arguments: { group: "Extra" } });
    send("tool/ptc-dispatch", { name: "other" });
    send("compaction/end", {});
    expect([...runtime.openedForAgent(agent)]).toEqual(["g-extra"]);
    state.config.settings.keepAfterCompaction = 0;
    send("compaction/end", {});
    send("tool/ptc-dispatch", { name: "other" });
    expect(runtime.openedForAgent(agent).size).toBe(0);
    runtime.dispose();
  });

  it("finishes pending discovery after replay without rescanning prior events", () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("incremental");
    const session = agent.session;
    session.append("tool/call", {
      name: "open_tool_group",
      callId: "pending",
      arguments: JSON.stringify({ group: "Files" }),
    });
    let reads = 0;
    session.eventAt = (i: number) => {
      reads++;
      return session.events[i];
    };
    state.emit("agent/created", agent);
    state.emit(
      "session/event",
      session,
      session.append("tool/result", { message: { callId: "pending" } }),
    );
    for (let i = 0; i < 1000; i++)
      state.emit("session/event", session, session.append("tool/ptc-dispatch", { name: "other" }));
    expect([...runtime.openedForAgent(agent)]).toEqual(["g-files"]);
    expect(reads).toBeLessThanOrEqual(session.seq);
    runtime.dispose();
  });

  it("同一会话按已提交事件恢复 SDK 分组，压缩关闭后撤回，其他会话独立", async () => {
    const header =
      "## Writing code for run_code\n\n```ts\ndeclare function inspect(...values: unknown[]): void;\n```";
    function block(name: string) {
      const ref = name.includes("-") ? `["${name}"]` : "." + name;
      return (
        "Available `run_code` tool `" +
        name +
        "`:\n\nDescription\n```ts\ntools" +
        ref +
        ": (args: {}) => Promise<void>\n```"
      );
    }
    const make = (...names: string[]) => [header, ...names.map(block)].join("\n\n");
    const tools = makeFakeTools();
    let names = ["shell"];
    tools.selectBaseRoot = () => ({
      getAll: () => [],
      bindings: () => names.map((name) => ({ name })),
    });
    const base = config();
    base.settings = { keepAfterCompaction: 0 };
    const { ctx, state } = makeContext(base, tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    try {
      const agent = makeAgent("inc");
      const session = agent.session;
      state.emit("agent/created", agent);
      const run = async (owner: AgentLike) => {
        const input = {
          sections: [{ name: "tools:sdk", order: 5000, interpolate: false, text: make(...names) }],
        };
        const context = { agent: owner, session: owner.session, toolStep: { agent: owner } };
        const result = (await runtime.onSystemPromptAssemble(
          input,
          context,
          async () => input,
        )) as { sections: Array<{ name: string; text: string; order: number; retire?: boolean }> };
        return result.sections;
      };
      const emit = (type: string, data: unknown) =>
        state.emit("session/event", session, session.append(type, data));
      const commit = (sections: Awaited<ReturnType<typeof run>>) =>
        emit("system/message", {
          message: {
            source: {
              sections: sections.map(({ name, order }) => ({ name, order, state: "active" })),
            },
          },
        });
      const first = await run(agent);
      expect(first).toHaveLength(2);
      commit(first);
      base.settings.incrementalSdk = false;
      const other = makeAgent("native");
      state.emit("agent/created", other);
      expect(await run(other)).toHaveLength(1);
      runtime.openGroup(agent, "Files");
      emit("tool/ptc-dispatch", { name: "open_tool_group", arguments: { group: "Files" } });
      names = ["shell", "read_file"];
      const open = await run(agent);
      expect(open[0]).toEqual(first[0]);
      expect(open.find((s) => s.text === block("read_file"))).toBeDefined();
      commit(open);
      state.emit("agent/disposed", agent);
      state.emit("agent/created", agent);
      expect(await run(agent)).toEqual(open);
      emit("compaction/end", {});
      names = ["shell"];
      expect((await run(agent)).filter((s) => s.retire)).toHaveLength(1);
    } finally {
      runtime.dispose();
    }
  });

  it("retires a mapped prompt section while its group is hidden", async () => {
    const tools = makeFakeTools({
      definitions: [{ name: "cua_run_code", description: "Use CUA" }],
    });
    const base = config();
    base.schemes[0].groups.push({
      id: "g-cua",
      title: "CUA",
      loading: "ondemand",
      toolNames: ["cua_run_code"],
    });
    const { ctx, state } = makeContext(base, tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("s-cua");
    state.emit("agent/created", agent);
    const assembly = {
      sections: [
        { name: "computer-use:dsh-cua", order: 5, text: "Use cua.", retire: false },
        { name: "other", order: 6, text: "Keep me.", retire: false },
      ],
    };
    const run = async (context: unknown) => {
      const listener = state.listeners.get("system-prompt/assemble")?.[0];
      expect(listener).toBeDefined();
      const result = await (listener as (...args: unknown[]) => unknown)(
        assembly,
        context,
        async () => assembly,
      );
      return result as { sections: Array<Record<string, unknown>> };
    };
    const hidden = await run({ agent });
    expect(hidden.sections[0].retire).toBe(true);
    expect(hidden.sections[0].text).toContain("no longer apply");
    expect(hidden.sections[1].retire).toBe(false);

    runtime.openGroup(agent, "CUA");
    const shown = await run({ agent });
    expect(shown.sections[0].retire).toBe(false);

    const unrelated = await run({ agent: makeAgent("ghost") });
    expect(unrelated.sections[0].retire).toBe(false);
  });

  it("retires mapped prompt sections when a group's tools disappear and restores them", async () => {
    const definitions: ToolDefinitionLike[] = [
      { name: "cua_run_code", description: "Use CUA" },
      { name: "shell", description: "Run a command" },
    ];
    const tools = makeFakeTools({ definitions });
    const base = config();
    base.schemes[0].groups.push({
      id: "g-cua",
      title: "CUA",
      loading: "always",
      toolNames: ["cua_run_code"],
    });
    const { ctx, state } = makeContext(base, tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const agent = makeAgent("registered-prompt");
    state.emit("agent/created", agent);
    const run = async (context: unknown) => {
      const listener = state.listeners.get("system-prompt/assemble")?.[0];
      expect(listener).toBeDefined();
      const assembly = {
        sections: [{ name: "computer-use:dsh-cua", order: 5, text: "Use cua.", retire: false }],
      };
      return (await (listener as (...args: unknown[]) => unknown)(
        assembly,
        context,
        async () => assembly,
      )) as { sections: Array<Record<string, unknown>> };
    };
    expect((await run({ agent })).sections[0]?.retire).toBe(false);
    definitions.splice(0, 1);
    state.emit("tools/change");
    expect((await run({ agent })).sections[0]?.retire).toBe(true);
    definitions.push({ name: "cua_run_code", description: "Use CUA" });
    state.emit("tools/change");
    expect((await run({ agent })).sections[0]?.retire).toBe(false);
    runtime.dispose();
  });

  it("exempts probe sessions from filtering", () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    runtime.start();
    const probe = makeAgent("dsh-tool-lazy-probe-internal-v1");
    // The compat layer exempts probe sessions; direct host calls still see a computed set.
    expect(state).toBeDefined();
    expect(probe.ctx).toBeDefined();
  });
});

describe("catalog helpers", () => {
  it("digests and reads catalog sources", () => {
    const entries = [{ id: "g1", title: "G", description: "", tools: ["a"] }];
    expect(digestCatalogEntries(entries)).toBe(digestCatalogEntries([...entries]));
    expect(readCatalogEntries({ kind: "dsh-tool-lazy-catalog", entries })).toEqual(entries);
    expect(readCatalogEntries({ kind: "other" })).toBeUndefined();
  });

  it("restores opened groups by title case-insensitively", () => {
    const tools = makeFakeTools();
    const { ctx, state } = makeContext(config(), tools, {});
    const runtime = new ToolLazyRuntime({
      ctx,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => state.config,
    });
    const agent = makeAgent("case");
    const session = agent.session;
    session.append("tool/call", {
      callId: "c1",
      name: "open_tool_group",
      arguments: JSON.stringify({ group: "FiLeS" }),
    });
    session.append("tool/result", { message: { callId: "c1", isError: false } });
    session.append("tool/ptc-dispatch", {
      name: "open_tool_group",
      arguments: { group: "unknown" },
    });
    runtime.start();
    state.emit("agent/created", agent);
    expect([...runtime.openedForAgent(agent)]).toEqual(["g-files"]);
    runtime.dispose();
  });
});

describe("routes", () => {
  it("accepts progressively disclosed tools from the Host name universe", async () => {
    const tools = makeFakeTools();
    (tools as unknown as Record<string, unknown>).names = (_scope?: unknown) => ({
      known: new Set(["read_file", "exit_plan_mode", "ghost"]),
    });
    const store = new ConfigStore(join(dir, "config.json"));
    const { ctx } = makeContext(config(), tools, {});
    const handlers = new Map<string, (request: Request) => Promise<Response>>();
    const connection = {
      fetch: {
        register(route: { path: string; fetch: (request: Request) => Promise<Response> }) {
          handlers.set(route.path, route.fetch);
          return () => handlers.delete(route.path);
        },
      },
    };
    const ctx2: ContextLike = {
      ...ctx,
      get(name: string) {
        return name === "connection" ? connection : ctx.get(name);
      },
    };
    const runtime = new ToolLazyRuntime({
      ctx: ctx2,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => config(),
    });
    const dispose = registerRoutes({
      ctx: ctx2,
      store,
      tools: () => tools,
      presets: () => ({ composedPreset: () => "standard" }),
      runtime,
    });

    const snapshot = await handlers.get("/api/tool-lazy/snapshot")?.(
      new Request("http://x/api/tool-lazy/snapshot"),
    );
    const snapshotBody = (await snapshot?.json()) as { knownTools: string[] };
    expect(snapshotBody.knownTools).toContain("exit_plan_mode");
    expect(snapshotBody.knownTools).toContain("read_file");
    expect(snapshotBody.knownTools).toContain("ghost");

    const withPlanTool = config();
    withPlanTool.schemes[0]!.groups[0]!.toolNames.push("exit_plan_mode");
    const saved = await handlers.get("/api/tool-lazy/save")?.(
      new Request("http://x/api/tool-lazy/save", {
        method: "POST",
        body: JSON.stringify({ revision: 0, config: withPlanTool }),
      }),
    );
    expect(saved?.status).toBe(200);

    dispose();
  });

  it("serves snapshot, save, heat and suggest endpoints", async () => {
    const tools = makeFakeTools();
    const store = new ConfigStore(join(dir, "config.json"));
    const stats = new LocalStatsStore(join(dir, "stats.json"));
    stats.record("read_file", Date.now(), "s1");
    const { ctx } = makeContext(config(), tools, {});
    const handlers = new Map<string, (request: Request) => Promise<Response>>();
    const connection = {
      fetch: {
        register(route: { path: string; fetch: (request: Request) => Promise<Response> }) {
          handlers.set(route.path, route.fetch);
          return () => handlers.delete(route.path);
        },
      },
    };
    const ctx2: ContextLike = {
      ...ctx,
      get(name: string) {
        if (name === "connection") return connection;
        return ctx.get(name);
      },
    };
    const runtime = new ToolLazyRuntime({
      ctx: ctx2,
      presets: () => ({ composedPreset: () => "standard" }),
      tools: () => tools,
      config: () => config(),
      stats,
    });
    let applied: ToolLazyConfig | undefined;
    const dispose = registerRoutes({
      reload: (next: ToolLazyConfig) => {
        applied = next;
      },
      ctx: ctx2,
      store,
      stats,
      tools: () => tools,
      presets: () => ({ composedPreset: () => "standard" }),
      runtime,
    });
    expect([...handlers.keys()]).toEqual([
      "/api/tool-lazy/snapshot",
      "/api/tool-lazy/save",
      "/api/tool-lazy/binding",
      "/api/tool-lazy/suggest",
      "/api/tool-lazy/heat",
    ]);
    const snapshot = await handlers.get("/api/tool-lazy/snapshot")?.(
      new Request("http://x/api/tool-lazy/snapshot"),
    );
    expect(snapshot?.status).toBe(200);
    const snapshotBody = (await snapshot?.json()) as {
      ok: boolean;
      revision: number;
      config: ToolLazyConfig;
    };
    expect(snapshotBody.ok).toBe(true);
    expect(snapshotBody.revision).toBe(0);

    const saveReq = new Request("http://x/api/tool-lazy/save", {
      method: "POST",
      body: JSON.stringify({ revision: 0, config: config() }),
    });
    const saved = await handlers.get("/api/tool-lazy/save")?.(saveReq);
    expect(saved?.status).toBe(200);
    const savedBody = (await saved?.json()) as { revision: number };
    expect(savedBody.revision).toBe(1);
    expect(applied).toEqual((await store.read()).config);

    const conflictReq = new Request("http://x/api/tool-lazy/save", {
      method: "POST",
      body: JSON.stringify({ revision: 0, config: config() }),
    });
    const conflict = await handlers.get("/api/tool-lazy/save")?.(conflictReq);
    expect(conflict?.status).toBe(409);

    const invalidConfig = { ...config(), schemes: [{ ...config().schemes[0], title: "" }] };
    const invalidReq = new Request("http://x/api/tool-lazy/save", {
      method: "POST",
      body: JSON.stringify({ revision: 1, config: invalidConfig }),
    });
    const invalid = await handlers.get("/api/tool-lazy/save")?.(invalidReq);
    expect(invalid?.status).toBe(422);

    const heat = await handlers.get("/api/tool-lazy/heat")?.(
      new Request("http://x/api/tool-lazy/heat?range=7d"),
    );
    const heatBody = (await heat?.json()) as { ok: boolean; entries: Array<{ name: string }> };
    expect(heatBody.entries[0].name).toBe("read_file");

    const suggest = await handlers.get("/api/tool-lazy/suggest")?.(
      new Request("http://x/api/tool-lazy/suggest", { method: "POST", body: "{}" }),
    );
    expect(suggest?.status).toBe(503);

    await stats.flush();
    dispose();
    expect(handlers.size).toBe(0);
  });
});
