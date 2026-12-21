/**
 * AI assistance for grouping tools and writing group/scheme titles and descriptions.
 *
 * The LLM is reached through a tiny structural interface so this module stays
 * testable without the host. Requests only return drafts; the caller decides
 * whether to apply them.
 */
import type { GenerationSettings, ToolGroup, ToolScheme } from "./schema.js";

export interface ModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface LlmStreamChunk {
  type: string;
  [key: string]: unknown;
}

export interface LlmLike {
  stream(request: Record<string, unknown>): AsyncIterable<LlmStreamChunk>;
}

export interface DefaultModelLike {
  currentSelection(): ModelSelection | undefined;
}

export interface ToolInfo {
  name: string;
  description?: string;
}

export type SuggestLocale = "zh" | "en";

export interface GenerateOptions {
  llm: LlmLike;
  selection: ModelSelection;
  timeoutMs?: number;
  signal?: AbortSignal;
  locale?: SuggestLocale;
}

const GENERATION_SESSION_ID = "dsh-tool-lazy-generation";
const DEFAULT_TIMEOUT_MS = 90_000;
const MAX_INPUT_TOOLS = 250;
const MAX_TOOL_DESCRIPTION = 240;

export class SuggestError extends Error {
  constructor(
    message: string,
    readonly code: string = "suggest/failed",
  ) {
    super(message);
    this.name = "SuggestError";
  }
}

function systemPrompt(locale: SuggestLocale): string {
  return locale === "en"
    ? "You are a tool catalog editor for an AI agent. Reply with JSON only and no prose."
    : "你是 AI Agent 的工具目录编辑助手。只返回 JSON，不要输出任何解释文字。";
}

async function collectModelText(
  options: GenerateOptions,
  system: string,
  user: string,
): Promise<string> {
  const { llm, selection, signal, timeoutMs = DEFAULT_TIMEOUT_MS, locale = "zh" } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs);
  const onParentAbort = () => controller.abort(signal?.reason);
  if (signal !== undefined) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", onParentAbort, { once: true });
  }
  const messageId = `tool-lazy-suggestion-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const deltas = new Map<number, string>();
  const blocks = new Map<number, string>();
  let sawToolCall = false;
  let finished = false;
  let failure: unknown;
  try {
    for await (const chunk of llm.stream({
      provider: selection.provider,
      model: selection.model,
      sessionId: GENERATION_SESSION_ID,
      ...(selection.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: selection.reasoningEffort }),
      messages: [
        {
          id: messageId,
          role: "user",
          content: [{ type: "text", text: user }],
          source: { kind: "plugin", plugin: "dsh-tool-lazy" },
        },
      ],
      system: `${system}\n${systemPrompt(locale)}`,
      temperature: 0.2,
      signal: controller.signal,
    })) {
      if (
        chunk.type === "text-delta" &&
        typeof chunk.index === "number" &&
        typeof chunk.text === "string"
      ) {
        deltas.set(chunk.index, (deltas.get(chunk.index) ?? "") + chunk.text);
      } else if (chunk.type === "block-start" && chunk.blockType === "tool-call") {
        sawToolCall = true;
      } else if (chunk.type === "block-end") {
        const block = chunk.block;
        if (block !== null && typeof block === "object" && !Array.isArray(block)) {
          const blockRecord = block as Record<string, unknown>;
          if (blockRecord.type === "tool-call") sawToolCall = true;
          if (
            blockRecord.type === "text" &&
            typeof blockRecord.text === "string" &&
            typeof chunk.index === "number"
          ) {
            blocks.set(chunk.index, blockRecord.text);
          }
        }
      } else if (chunk.type === "finish") {
        finished = true;
        const reason = chunk.reason;
        if (reason !== null && typeof reason === "object" && !Array.isArray(reason)) {
          const reasonRecord = reason as Record<string, unknown>;
          if (reasonRecord.kind === "error" || reasonRecord.kind === "aborted") {
            const failureRecord = reasonRecord.failure;
            let detail = "generation failed";
            if (failureRecord !== null && typeof failureRecord === "object") {
              const message = (failureRecord as Record<string, unknown>).message;
              if (typeof message === "string" && message.length > 0) detail = message;
            } else if (reasonRecord.kind === "aborted") {
              detail = "generation aborted";
            }
            failure = detail;
          }
        }
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new SuggestError(
        locale === "en" ? "AI request timed out or was cancelled" : "AI 请求超时或已取消",
        "suggest/aborted",
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
  if (sawToolCall) {
    throw new SuggestError(
      locale === "en"
        ? "model returned a tool call instead of JSON"
        : "模型返回了工具调用而不是分组建议",
      "suggest/tool-call",
    );
  }
  if (typeof failure === "string") throw new SuggestError(failure, "suggest/model-error");
  if (!finished)
    throw new SuggestError(
      locale === "en" ? "model response did not finish" : "模型响应未正常结束",
      "suggest/incomplete",
    );
  const source = blocks.size > 0 ? blocks : deltas;
  return [...source.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, text]) => text)
    .join("");
}

/** Extract the first JSON object/array from a model response, tolerating fences. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstObj = candidate.indexOf("{");
    const firstArr = candidate.indexOf("[");
    const candidates = [firstObj, firstArr].filter((index) => index >= 0);
    const first = candidates.length === 0 ? -1 : Math.min(...candidates);
    const lastObj = candidate.lastIndexOf("}");
    const lastArr = candidate.lastIndexOf("]");
    const last = Math.max(lastObj, lastArr);
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(candidate.slice(first, last + 1));
      } catch {
        // fall through
      }
    }
    throw new SuggestError("model did not return valid JSON", "suggest/invalid-json");
  }
}

function toolLines(tools: readonly ToolInfo[]): string {
  return tools
    .slice(0, MAX_INPUT_TOOLS)
    .map((tool) => {
      const description = (tool.description ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_TOOL_DESCRIPTION);
      return `- ${tool.name}${description.length > 0 ? `: ${description}` : ""}`;
    })
    .join("\n");
}

export interface GeneratedScheme {
  title: string;
  description?: string;
  groups: Array<{ title: string; description?: string; toolNames: string[] }>;
}

function stringField(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length === 0) return undefined;
  return text.slice(0, max);
}

export function parseSchemeSuggestion(value: unknown, tools: readonly ToolInfo[]): GeneratedScheme {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SuggestError("suggestion is not a JSON object", "suggest/invalid-shape");
  }
  const record = value as Record<string, unknown>;
  const rawGroups = Array.isArray(record.groups) ? record.groups : [];
  const title = stringField(record.title, 80);
  const description = stringField(record.description, 500);
  const known = new Set(tools.map((tool) => tool.name));
  const used = new Set<string>();
  const groups: GeneratedScheme["groups"] = [];
  for (const entry of rawGroups) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const groupRecord = entry as Record<string, unknown>;
    const groupTitle = stringField(groupRecord.title, 80);
    if (groupTitle === undefined) continue;
    const groupDescription = stringField(groupRecord.description, 500);
    const namesRaw = Array.isArray(groupRecord.toolNames)
      ? groupRecord.toolNames
      : groupRecord.tools;
    if (!Array.isArray(namesRaw)) continue;
    const toolNames: string[] = [];
    for (const name of namesRaw) {
      if (typeof name !== "string" || !known.has(name) || used.has(name)) continue;
      used.add(name);
      toolNames.push(name);
    }
    if (toolNames.length === 0) continue;
    groups.push({
      title: groupTitle,
      ...(groupDescription === undefined ? {} : { description: groupDescription }),
      toolNames,
    });
  }
  if (groups.length === 0) {
    throw new SuggestError("model returned no groups for the given tools", "suggest/empty-groups");
  }
  return {
    title: title ?? "AI 分组方案",
    ...(description === undefined ? {} : { description }),
    groups,
  };
}

export async function generateSchemeSuggestion(
  options: GenerateOptions,
  tools: readonly ToolInfo[],
  existing?: Pick<ToolScheme, "title" | "description" | "groups">,
): Promise<GeneratedScheme> {
  if (tools.length === 0) throw new SuggestError("no tools to organize", "suggest/no-tools");
  const locale = options.locale ?? "zh";
  const user = [
    "Organize the following agent tools into a small number of coherent groups.",
    "Tools not included by you will stay ungrouped.",
    'Return JSON: {"title": string, "description": string, "groups": [{"title": string, "description": string, "toolNames": string[]}]}.',
    "The title and descriptions must be written in " +
      (locale === "en" ? "English." : "Simplified Chinese."),
    existing === undefined || existing.groups.length === 0
      ? ""
      : `The current scheme is: ${JSON.stringify(existing)}. Improve it rather than starting from scratch when possible.`,
    "",
    "Tools:",
    toolLines(tools),
  ]
    .filter((line) => line.length > 0)
    .join("\n");
  const text = await collectModelText(
    options,
    "You group agent tools into an on-demand catalog.",
    user,
  );
  return parseSchemeSuggestion(extractJson(text), tools);
}

export interface GeneratedGroupInfo {
  title: string;
  description?: string;
}

export function parseGroupInfo(value: unknown): GeneratedGroupInfo {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SuggestError("group info is not a JSON object", "suggest/invalid-shape");
  }
  const record = value as Record<string, unknown>;
  const title = stringField(record.title ?? record.name, 80);
  const description = stringField(record.description, 500);
  if (title === undefined || description === undefined) {
    throw new SuggestError("model returned an empty title or description", "suggest/empty");
  }
  return { title, description };
}

export async function generateGroupInfo(
  options: GenerateOptions,
  tools: readonly ToolInfo[],
): Promise<GeneratedGroupInfo> {
  if (tools.length === 0) throw new SuggestError("no tools to describe", "suggest/no-tools");
  const locale = options.locale ?? "zh";
  const user = [
    "Write a concise title and one-sentence description for this group of agent tools.",
    'Return JSON: {"title": string, "description": string}.',
    "The title and description must be written in " +
      (locale === "en" ? "English." : "Simplified Chinese."),
    "",
    "Tools:",
    toolLines(tools),
  ].join("\n");
  const text = await collectModelText(options, "You name agent tool groups.", user);
  return parseGroupInfo(extractJson(text));
}

/** Pick an explicit generation model or fall back to the default selection. */
export function resolveGenerationSelection(
  settings: GenerationSettings | undefined,
  defaultModel: DefaultModelLike | undefined,
): ModelSelection | undefined {
  if (settings?.provider !== undefined && settings?.model !== undefined) {
    return {
      provider: settings.provider,
      model: settings.model,
      ...(settings.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: settings.reasoningEffort }),
    };
  }
  return defaultModel?.currentSelection();
}

/** Apply generated groups onto existing groups as new group drafts. */
export function applyGeneratedGroups(
  generated: GeneratedScheme,
  makeId: () => string,
): ToolGroup[] {
  return generated.groups.map((group) => ({
    id: makeId(),
    title: group.title,
    ...(group.description === undefined ? {} : { description: group.description }),
    loading: "ondemand" as const,
    toolNames: [...group.toolNames],
  }));
}
