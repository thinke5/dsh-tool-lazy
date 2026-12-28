import { describe, expect, it } from "vite-plus/test";
import type { ToolLazyConfig } from "../src/schema.js";
import {
  catalogEntriesFromGroups,
  disabledToolNames,
  findOnDemandGroup,
  groupForTool,
  hiddenReason,
  hiddenPromptSections,
  hiddenToolNames,
  onDemandGroups,
  protectFromConfig,
  resolvePolicy,
} from "../src/policy.js";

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
            toolNames: ["read_file", "write_file", "delete_file"],
            disabledTools: ["delete_file"],
          },
          { id: "g-shell", title: "Shell", loading: "always", toolNames: ["shell"] },
          { id: "g-off", title: "Legacy", loading: "off", toolNames: ["legacy_tool"] },
        ],
      },
    ],
    presets: {
      standard: { schemeId: "s1" },
      empty: {},
    },
    settings: {},
  };
}

describe("policy resolution", () => {
  it("resolves scheme groups and ignores legacy preset disabled tools", () => {
    const legacy = config();
    (legacy.presets.standard! as unknown as { disabledTools: string[] }).disabledTools = [
      "web_search",
    ];
    const policy = resolvePolicy(legacy, "standard");
    expect(policy.schemeId).toBe("s1");
    expect(policy.groups.map((group) => group.title)).toEqual(["Files", "Shell", "Legacy"]);
    expect("disabledTools" in policy).toBe(false);
  });

  it("resolves an unlinked preset without groups", () => {
    const policy = resolvePolicy(config(), "empty");
    expect(policy.schemeId).toBeUndefined();
    expect(policy.groups).toEqual([]);
  });

  it("finds the group for a tool", () => {
    const policy = resolvePolicy(config(), "standard");
    expect(groupForTool(policy, "read_file")?.id).toBe("g-files");
    expect(groupForTool(policy, "shell")?.id).toBe("g-shell");
    expect(groupForTool(policy, "ungrouped")).toBeUndefined();
  });

  it("lists effective on-demand groups without disabled tools", () => {
    const policy = resolvePolicy(config(), "standard");
    const groups = onDemandGroups(policy);
    expect(groups).toEqual([
      {
        id: "g-files",
        title: "Files",
        description: "File tools",
        tools: ["read_file", "write_file"],
      },
    ]);
    expect(catalogEntriesFromGroups(groups)).toEqual([
      {
        id: "g-files",
        title: "Files",
        description: "File tools",
        tools: ["read_file", "write_file"],
      },
    ]);
  });

  it("finds on-demand groups by title case-insensitively or id", () => {
    const groups = onDemandGroups(resolvePolicy(config(), "standard"));
    expect(findOnDemandGroup(groups, " files ")?.id).toBe("g-files");
    expect(findOnDemandGroup(groups, "g-files")?.id).toBe("g-files");
    expect(findOnDemandGroup(groups, "nope")).toBeUndefined();
  });

  it("lists only registered tools and omits on-demand groups with none", () => {
    const policy = resolvePolicy(config(), "standard");
    expect(onDemandGroups(policy, new Set(["read_file", "shell"]))).toEqual([
      {
        id: "g-files",
        title: "Files",
        description: "File tools",
        tools: ["read_file"],
      },
    ]);
    expect(onDemandGroups(policy, new Set(["shell"]))).toEqual([]);
    expect(onDemandGroups(policy, new Set(["read_file", "write_file"]))[0]?.tools).toEqual([
      "read_file",
      "write_file",
    ]);
  });
});

describe("hiddenReason", () => {
  it("hides unopened on-demand tools and reveals opened ones", () => {
    const policy = resolvePolicy(config(), "standard");
    expect(hiddenReason(policy, "read_file", new Set())).toContain("on-demand group");
    expect(hiddenReason(policy, "read_file", new Set(["g-files"]))).toBeUndefined();
  });

  it("always hides off-group and in-group-disabled tools", () => {
    const policy = resolvePolicy(config(), "standard");
    expect(hiddenReason(policy, "web_search", new Set(["g-files"]))).toBeUndefined();
    expect(hiddenReason(policy, "legacy_tool", new Set(["g-off"]))).toContain("turned off");
    expect(hiddenReason(policy, "delete_file", new Set(["g-files"]))).toContain(
      "disabled in group",
    );
  });

  it("never hides protected tools", () => {
    const policy = resolvePolicy(config(), "empty");
    expect(hiddenReason(policy, "run_code", new Set())).toBeUndefined();
    expect(hiddenReason(policy, "open_tool_group", new Set())).toBeUndefined();
    expect(hiddenReason(policy, "tool_list", new Set())).toBeUndefined();
  });

  it("keeps the renamed group-opening tool out of a group named like it", () => {
    const base = config();
    base.schemes[0]!.groups[1]!.toolNames.push("open_tool_group");
    const policy = resolvePolicy(base, "standard");
    expect(hiddenReason(policy, "open_tool_group", new Set())).toBeUndefined();
  });

  it("points the hidden-tool hint at the renamed group-opening tool", () => {
    const policy = resolvePolicy(config(), "standard");
    expect(hiddenReason(policy, "read_file", new Set())).toContain(
      'call open_tool_group with {"group":"Files"}',
    );
    expect(hiddenReason(policy, "read_file", new Set())).not.toContain("tool_list");
  });

  it("protects only the current group-opening tool from being grouped", () => {
    const base = config();
    base.schemes[0]!.groups[0]!.toolNames.push("open_tool_group", "tool_list");
    const protectedConfig = protectFromConfig(base);
    expect(protectedConfig.schemes[0]!.groups[0]!.toolNames).toEqual([
      "read_file",
      "write_file",
      "delete_file",
      "tool_list",
    ]);
    expect(base.schemes[0]!.groups[0]!.toolNames).toContain("open_tool_group");
  });

  it("keeps ungrouped and always-group tools available", () => {
    const policy = resolvePolicy(config(), "standard");
    expect(hiddenReason(policy, "shell", new Set())).toBeUndefined();
    expect(hiddenReason(policy, "mcp__s__t", new Set())).toBeUndefined();
  });

  it("collects hidden and disabled tool names", () => {
    const policy = resolvePolicy(config(), "standard");
    const hidden = hiddenToolNames(policy, new Set(["g-files"]), [
      "read_file",
      "web_search",
      "legacy_tool",
      "shell",
      "other",
    ]);
    expect([...hidden].sort()).toEqual(["legacy_tool"]);
    expect([...disabledToolNames(policy)].sort()).toEqual(["delete_file", "legacy_tool"]);
  });
});

describe("hiddenPromptSections", () => {
  function mappedConfig(): ToolLazyConfig {
    return {
      version: 1,
      schemes: [
        {
          id: "s1",
          title: "Default",
          groups: [
            {
              id: "g-cua",
              title: "CUA",
              loading: "ondemand",
              toolNames: ["cua_run_code"],
            },
            { id: "g-always", title: "Always", loading: "always", toolNames: ["shell"] },
            {
              id: "g-custom",
              title: "Custom",
              loading: "off",
              toolNames: ["x"],
              promptSections: ["custom:section"],
            },
          ],
        },
      ],
      presets: { standard: { schemeId: "s1" } },
      settings: {},
    };
  }

  it("applies the built-in cua mapping while the group is hidden", () => {
    const policy = resolvePolicy(mappedConfig(), "standard");
    expect([...hiddenPromptSections(policy, new Set())]).toEqual([
      "computer-use:dsh-cua",
      "custom:section",
    ]);
    expect([...hiddenPromptSections(policy, new Set(["g-cua"]))]).toEqual(["custom:section"]);
  });

  it("lets an explicit empty list opt out of the default mapping", () => {
    const config = mappedConfig();
    config.schemes[0].groups[0].promptSections = [];
    const policy = resolvePolicy(config, "standard");
    expect([...hiddenPromptSections(policy, new Set())]).toEqual(["custom:section"]);
  });

  it("keeps a section while any visible group claims it", () => {
    const config = mappedConfig();
    config.schemes[0].groups[1].promptSections = ["computer-use:dsh-cua"];
    const policy = resolvePolicy(config, "standard");
    expect([...hiddenPromptSections(policy, new Set())]).toEqual(["custom:section"]);
  });

  it("retires sections of a visible group without registered tools and restores them", () => {
    const config = mappedConfig();
    config.schemes[0].groups[0].loading = "always";
    const policy = resolvePolicy(config, "standard");
    const registered = new Set(["cua_run_code"]);
    expect([...hiddenPromptSections(policy, new Set(), registered)]).toEqual(["custom:section"]);
    registered.delete("cua_run_code");
    expect([...hiddenPromptSections(policy, new Set(), registered)]).toEqual([
      "computer-use:dsh-cua",
      "custom:section",
    ]);
    registered.add("cua_run_code");
    expect([...hiddenPromptSections(policy, new Set(), registered)]).toEqual(["custom:section"]);
  });

  it("keeps a mapped section while another registered group is visible", () => {
    const config = mappedConfig();
    config.schemes[0].groups[1].promptSections = ["computer-use:dsh-cua"];
    const policy = resolvePolicy(config, "standard");
    expect([...hiddenPromptSections(policy, new Set(), new Set(["shell"]))]).toEqual([
      "custom:section",
    ]);
  });
});
