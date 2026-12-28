import { describe, expect, it } from "vite-plus/test";
import {
  emptyConfig,
  missingToolNames,
  normalizeConfig,
  validateConfig,
  type ToolLazyConfig,
} from "../src/schema.js";

function sample(): ToolLazyConfig {
  return {
    version: 1,
    schemes: [
      {
        id: "s1",
        title: "Default",
        groups: [
          {
            id: "g1",
            title: "Files",
            description: "Read and write files.",
            loading: "ondemand",
            toolNames: ["read_file", "write_file"],
          },
          {
            id: "g2",
            title: "Shell",
            description: "Run shell commands.",
            loading: "always",
            toolNames: ["shell"],
          },
        ],
      },
    ],
    presets: { standard: { schemeId: "s1" } },
    settings: {},
  };
}

describe("normalizeConfig", () => {
  it("returns empty config for invalid input", () => {
    expect(normalizeConfig(null)).toEqual(emptyConfig());
    expect(normalizeConfig("nope")).toEqual(emptyConfig());
    expect(normalizeConfig({ schemes: "x" })).toEqual(emptyConfig());
  });

  it("keeps structure and trims/dedupes values", () => {
    const config = normalizeConfig({
      version: 1,
      schemes: [
        {
          id: " s1 ",
          title: "  Default  ",
          description: "  desc ",
          groups: [
            { id: "g1", title: " Files ", loading: "ondemand", toolNames: [" a ", "a", "b"] },
          ],
        },
      ],
      presets: { " p1 ": { schemeId: " s1 ", disabledTools: ["legacy"] } },
      settings: { generation: { provider: " deepseek ", model: " m1 " }, keepAfterCompaction: 2.7 },
    });
    expect(config.schemes[0]).toMatchObject({
      id: "s1",
      title: "Default",
      description: "desc",
      groups: [{ id: "g1", title: "Files", loading: "ondemand", toolNames: ["a", "b"] }],
    });
    // Global config ignores legacy preset bindings entirely.
    expect(config.presets).toEqual({});
    expect(config.settings).toEqual({
      generation: { provider: "deepseek", model: "m1" },
      keepAfterCompaction: 2,
    });
  });

  it("fills missing ids and duplicate group titles", () => {
    const config = normalizeConfig({
      schemes: [
        {
          title: "S",
          groups: [
            { title: "G", toolNames: ["a"] },
            { title: "G", toolNames: ["b"] },
          ],
        },
      ],
    });
    expect(config.schemes[0].id).toMatch(/^s-/);
    const [first, second] = config.schemes[0].groups;
    expect(first.id).toMatch(/^g-/);
    expect(second.id).toMatch(/^g-/);
    expect(first.id).not.toBe(second.id);
    expect(second.title).toBe("G 2");
  });

  it("drops invalid group loading values to ondemand", () => {
    const config = normalizeConfig({
      schemes: [{ title: "S", groups: [{ title: "G", loading: "bogus", toolNames: [] }] }],
    });
    expect(config.schemes[0].groups[0].loading).toBe("ondemand");
  });

  it("normalizes explicit promptSections and keeps omission distinct from an empty list", () => {
    const config = normalizeConfig({
      schemes: [
        {
          title: "S",
          groups: [
            {
              title: "G",
              toolNames: ["a"],
              promptSections: [" computer-use:dsh-cua ", "x", "x", ""],
            },
            { title: "H", toolNames: ["cua_run_code"] },
            { title: "I", toolNames: ["cua_run_code"], promptSections: [] },
          ],
        },
      ],
    });
    const [explicit, omitted, empty] = config.schemes[0].groups;
    expect(explicit.promptSections).toEqual(["computer-use:dsh-cua", "x"]);
    expect(omitted.promptSections).toBeUndefined();
    expect(empty.promptSections).toEqual([]);
  });
});

describe("validateConfig", () => {
  it("accepts a coherent config", () => {
    expect(validateConfig(sample())).toEqual([]);
  });

  it("reports duplicate scheme titles and tool assignment conflicts", () => {
    const config = sample();
    config.schemes.push({ id: "s2", title: "default", groups: [] });
    config.schemes[0].groups[1].toolNames.push("read_file");
    const issues = validateConfig(config);
    const messages = issues.map((issue) => issue.message);
    expect(messages).toContain("duplicate scheme title");
    expect(messages.some((message) => message.includes("already in group"))).toBe(true);
  });

  it("reports structural errors without blocking unavailable tools", () => {
    const config: ToolLazyConfig = {
      version: 1,
      schemes: [
        {
          id: "s1",
          title: "S",
          groups: [
            {
              id: "g1",
              title: "G",
              loading: "ondemand",
              toolNames: ["in-scheme"],
              disabledTools: ["missing"],
            },
            {
              id: "g2",
              title: "Empty",
              loading: "ondemand",
              toolNames: [],
            },
          ],
        },
      ],
      presets: {
        p1: { schemeId: "nope" },
        p2: { schemeId: "s1" },
      },
      settings: {},
    };
    const issues = validateConfig(config, new Set(["known"]));
    const messages = issues.map((issue) => issue.message);
    expect(messages).toContain("group has no tools");
    // Scheme existence of bindings is checked at binding-save time, not in global config.
    expect(messages.some((message) => message.includes("does not exist"))).toBe(false);
    expect(messages).not.toContain('unknown tool "in-scheme"');
    expect(missingToolNames(config, new Set(["known"]))).toEqual(["in-scheme"]);
  });

  it("requires a description on every group", () => {
    const config = sample();
    delete config.schemes[0].groups[0].description;
    config.schemes[0].groups[1].description = "   ";
    const issues = validateConfig(config);
    expect(issues.map((issue) => issue.message)).toEqual([
      "group description is required",
      "group description is required",
    ]);
    expect(issues[0]?.path).toBe("schemes[s1].groups[g1].description");
  });
});
