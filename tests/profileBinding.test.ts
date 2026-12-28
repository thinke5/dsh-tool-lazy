import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { ConfigStore } from "../src/config.js";
import { PresetBindingStore } from "../src/profileConfig.js";
import { ToolLazyRuntime } from "../src/runtime.js";
import { registerRoutes } from "../src/routes.js";
import { normalizeConfig, withPresetBindings, type ToolLazyConfig } from "../src/schema.js";
import type { ContextLike, ToolRuntimeLike } from "../src/dsh.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tool-lazy-binding-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function sharedConfig(): Omit<ToolLazyConfig, "presets"> {
  return {
    version: 1,
    schemes: [
      {
        id: "s1",
        title: "方案 A",
        groups: [
          { id: "g1", title: "G", description: "d", loading: "ondemand", toolNames: ["read_file"] },
        ],
      },
      { id: "s2", title: "方案 B", groups: [] },
    ],
    settings: {},
  };
}

function globalConfig(): ToolLazyConfig {
  return { ...sharedConfig(), presets: {} };
}

function setupRoutes(opts: { sharedPath: string; patchPath: string }) {
  const store = new ConfigStore(opts.sharedPath);
  const bindingStore = new PresetBindingStore({ filePath: opts.patchPath });
  const handlers = new Map<string, (request: Request) => Promise<Response>>();
  const connection = {
    fetch: {
      register(route: { path: string; fetch: (request: Request) => Promise<Response> }) {
        handlers.set(route.path, route.fetch);
        return () => handlers.delete(route.path);
      },
    },
  };
  const tools = { getAll: () => [], schemas: () => [] } as unknown as ToolRuntimeLike;
  let current = normalizeConfig(globalConfig());
  const ctx = {
    get(name: string) {
      return name === "connection" ? connection : undefined;
    },
  } as unknown as ContextLike;
  const runtime = new ToolLazyRuntime({
    ctx,
    presets: () => undefined,
    tools: () => tools,
    config: () => current,
  });
  const dispose = registerRoutes({
    ctx,
    store,
    bindingStore,
    tools: () => tools,
    presets: () => undefined,
    runtime,
    reload: (next) => {
      current = next;
    },
  });
  const call = async (path: string, body?: unknown) => {
    const res = await handlers.get(path)!(
      new Request("http://localhost" + path, {
        method: body === undefined ? "GET" : "POST",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { store, bindingStore, runtime, call, dispose, effective: () => current };
}

describe("PresetBindingStore (profile cordis.patch.yml)", () => {
  it("stores presets under the plugin config without touching unrelated entries, comments or !!js", async () => {
    const filePath = join(dir, "desktop", "cordis.patch.yml");
    await mkdir(join(dir, "desktop"), { recursive: true });
    await writeFile(
      filePath,
      [
        "# keep my comment",
        "- id: llm-pi-ai",
        "  config:",
        "    providers:",
        "      tencent:",
        "        apiKeyEnv: !!js process.env.KEY",
        "- id: dsh-tool-lazy",
        '  name: "@thinke5/dsh-tool-lazy"',
        "  config:",
        "    customFlag: true",
        "",
      ].join("\n"),
      "utf8",
    );
    const store = new PresetBindingStore({ filePath });
    expect(await store.read()).toEqual({});
    const first = await store.update("standard", "s1", null);
    expect(first.ok).toBe(true);
    await store.update("other", "s2");
    const second = await store.update("standard", undefined, "s1");
    expect(second.ok).toBe(true);

    const text = await readFile(filePath, "utf8");
    expect(text).toContain("# keep my comment");
    expect(text).toContain("apiKeyEnv: !!js process.env.KEY");
    expect(text).toContain("customFlag: true");
    expect(text).not.toContain("standard:");
    expect(await store.read()).toEqual({ other: { schemeId: "s2" } });
  });

  it("detects optimistic conflicts and writes nothing on conflict", async () => {
    const filePath = join(dir, "cordis.patch.yml");
    const store = new PresetBindingStore({ filePath });
    await store.update("standard", "s1");
    const conflict = await store.update("standard", "s2", null);
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.currentSchemeId).toBe("s1");
    expect(await store.read()).toEqual({ standard: { schemeId: "s1" } });
  });
});

describe("shared schemes + per-profile bindings", () => {
  it("does not commit a revision when profile bindings cannot be read", async () => {
    const patchPath = join(dir, "cordis.patch.yml");
    const profile = setupRoutes({ sharedPath: join(dir, "shared.json"), patchPath });
    await writeFile(patchPath, "invalid: true");
    const body = { revision: 0, config: globalConfig() };
    const failed = await profile.call("/api/tool-lazy/save", body);
    expect(failed).toMatchObject({ status: 500, body: { error: { code: "binding-read-failed" } } });
    expect((await profile.store.read()).revision).toBe(0);
    await writeFile(patchPath, "[]");
    const retry = await profile.call("/api/tool-lazy/save", body);
    expect(retry.body).toMatchObject({ ok: true, revision: 1, applied: true });
  });

  it("reports both commits even if runtime refresh fails", async () => {
    const profile = setupRoutes({
      sharedPath: join(dir, "shared.json"),
      patchPath: join(dir, "patch.yml"),
    });
    profile.runtime.refresh = () => {
      throw new Error("refresh failed");
    };
    const saved = await profile.call("/api/tool-lazy/save", {
      revision: 0,
      config: globalConfig(),
    });
    expect(saved.body).toMatchObject({ ok: true, applied: false, ...(await profile.store.read()) });
    expect(saved.body).not.toHaveProperty("configEffective");
    const bound = await profile.call("/api/tool-lazy/binding", { presetId: "p", schemeId: "s1" });
    expect(bound.body).toMatchObject({
      ok: true,
      applied: false,
      presetBindings: { p: { schemeId: "s1" } },
    });
    expect(await profile.bindingStore.read()).toEqual(bound.body.presetBindings);
  });

  it("keeps bindings isolated per profile and ignores legacy global presets", async () => {
    const sharedPath = join(dir, "tool-lazy.json");
    const legacy = { ...globalConfig(), presets: { legacyP: { schemeId: "s1" } } };
    expect(normalizeConfig(legacy).presets).toEqual({});

    const profileA = setupRoutes({ sharedPath, patchPath: join(dir, "pA", "cordis.patch.yml") });
    const profileB = setupRoutes({ sharedPath, patchPath: join(dir, "pB", "cordis.patch.yml") });
    try {
      await profileA.store.save(0, globalConfig());
      const bindA = await profileA.call("/api/tool-lazy/binding", {
        presetId: "standard",
        schemeId: "s1",
        expectedSchemeId: null,
      });
      expect(bindA.status).toBe(200);
      const bindB = await profileB.call("/api/tool-lazy/binding", {
        presetId: "standard",
        schemeId: "s2",
        expectedSchemeId: null,
      });
      expect(bindB.status).toBe(200);

      const snapA = await profileA.call("/api/tool-lazy/snapshot");
      const snapB = await profileB.call("/api/tool-lazy/snapshot");
      expect(snapA.body.presetBindings).toEqual({ standard: { schemeId: "s1" } });
      expect(snapB.body.presetBindings).toEqual({ standard: { schemeId: "s2" } });
      expect((snapA.body.config as ToolLazyConfig).presets).toEqual({});
      expect(profileA.effective().presets.standard).toEqual({ schemeId: "s1" });
      expect(profileB.effective().presets.standard).toEqual({ schemeId: "s2" });

      // Stale expected value returns 409 and preserves current binding.
      const stale = await profileA.call("/api/tool-lazy/binding", {
        presetId: "standard",
        schemeId: "s2",
        expectedSchemeId: null,
      });
      expect(stale.status).toBe(409);
      // Selecting an unsaved scheme is rejected.
      const missing = await profileA.call("/api/tool-lazy/binding", {
        presetId: "standard",
        schemeId: "missing",
      });
      expect(missing.status).toBe(422);

      // Unbind A leaves B untouched.
      const unbindA = await profileA.call("/api/tool-lazy/binding", {
        presetId: "standard",
        schemeId: null,
        expectedSchemeId: "s1",
      });
      expect(unbindA.status).toBe(200);
      expect(profileA.effective().presets).toEqual({});
      expect(profileB.effective().presets.standard).toEqual({ schemeId: "s2" });

      // Deleting s2 via manual save makes B's binding ineffective without touching A.
      const cfg = globalConfig();
      cfg.schemes = cfg.schemes.filter((s) => s.id !== "s2");
      const saved = await profileB.call("/api/tool-lazy/save", {
        revision: 1,
        config: { ...cfg, presets: { hacked: { schemeId: "s1" } } },
      });
      expect(saved.status).toBe(200);
      expect((await profileB.store.read()).config.presets).toEqual({});
      expect(profileB.effective().presets).toEqual({});
      // Raw binding is still kept in YAML for reference, but not active.
      const snapB2 = await profileB.call("/api/tool-lazy/snapshot");
      expect(snapB2.body.presetBindings).toEqual({ standard: { schemeId: "s2" } });
    } finally {
      profileA.dispose();
      profileB.dispose();
    }
  });

  it("withPresetBindings drops bindings whose scheme was deleted", () => {
    const effective = withPresetBindings(globalConfig(), {
      a: { schemeId: "s2" },
      b: { schemeId: "gone" },
    });
    expect(effective.presets).toEqual({ a: { schemeId: "s2" } });
  });
});
