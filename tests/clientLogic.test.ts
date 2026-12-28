import { describe, expect, it } from "vite-plus/test";
import {
  ApiError,
  fetchContextHeat,
  fetchHeat,
  fetchLocalHeat,
  fetchSnapshot,
  saveConfig,
  savePresetBinding,
  suggestGroup,
  suggestScheme,
} from "../src/client/api.js";
import type { FetchLike } from "../src/client/api.js";
import {
  addGroup,
  addScheme,
  addToolToGroup,
  applyGeneratedScheme,
  clearMissingTools,
  decodeDrag,
  encodeDrag,
  groupedTools,
  loadDraft,
  moveTool,
  parsePromptSections,
  presetChoices,
  updateGeneration,
  updateRetention,
  removeGroup,
  removeScheme,
  removeToolsFromGroups,
  reorderGroups,
  schemeStats,
  updatePresetBindings,
  toggleGroupToolDisabled,
  updateGroup,
  updateScheme,
  validateDraft,
} from "../src/client/model.js";
import {
  contextOverviewRequest,
  mergeHeat,
  parseContextOverviewResponse,
  rangeStartOf,
} from "../src/heat.js";
import { missingToolNames, normalizeConfig, validateConfig } from "../src/schema.js";
import type { ToolLazyConfig } from "../src/schema.js";

function configOf(): ToolLazyConfig {
  return {
    version: 1,
    schemes: [
      {
        id: "s1",
        title: "Coding",
        groups: [
          {
            id: "g1",
            title: "Read",
            description: "Read tools",
            loading: "ondemand",
            toolNames: ["read_file", "grep"],
            disabledTools: ["grep"],
          },
          {
            id: "g2",
            title: "Write",
            description: "Write tools",
            loading: "always",
            toolNames: ["write_file"],
          },
        ],
      },
      { id: "s2", title: "Empty", groups: [] },
    ],
    presets: {
      default: { schemeId: "s1" },
      other: {},
    },
    settings: {},
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function bodyOf(body: BodyInit | null | undefined): string {
  if (typeof body !== "string") throw new Error("request body is not a string");
  return body;
}

function fakeFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): {
  fetchImpl: FetchLike;
  calls: Array<{ url: string; init: RequestInit | undefined }>;
} {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { fetchImpl, calls };
}

describe("client draft model", () => {
  it("loads a deep copy of the config", () => {
    const source = configOf();
    const loaded = loadDraft({ config: source, revision: 4 });
    expect(loaded.revision).toBe(4);
    expect(loaded.draft).toEqual(source);
    loaded.draft.schemes[0].groups[0].toolNames.push("other");
    expect(source.schemes[0].groups[0].toolNames).toEqual(["read_file", "grep"]);
  });

  it("adds a scheme with a fresh id and removes schemes without touching bindings", () => {
    const before = configOf();
    const added = addScheme(before, "New");
    expect(added.schemeId.length).toBeGreaterThan(0);
    expect(added.config.schemes).toHaveLength(3);
    expect(added.config.schemes[2].title).toBe("New");
    expect(before.schemes).toHaveLength(2);
    const removed = removeScheme(added.config, "s1");
    expect(removed.schemes.map((scheme) => scheme.id)).toEqual(["s2", added.schemeId]);
    expect(removed.schemes).not.toContain(before.schemes[0]);
    expect(removed.presets).toEqual(before.presets);
  });

  it("updates profile bindings separately from the scheme draft", () => {
    const initial = { default: { schemeId: "s1" } };
    const bound = updatePresetBindings(initial, "other", "s2");
    expect(bound).toEqual({ default: { schemeId: "s1" }, other: { schemeId: "s2" } });
    const unbound = updatePresetBindings(bound, "other", undefined);
    expect(unbound).toEqual({ default: { schemeId: "s1" } });
    expect(initial).toEqual({ default: { schemeId: "s1" } });
  });

  it("toggles group-level disabled tools", () => {
    const groupOn = toggleGroupToolDisabled(configOf(), "s1", "g1", "read_file");
    expect(groupOn.schemes[0].groups[0].disabledTools).toEqual(["grep", "read_file"]);
    const groupOff = toggleGroupToolDisabled(groupOn, "s1", "g1", "grep");
    expect(groupOff.schemes[0].groups[0].disabledTools).toEqual(["read_file"]);
    const clean = toggleGroupToolDisabled(groupOff, "s1", "g1", "read_file");
    expect(clean.schemes[0].groups[0].disabledTools).toBeUndefined();
    expect(toggleGroupToolDisabled(configOf(), "s1", "g1", "absent")).toEqual(configOf());
  });

  it("edits scheme and group fields and deletes groups", () => {
    const base = configOf();
    const scheme = updateScheme(base, "s2", { title: "Renamed", description: "  " });
    expect(scheme.schemes[1].title).toBe("Renamed");
    expect(scheme.schemes[1].description).toBeUndefined();
    const described = updateScheme(scheme, "s2", { description: "Tools for docs" });
    expect(described.schemes[1].description).toBe("Tools for docs");
    const group = updateGroup(base, "s1", "g1", {
      title: "Peek",
      description: "x",
      loading: "off",
    });
    expect(group.schemes[0].groups[0]).toMatchObject({
      title: "Peek",
      description: "x",
      loading: "off",
    });
    const cleared = updateGroup(group, "s1", "g1", { description: "" });
    expect(cleared.schemes[0].groups[0].description).toBeUndefined();
    const removed = removeGroup(cleared, "s1", "g1");
    expect(removed.schemes[0].groups.map((entry) => entry.id)).toEqual(["g2"]);
    expect(removeGroup(removed, "missing", "g2")).toEqual(removed);
  });

  it("edits explicit prompt sections and preserves an explicit empty list", () => {
    const base = configOf();
    const mapped = updateGroup(base, "s1", "g1", {
      promptSections: ["computer-use:dsh-cua"],
    });
    expect(mapped.schemes[0].groups[0].promptSections).toEqual(["computer-use:dsh-cua"]);
    const cleared = updateGroup(mapped, "s1", "g1", { promptSections: [] });
    expect(cleared.schemes[0].groups[0].promptSections).toEqual([]);
    expect(base.schemes[0].groups[0].promptSections).toBeUndefined();
  });

  it("adds a uniquely titled group and reorders groups", () => {
    const base = configOf();
    const added = addGroup(base, "s2", "Read");
    expect(added.groupId.length).toBeGreaterThan(0);
    expect(added.config.schemes[1].groups[0]).toMatchObject({
      title: "Read",
      loading: "ondemand",
      toolNames: [],
    });
    const dup = addGroup(added.config, "s2", "Read");
    expect(dup.config.schemes[1].groups[1].title).toBe("Read 2");
    const reordered = reorderGroups(base, "s1", ["g2", "g1"]);
    expect(reordered.schemes[0].groups.map((entry) => entry.id)).toEqual(["g2", "g1"]);
    const partial = reorderGroups(base, "s1", ["g2", "unknown"]);
    expect(partial.schemes[0].groups.map((entry) => entry.id)).toEqual(["g2", "g1"]);
  });

  it("moves tools between groups, into positions, and removes them", () => {
    const base = configOf();
    const moved = moveTool(base, "s1", "read_file", "g2", 0);
    expect(moved.schemes[0].groups[0].toolNames).toEqual(["grep"]);
    expect(moved.schemes[0].groups[0].disabledTools).toEqual(["grep"]);
    expect(moved.schemes[0].groups[1].toolNames).toEqual(["read_file", "write_file"]);
    const ranged = moveTool(base, "s1", "read_file", "g2", 99);
    expect(ranged.schemes[0].groups[1].toolNames).toEqual(["write_file", "read_file"]);
    const ungrouped = moveTool(base, "s1", "grep", undefined);
    expect(ungrouped.schemes[0].groups[0].toolNames).toEqual(["read_file"]);
    expect(ungrouped.schemes[0].groups[0].disabledTools).toBeUndefined();
    const cleared = moveTool(base, "s1", "web_search", "g2");
    expect(cleared.schemes[0].groups[1].toolNames).toEqual(["write_file", "web_search"]);
    const pool = removeToolsFromGroups(base, "s1", ["grep", "write_file"]);
    expect(pool.schemes[0].groups[0].toolNames).toEqual(["read_file"]);
    expect(pool.schemes[0].groups[1].toolNames).toEqual([]);
  });

  it("adds tools to a group only when absent", () => {
    const base = configOf();
    const added = addToolToGroup(base, "s1", "g2", "web_search");
    expect(added.schemes[0].groups[1].toolNames).toEqual(["write_file", "web_search"]);
    expect(addToolToGroup(base, "s1", "g2", "write_file")).toBe(base);
    expect(addToolToGroup(base, "s1", "unknown", "web_search")).toBe(base);
  });
  it("preserves zero, omitted and invalid retention separately", () => {
    const base = configOf();
    const zero = updateRetention(base, "0")!;
    expect(normalizeConfig(zero).settings).toEqual({ keepAfterCompaction: 0 });
    const limited = updateRetention(zero, "12")!;
    expect(limited.settings.keepAfterCompaction).toBe(12);
    expect(updateRetention(limited, "")?.settings).toEqual({});
    for (const value of ["-1", "2.5", "1e3", "no", "9007199254740992"])
      expect(updateRetention(limited, value)).toBeUndefined();
    expect(base.settings).toEqual({});
  });

  it("忽略无效增量标志，修改保留数量不覆盖明确的开关状态", () => {
    const base = configOf();
    for (const value of [undefined, "true", "false", 1, null]) {
      expect(normalizeConfig({ ...base, settings: { incrementalSdk: value } }).settings).toEqual(
        {},
      );
    }
    for (const incrementalSdk of [true, false]) {
      base.settings.incrementalSdk = incrementalSdk;
      expect(normalizeConfig(updateRetention(base, "2")).settings).toEqual({
        incrementalSdk,
        keepAfterCompaction: 2,
      });
    }
  });

  it("round-trips model overrides without changing other settings or bindings", () => {
    const base = updateRetention(configOf(), "0")!;
    const a = updateGeneration(base, "provider", " host ");
    const b = updateGeneration(a, "model", "chat");
    const c = updateGeneration(b, "reasoningEffort", "medium");
    expect(normalizeConfig(c).settings).toEqual({
      generation: { provider: "host", model: "chat", reasoningEffort: "medium" },
      keepAfterCompaction: 0,
    });
    expect(updateGeneration(a, "provider", " ")).toEqual(base);
    expect(c.presets).toEqual(base.presets);
    expect(base.settings.generation).toBeUndefined();
  });

  it("distinguishes automatic section mapping from opting out and custom names", () => {
    const names = parsePromptSections(" first, second，first, ,third\nlast ");
    expect(names).toEqual(["first", "second", "third", "last"]);
    const custom = updateGroup(configOf(), "s1", "g1", { promptSections: names });
    const none = updateGroup(custom, "s1", "g1", { promptSections: [] });
    const auto = updateGroup(none, "s1", "g1", { promptSections: undefined });
    expect(normalizeConfig(none).schemes[0].groups[0].promptSections).toEqual([]);
    expect(auto.schemes[0].groups[0]).not.toHaveProperty("promptSections");
    expect(custom.schemes[0].groups[0].promptSections).toEqual(names);
  });

  it("preserves disabled state on reorder and ignores missing destinations", () => {
    const base = configOf();
    const moved = moveTool(base, "s1", "grep", "g1", 0);
    expect(moved.schemes[0].groups[0]).toMatchObject({
      toolNames: ["grep", "read_file"],
      disabledTools: ["grep"],
    });
    expect(moveTool(base, "s1", "grep", "missing")).toBe(base);
  });

  it("keeps saved presets accessible if only some are currently loaded", () => {
    expect(
      presetChoices({
        revision: 1,
        config: configOf(),
        presetBindings: { other: { schemeId: "s1" } },
        presets: [{ id: "default", title: "Main" }],
        tools: [],
        presetTools: {},
      }),
    ).toEqual([
      { id: "default", title: "Main" },
      { id: "other", title: "other" },
    ]);
  });

  it("does not erase groups or rename the scheme when AI has nothing to add", () => {
    const base = configOf();
    const preview = { title: "Changed", groups: [{ title: "Empty", toolNames: [] }] };
    expect(applyGeneratedScheme(base, "s1", preview, { replaceExisting: true })).toBe(base);
    const appended = applyGeneratedScheme(
      base,
      "s1",
      { ...preview, groups: [{ title: "Read", toolNames: ["read_file"] }] },
      { replaceExisting: false },
    );
    expect(appended).toBe(base);
  });

  it("applies generated schemes in replace and append modes", () => {
    const base = configOf();
    const generated = {
      title: "AI Scheme",
      description: "Generated",
      groups: [
        { title: "Inspect", toolNames: ["read_file", "read_file", "grep"] },
        { title: "Write", toolNames: ["write_file"] },
        { title: "Empty", toolNames: [] },
      ],
    };
    const replaced = applyGeneratedScheme(base, "s1", generated, { replaceExisting: true });
    const scheme = replaced.schemes[0];
    expect(scheme.title).toBe("AI Scheme");
    expect(scheme.description).toBe("Generated");
    expect(scheme.groups.map((group) => group.title)).toEqual(["Inspect", "Write"]);
    expect(scheme.groups[0].toolNames).toEqual(["read_file", "grep"]);
    expect(scheme.groups[0].loading).toBe("ondemand");
    const appended = applyGeneratedScheme(base, "s1", generated, { replaceExisting: false });
    expect(appended.schemes[0].groups.map((group) => group.title)).toEqual(["Read", "Write"]);
    const extra = applyGeneratedScheme(
      base,
      "s1",
      {
        groups: [
          { title: "Read", toolNames: ["shell", "read_file"] },
          { title: "Write", toolNames: ["web_search"] },
        ],
      },
      { replaceExisting: false },
    );
    expect(extra.schemes[0].groups.map((group) => group.title)).toEqual([
      "Read",
      "Write",
      "Read 2",
      "Write 2",
    ]);
    expect(extra.schemes[0].groups[2].toolNames).toEqual(["shell"]);
    expect(extra.schemes[0].groups[3].toolNames).toEqual(["web_search"]);
    expect(extra.schemes[0].title).toBe("Coding");
  });

  it("validates drafts like the Host does", () => {
    const base = configOf();
    const known = new Set(["read_file", "grep", "write_file", "web_search"]);
    expect(validateDraft(base, known)).toEqual([]);
    const broken = {
      ...base,
      schemes: [
        {
          id: "s1",
          title: "Coding",
          groups: [
            {
              id: "g1",
              title: "Read",
              loading: "ondemand" as const,
              toolNames: ["read_file", "read_file", "mystery"],
              disabledTools: ["nope"],
            },
            { id: "g2", title: "Write", loading: "always" as const, toolNames: ["read_file"] },
            { id: "g3", title: "", loading: "off" as const, toolNames: [] },
            { id: "g4", title: "Read", loading: "always" as const, toolNames: ["shell"] },
          ],
        },
        { id: "s1", title: "Coding", groups: [] },
      ],
    };
    const issues = validateDraft(broken, known);
    const messages = issues.map((issue) => issue.message);
    expect(messages).toContain("duplicate scheme id");
    expect(messages).toContain("duplicate scheme title");
    expect(messages).toContain("duplicate group title");
    expect(messages).toContain("group title is required");
    expect(messages).toContain("group has no tools");
    expect(messages).not.toContain('unknown tool "mystery"');
    expect(messages).toContain('tool "read_file" is already in group "Read"');
    expect(messages).toContain('disabled tool "nope" does not belong to this group');
    expect(messages).toContain("group description is required");
    expect(issues).toEqual(validateConfig(broken, known));
    expect(issues).toContainEqual({
      schemeId: "s1",
      groupId: "g3",
      path: "schemes[s1].groups[g3].title",
      message: "group title is required",
    });
  });

  it("clears only unavailable tools in the draft, keeping order, groups and settings", () => {
    const draft = configOf();
    draft.schemes[0].groups[0].toolNames.push("terminal_open", "terminal_send");
    draft.schemes[0].groups[0].disabledTools = ["read_file", "terminal_open"];
    draft.schemes[0].groups.push({
      id: "empty-after-clean",
      title: "Disabled tool",
      description: "Desc",
      loading: "off",
      toolNames: ["workflow"],
      disabledTools: ["workflow"],
    });
    const known = new Set(["read_file", "grep", "write_file"]);
    const withMore = new Set([...known, "terminal_open", "terminal_send", "workflow"]);
    expect(clearMissingTools(draft, withMore)).toBe(draft);
    const before = JSON.stringify(draft);
    const cleanupKnown = new Set([...known, "terminal_open", "terminal_send", "workflow"]);
    const cleaned = clearMissingTools(draft, cleanupKnown);
    expect(JSON.stringify(draft)).toBe(before);
    expect(cleaned.schemes[0].groups[0].toolNames).toEqual([
      "read_file",
      "grep",
      "terminal_open",
      "terminal_send",
    ]);
    expect(cleaned.schemes[0].groups[0].disabledTools).toEqual(["read_file", "terminal_open"]);
    expect(cleaned.schemes[0].groups[1]).toEqual(draft.schemes[0].groups[1]);
    expect(cleaned.schemes[0].groups).toHaveLength(3);
    expect(cleaned.schemes[0].groups.at(-1)?.loading).toBe("off");
    expect(cleaned.settings).toEqual(draft.settings);
    expect(cleaned.schemes[0].groups[2].toolNames).toEqual(["workflow"]);
    expect(cleaned.schemes[0].groups.length).toBe(3);
    expect(missingToolNames(cleaned, cleanupKnown)).toEqual([]);
    expect(validateDraft(cleaned, known)).toEqual([]);
  });

  it("cleans one missing tool only in its scoped scheme and group", () => {
    const draft = configOf();
    draft.schemes[0].groups[0].toolNames.push("terminal_open", "terminal_send");
    draft.schemes[0].groups[0].disabledTools = ["read_file", "terminal_open"];
    draft.schemes[0].groups[1].toolNames.push("terminal_open");
    draft.schemes.push({
      id: "s3",
      title: "Other scheme",
      groups: [
        {
          id: "g1",
          title: "Other Read",
          loading: "ondemand",
          toolNames: ["terminal_open", "terminal_send"],
        },
      ],
    });
    const known = new Set(["read_file", "grep", "write_file"]);
    const original = JSON.stringify(draft);
    const scope = { schemeId: "s1", groupId: "g1", toolName: "terminal_open" };
    const cleaned = clearMissingTools(draft, known, scope);
    expect(JSON.stringify(draft)).toBe(original);
    expect(cleaned.schemes[0].groups[0].toolNames).toEqual(["read_file", "grep", "terminal_send"]);
    expect(cleaned.schemes[0].groups[0].disabledTools).toEqual(["read_file"]);
    expect(cleaned.schemes[0].groups[1]).toEqual(draft.schemes[0].groups[1]);
    expect(cleaned.schemes[2]!.groups[0]).toEqual(draft.schemes[2]!.groups[0]);
    expect(clearMissingTools(cleaned, known, scope)).toBe(cleaned);
    expect(clearMissingTools(cleaned, known, { ...scope, groupId: "nope" })).toBe(cleaned);
    expect(clearMissingTools(cleaned, known, { ...scope, schemeId: "nope" })).toBe(cleaned);
    expect(clearMissingTools(cleaned, known, { ...scope, toolName: "read_file" })).toBe(cleaned);
  });

  it("cleans a whole group without touching another group or scheme", () => {
    const draft = configOf();
    draft.schemes[0].groups[0].toolNames.push("terminal_open", "terminal_send");
    draft.schemes[0].groups[0].disabledTools = ["grep", "terminal_open"];
    draft.schemes[0].groups[1].toolNames.push("terminal_open");
    draft.schemes.push({
      id: "s3",
      title: "Other scheme",
      groups: [
        {
          id: "g1",
          title: "Other Read",
          loading: "always",
          toolNames: ["terminal_send"],
        },
      ],
    });
    const known = new Set(["read_file", "grep", "write_file"]);
    const cleaned = clearMissingTools(draft, known, { schemeId: "s1", groupId: "g1" });
    expect(cleaned.schemes[0].groups[0].toolNames).toEqual(["read_file", "grep"]);
    expect(cleaned.schemes[0].groups[0].disabledTools).toEqual(["grep"]);
    expect(cleaned.schemes[0].groups[0].loading).toBe("ondemand");
    expect(cleaned.schemes[0].groups[1]).toEqual(draft.schemes[0].groups[1]);
    expect(cleaned.schemes[1]).toEqual(draft.schemes[1]);
    expect(cleaned.schemes[2]).toEqual(draft.schemes[2]);
    expect(cleaned.settings).toEqual(draft.settings);
  });

  it("maps grouped tools with their loading and disabled state", () => {
    const grouped = groupedTools(configOf().schemes[0]);
    expect(grouped.get("read_file")).toEqual({
      groupId: "g1",
      loading: "ondemand",
      disabledInGroup: false,
    });
    expect(grouped.get("grep")).toEqual({
      groupId: "g1",
      loading: "ondemand",
      disabledInGroup: true,
    });
    expect(grouped.get("write_file")).toEqual({
      groupId: "g2",
      loading: "always",
      disabledInGroup: false,
    });
    expect(grouped.has("web_search")).toBe(false);
    expect(groupedTools(undefined).size).toBe(0);
  });

  it("counts grouped, loose, and effective tools per scheme", () => {
    const all = ["read_file", "grep", "write_file", "web_search", "shell"];
    const stats = schemeStats(configOf().schemes[0], all);
    expect(stats).toEqual({
      total: 5,
      grouped: 3,
      always: 1,
      ondemand: 1,
      off: 0,
      groupDisabled: 1,
      loose: 2,
      effective: 4,
      inactive: 1,
    });
    const empty = schemeStats(undefined, ["a", "b"]);
    expect(empty).toMatchObject({ total: 2, grouped: 0, loose: 2, effective: 2 });
    const offScheme = schemeStats(
      {
        id: "s",
        title: "S",
        groups: [{ id: "g", title: "G", loading: "off", toolNames: ["a"] }],
      },
      ["a", "b"],
    );
    expect(offScheme).toMatchObject({ off: 1, loose: 1, effective: 1, inactive: 1 });
  });

  it("round-trips drag payloads and rejects junk", () => {
    expect(
      decodeDrag(encodeDrag({ kind: "tool", toolName: "read_file", fromGroupId: "g1" })),
    ).toEqual({
      kind: "tool",
      toolName: "read_file",
      fromGroupId: "g1",
      fromPool: false,
    });
    expect(decodeDrag(encodeDrag({ kind: "group", groupId: "g1" }))).toEqual({
      kind: "group",
      groupId: "g1",
    });
    expect(decodeDrag("not json")).toBeUndefined();
    expect(decodeDrag(JSON.stringify({ kind: "tool" }))).toBeUndefined();
    expect(decodeDrag(JSON.stringify({ kind: "other" }))).toBeUndefined();
    expect(decodeDrag(JSON.stringify({ kind: "group", groupId: 7 }))).toBeUndefined();
  });
});

describe("client API", () => {
  it("fetches a snapshot and tolerates optional fields", async () => {
    const config = configOf();
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse({
        ok: true,
        revision: 8,
        config,
        presets: [{ id: "default", title: "Default" }],
        tools: [{ name: "read_file", description: "Read" }],
        presetTools: { default: [{ name: "read_file" }] },
        knownTools: ["read_file", 3],
        stats: { source: "local" },
      }),
    );
    const snapshot = await fetchSnapshot(fetchImpl);
    expect(calls[0]?.url).toBe("/api/tool-lazy/snapshot");
    expect(snapshot.revision).toBe(8);
    expect(snapshot.config).toEqual(config);
    expect(snapshot.presets).toHaveLength(1);
    expect(snapshot.knownTools).toEqual(["read_file"]);
    expect(snapshot.presetTools).toEqual({ default: [{ name: "read_file" }] });
    expect(snapshot.generation).toBeUndefined();
  });

  it("rejects malformed snapshot and save responses", async () => {
    const badSnapshot = fakeFetch(() => jsonResponse({ ok: true, config: configOf() }));
    await expect(fetchSnapshot(badSnapshot.fetchImpl)).rejects.toMatchObject({
      code: "bad-snapshot",
      status: 500,
    });
    const badSave = fakeFetch(() => jsonResponse({ ok: true }));
    await expect(saveConfig(1, configOf(), badSave.fetchImpl)).rejects.toMatchObject({
      code: "bad-save",
    });
  });

  it("saves with the expected payload shape", async () => {
    const config = configOf();
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ ok: true, revision: 5, config }));
    const saved = await saveConfig(4, config, fetchImpl);
    expect(saved).toEqual({ revision: 5, config, applied: true });
    expect(calls[0]?.url).toBe("/api/tool-lazy/save");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(bodyOf(calls[0]?.init?.body))).toEqual({ revision: 4, config });
  });

  it("keeps committed revisions and bindings when application fails", async () => {
    const config = configOf();
    const presetBindings = { p: { schemeId: "s1" } };
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        ok: true,
        revision: 5,
        config,
        presetBindings,
        applied: false,
      }),
    );
    await expect(saveConfig(4, config, fetchImpl)).resolves.toEqual({
      revision: 5,
      config,
      applied: false,
    });
    await expect(savePresetBinding("p", "s1", null, fetchImpl)).resolves.toMatchObject({
      presetBindings,
      applied: false,
    });
  });

  it("exposes revision, issues, and code on failed saves", async () => {
    const conflict = fakeFetch(() =>
      jsonResponse(
        { ok: false, error: { code: "revision-conflict", message: "stale" }, revision: 7 },
        409,
      ),
    );
    await expect(saveConfig(1, configOf(), conflict.fetchImpl)).rejects.toMatchObject({
      status: 409,
      code: "revision-conflict",
      revision: 7,
    });
    const invalid = fakeFetch(() =>
      jsonResponse(
        {
          ok: false,
          error: { code: "invalid-config", message: "invalid" },
          issues: [{ path: "schemes[s1]", message: "group has no tools" }, { path: 1 }],
        },
        422,
      ),
    );
    let caught: unknown;
    try {
      await saveConfig(1, configOf(), invalid.fetchImpl);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).issues).toEqual([
      { path: "schemes[s1]", message: "group has no tools" },
    ]);
    const broken = fakeFetch(() => new Response("nope", { status: 500 }));
    await expect(saveConfig(1, configOf(), broken.fetchImpl)).rejects.toMatchObject({
      status: 500,
      code: "http-500",
      message: "HTTP 500",
    });
  });

  it("posts scheme and group suggestions", async () => {
    const schemeFetch = fakeFetch(() =>
      jsonResponse({
        ok: true,
        result: {
          title: "AI",
          description: "D",
          groups: [{ title: "G", toolNames: ["read_file"] }],
        },
      }),
    );
    const scheme = await suggestScheme([{ name: "read_file", description: "Read" }], undefined, {
      locale: "zh",
      fetchImpl: schemeFetch.fetchImpl,
    });
    expect(scheme.title).toBe("AI");
    expect(scheme.groups).toHaveLength(1);
    const schemeBody = JSON.parse(bodyOf(schemeFetch.calls[0]?.init?.body));
    expect(schemeBody.mode).toBe("scheme");
    expect(schemeBody.locale).toBe("zh");
    expect(schemeBody.tools).toEqual([{ name: "read_file", description: "Read" }]);
    expect(schemeBody.existing).toBeUndefined();
    const withExisting = fakeFetch(() =>
      jsonResponse({ ok: true, result: { title: "AI", groups: [] } }),
    );
    await suggestScheme(
      [],
      { title: "Old", description: "D", groups: [] },
      { locale: "en", fetchImpl: withExisting.fetchImpl },
    );
    expect(JSON.parse(bodyOf(withExisting.calls[0]?.init?.body)).existing).toEqual({
      title: "Old",
      description: "D",
      groups: [],
    });
    const groupFetch = fakeFetch(() =>
      jsonResponse({ ok: true, result: { title: "Read", description: "Peek" } }),
    );
    const group = await suggestGroup([{ name: "read_file" }], {
      locale: "en",
      fetchImpl: groupFetch.fetchImpl,
    });
    expect(group).toEqual({ title: "Read", description: "Peek" });
    expect(JSON.parse(bodyOf(groupFetch.calls[0]?.init?.body))).toEqual({
      mode: "group",
      locale: "en",
      tools: [{ name: "read_file" }],
    });
    const badScheme = fakeFetch(() => jsonResponse({ ok: true, result: { groups: [] } }));
    await expect(
      suggestScheme([], undefined, { locale: "zh", fetchImpl: badScheme.fetchImpl }),
    ).rejects.toMatchObject({
      code: "bad-suggestion",
    });
    const badGroup = fakeFetch(() => jsonResponse({ ok: true, result: {} }));
    await expect(
      suggestGroup([], { locale: "zh", fetchImpl: badGroup.fetchImpl }),
    ).rejects.toMatchObject({
      code: "bad-suggestion",
    });
  });

  it("reads local heat entries and filters invalid rows", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse({
        ok: true,
        entries: [
          { name: "read_file", n: 3.9, sessions: 2, last: 100 },
          { name: "bad", n: -1, sessions: 0, last: 0 },
          { name: "bad2", n: "3", sessions: 0, last: 0 },
          { name: "write_file", n: 1, sessions: 1, last: 50 },
        ],
      }),
    );
    const heat = await fetchLocalHeat("7d", fetchImpl);
    expect(calls[0]?.url).toBe("/api/tool-lazy/heat?range=7d");
    expect(heat).toEqual({
      range: "7d",
      source: "local",
      entries: [
        { name: "read_file", n: 3, sessions: 2, last: 100 },
        { name: "write_file", n: 1, sessions: 1, last: 50 },
      ],
    });
  });

  it("reads dsh-context tally responses and reports absence", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse({
        ok: true,
        value: {
          tally: { field: "tools", stats: [{ name: "read_file", n: 4, sessions: 2, last: 9 }] },
        },
      }),
    );
    const heat = await fetchContextHeat("30d", fetchImpl);
    expect(calls[0]?.url).toBe("/api/dsh-context/overview");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(bodyOf(calls[0]?.init?.body))).toEqual({
      part: "tally",
      tally: "tools",
      scope: { range: "30d" },
    });
    expect(heat).toEqual({
      range: "30d",
      source: "dsh-context",
      entries: [{ name: "read_file", n: 4, sessions: 2, last: 9 }],
    });
    const missing = fakeFetch(() => new Response("missing", { status: 404 }));
    expect(await fetchContextHeat("7d", missing.fetchImpl)).toBeUndefined();
    const garbage = fakeFetch(() => jsonResponse({ ok: true, value: {} }));
    expect(await fetchContextHeat("7d", garbage.fetchImpl)).toBeUndefined();
    const throwing: FetchLike = async () => {
      throw new Error("offline");
    };
    expect(await fetchContextHeat("7d", throwing)).toBeUndefined();
  });

  it("chooses heat sources according to availability", async () => {
    const local = () =>
      jsonResponse({ ok: true, entries: [{ name: "local_tool", n: 2, sessions: 1, last: 5 }] });
    const context = () =>
      jsonResponse({
        ok: true,
        value: {
          tally: { field: "tools", stats: [{ name: "context_tool", n: 5, sessions: 1, last: 5 }] },
        },
      });
    const auto = await fetchHeat("auto", "7d", async (url) =>
      url.startsWith("/api/dsh-context") ? context() : local(),
    );
    expect(auto.source).toBe("dsh-context");
    expect(auto.entries[0]?.name).toBe("context_tool");
    const fallback = await fetchHeat("auto", "7d", async (url) =>
      url.startsWith("/api/dsh-context")
        ? jsonResponse({ ok: true, value: { tally: { stats: [] } } })
        : local(),
    );
    expect(fallback.source).toBe("local");
    expect(fallback.entries[0]?.name).toBe("local_tool");
    const localOnly = await fetchHeat("local", "30d", async () => local());
    expect(localOnly.source).toBe("local");
    const required = fetchHeat(
      "dsh-context",
      "7d",
      async () => new Response("no", { status: 404 }),
    );
    await expect(required).rejects.toBeInstanceOf(ApiError);
    await expect(required).rejects.toMatchObject({ status: 503, code: "context-unavailable" });
  });
});

describe("heat helpers", () => {
  it("parses envelope, direct, and rejected overview responses", () => {
    const stats = [{ name: "read_file", n: 2.8, sessions: 1.2, last: 10 }];
    expect(
      parseContextOverviewResponse({ ok: true, value: { tally: { field: "tools", stats } } }),
    ).toEqual([{ name: "read_file", n: 2, sessions: 1, last: 10 }]);
    expect(parseContextOverviewResponse({ tally: { field: "tools", stats } })).toEqual([
      { name: "read_file", n: 2, sessions: 1, last: 10 },
    ]);
    expect(parseContextOverviewResponse({ stats })).toEqual([
      { name: "read_file", n: 2, sessions: 1, last: 10 },
    ]);
    expect(
      parseContextOverviewResponse({ ok: false, value: { tally: { stats } } }),
    ).toBeUndefined();
    expect(
      parseContextOverviewResponse({ ok: true, value: { tally: { field: "commands", stats } } }),
    ).toBeUndefined();
    expect(
      parseContextOverviewResponse({ ok: true, value: { tally: { stats: "nope" } } }),
    ).toBeUndefined();
    expect(parseContextOverviewResponse(null)).toBeUndefined();
  });

  it("sorts merged heat by count, recency, and name", () => {
    const merged = mergeHeat("7d", "local", [
      { name: "b", n: 2, sessions: 1, last: 10 },
      { name: "a", n: 2, sessions: 2, last: 10 },
      { name: "c", n: 2, sessions: 1, last: 20 },
      { name: "z", n: 9, sessions: 1, last: 1 },
    ]);
    expect(merged.source).toBe("local");
    expect(merged.entries.map((entry) => entry.name)).toEqual(["z", "c", "a", "b"]);
  });

  it("maps ranges for the overview request", () => {
    expect(contextOverviewRequest("7d")).toEqual({
      part: "tally",
      tally: "tools",
      scope: { range: "7d" },
    });
    expect(contextOverviewRequest("30d")).toEqual({
      part: "tally",
      tally: "tools",
      scope: { range: "30d" },
    });
    const all = contextOverviewRequest("all").scope.range;
    expect(typeof all).toBe("object");
    expect((all as { start: number; end: number }).start).toBe(0);
    expect(rangeStartOf("all")).toBe(0);
    expect(rangeStartOf("7d", 1_000_000_000)).toBe(1_000_000_000 - 7 * 24 * 60 * 60 * 1000);
    expect(rangeStartOf("30d", 1_000_000_000)).toBe(1_000_000_000 - 30 * 24 * 60 * 60 * 1000);
  });
});
