/**
 * Browser-side requests to the dsh-tool-lazy Host routes and to the optional
 * dsh-context tally route. Every response is treated as unknown until checked.
 */
import {
  contextOverviewRequest,
  isTallyStat,
  mergeHeat,
  parseContextOverviewResponse,
  type HeatEntry,
  type HeatRange,
  type HeatSummary,
} from "../heat.js";
import type { PresetBinding, ToolLazyConfig } from "../schema.js";
import type { SnapshotData } from "./model.js";

export const API_PREFIX = "/api/tool-lazy";
export const CONTEXT_OVERVIEW_PATH = "/api/dsh-context/overview";

export interface Issue {
  path: string;
  message: string;
}

export interface SuggestTool {
  name: string;
  description?: string;
}

export interface GeneratedScheme {
  title: string;
  description?: string;
  groups: Array<{ title: string; description?: string; toolNames: string[] }>;
}

export interface GeneratedGroupInfo {
  title: string;
  description?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly issues: Issue[];
  readonly revision: number | undefined;
  constructor(
    status: number,
    code: string,
    message: string,
    issues: Issue[] = [],
    revision?: number,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.issues = issues;
    this.revision = revision;
  }
}

export interface FetchLike {
  (input: string, init?: RequestInit): Promise<Response>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function absolute(path: string): string {
  try {
    if (typeof document !== "undefined") return new URL(path, document.baseURI).toString();
  } catch {
    // fall through to the path itself
  }
  return path;
}

async function readBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function errorOf(status: number, body: unknown): ApiError {
  const record = asRecord(body);
  const error = asRecord(record?.error);
  const message =
    typeof error?.message === "string"
      ? error.message
      : typeof record?.message === "string"
        ? record.message
        : `HTTP ${status}`;
  const code = typeof error?.code === "string" ? error.code : `http-${status}`;
  const issues: Issue[] = [];
  if (Array.isArray(record?.issues)) {
    for (const entry of record.issues) {
      const item = asRecord(entry);
      if (item !== undefined && typeof item.path === "string" && typeof item.message === "string") {
        issues.push({ path: item.path, message: item.message });
      }
    }
  }
  const revision =
    typeof record?.revision === "number" && Number.isFinite(record.revision)
      ? record.revision
      : undefined;
  return new ApiError(status, code, message, issues, revision);
}

async function requestJson(
  fetchImpl: FetchLike,
  path: string,
  init: RequestInit = {},
): Promise<unknown> {
  const response = await fetchImpl(absolute(path), init);
  const body = await readBody(response);
  if (!response.ok) throw errorOf(response.status, body);
  return body;
}

export async function fetchSnapshot(fetchImpl: FetchLike = fetch): Promise<SnapshotData> {
  const body = asRecord(
    await requestJson(fetchImpl, `${API_PREFIX}/snapshot`, { cache: "no-store" }),
  );
  if (body === undefined || body.ok !== true)
    throw new ApiError(500, "bad-snapshot", "snapshot response is invalid");
  const config = body.config as ToolLazyConfig | undefined;
  const revision = body.revision;
  if (config === undefined || typeof revision !== "number") {
    throw new ApiError(500, "bad-snapshot", "snapshot response is invalid");
  }
  return {
    revision,
    config,
    presetBindings:
      asRecord(body.presetBindings) === undefined
        ? {}
        : (body.presetBindings as Record<string, PresetBinding>),
    presets: Array.isArray(body.presets) ? (body.presets as SnapshotData["presets"]) : [],
    tools: Array.isArray(body.tools) ? (body.tools as SnapshotData["tools"]) : [],
    presetTools:
      asRecord(body.presetTools) === undefined
        ? {}
        : (body.presetTools as SnapshotData["presetTools"]),
    ...(asRecord(body.generation) === undefined
      ? {}
      : { generation: body.generation as SnapshotData["generation"] }),
    ...(Array.isArray(body.knownTools)
      ? {
          knownTools: (body.knownTools as unknown[]).filter(
            (item): item is string => typeof item === "string",
          ),
        }
      : {}),
    ...(asRecord(body.stats) === undefined ? {} : { stats: body.stats as SnapshotData["stats"] }),
    ...(Array.isArray(body.diagnostics)
      ? { diagnostics: body.diagnostics as SnapshotData["diagnostics"] }
      : {}),
    ...(asRecord(body.schema) === undefined
      ? {}
      : { schema: body.schema as SnapshotData["schema"] }),
  };
}

export async function saveConfig(
  revision: number,
  config: ToolLazyConfig,
  fetchImpl: FetchLike = fetch,
): Promise<{ revision: number; config: ToolLazyConfig; applied: boolean }> {
  const body = asRecord(
    await requestJson(fetchImpl, `${API_PREFIX}/save`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision, config }),
    }),
  );
  if (body === undefined || body.ok !== true || typeof body.revision !== "number") {
    throw new ApiError(500, "bad-save", "save response is invalid");
  }
  return {
    revision: body.revision,
    config: body.config as ToolLazyConfig,
    applied: body.applied !== false,
  };
}

export async function savePresetBinding(
  presetId: string,
  schemeId: string | undefined,
  expectedSchemeId?: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<{
  presetId: string;
  schemeId: string | null;
  applied: boolean;
  presetBindings: Record<string, PresetBinding>;
}> {
  const body = asRecord(
    await requestJson(fetchImpl, `${API_PREFIX}/binding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        presetId,
        schemeId: schemeId ?? null,
        ...(expectedSchemeId === undefined ? {} : { expectedSchemeId }),
      }),
    }),
  );
  if (body === undefined || body.ok !== true || asRecord(body.presetBindings) === undefined) {
    throw new ApiError(500, "bad-binding", "binding response is invalid");
  }
  return {
    presetId: typeof body.presetId === "string" ? body.presetId : presetId,
    schemeId: typeof body.schemeId === "string" ? body.schemeId : null,
    applied: body.applied !== false,
    presetBindings: body.presetBindings as Record<string, PresetBinding>,
  };
}

interface SuggestBase {
  locale: "zh" | "en";
  fetchImpl?: FetchLike;
}

export async function suggestScheme(
  tools: SuggestTool[],
  existing: Pick<GeneratedScheme, "title" | "description" | "groups"> | undefined,
  options: SuggestBase,
): Promise<GeneratedScheme> {
  const body = asRecord(
    await requestJson(options.fetchImpl ?? fetch, `${API_PREFIX}/suggest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "scheme",
        locale: options.locale,
        tools,
        ...(existing === undefined ? {} : { existing }),
      }),
    }),
  );
  const result = asRecord(body?.result);
  if (result === undefined || typeof result.title !== "string" || !Array.isArray(result.groups)) {
    throw new ApiError(500, "bad-suggestion", "suggest response is invalid");
  }
  return {
    title: result.title,
    ...(typeof result.description === "string" ? { description: result.description } : {}),
    groups: result.groups as GeneratedScheme["groups"],
  };
}

export async function suggestGroup(
  tools: SuggestTool[],
  options: SuggestBase,
): Promise<GeneratedGroupInfo> {
  const body = asRecord(
    await requestJson(options.fetchImpl ?? fetch, `${API_PREFIX}/suggest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "group", locale: options.locale, tools }),
    }),
  );
  const result = asRecord(body?.result);
  if (result === undefined || typeof result.title !== "string") {
    throw new ApiError(500, "bad-suggestion", "suggest response is invalid");
  }
  return {
    title: result.title,
    ...(typeof result.description === "string" ? { description: result.description } : {}),
  };
}

export async function fetchLocalHeat(
  range: HeatRange,
  fetchImpl: FetchLike = fetch,
): Promise<HeatSummary> {
  const body = asRecord(
    await requestJson(fetchImpl, `${API_PREFIX}/heat?range=${encodeURIComponent(range)}`, {
      cache: "no-store",
    }),
  );
  const entries: HeatEntry[] = [];
  if (Array.isArray(body?.entries)) {
    for (const entry of body.entries) {
      if (isTallyStat(entry))
        entries.push({
          name: entry.name,
          n: Math.floor(entry.n),
          sessions: Math.floor(entry.sessions),
          last: entry.last,
        });
    }
  }
  return { range, source: "local", entries };
}

/** Read dsh-context's tool tally. Undefined means the plugin is absent or unreachable. */
export async function fetchContextHeat(
  range: HeatRange,
  fetchImpl: FetchLike = fetch,
): Promise<HeatSummary | undefined> {
  try {
    const response = await fetchImpl(absolute(CONTEXT_OVERVIEW_PATH), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(contextOverviewRequest(range)),
      cache: "no-store",
    });
    if (!response.ok) return undefined;
    const stats = parseContextOverviewResponse(await readBody(response));
    if (stats === undefined) return undefined;
    return mergeHeat(range, "dsh-context", stats);
  } catch {
    return undefined;
  }
}

export type HeatSourceChoice = "auto" | "local" | "dsh-context";

export async function fetchHeat(
  source: HeatSourceChoice,
  range: HeatRange,
  fetchImpl: FetchLike = fetch,
): Promise<HeatSummary> {
  if (source === "local") return fetchLocalHeat(range, fetchImpl);
  if (source === "dsh-context") {
    const context = await fetchContextHeat(range, fetchImpl);
    if (context === undefined)
      throw new ApiError(503, "context-unavailable", "dsh-context is not available");
    return context;
  }
  const context = await fetchContextHeat(range, fetchImpl);
  if (context !== undefined && context.entries.length > 0) return context;
  return fetchLocalHeat(range, fetchImpl);
}
