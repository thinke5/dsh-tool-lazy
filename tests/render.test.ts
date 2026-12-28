import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { App } from "../src/client/App.js";
import type { ToolLazyConfig } from "../src/schema.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function draftOf(): ToolLazyConfig {
  return {
    version: 1,
    schemes: [
      {
        id: "s1",
        title: "精简方案",
        groups: [
          {
            id: "g1",
            title: "文件工具",
            description: "读取与编辑文件",
            loading: "ondemand",
            toolNames: ["read_file", "terminal_open", "terminal_send"],
          },
        ],
      },
    ],
    presets: {},
    settings: {},
  };
}

let renderer: ReactTestRenderer | undefined;

async function loadPage(draft = draftOf(), knownTools = ["read_file"]): Promise<void> {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) =>
      Response.json(
        input.includes("/heat")
          ? { ok: true, entries: [], source: "local" }
          : {
              ok: true,
              revision: 3,
              config: draft,
              presets: [],
              tools: knownTools.map((name) => ({ name })),
              presetTools: {},
              knownTools,
            },
      ),
    ),
  );
  await act(async () => {
    renderer = create(createElement(App));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : "")).join("");
}

async function clickInstance(el: ReactTestInstance): Promise<void> {
  await act(async () => {
    await el.props.onClick();
  });
}

function button(label: string): ReactTestInstance {
  const matches = renderer!.root.findAll(
    (node) => node.type === "button" && node.props["aria-label"] === label,
  );
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

function buttonText(text: string): ReactTestInstance {
  const matches = renderer!.root.findAll((node) => node.type === "button" && textOf(node) === text);
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

function confirmDialog(): ReactTestInstance {
  return renderer!.root.find(
    (node) => node.type === "dialog" && node.props.className === "tl_confirm",
  );
}

function pageText(): string {
  return JSON.stringify(renderer?.toJSON());
}

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

describe("settings page", () => {
  it("全局设置在方案后常显，说明可聚焦、悬停及按 Escape 关闭", async () => {
    const draft = draftOf();
    draft.settings.incrementalSdk = false;
    await loadPage(draft);
    const root = renderer!.root;
    const panel = root.findByProps({ className: "tl_panel tl_settings" });
    expect(panel.type).toBe("section");
    expect(pageText().indexOf("全局设置")).toBeGreaterThan(pageText().indexOf("精简方案"));
    expect(panel.findAllByProps({ role: "tooltip" })).toHaveLength(3);
    const model = panel.findByProps({ className: "tl_model_row" });
    const header = model.findByProps({ className: "tl_model_header" });
    const controls = model.findByProps({ className: "tl_model_controls" });
    expect(model.children[0]).toBe(header);
    expect(header.findByProps({ id: model.props["aria-labelledby"] }).children).toEqual([
      "AI 模型",
    ]);
    expect(header.findByProps({ className: "tl_btn tl_small" }).children).toEqual(["恢复宿主模型"]);
    expect(controls.findAllByType("input")).toHaveLength(3);
    const events = new EventTarget();
    vi.stubGlobal("document", events);
    const help = button("工具声明增量加载说明");
    const tip = () => panel.findByProps({ role: "tooltip", id: help.props["aria-controls"] });
    expect(tip().props.hidden).toBe(true);
    await act(async () => help.parent!.props.onMouseEnter());
    expect(tip().props.hidden).toBe(false);
    await act(async () => help.parent!.props.onMouseLeave());
    expect(tip().props.hidden).toBe(true);
    await act(async () => help.props.onFocus());
    expect(help.props["aria-expanded"]).toBe(true);
    await act(async () => {
      events.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    });
    expect(tip().props.hidden).toBe(true);
    expect(panel.findByProps({ role: "switch" }).props.checked).toBe(false);
  });

  it("提供默认开启的增量开关，切换不影响其他设置", async () => {
    const draft = draftOf();
    draft.settings.keepAfterCompaction = 2;
    await loadPage(draft);
    const toggle = () => renderer!.root.findByProps({ role: "switch" });
    expect(toggle().props.type).toBe("checkbox");
    expect(toggle().props.checked).toBe(true);
    expect(pageText()).toContain("仅对新会话生效");
    for (const checked of [false, true]) {
      await act(async () => toggle().props.onChange({ target: { checked } }));
      expect(toggle().props.checked).toBe(checked);
      expect(renderer!.root.findByProps({ inputMode: "numeric" }).props.value).toBe(2);
    }
  });

  it("renders loaded schemes and the unavailable-tool warning", async () => {
    await loadPage();
    const page = pageText();
    expect(page).toContain("工具懒加载");
    expect(page).toContain("精简方案");
    expect(page).toContain("文件工具");
    expect(page).toContain("2 个工具当前不可用");
    expect(page).toContain("清理不可用工具");
    expect(page).not.toContain("terminal_send");
  });

  it("announces a committed save even when runtime refresh failed", async () => {
    await loadPage();
    await clickInstance(buttonText("清理不可用工具"));
    await clickInstance(buttonText("确认清理"));
    const config = draftOf();
    config.schemes[0].groups[0].toolNames = ["read_file"];
    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: true, applied: false, revision: 4, config }),
    );
    await clickInstance(buttonText("保存"));
    expect(pageText()).toContain("已保存，但运行时刷新失败");
    expect(buttonText("保存").props.disabled).toBe(true);
  });

  it("confirms before cleaning all unavailable tools", async () => {
    await loadPage();
    await clickInstance(buttonText("清理不可用工具"));
    expect(confirmDialog().props["aria-label"]).toBe("清理不可用工具");
    expect(textOf(confirmDialog().findByType("p"))).toContain("terminal_open、terminal_send");
    expect(pageText()).toContain("2 个工具当前不可用");

    await clickInstance(buttonText("取消"));
    expect(confirmDialog().children).toEqual([]);
    expect(pageText()).toContain("2 个工具当前不可用");

    await clickInstance(buttonText("清理不可用工具"));
    await clickInstance(buttonText("确认清理"));
    expect(pageText()).not.toContain("个工具当前不可用");
    expect(pageText()).toContain("已清理不可用工具，保存后生效。");
    await clickInstance(button("编辑分组 文件工具，按需"));
    expect(pageText()).toContain("read_file");
  });

  it("requires confirmation before cleaning a single unavailable tool", async () => {
    await loadPage();
    await clickInstance(buttonText("展开详情（1 组）"));
    const tool = button("清理工具 terminal_open（精简方案 / 文件工具）");
    await clickInstance(tool);
    expect(confirmDialog().props["aria-label"]).toBe("清理单个不可用工具");
    expect(textOf(confirmDialog().findByType("p"))).toContain("terminal_open");
    expect(textOf(confirmDialog().findByType("p"))).not.toContain("terminal_send");
    expect(pageText()).toContain("2 个工具当前不可用");

    await clickInstance(buttonText("取消"));
    expect(confirmDialog().children).toEqual([]);
    expect(pageText()).toContain("2 个工具当前不可用");
    expect(pageText()).not.toContain("已清理不可用工具");

    await clickInstance(button("清理工具 terminal_open（精简方案 / 文件工具）"));
    await clickInstance(buttonText("确认清理"));
    expect(pageText()).toContain("1 个工具当前不可用");
    expect(pageText()).toContain("已清理不可用工具，保存后生效。");
    expect(pageText()).toContain("terminal_send");
    expect(pageText()).toContain("文件工具");
  });

  it("confirms before cleaning only one group's unavailable tools", async () => {
    const draft = draftOf();
    draft.schemes[0]!.groups.push({
      id: "g2",
      title: "终端工具",
      description: "终端会话",
      loading: "ondemand",
      toolNames: ["ssh_open", "ssh_read"],
    });
    await loadPage(draft);
    await clickInstance(buttonText("展开详情（2 组）"));
    const group = button("清理分组 精简方案 / 终端工具 内的 2 个不可用工具");
    await clickInstance(group);
    expect(confirmDialog().props["aria-label"]).toBe("清理分组内的不可用工具");
    expect(textOf(confirmDialog().findByType("p"))).toContain("精简方案 / 终端工具");
    expect(textOf(confirmDialog().findByType("p"))).toContain("ssh_open、ssh_read");
    expect(textOf(confirmDialog().findByType("p"))).not.toContain("terminal_send");
    expect(pageText()).toContain("4 个工具当前不可用");

    await clickInstance(buttonText("取消"));
    expect(confirmDialog().children).toEqual([]);
    expect(pageText()).toContain("4 个工具当前不可用");

    await clickInstance(button("清理分组 精简方案 / 终端工具 内的 2 个不可用工具"));
    await clickInstance(buttonText("确认清理"));
    expect(pageText()).toContain("2 个工具当前不可用");
    expect(pageText()).toContain("已清理不可用工具，保存后生效。");
    expect(pageText()).toContain("terminal_send");
    expect(pageText()).toContain("终端工具");
    expect(pageText()).not.toContain("ssh_open");
    expect(pageText()).not.toContain("ssh_read");
    await clickInstance(button("编辑分组 文件工具，按需"));
    expect(pageText()).toContain("terminal_open");
  });

  it("disables every cleanup entry while the known tool list is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        Response.json(
          input.includes("/heat")
            ? { ok: true, entries: [], source: "local" }
            : { ok: true, revision: 3, config: draftOf(), presets: [], tools: [], presetTools: {} },
        ),
      ),
    );
    await act(async () => {
      renderer = create(createElement(App));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await clickInstance(buttonText("展开详情（1 组）"));
    expect(buttonText("清理不可用工具").props.disabled).toBe(true);
    expect(button("清理分组 精简方案 / 文件工具 内的 3 个不可用工具").props.disabled).toBe(true);
    expect(button("清理工具 terminal_open（精简方案 / 文件工具）").props.disabled).toBe(true);
  });

  it("saves preset selection immediately without touching scheme draft or dirty state", async () => {
    const fetchMock = vi.fn(async (input: string, _init?: RequestInit) => {
      if (input.includes("/heat")) return Response.json({ ok: true, entries: [], source: "local" });
      if (input.includes("/binding")) {
        return Response.json({
          ok: true,
          presetId: "main",
          schemeId: "s1",
          presetBindings: { main: { schemeId: "s1" } },
        });
      }
      return Response.json({
        ok: true,
        revision: 3,
        config: draftOf(),
        presetBindings: {},
        presets: [{ id: "main", title: "主预设" }],
        tools: [{ name: "read_file" }],
        presetTools: {},
        knownTools: ["read_file"],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      renderer = create(createElement(App));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const select = renderer!.root.findByProps({ "aria-label": "应用方案 · 主预设" });
    expect(select.props.value).toBe("");
    await act(async () => {
      select.props.onChange({ target: { value: "s1" } });
      await Promise.resolve();
      await Promise.resolve();
    });
    const bindingCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/binding"));
    expect(bindingCalls).toHaveLength(1);
    const rawBody = bindingCalls[0]![1]?.body;
    if (typeof rawBody !== "string") throw new Error("expected string body");
    const body: unknown = JSON.parse(rawBody);
    expect(body).toEqual({ presetId: "main", schemeId: "s1", expectedSchemeId: null });
    // Draft stays clean and bound value is displayed.
    expect(pageText()).not.toContain("有未保存的修改");
    expect(renderer!.root.findByProps({ "aria-label": "应用方案 · 主预设" }).props.value).toBe(
      "s1",
    );
  });
});
