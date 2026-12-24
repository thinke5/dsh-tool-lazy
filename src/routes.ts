/**
 * HTTP API for the settings page.
 *
 * All routes live under /api/tool-lazy and are registered through the DSH
 * connection fetch service (same-origin, authenticated by the host).
 */
import { ConfigStore } from "./config.js";
import type { ContextLike, ConnectionLike } from "./dsh.js";
import {
  generateGroupInfo,
  generateSchemeSuggestion,
  resolveGenerationSelection,
  SuggestError,
  type DefaultModelLike,
  type LlmLike,
  type SuggestLocale,
  type ToolInfo,
} from "./suggest.js";
import type { LocalStatsStore } from "./stats.js";
import { schemaSnapshot } from "./snapshot.js";
import { validateConfig, type ToolLazyConfig } from "./schema.js";
import type { AgentPresetsLike, ToolRuntimeLike } from "./dsh.js";
import { presetListOfAsync, toolNameUniverseOf, toolSchemasOf } from "./dsh.js";
import type { ToolLazyRuntime } from "./runtime.js";

export const API_PREFIX = "/api/tool-lazy";

export interface RouteDeps {
  ctx: ContextLike;
  store: ConfigStore;
  stats?: LocalStatsStore;
  tools: () => ToolRuntimeLike | undefined;
  presets: () => AgentPresetsLike | undefined;
  runtime: ToolLazyRuntime;
  reload?: (config: ToolLazyConfig) => void;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function fail(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): Response {
  return json(
    extra === undefined
      ? { ok: false, error: { code, message } }
      : { ok: false, error: { code, message }, ...extra },
    status,
  );
}

async function readJson(
  request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  try {
    return { ok: true, body: await request.json() };
  } catch {
    return { ok: false, response: fail(400, "bad-request", "body is not valid JSON") };
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function registerRoutes(deps: RouteDeps): () => void {
  const disposers: Array<() => void> = [];
  const register = (
    path: string,
    methods: readonly string[],
    handler: (request: Request) => Promise<Response> | Response,
  ): void => {
    const connection = deps.ctx.get("connection") as ConnectionLike | undefined;
    const fetchService = connection?.fetch;
    const registerFn =
      fetchService === undefined ? undefined : Reflect.get(fetchService, "register");
    if (fetchService === undefined || typeof registerFn !== "function") return;
    try {
      const dispose = registerFn.call(fetchService, {
        path,
        methods,
        requestBody: "buffered",
        fetch: handler,
      });
      if (typeof dispose === "function") disposers.push(dispose);
    } catch {
      // ignore registration conflicts (hot reload)
    }
  };

  register(`${API_PREFIX}/snapshot`, ["GET"], () => handleSnapshot(deps));
  register(`${API_PREFIX}/save`, ["POST"], (request) => handleSave(deps, request));
  register(`${API_PREFIX}/suggest`, ["POST"], (request) => handleSuggest(deps, request));
  register(`${API_PREFIX}/heat`, ["GET"], (request) => handleHeat(deps, request));
  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }
  };
}

/**
 * Read one preset's tool schemas through a revision lease. The Host returns a
 * Promise and exposes schemas only on the leased scope key.
 */
async function presetToolSchemas(
  presets: AgentPresetsLike | undefined,
  tools: ToolRuntimeLike | undefined,
  presetId: string,
  names?: Set<string>,
): Promise<ToolInfo[]> {
  if (presets === undefined || typeof presets.acquireScope !== "function") return [];
  let lease: unknown;
  try {
    lease = await (presets.acquireScope(presetId) as Promise<unknown>);
  } catch {
    return [];
  }
  try {
    const key =
      lease !== null && typeof lease === "object" ? (lease as { key?: unknown }).key : undefined;
    if (names !== undefined) {
      for (const name of toolNameUniverseOf(tools, key)) names.add(name);
    }
    return toolSchemasOf(tools, key).map((schema) => ({
      name: schema.name,
      ...(schema.description === undefined ? {} : { description: schema.description }),
    }));
  } finally {
    const dispose =
      lease !== null && typeof lease === "object"
        ? (lease as { [Symbol.asyncDispose]?: () => Promise<void> })[Symbol.asyncDispose]
        : undefined;
    if (typeof dispose === "function") {
      try {
        await dispose.call(lease);
      } catch {
        // lease cleanup is best-effort
      }
    }
  }
}

async function handleSnapshot(deps: RouteDeps): Promise<Response> {
  const stored = await deps.store.read();
  const presets = await presetListOfAsync(deps.presets());
  const byId = new Map(presets.map((preset) => [preset.id, preset]));
  const observablePresets = [...byId.keys()].sort();
  const diagnostics = deps.runtime.diagnostics();
  const hiddenByPreset = new Map<string, Set<string>>();
  for (const { presetId, hidden } of diagnostics) {
    if (presetId === undefined) continue;
    const names = hiddenByPreset.get(presetId) ?? new Set<string>();
    for (const name of hidden) names.add(name);
    hiddenByPreset.set(presetId, names);
  }
  const toolCatalog: Record<string, ToolInfo[]> = {};
  const tools = deps.tools();
  const presetsService = deps.presets();
  const knownToolNames = new Set<string>(toolNameUniverseOf(tools, undefined));
  for (const presetId of observablePresets) {
    const schemas: ToolInfo[] = await presetToolSchemas(
      presetsService,
      tools,
      presetId,
      knownToolNames,
    );
    const missing = hiddenByPreset.get(presetId);
    if (missing) {
      for (const schema of schemas) missing.delete(schema.name);
      for (const name of missing) schemas.push({ name });
    }
    schemas.sort((a, b) => a.name.localeCompare(b.name));
    toolCatalog[presetId] = schemas;
  }
  const globalTools = toolSchemasOf(tools, undefined).map((schema) => ({
    name: schema.name,
    ...(schema.description === undefined ? {} : { description: schema.description }),
  }));
  for (const item of globalTools) knownToolNames.add(item.name);
  for (const items of Object.values(toolCatalog)) {
    for (const item of items) knownToolNames.add(item.name);
  }
  for (const name of deps.runtime.knownToolNames()) knownToolNames.add(name);
  const defaultModel = deps.ctx.get("agentDefaultModel") as DefaultModelLike | undefined;
  const currentSelection = defaultModel?.currentSelection();
  return json({
    ok: true,
    revision: stored.revision,
    config: stored.config,
    presets: observablePresets.map((id) => {
      const preset = byId.get(id);
      return {
        id,
        title: preset?.title ?? preset?.name ?? id,
        ...(preset?.description === undefined ? {} : { description: preset.description }),
      };
    }),
    tools: globalTools.sort((a, b) => a.name.localeCompare(b.name)),
    presetTools: toolCatalog,
    knownTools: [...knownToolNames].sort(),
    settings: stored.config.settings,
    generation: currentSelection === undefined ? {} : { default: currentSelection },
    stats: {
      source: deps.stats === undefined ? "none" : "local",
    },
    diagnostics,
    schema: schemaSnapshot(),
  });
}

/** Tool names the save route may accept: global, per-preset and observed runtime tools. */
async function collectKnownToolNames(deps: RouteDeps): Promise<Set<string>> {
  const known = new Set<string>(deps.runtime.knownToolNames());
  const tools = deps.tools();
  for (const name of toolNameUniverseOf(tools, undefined)) known.add(name);
  for (const schema of toolSchemasOf(tools, undefined)) known.add(schema.name);
  const presets = await presetListOfAsync(deps.presets());
  const service = deps.presets();
  for (const preset of presets) {
    for (const schema of await presetToolSchemas(service, tools, preset.id, known)) {
      known.add(schema.name);
    }
  }
  return known;
}

async function handleSave(deps: RouteDeps, request: Request): Promise<Response> {
  const read = await readJson(request);
  if (!read.ok) return read.response;
  const body = asRecord(read.body);
  if (body === undefined) return fail(400, "bad-request", "body must be an object");
  const revision = body.revision;
  if (typeof revision !== "number" || !Number.isFinite(revision)) {
    return fail(400, "bad-request", "revision is required");
  }
  const config = body.config as ToolLazyConfig | undefined;
  if (config === null || typeof config !== "object") {
    return fail(400, "bad-request", "config is required");
  }
  const known = await collectKnownToolNames(deps);
  const issues = validateConfig(config, known.size === 0 ? undefined : known);
  if (issues.length > 0) {
    return fail(422, "invalid-config", "configuration is invalid", { issues });
  }
  let saved;
  try {
    saved = await deps.store.save(revision, config);
  } catch (error) {
    return fail(500, "write-failed", error instanceof Error ? error.message : String(error));
  }
  if (!saved.ok) {
    return fail(
      409,
      "conflict",
      "configuration was changed by someone else; reload and try again",
      {
        revision: saved.revision,
      },
    );
  }
  deps.reload?.(saved.config);
  deps.runtime.refresh();
  return json({ ok: true, revision: saved.revision, config: saved.config });
}

async function handleSuggest(deps: RouteDeps, request: Request): Promise<Response> {
  const read = await readJson(request);
  if (!read.ok) return read.response;
  const body = asRecord(read.body);
  if (body === undefined) return fail(400, "bad-request", "body must be an object");
  const mode = body.mode === "group" ? "group" : "scheme";
  const locale: SuggestLocale = body.locale === "en" ? "en" : "zh";
  const toolInfo = Array.isArray(body.tools)
    ? body.tools
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => item !== undefined)
        .map((item) => ({
          name: typeof item.name === "string" ? item.name : "",
          ...(typeof item.description === "string" ? { description: item.description } : {}),
        }))
        .filter((item) => item.name.length > 0)
    : [];
  const llm = deps.ctx.get("llm") as LlmLike | undefined;
  if (llm === undefined) return fail(503, "no-llm", "the llm service is not available");
  const defaultModel = deps.ctx.get("agentDefaultModel") as DefaultModelLike | undefined;
  const stored = await deps.store.read();
  const selection = resolveGenerationSelection(stored.config.settings.generation, defaultModel);
  if (selection === undefined) return fail(503, "no-model", "no generation model is configured");
  try {
    if (mode === "group") {
      const result = await generateGroupInfo({ llm, selection, locale }, toolInfo);
      return json({ ok: true, mode, result });
    }
    const existing = asRecord(body.existing) as
      | { title?: string; description?: string; groups?: never[] }
      | undefined;
    const result = await generateSchemeSuggestion(
      { llm, selection, locale },
      toolInfo,
      existing === undefined
        ? undefined
        : {
            title: existing.title ?? "",
            description: existing.description,
            groups: existing.groups ?? [],
          },
    );
    return json({ ok: true, mode, result });
  } catch (error) {
    if (error instanceof SuggestError) {
      const status =
        error.code === "suggest/aborted"
          ? 504
          : error.code === "suggest/tool-call" || error.code === "suggest/invalid-json"
            ? 502
            : 500;
      return fail(status, error.code, error.message);
    }
    return fail(500, "suggest/failed", error instanceof Error ? error.message : String(error));
  }
}

async function handleHeat(deps: RouteDeps, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const rawRange = url.searchParams.get("range") ?? "7d";
  const range = rawRange === "30d" || rawRange === "all" ? rawRange : "7d";
  if (deps.stats === undefined) {
    return json({ ok: true, range, source: "local", entries: [] });
  }
  const summary = await deps.stats.summary(range, "local");
  return json({ ok: true, ...summary });
}
