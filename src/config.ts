/**
 * Durable configuration for dsh-tool-lazy.
 *
 * Stored as JSON under DSH_HOME (overridable for tests) with atomic writes and
 * a monotonically increasing revision for optimistic concurrency.
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { emptyConfig, normalizeConfig, type ToolLazyConfig } from "./schema.js";

export interface StoredConfig {
  revision: number;
  config: ToolLazyConfig;
}

export interface ConfigStoreOptions {
  filePath?: string;
}

function defaultHome(): string {
  return process.env.DSH_HOME && process.env.DSH_HOME.length > 0
    ? process.env.DSH_HOME
    : join(homedir(), ".dsh");
}

export function defaultConfigPath(): string {
  if (process.env.DSH_TOOL_LAZY_CONFIG && process.env.DSH_TOOL_LAZY_CONFIG.length > 0) {
    return process.env.DSH_TOOL_LAZY_CONFIG;
  }
  return join(defaultHome(), "tool-lazy.json");
}

export function defaultStatsPath(): string {
  if (process.env.DSH_TOOL_LAZY_STATS && process.env.DSH_TOOL_LAZY_STATS.length > 0) {
    return process.env.DSH_TOOL_LAZY_STATS;
  }
  return join(defaultHome(), "tool-lazy-stats.json");
}

export class ConfigStore {
  constructor(private readonly filePath: string = defaultConfigPath()) {}

  private queue: Promise<unknown> = Promise.resolve();

  async read(): Promise<StoredConfig> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const revision =
          typeof record.revision === "number" && Number.isFinite(record.revision)
            ? Math.max(0, Math.floor(record.revision))
            : 0;
        return { revision, config: normalizeConfig(record.config ?? record) };
      }
      return { revision: 0, config: emptyConfig() };
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return { revision: 0, config: emptyConfig() };
      }
      // Unreadable or corrupt file: start clean but do not overwrite until save.
      return { revision: 0, config: emptyConfig() };
    }
  }

  /**
   * Replace the whole config when expectedRevision matches the stored revision.
   * Returns the new revision or a conflict result.
   */
  async save(
    expectedRevision: number,
    config: ToolLazyConfig,
  ): Promise<
    | { ok: true; revision: number; config: ToolLazyConfig }
    | { ok: false; conflict: true; revision: number }
  > {
    const run = async () => {
      const current = await this.read();
      if (current.revision !== expectedRevision) {
        return { ok: false as const, conflict: true as const, revision: current.revision };
      }
      const normalized = normalizeConfig(config);
      const nextRevision = current.revision + 1;
      const payload =
        JSON.stringify({ revision: nextRevision, config: normalized }, null, 2) + "\n";
      await mkdir(dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        await writeFile(tmp, payload, "utf8");
        await rename(tmp, this.filePath);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
      return { ok: true as const, revision: nextRevision, config: normalized };
    };
    const result = await this.enqueue(run);
    return result;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}
