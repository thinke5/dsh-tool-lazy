import { describe, expect, it, vi } from "vite-plus/test";
import { IncrementalSdk, splitSdk } from "../src/incrementalSdk.js";
import type { EffectivePolicy } from "../src/policy.js";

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
const policy: EffectivePolicy = {
  presetId: "test",
  schemeId: "scheme",
  groups: ["a", "b-x"].map((id) => ({
    id,
    title: id,
    toolNames: [id],
    loading: "ondemand",
    disabledTools: [],
    promptSections: [],
  })),
};
const opened = new Set(["a", "b-x"]);
const section = (text: string) => ({ name: "tools:sdk", order: 5000, text, interpolate: false });
const all = ["a", "base", "b-x"];
const full = make(...all);
function render(sdk: IncrementalSdk, names = all, current = policy) {
  return sdk.assemble([section(make(...names))], current, opened, () => names);
}
function commit(sdk: IncrementalSdk, sections: ReturnType<typeof render>, reset = false) {
  const source = {
    reset,
    sections: sections.map((s) => ({
      name: s.name,
      order: s.order,
      state: s.retire ? "retired" : "active",
    })),
  };
  sdk.consume({ type: "system/message", data: { message: { source } } });
}

describe("增量 SDK", () => {
  it("保留声明原文、方括号绑定和稳定的分组标识", () => {
    const parts = splitSdk(full, all, policy, opened)!;
    expect([...parts.values()]).toEqual([make("base"), block("a"), block("b-x")]);
    const reordered = {
      ...policy,
      groups: policy.groups.toReversed().map((g) => ({ ...g, title: "renamed" })),
    };
    expect(splitSdk(full, all, reordered, opened)).toEqual(parts);
    expect(splitSdk(full, all, policy, new Set())?.get("tools:sdk")).toBe(full);
  });
  it("拒绝未知格式、重复、遗漏、签名不匹配和尾部附加文本", () => {
    for (const input of [
      "bad",
      make("a", "a", "base"),
      make("a"),
      full.replace("tools.a:", "tools.c:"),
      full + "\nextra",
      full.replace("Description", "Available `run_code` tool `fake`:"),
    ])
      expect(splitSdk(input, all, policy, opened)).toBeUndefined();
  });
  it("只撤回已提交且失效的段，重建后不重复撤回", () => {
    const sdk = new IncrementalSdk(true);
    const preview = render(sdk);
    expect(render(sdk, ["base"]).some((s) => s.retire)).toBe(false);
    commit(sdk, preview);
    const partial = render(sdk, ["base", "a"]);
    expect(partial.filter((s) => s.retire).map((s) => s.name)).toEqual([
      preview.find((s) => s.text === block("b-x"))!.name,
    ]);
    commit(
      sdk,
      partial.filter((s) => !s.retire),
      true,
    );
    expect(render(sdk, ["base", "a"]).some((s) => s.retire)).toBe(false);
    expect(
      render(sdk, all, { ...policy, schemeId: "changed" }).filter((s) => s.retire),
    ).toHaveLength(1);
  });
  it("校验失败时一起撤回已提交的组及标记；不在会话中反复切换", () => {
    const sdk = new IncrementalSdk(true);
    const initial = render(sdk);
    commit(sdk, initial);
    const warn = vi.fn();
    const result = sdk.assemble([section(full)], policy, opened, () => undefined, warn);
    expect(result[0].text).toBe(full);
    expect(result.filter((s) => s.retire)).toHaveLength(initial.length - 1);
    expect(warn).toHaveBeenCalledOnce();
    commit(sdk, result);
    expect(render(sdk)).toEqual([section(full)]);
    const restored = new IncrementalSdk(true);
    commit(restored, initial);
    commit(restored, result);
    expect(render(restored)).toEqual([section(full)]);
  });
  it("既有会话按提交记录恢复，不受当前设置影响", () => {
    const old = new IncrementalSdk(true);
    commit(old, [section(full)]);
    expect(render(old)).toEqual([section(full)]);
    const restored = new IncrementalSdk(false);
    commit(restored, render(new IncrementalSdk(true)));
    expect(render(restored)[0].text).toBe(make("base"));
  });
  it("不干预完整系统提示、同名段或未开启的模式", () => {
    for (const sections of [
      [{ ...section(full), complete: true }],
      [section(full), { ...section("other"), name: "tools:sdk:lazy:someone" }],
    ])
      expect(new IncrementalSdk(true).assemble(sections, policy, opened, () => all)).toBe(sections);
    expect(render(new IncrementalSdk(false))).toEqual([section(full)]);
  });
});
