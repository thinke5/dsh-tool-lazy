/**
 * HTTP API for the settings page.
 *
 * All routes live under /api/tool-lazy and are registered through the DSH
 * connection fetch service (same-origin, authenticated by the host).
 */
import { ConfigStore } from "./config.js";
import { PresetBindingStore } from "./profileConfig.js";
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
import {
  errorMessageOf,
  validateConfig,
  withPresetBindings,
  type PresetBinding,
  type ToolLazyConfig,
} from "./schema.js";
import type { AgentPresetsLike, ToolRuntimeLike } from "./dsh.js";
import { presetListOfAsync, toolNameUniverseOf, toolSchemasOf } from "./dsh.js";
import type { ToolLazyRuntime } from "./runtime.js";

export const API_PREFIX = "/api/tool-lazy";

export interface RouteDeps {
  ctx: ContextLike;
  store: ConfigStore;
  bindingStore?: PresetBindingStore;
  stats?: LocalStatsStore;
  tools: () => ToolRuntimeLike | undefined;
  presets: () => AgentPresetsLike | undefined;
  runtime: ToolLazyRuntime;
  reload?: (config: ToolLazyConfig) => void;
}

// 写入已经提交。运行时失败不能让客户端丢掉新版本号或重复提交。
function applySavedConfig(deps: RouteDeps, effective: ToolLazyConfig): boolean {
  try {
    deps.reload?.(effective);
    deps.runtime.refresh();
    return true;
  } catch {
    return false;
  }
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
  // 两个端点都更新同一个运行时；预读的另一份配置不能被本地并发请求覆盖。
  let pending = Promise.resolve();
  const enqueue = (write: () => Promise<Response>) => {
    const response = pending.then(write);
    pending = response.then(
      () => undefined,
      () => undefined,
    );
    return response;
  };
  register(`${API_PREFIX}/save`, ["POST"], (request) => enqueue(() => handleSave(deps, request)));
  register(`${API_PREFIX}/binding`, ["POST"], (request) =>
    enqueue(() => handleBinding(deps, request)),
  );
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
  let presetBindings: Record<string, PresetBinding> = {};
  if (deps.bindingStore !== undefined) {
    try {
      presetBindings = await deps.bindingStore.read();
    } catch {
      // A malformed profile patch file should not hide saved schemes; bindings read as unbound.
    }
  }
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
    presetBindings,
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
  const issues = validateConfig(config);
  if (issues.length > 0) {
    return fail(422, "invalid-config", "configuration is invalid", { issues });
  }
  let bindings;
  try {
    bindings = (await deps.bindingStore?.read()) ?? {};
  } catch (error) {
    return fail(500, "binding-read-failed", errorMessageOf(error));
  }
  let saved;
  try {
    // Never persist or echo client-sent bindings from the shared save endpoint.
    const normalized: ToolLazyConfig = { ...config, presets: {} };
    saved = await deps.store.save(revision, normalized);
  } catch (error) {
    return fail(500, "write-failed", errorMessageOf(error));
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
  const effective = withPresetBindings(saved.config, bindings);
  const applied = applySavedConfig(deps, effective);
  return json({ ...saved, applied, ...(applied ? { configEffective: effective } : {}) });
}

async function handleBinding(deps: RouteDeps, request: Request): Promise<Response> {
  if (deps.bindingStore === undefined) {
    return fail(503, "binding-unavailable", "profile binding storage is not configured");
  }
  const read = await readJson(request);
  if (!read.ok) return read.response;
  const body = asRecord(read.body);
  if (body === undefined) return fail(400, "bad-request", "body must be an object");
  const presetId = typeof body.presetId === "string" ? body.presetId.trim() : "";
  if (!presetId || presetId.length > 200) return fail(400, "bad-request", "presetId is required");
  const rawScheme = body.schemeId;
  if (rawScheme !== undefined && rawScheme !== null && typeof rawScheme !== "string") {
    return fail(400, "bad-request", "schemeId must be a string or null");
  }
  const schemeId =
    typeof rawScheme === "string" && rawScheme.trim().length > 0 ? rawScheme.trim() : null;
  const expectedRaw = body.expectedSchemeId;
  const expectedSchemeId =
    expectedRaw === undefined
      ? undefined
      : expectedRaw === null || expectedRaw === ""
        ? null
        : typeof expectedRaw === "string"
          ? expectedRaw
          : undefined;
  if (expectedRaw !== undefined && expectedRaw !== null && typeof expectedRaw !== "string") {
    return fail(400, "bad-request", "expectedSchemeId must be a string or null");
  }

  let stored;
  try {
    stored = await deps.store.read("write");
  } catch (error) {
    return fail(500, "config-read-failed", errorMessageOf(error));
  }
  if (schemeId !== null && !stored.config.schemes.some((item) => item.id === schemeId)) {
    return fail(422, "scheme-not-found", `scheme "${schemeId}" is not saved`, { schemeId });
  }

  let result;
  try {
    result = await deps.bindingStore.update(presetId, schemeId, expectedSchemeId);
  } catch (error) {
    return fail(500, "binding-write-failed", errorMessageOf(error));
  }
  if (!result.ok) {
    return fail(409, "binding-conflict", "preset binding was changed elsewhere", {
      presetId,
      currentSchemeId: result.currentSchemeId ?? null,
      presetBindings: result.bindings,
    });
  }
  const applied = applySavedConfig(deps, withPresetBindings(stored.config, result.bindings));
  return json({ ok: true, applied, presetId, schemeId, presetBindings: result.bindings });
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
