/**
 * Pure tool-call heat helpers shared by the Host statistics store and the
 * browser settings page. No Node built-ins here so the client bundle stays
 * browser-safe.
 */
export type HeatRange = "7d" | "30d" | "all";

export type HeatSource = "dsh-context" | "local";

export interface HeatEntry {
  name: string;
  n: number;
  sessions: number;
  last: number;
}

export interface HeatSummary {
  range: HeatRange;
  entries: HeatEntry[];
  source: HeatSource;
}

export interface TallyStat {
  name: string;
  n: number;
  sessions: number;
  last: number;
}

/** Map a heat range to the dsh-context overview scope range. */
export function contextRangeOf(
  range: HeatRange,
): "7d" | "30d" | "today" | { start: number; end: number } {
  if (range === "7d") return "7d";
  if (range === "30d") return "30d";
  const end = Date.now();
  return { start: 0, end };
}

/** Request body for POST /api/dsh-context/overview. */
export function contextOverviewRequest(range: HeatRange) {
  return {
    part: "tally" as const,
    tally: "tools" as const,
    scope: { range: contextRangeOf(range) },
  };
}

export function isTallyStat(value: unknown): value is TallyStat {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.name === "string" &&
    typeof record.n === "number" &&
    Number.isFinite(record.n) &&
    record.n >= 0 &&
    typeof record.sessions === "number" &&
    Number.isFinite(record.sessions) &&
    record.sessions >= 0 &&
    typeof record.last === "number" &&
    Number.isFinite(record.last)
  );
}

/**
 * Parse a POST /api/dsh-context/overview response body into tally entries.
 * Supports the 0.97.0 envelope { ok: true, value: { tally: { field, stats } } }.
 * Returns undefined when the body is not a usable tally response.
 */
export function parseContextOverviewResponse(body: unknown): TallyStat[] | undefined {
  if (body === null || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  let container: unknown = record;
  if (record.ok === true && "value" in record) container = record.value;
  else if (record.ok === false) return undefined;
  if (container === null || typeof container !== "object") return undefined;
  const value = container as Record<string, unknown>;
  let tally: unknown = value.tally;
  if (tally === undefined) tally = value;
  if (tally === null || typeof tally !== "object") return undefined;
  const tallyRecord = tally as Record<string, unknown>;
  const stats = tallyRecord.stats;
  if (!Array.isArray(stats)) return undefined;
  if (tallyRecord.field !== undefined && tallyRecord.field !== "tools") return undefined;
  const out: TallyStat[] = [];
  for (const item of stats) {
    if (isTallyStat(item))
      out.push({
        name: item.name,
        n: Math.floor(item.n),
        sessions: Math.floor(item.sessions),
        last: item.last,
      });
  }
  return out;
}

export function mergeHeat(
  range: HeatRange,
  source: HeatSource,
  stats: readonly TallyStat[],
): HeatSummary {
  const sorted = [...stats].sort(
    (a, b) => b.n - a.n || b.last - a.last || a.name.localeCompare(b.name),
  );
  return { range, source, entries: sorted };
}

export function dayKeyOf(timestamp: number): string {
  const date = new Date(timestamp);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function rangeStartOf(range: HeatRange, now: number = Date.now()): number {
  if (range === "all") return 0;
  const days = range === "7d" ? 7 : 30;
  return now - days * 24 * 60 * 60 * 1000;
}

/** Persisted local tally shape: dayKey -> toolName -> { n, last }. */
export type LocalTallyDays = Record<string, Record<string, { n: number; last: number }>>;
