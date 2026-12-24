/**
 * On-demand group catalog appended to model steps via agent/pre-step.
 *
 * Mirroring the proven approach in dsh-tool-manager: emit a durable user-role
 * message carrying the catalog only when it changes (or after compaction reset),
 * so every model step knows which on-demand groups exist without repeating the
 * same context each step.
 */
import { createHash, randomUUID } from "node:crypto";
import type { CatalogEntry } from "./policy.js";

export const CATALOG_SOURCE_KIND = "dsh-tool-lazy-catalog";
export const DISCOVERY_TOOL_NAME = "open_tool_group";
/** Earlier registrations of the tool that opens on-demand groups. */
export const LEGACY_DISCOVERY_TOOL_NAME = "tool_list";
/** Bump when the catalog's tool instructions change, so existing sessions get the new copy. */
export const CATALOG_VERSION = 2;

/** Both names identify calls that opened a group; only the current one is registered. */
export function isDiscoveryToolName(name: string): boolean {
  return name === DISCOVERY_TOOL_NAME || name === LEGACY_DISCOVERY_TOOL_NAME;
}

export interface CatalogHistory {
  published: boolean;
  visibleDigest?: string;
  visibleVersion?: number;
  reset?: boolean;
}

export interface CatalogUserMessage {
  id: string;
  role: "user";
  content: Array<{ type: "text"; text: string }>;
  source: {
    kind: typeof CATALOG_SOURCE_KIND;
    form: "catalog";
    entries: CatalogEntry[];
    version: number;
    update?: true;
  };
}

export interface EnterDecision {
  kind: "enter";
  messages: CatalogUserMessage[];
}

export function digestCatalogEntries(entries: readonly CatalogEntry[]): string {
  const canonical = entries
    .map((entry) => JSON.stringify([entry.id, entry.title, entry.description, entry.tools]))
    .join("\n");
  return createHash("sha256").update(canonical).digest("hex");
}

export function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function renderCatalogLine(entry: CatalogEntry): string {
  const heading = `- ${escapeText(entry.title)} (${entry.tools.length} tools)${entry.description ? `: ${escapeText(entry.description)}` : ""}`;
  return `${heading}\n  Tools: ${entry.tools.map(escapeText).join(", ")}`;
}

export function renderCatalogText(
  entries: readonly CatalogEntry[],
  update: boolean,
  reset = false,
): string {
  const body = [
    "<available_tool_groups>",
    ...entries.map(renderCatalogLine),
    "</available_tool_groups>",
  ];
  if (!update) {
    return [
      "<system-reminder>",
      "Some tools are organized into on-demand groups and can be opened when needed.",
      `If you call ${DISCOVERY_TOOL_NAME} inside run_code, the newly activated tools are available starting with the next run_code call, not the current one.`,
      "",
      ...body,
      "",
      `Call ${DISCOVERY_TOOL_NAME}({ group: "<name>" }) to activate the currently available tools in one group for this agent. Use the exact group title from this catalog. Opened groups may be closed again after compaction according to the retention setting.`,
      "</system-reminder>",
    ].join("\n");
  }
  const availability =
    entries.length === 0
      ? [
          `No on-demand tool groups are currently available through the ${DISCOVERY_TOOL_NAME} tool. Do not use names from earlier tool-group catalogs.`,
        ]
      : [
          `Use only group titles in this replacement catalog. Call ${DISCOVERY_TOOL_NAME}({ group: "<name>" }) to activate the currently available tools in one group for this agent. Opened groups may be closed again after compaction according to the retention setting.`,
        ];
  return [
    "<system-reminder>",
    "The on-demand tool group catalog changed. This complete catalog replaces every earlier tool-group list in this session:",
    "",
    ...body,
    "",
    ...availability,
    ...(reset
      ? [
          `The session was compacted, so some groups opened earlier were reset. Call ${DISCOVERY_TOOL_NAME} again to reopen one.`,
        ]
      : []),
    "</system-reminder>",
  ].join("\n");
}

export function renderCatalogMessage(
  entries: readonly CatalogEntry[],
  update: boolean,
  reset = false,
): CatalogUserMessage {
  const message: CatalogUserMessage = {
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text: renderCatalogText(entries, update, reset) }],
    source: {
      kind: CATALOG_SOURCE_KIND,
      form: "catalog",
      entries: entries.map((entry) => ({ ...entry, tools: [...entry.tools] })),
      version: CATALOG_VERSION,
      ...(update ? { update: true } : {}),
    },
  };
  return message;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function readCatalogEntries(source: unknown): CatalogEntry[] | undefined {
  const record = asRecord(source);
  if (record === undefined || record.kind !== CATALOG_SOURCE_KIND) return undefined;
  const raw = record.entries;
  if (!Array.isArray(raw)) return undefined;
  const entries: CatalogEntry[] = [];
  for (const item of raw) {
    const entry = asRecord(item);
    if (entry === undefined) continue;
    const id = typeof entry.id === "string" ? entry.id : undefined;
    const title = typeof entry.title === "string" ? entry.title : undefined;
    if (id === undefined || title === undefined) continue;
    const tools = Array.isArray(entry.tools)
      ? entry.tools.filter((tool): tool is string => typeof tool === "string")
      : [];
    entries.push({
      id,
      title,
      description: typeof entry.description === "string" ? entry.description : "",
      tools,
    });
  }
  return entries;
}

export function catalogHistory(
  aSession:
    | {
        seq?: number;
        eventAt?(seq: number): unknown;
        surface?: { nodes?: Iterable<number> };
      }
    | undefined,
): CatalogHistory {
  const session = aSession;
  if (session === undefined) return { published: false };
  const rawNodes = session.surface?.nodes;
  const visible = new Set<number>(rawNodes === undefined ? [] : [...rawNodes]);
  let published = false;
  for (let index = (session.seq ?? 0) - 1; index >= 0; index -= 1) {
    const event = asRecord(session.eventAt?.(index));
    if (event === undefined || event.type !== "user/message") continue;
    const data = asRecord(event.data);
    const source = asRecord(data?.source);
    const entries = readCatalogEntries(source);
    if (entries === undefined) continue;
    const version =
      typeof source?.version === "number" && Number.isInteger(source.version)
        ? source.version
        : undefined;
    const digest = digestCatalogEntries(entries);
    published = true;
    const eventSeq = typeof event.seq === "number" ? event.seq : index;
    if (visible.size === 0 || visible.has(eventSeq)) {
      return {
        visibleDigest: digest,
        published,
        ...(version === undefined ? {} : { visibleVersion: version }),
      };
    }
  }
  return { published };
}

export function isEnterDecision(value: unknown): value is EnterDecision {
  const record = asRecord(value);
  return record !== undefined && record.kind === "enter" && Array.isArray(record.messages);
}

export function applyCatalogDecision<T>(
  decision: T,
  entries: readonly CatalogEntry[],
  history: CatalogHistory,
): T {
  if (!isEnterDecision(decision)) return decision;
  const messages = decision.messages;
  const digest = digestCatalogEntries(entries);
  const existing = messages.find(
    (candidate) => readCatalogEntries(candidate.source) !== undefined,
  ) as CatalogUserMessage | undefined;
  const reset = history.reset === true;
  const upToDate = history.visibleVersion === CATALOG_VERSION;
  if (!reset && upToDate && history.visibleDigest === digest) {
    return existing === undefined
      ? decision
      : { ...decision, messages: messages.filter((message) => message.id !== existing.id) };
  }
  if (
    !reset &&
    existing !== undefined &&
    existing.source.version === CATALOG_VERSION &&
    digestCatalogEntries(readCatalogEntries(existing.source) ?? []) === digest
  )
    return decision;
  if (!history.published && entries.length === 0) {
    return existing === undefined
      ? decision
      : { ...decision, messages: messages.filter((message) => message.id !== existing.id) };
  }
  const catalog = renderCatalogMessage(entries, history.published, reset);
  return {
    ...decision,
    messages:
      existing === undefined
        ? [...messages, catalog]
        : messages.map((message) => (message.id === existing.id ? catalog : message)),
  };
}

/** 一次性解析发现工具的分组参数，兼容普通调用与 PTC。 */
export function discoveryQuery(args: unknown): string | undefined {
  try {
    const record = asRecord(typeof args === "string" ? JSON.parse(args) : args);
    return typeof record?.group === "string" ? record.group : undefined;
  } catch {
    return undefined;
  }
}
