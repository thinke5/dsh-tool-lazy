/**
 * Tool call statistics.
 *
 * Primary source is dsh-context's aggregated tool tally (when installed);
 * a local persisted day-bucketed tally is the fallback. Both count successful
 * tool invocations, matching dsh-context's "工具调用" wording.
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { defaultStatsPath } from "./config.js";
import {
  dayKeyOf,
  type HeatRange,
  type HeatSource,
  type HeatSummary,
  type LocalTallyDays,
  type TallyStat,
} from "./heat.js";

export {
  contextOverviewRequest,
  contextRangeOf,
  dayKeyOf,
  isTallyStat,
  mergeHeat,
  parseContextOverviewResponse,
  rangeStartOf,
} from "./heat.js";
export type {
  HeatEntry,
  HeatRange,
  HeatSource,
  HeatSummary,
  LocalTallyDays,
  TallyStat,
} from "./heat.js";

export class LocalStatsStore {
  private queue: Promise<unknown> = Promise.resolve();
  private days: LocalTallyDays = {};
  private loading?: Promise<void>;

  constructor(private readonly filePath: string = defaultStatsPath()) {}

  private load(): Promise<void> {
    return (this.loading ??= this.loadFromDisk());
  }

  private async loadFromDisk(): Promise<void> {
    let loaded: LocalTallyDays = {};
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [day, table] of Object.entries(parsed as Record<string, unknown>)) {
          if (table === null || typeof table !== "object" || Array.isArray(table)) continue;
          const entry: Record<string, { n: number; last: number }> = {};
          for (const [name, stat] of Object.entries(table as Record<string, unknown>)) {
            if (stat === null || typeof stat !== "object") continue;
            const s = stat as Record<string, unknown>;
            if (typeof s.n === "number" && Number.isFinite(s.n) && s.n > 0) {
              entry[name] = {
                n: Math.floor(s.n),
                last: typeof s.last === "number" && Number.isFinite(s.last) ? s.last : 0,
              };
            }
          }
          if (Object.keys(entry).length > 0) loaded[day] = entry;
        }
      }
    } catch {
      loaded = {};
    }
    // Merge disk data with anything recorded in memory before the load ran.
    for (const [day, table] of Object.entries(loaded)) {
      const target = this.days[day] ?? (this.days[day] = {});
      for (const [name, stat] of Object.entries(table)) {
        const existing = target[name];
        target[name] =
          existing === undefined
            ? { ...stat }
            : { n: existing.n + stat.n, last: Math.max(existing.last, stat.last) };
      }
    }
  }

  /** Record one successful tool call, merging into day/session-friendly aggregates. */
  record(name: string, timestamp: number = Date.now(), sessionId?: string): void {
    const day = dayKeyOf(timestamp);
    const table = this.days[day] ?? (this.days[day] = {});
    const key = sessionId === undefined ? name : `${name}\u0000${sessionId}`;
    const previous = table[key] ?? { n: 0, last: 0 };
    table[key] = { n: previous.n + 1, last: Math.max(previous.last, timestamp) };
    this.scheduleFlush();
  }

  private dirty = false;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;

  private scheduleFlush(): void {
    this.dirty = true;
    if (this.flushTimer !== undefined) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.flush();
    }, 500);
    this.flushTimer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.dirty) await this.load();
    if (!this.dirty) {
      await this.queue;
      return;
    }
    this.dirty = false;
    const snapshot = JSON.stringify(this.days);
    const run = async () => {
      try {
        await mkdir(dirname(this.filePath), { recursive: true });
        const tmp = `${this.filePath}.${randomBytes(4).toString("hex")}.tmp`;
        try {
          await writeFile(tmp, snapshot, "utf8");
          await rename(tmp, this.filePath);
        } catch (error) {
          await rm(tmp, { force: true }).catch(() => undefined);
          throw error;
        }
      } catch {
        // Statistics are best-effort; never fail the host for a disk error.
        this.dirty = true;
      }
    };
    this.queue = this.queue.then(run, run).then(
      () => undefined,
      () => undefined,
    );
    await this.queue;
  }

  entriesFor(range: HeatRange, now: number = Date.now()): TallyStat[] {
    // 本地仅保存日桶：按本地日历向前数，包含今天，避免夏令时偏移。
    const first = new Date(now);
    first.setDate(first.getDate() - (range === "7d" ? 6 : 29));
    const startDay = range === "all" ? "" : dayKeyOf(first.getTime());
    const today = dayKeyOf(now);
    const byTool = new Map<string, { n: number; last: number; sessions: Set<string> }>();
    for (const [day, table] of Object.entries(this.days)) {
      if (startDay && (day < startDay || day > today)) continue;
      for (const [key, stat] of Object.entries(table)) {
        const [name, session] = key.split("\u0000");
        if (name.length === 0) continue;
        const entry = byTool.get(name) ?? { n: 0, last: 0, sessions: new Set<string>() };
        entry.n += stat.n;
        entry.last = Math.max(entry.last, stat.last);
        if (session !== undefined) entry.sessions.add(session);
        byTool.set(name, entry);
      }
    }
    const out: TallyStat[] = [];
    for (const [name, entry] of byTool) {
      out.push({ name, n: entry.n, sessions: entry.sessions.size, last: entry.last });
    }
    return out.sort((a, b) => b.n - a.n || b.last - a.last || a.name.localeCompare(b.name));
  }

  async summary(range: HeatRange, source: HeatSource = "local"): Promise<HeatSummary> {
    await this.load();
    return { range, source, entries: this.entriesFor(range) };
  }
}
