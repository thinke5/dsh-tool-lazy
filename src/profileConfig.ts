/**
 * Per-profile preset bindings stored in the profile's native cordis.patch.yml.
 *
 * Only the `presets` key of the `dsh-tool-lazy` plugin's `config` is touched.
 * Every other entry, comment, and YAML node (including `!!js` expressions) is
 * preserved through YAML Document nodes instead of evaluating the file.
 */
import { readFile, rename, rm, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { isMap, isSeq, parseDocument } from "yaml";
import type { PresetBinding } from "./schema.js";
import { normalizeBindings } from "./schema.js";

export const PROFILE_PLUGIN_ID = "dsh-tool-lazy";

export interface PresetBindingStoreOptions {
  /** Explicit cordis.patch.yml path (tests). */
  filePath?: string;
  /** Explicit profile directory (defaults to DSH_PROFILE_DIR or DSH_HOME/profiles/DSH_PROFILE). */
  profileDir?: string;
}

export function defaultProfilePatchPath(): string {
  if (
    process.env.DSH_TOOL_LAZY_PROFILE_PATCH &&
    process.env.DSH_TOOL_LAZY_PROFILE_PATCH.length > 0
  ) {
    return process.env.DSH_TOOL_LAZY_PROFILE_PATCH;
  }
  const home =
    process.env.DSH_HOME && process.env.DSH_HOME.length > 0
      ? process.env.DSH_HOME
      : join(homedir(), ".dsh");
  const profileDir =
    process.env.DSH_PROFILE_DIR && process.env.DSH_PROFILE_DIR.length > 0
      ? process.env.DSH_PROFILE_DIR
      : join(
          home,
          "profiles",
          process.env.DSH_PROFILE && process.env.DSH_PROFILE.length > 0
            ? process.env.DSH_PROFILE
            : "web",
        );
  return join(profileDir, "cordis.patch.yml");
}

function rawSchemeId(value: unknown): string | undefined {
  if (isMap(value)) {
    const node = value.get("schemeId", true);
    const raw =
      node !== undefined && typeof node === "object" && "value" in node
        ? (node as { value: unknown }).value
        : node;
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const raw = (value as Record<string, unknown>).schemeId;
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return undefined;
}

function nodeValue(value: unknown): unknown {
  return value !== null && typeof value === "object" && "value" in value
    ? (value as { value: unknown }).value
    : value;
}

function readBindingsFromDoc(doc: ReturnType<typeof parseDocument>): Record<string, PresetBinding> {
  if (doc.contents !== null && doc.contents !== undefined && !isSeq(doc.contents)) {
    throw new Error("cordis.patch.yml must be a YAML sequence");
  }
  const out: Record<string, unknown> = {};
  for (const item of doc.contents?.items ?? []) {
    if (!isMap(item)) continue;
    if (nodeValue(item.get("id", true)) !== PROFILE_PLUGIN_ID) continue;
    const cfg = item.get("config", true);
    const presets = isMap(cfg) ? cfg.get("presets", true) : undefined;
    if (presets === undefined || presets === null) continue;
    if (!isMap(presets)) throw new Error("dsh-tool-lazy config.presets must be a mapping");
    for (const pair of presets.items) {
      const key =
        pair.key !== null && typeof pair.key === "object" && "value" in pair.key
          ? (pair.key as { value: unknown }).value
          : pair.key;
      if (typeof key !== "string" || !key.trim()) continue;
      const schemeId = rawSchemeId(pair.value);
      out[key.trim()] = schemeId === undefined ? {} : { schemeId };
    }
  }
  return normalizeBindings(out);
}

export class PresetBindingStore {
  readonly filePath: string;
  private static readonly chains = new Map<string, Promise<unknown>>();

  constructor(options: PresetBindingStoreOptions = {}) {
    if (options.filePath) this.filePath = options.filePath;
    else if (options.profileDir) this.filePath = join(options.profileDir, "cordis.patch.yml");
    else this.filePath = defaultProfilePatchPath();
  }

  private async loadDoc() {
    let text = "# Your patch layer for this dsh profile:\n[]\n";
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    const doc = parseDocument(text, { strict: true });
    if (doc.errors.length > 0) {
      throw new Error(`cordis.patch.yml parse error: ${doc.errors[0]!.message}`);
    }
    if (doc.contents === null || doc.contents === undefined) {
      const seq = doc.createNode([]);
      if (isSeq(seq)) doc.contents = seq as NonNullable<typeof doc.contents>;
    }
    const items = (doc.contents as { items?: unknown }).items;
    if (!Array.isArray(items))
      throw new Error("cordis.patch.yml must be a top-level YAML sequence");
    return doc;
  }

  async read(): Promise<Record<string, PresetBinding>> {
    const doc = await this.loadDoc();
    return readBindingsFromDoc(doc);
  }

  /**
   * Atomically update one preset binding. `schemeId` undefined/null unbinds it.
   * `expectedSchemeId` guards against clobbering another writer's concurrent change.
   */
  async update(
    presetId: string,
    schemeId: string | null | undefined,
    expectedSchemeId?: string | null,
  ): Promise<
    | { ok: true; bindings: Record<string, PresetBinding> }
    | {
        ok: false;
        conflict: true;
        currentSchemeId?: string | null;
        bindings: Record<string, PresetBinding>;
      }
  > {
    const id = presetId.trim();
    if (!id || id.length > 200) throw new Error("presetId is invalid");
    const targetScheme =
      schemeId === undefined || schemeId === null || schemeId === "" ? undefined : schemeId.trim();
    if (targetScheme !== undefined && targetScheme.length > 80)
      throw new Error("schemeId is too long");

    const run = async () => {
      const doc = await this.loadDoc();
      const current = readBindingsFromDoc(doc);
      const currentScheme = current[id]?.schemeId ?? null;
      if (expectedSchemeId !== undefined && (expectedSchemeId ?? null) !== currentScheme) {
        return {
          ok: false as const,
          conflict: true as const,
          currentSchemeId: currentScheme,
          bindings: current,
        };
      }
      const items = (doc.contents as { items: Array<{ get: (k: string) => unknown }> }).items;
      const matches = items.filter((item) => {
        const v =
          item !== null && typeof item === "object" && "get" in item ? item.get("id") : undefined;
        const raw =
          v !== null && typeof v === "object" && "value" in (v as object)
            ? (v as { value: unknown }).value
            : v;
        return raw === PROFILE_PLUGIN_ID;
      }) as Array<{
        get: (k: string, keepScalar?: boolean) => unknown;
        set: (k: string, v: unknown) => void;
      }>;

      let row = matches[0];
      if (targetScheme === undefined) {
        // Clean up only existing rows; leave empty presets mapping removed for tidiness.
        for (const m of matches) {
          const cfg = m.get("config", true);
          if (isMap(cfg)) {
            const ps = cfg.get("presets", true);
            if (isMap(ps)) {
              ps.delete(id);
              if (ps.items.length === 0) cfg.delete("presets");
            }
          }
        }
      } else {
        if (row === undefined) {
          doc.add({
            id: PROFILE_PLUGIN_ID,
            name: "@thinke5/dsh-tool-lazy",
            config: { presets: { [id]: { schemeId: targetScheme } } },
          });
        } else {
          let cfg = row.get("config", true);
          if (!isMap(cfg)) {
            row.set("config", { presets: { [id]: { schemeId: targetScheme } } });
          } else {
            const existingPs = cfg.get("presets", true);
            if (!isMap(existingPs)) {
              cfg.set("presets", { [id]: { schemeId: targetScheme } });
            } else {
              // Only replace schemeId on the target preset, preserving any sibling keys.
              const existingEntry = existingPs.get(id, true);
              if (isMap(existingEntry)) existingEntry.set("schemeId", targetScheme);
              else cfg.setIn(["presets", id], { schemeId: targetScheme });
            }
          }
        }
      }

      const nextText = String(doc);
      await mkdir(dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        await writeFile(tmp, nextText, "utf8");
        await rename(tmp, this.filePath);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
      const nextBindings: Record<string, PresetBinding> = { ...current };
      if (targetScheme === undefined) delete nextBindings[id];
      else nextBindings[id] = { schemeId: targetScheme };
      return { ok: true as const, bindings: nextBindings };
    };

    const key = resolve(this.filePath);
    const prev = PresetBindingStore.chains.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(run);
    PresetBindingStore.chains.set(key, next);
    try {
      return await next;
    } finally {
      if (PresetBindingStore.chains.get(key) === next) PresetBindingStore.chains.delete(key);
    }
  }
}

/** Pure helper for tests and callers that only have a bindings map. */
export function bindingSchemeOf(
  bindings: Record<string, PresetBinding>,
  presetId: string,
): string | undefined {
  return bindings[presetId]?.schemeId ?? undefined;
}
