import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  LocalStatsStore,
  contextOverviewRequest,
  contextRangeOf,
  dayKeyOf,
  mergeHeat,
  parseContextOverviewResponse,
  rangeStartOf,
} from "../src/stats.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tool-lazy-stats-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("dsh-context adapter", () => {
  it("builds overview requests for each range", () => {
    expect(contextRangeOf("7d")).toBe("7d");
    expect(contextRangeOf("30d")).toBe("30d");
    const all = contextRangeOf("all");
    expect(typeof all === "object" && all.start === 0 && all.end !== undefined).toBe(true);
    expect(contextOverviewRequest("7d")).toEqual({
      part: "tally",
      tally: "tools",
      scope: { range: "7d" },
    });
  });

  it("parses the dsh-context 0.97 response envelope", () => {
    const stats = parseContextOverviewResponse({
      ok: true,
      value: {
        revision: "r1",
        pricingReady: true,
        tally: {
          field: "tools",
          stats: [
            { name: "read_file", n: 5, sessions: 2, last: 1000 },
            { name: "bad", n: "x", sessions: 1, last: 1 },
          ],
        },
      },
    });
    expect(stats).toEqual([{ name: "read_file", n: 5, sessions: 2, last: 1000 }]);
  });

  it("rejects other fields, failures, and malformed bodies", () => {
    expect(parseContextOverviewResponse({ ok: false, error: {} })).toBeUndefined();
    expect(
      parseContextOverviewResponse({ ok: true, value: { tally: { field: "skills", stats: [] } } }),
    ).toBeUndefined();
    expect(
      parseContextOverviewResponse({
        ok: true,
        value: { tally: { field: "tools", stats: "nope" } },
      }),
    ).toBeUndefined();
    expect(parseContextOverviewResponse("nope")).toBeUndefined();
  });

  it("merges and sorts entries by calls, recency, then name", () => {
    const merged = mergeHeat("7d", "dsh-context", [
      { name: "b", n: 2, sessions: 1, last: 10 },
      { name: "a", n: 2, sessions: 1, last: 20 },
      { name: "c", n: 5, sessions: 2, last: 5 },
    ]);
    expect(merged.source).toBe("dsh-context");
    expect(merged.entries.map((entry) => entry.name)).toEqual(["c", "a", "b"]);
  });
});

describe("LocalStatsStore", () => {
  it("records, aggregates and persists local tool calls", async () => {
    const file = join(dir, "stats.json");
    const store = new LocalStatsStore(file);
    const now = Date.now();
    store.record("read_file", now, "s1");
    store.record("read_file", now, "s1");
    store.record("read_file", now - 1000, "s2");
    store.record("write_file", now, "s1");
    await store.flush();
    const summary = await store.summary("7d");
    expect(summary.source).toBe("local");
    expect(summary.entries[0]).toMatchObject({ name: "read_file", n: 3, sessions: 2 });
    expect(summary.entries[1]).toMatchObject({ name: "write_file", n: 1, sessions: 1 });
    const reloaded = new LocalStatsStore(file);
    const again = await reloaded.summary("all");
    expect(again.entries[0]).toMatchObject({ name: "read_file", n: 3, sessions: 2 });
  });

  it("shares initial disk data across concurrent summaries", async () => {
    const path = join(dir, "stats.json");
    const writer = new LocalStatsStore(path);
    writer.record("read_file");
    await writer.flush();
    const reader = new LocalStatsStore(path);
    const summaries = await Promise.all([reader.summary("all"), reader.summary("all")]);
    expect(summaries.map((s) => s.entries[0]?.n)).toEqual([1, 1]);
  });

  it.each([7, 30])("counts exactly %i local calendar days", async (days) => {
    const store = new LocalStatsStore(join(dir, "stats.json"));
    const now = new Date(2026, 2, 10, 12).getTime();
    for (const hour of [11, 13]) store.record("x", new Date(2026, 2, 10 - days, hour).getTime());
    store.record("x", new Date(2026, 2, 11 - days).getTime());
    await store.flush();
    expect(store.entriesFor(days === 7 ? "7d" : "30d", now)[0]?.n).toBe(1);
  });

  it("filters entries outside the range", async () => {
    const store = new LocalStatsStore(join(dir, "stats.json"));
    const now = Date.now();
    store.record("old_tool", now - 10 * 24 * 60 * 60 * 1000, "s1");
    store.record("new_tool", now, "s1");
    await store.flush();
    expect((await store.summary("7d")).entries.map((entry) => entry.name)).toEqual(["new_tool"]);
    expect((await store.summary("30d")).entries.map((entry) => entry.name).sort()).toEqual([
      "new_tool",
      "old_tool",
    ]);
    expect((await store.summary("all")).entries).toHaveLength(2);
  });

  it("computes day keys and range starts", () => {
    const now = new Date(2026, 0, 15, 12, 0, 0).getTime();
    expect(dayKeyOf(now)).toBe("2026-01-15");
    expect(rangeStartOf("7d", now)).toBe(now - 7 * 24 * 60 * 60 * 1000);
    expect(rangeStartOf("all", now)).toBe(0);
  });
});
