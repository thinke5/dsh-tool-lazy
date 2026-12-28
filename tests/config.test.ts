import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { ConfigStore } from "../src/config.js";
import { emptyConfig, type ToolLazyConfig } from "../src/schema.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tool-lazy-config-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function sample(): ToolLazyConfig {
  return {
    version: 1,
    schemes: [
      {
        id: "s1",
        title: "S",
        groups: [{ id: "g1", title: "G", loading: "ondemand", toolNames: ["a"] }],
      },
    ],
    presets: { standard: { schemeId: "s1" } },
    settings: {},
  };
}

describe("ConfigStore", () => {
  it("returns empty config when the file is missing", async () => {
    const store = new ConfigStore(join(dir, "missing.json"));
    expect(await store.read()).toEqual({ revision: 0, config: emptyConfig() });
  });

  it("persists with atomic writes and increments revision", async () => {
    const path = join(dir, "config.json");
    const store = new ConfigStore(path);
    const first = await store.save(0, sample());
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.revision).toBe(1);
    const onDisk = JSON.parse(await readFile(path, "utf8")) as {
      revision: number;
      config: ToolLazyConfig;
    };
    expect(onDisk.revision).toBe(1);
    expect(onDisk.config.schemes[0].id).toBe("s1");
    const second = await store.save(1, { ...sample(), settings: { keepAfterCompaction: 1 } });
    expect(second.ok && second.revision === 2).toBe(true);
  });

  it("rejects stale revisions with a conflict", async () => {
    const store = new ConfigStore(join(dir, "config.json"));
    await store.save(0, sample());
    const conflict = await store.save(0, sample());
    expect(conflict).toEqual({ ok: false, conflict: true, revision: 1 });
  });

  it("serializes concurrent saves so only one wins", async () => {
    const store = new ConfigStore(join(dir, "config.json"));
    const results = await Promise.all([store.save(0, sample()), store.save(0, sample())]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);
  });

  it("serializes separate stores targeting the same file", async () => {
    const path = join(dir, "config.json");
    const results = await Promise.all(
      [sample(), emptyConfig()].map((value) => new ConfigStore(path).save(0, value)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, conflict: true, revision: 1 });
  });

  it("allows only one process to commit a shared revision", async () => {
    const path = join(dir, "config.json");
    const results = await Promise.all(
      ["A", "B"].map(async (id) => {
        const { stdout } = await promisify(execFile)(process.execPath, [
          "tests/fixtures/config-writer.mjs",
          path,
          id,
        ]);
        return JSON.parse(stdout) as Awaited<ReturnType<ConfigStore["save"]>>;
      }),
    );
    expect(results).toContainEqual({ ok: false, conflict: true, revision: 1 });
    const stored = await new ConfigStore(path).read();
    expect(results).toContainEqual({ ok: true, ...stored });
  });

  it("reads normalized config from a hand-edited file", async () => {
    const path = join(dir, "config.json");
    await writeFile(
      path,
      JSON.stringify({
        revision: 3,
        config: { schemes: [{ title: "S", groups: [{ title: "G", toolNames: ["a"] }] }] },
      }),
    );
    const stored = await new ConfigStore(path).read();
    expect(stored.revision).toBe(3);
    expect(stored.config.schemes[0].groups[0].toolNames).toEqual(["a"]);
  });

  it("does not treat a broken revision as a fresh file on save", async () => {
    const path = join(dir, "config.json");
    await writeFile(path, "{not json");
    await expect(new ConfigStore(path).save(0, sample())).rejects.toThrow();
    expect(await readFile(path, "utf8")).toBe("{not json");
  });

  it("starts from empty config when the file is corrupt", async () => {
    const path = join(dir, "config.json");
    await writeFile(path, "{not json");
    const stored = await new ConfigStore(path).read();
    expect(stored).toEqual({ revision: 0, config: emptyConfig() });
  });
});
