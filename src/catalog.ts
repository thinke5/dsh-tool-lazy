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
export const DISCOVERY_TOOL_NAME = "tool_list";

export interface CatalogHistory {
  published: boolean;
  visibleDigest?: string;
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
      "",
      ...body,
      "",
      `Call ${DISCOVERY_TOOL_NAME}({ group: "<name>" }) to open one group. All tools in that group become available for the rest of this session. Use the exact group title from this catalog.`,
      "</system-reminder>",
    ].join("\n");
  }
  const availability =
    entries.length === 0
      ? [
          `No on-demand tool groups are currently available through the ${DISCOVERY_TOOL_NAME} tool. Do not use names from earlier tool-group catalogs.`,
        ]
      : [
          `Use only group titles in this replacement catalog. Call ${DISCOVERY_TOOL_NAME}({ group: "<name>" }) to open one group. All tools in that group become available for the rest of this session.`,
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
          "The session was compacted, so some groups opened earlier were reset. Call tool_list again to reopen one.",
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
    const entries = readCatalogEntries(data?.source);
    if (entries === undefined) continue;
    const digest = digestCatalogEntries(entries);
    published = true;
    const eventSeq = typeof event.seq === "number" ? event.seq : index;
    if (visible.size === 0 || visible.has(eventSeq)) {
      return { visibleDigest: digest, published };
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
  if (!reset && history.visibleDigest === digest) {
    return existing === undefined
      ? decision
      : { ...decision, messages: messages.filter((message) => message.id !== existing.id) };
  }
  if (
    !reset &&
    existing !== undefined &&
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

/** Collect the names of tools currently declared by a model step. */
export function collectToolCallHistory(
  session: { seq?: number; eventAt?(seq: number): unknown } | undefined,
  fromSeq: number,
): string[] {
  const names: string[] = [];
  if (session === undefined) return names;
  for (let index = fromSeq; index < (session.seq ?? 0); index += 1) {
    const event = asRecord(session.eventAt?.(index));
    if (event === undefined || event.type !== "tool/call") continue;
    const data = asRecord(event.data);
    if (data !== undefined && typeof data.name === "string") names.push(data.name);
  }
  return names;
}

/** Read opened group ids from the session's tool_list calls and results. */
export function restoredOpenedGroups(
  session: { seq?: number; eventAt?(seq: number): unknown } | undefined,
  openGroupIdsByTitle: (title: string) => string | undefined,
): string[] {
  const opened = new Set<string>();
  if (session === undefined) return [];
  const pending = new Map<string, string>();
  const total = session.seq ?? 0;
  for (let index = 0; index < total; index += 1) {
    const event = asRecord(session.eventAt?.(index));
    if (event === undefined) continue;
    const data = asRecord(event.data);
    if (data === undefined) continue;
    if (event.type === "tool/call" || event.type === "tool/ptc-dispatch") {
      const name = typeof data.name === "string" ? data.name : undefined;
      if (name !== DISCOVERY_TOOL_NAME) continue;
      let groupTitle: string | undefined;
      if (event.type === "tool/call" && typeof data.arguments === "string") {
        try {
          const args = JSON.parse(data.arguments) as Record<string, unknown>;
          if (typeof args.group === "string") groupTitle = args.group;
        } catch {
          // ignore malformed arguments
        }
      } else if (
        event.type === "tool/ptc-dispatch" &&
        typeof data.arguments === "object" &&
        data.arguments !== null
      ) {
        const args = data.arguments as Record<string, unknown>;
        if (typeof args.group === "string") groupTitle = args.group;
      }
      if (groupTitle === undefined) continue;
      const groupId = openGroupIdsByTitle(groupTitle);
      if (groupId === undefined) continue;
      if (event.type === "tool/ptc-dispatch") {
        if (data.isError !== true) opened.add(groupId);
      } else if (typeof data.callId === "string") {
        pending.set(data.callId, groupId);
      }
    } else if (event.type === "tool/result") {
      const message = asRecord(data.message);
      const callId = typeof message?.callId === "string" ? message.callId : undefined;
      if (callId === undefined) continue;
      const groupId = pending.get(callId);
      if (groupId === undefined) continue;
      pending.delete(callId);
      if (message?.isError !== true) opened.add(groupId);
    }
  }
  return [...opened];
}
