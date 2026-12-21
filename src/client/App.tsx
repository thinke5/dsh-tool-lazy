/**
 * dsh-tool-lazy settings page.
 *
 * The page edits one draft of the Host config: schemes, groups, agent preset
 * links. Save is explicit and revision-checked.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { DragEvent as ReactDragEvent } from "react";
import {
  ApiError,
  fetchHeat,
  fetchSnapshot,
  saveConfig,
  suggestGroup,
  suggestScheme,
} from "./api.js";
import type { GeneratedScheme, HeatSourceChoice, Issue, SuggestTool } from "./api.js";
import type { HeatRange, HeatSummary } from "../heat.js";
import type { GroupLoading, ToolGroup, ToolLazyConfig, ToolScheme } from "../schema.js";
import { getActiveLocale, promptLocale, subscribeLocale, tr } from "./i18n.js";
import type { LocaleKey } from "./i18n.js";
import {
  addGroup,
  addScheme,
  addToolToGroup,
  applyGeneratedScheme,
  bindingOf,
  encodeDrag,
  groupedTools,
  loadDraft,
  moveTool,
  removeGroup,
  removeScheme,
  reorderGroups,
  schemeById,
  schemeStats,
  setPresetScheme,
  toggleGroupToolDisabled,
  updateGroup,
  updateScheme,
  validateDraft,
} from "./model.js";
import type { DragPayload, PresetInfo, SnapshotData } from "./model.js";

const DRAG_MIME = "application/x-tool-lazy";

type Notice = { key: LocaleKey; params?: Record<string, string | number> };
type SaveError =
  | { kind: "issues"; issues: Issue[] }
  | { kind: "conflict"; revision: number | undefined }
  | { kind: "other"; message: string };
interface ConfirmState {
  titleKey: LocaleKey;
  messageKey: LocaleKey;
  params?: Record<string, string | number>;
  onConfirm: () => void;
}
interface SchemeAiState {
  loading: boolean;
  targetSchemeId: string;
  preview?: GeneratedScheme;
  error?: string;
  noteCount?: number;
  noteAll?: boolean;
}
interface GroupAiState {
  schemeId: string;
  groupId: string;
  loading: boolean;
  error?: string;
}
interface HoverTool {
  key: string;
  pos: "before" | "after";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function aiErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "no-llm") return tr("aiNoLlm");
    if (error.code === "no-model") return tr("aiNoModel");
    if (error.code === "suggest/aborted") return tr("aiTimeout");
    if (
      error.code === "suggest/tool-call" ||
      error.code === "suggest/invalid-json" ||
      error.code === "bad-suggestion"
    ) {
      return tr("aiBadOutput");
    }
    return tr("aiFailed") + ": " + error.message;
  }
  return tr("aiFailed") + ": " + messageOf(error);
}

function issueText(issue: { message: string }): string {
  const message = issue.message;
  if (message === "scheme title is required") return tr("issueSchemeTitleRequired");
  if (message === "duplicate scheme title") return tr("issueSchemeTitleDuplicate");
  if (message === "group title is required") return tr("issueGroupTitleRequired");
  if (message === "duplicate group title") return tr("issueGroupTitleDuplicate");
  if (message === "group description is required") return tr("issueGroupDescriptionRequired");
  if (message === "group has no tools") return tr("issueGroupEmpty");
  const unknown = /^unknown tool "(.+)"$/.exec(message);
  if (unknown !== null) return tr("issueUnknownTool", { name: unknown[1] ?? "" });
  const duplicate = /^tool "(.+)" is already in group /.exec(message);
  if (duplicate !== null) return tr("issueDuplicateTool", { name: duplicate[1] ?? "" });
  const disabled = /^disabled tool "(.+)" does not belong to this group$/.exec(message);
  if (disabled !== null) return tr("issueDisabledNotInGroup", { name: disabled[1] ?? "" });
  const missing = /^scheme "(.+)" does not exist$/.exec(message);
  if (missing !== null) return tr("issueSchemeMissing", { id: missing[1] ?? "" });
  return message;
}

function freeTitle(base: string, taken: readonly string[]): string {
  const lower = new Set(taken.map((title) => title.trim().toLowerCase()));
  if (!lower.has(base.trim().toLowerCase())) return base;
  let suffix = 2;
  while (lower.has((base + " " + String(suffix)).toLowerCase())) suffix += 1;
  return base + " " + String(suffix);
}

function loadingLabel(loading: GroupLoading): string {
  if (loading === "always") return tr("loadingAlways");
  if (loading === "off") return tr("loadingOff");
  return tr("loadingOndemand");
}

function loadingHint(loading: GroupLoading): string {
  if (loading === "always") return tr("loadingAlwaysHint");
  if (loading === "off") return tr("loadingOffHint");
  return tr("loadingOndemandHint");
}

interface ToolRow {
  name: string;
  description?: string;
}

export function App() {
  const locale = useSyncExternalStore(subscribeLocale, getActiveLocale, getActiveLocale);
  const [snapshot, setSnapshot] = useState<SnapshotData>();
  const [draft, setDraft] = useState<ToolLazyConfig>();
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<SaveError>();
  const [notice, setNotice] = useState<Notice>();
  const [editorSchemeId, setEditorSchemeId] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [descInvalid, setDescInvalid] = useState<Set<string>>(new Set());
  const [editorError, setEditorError] = useState<string>();
  const [editorNotice, setEditorNotice] = useState<string>();
  const [toolQuery, setToolQuery] = useState("");
  const [pendingGroupFocus, setPendingGroupFocus] = useState<string>();
  const [pendingDescFocus, setPendingDescFocus] = useState<string>();
  const [confirmState, setConfirmState] = useState<ConfirmState>();
  const [hoverGroupId, setHoverGroupId] = useState<string>();
  const [reorderHover, setReorderHover] = useState<{
    groupId: string;
    pos: "before" | "after";
  } | null>(null);
  const [hoverTool, setHoverTool] = useState<HoverTool>();
  const [poolHover, setPoolHover] = useState(false);
  const [heatSource, setHeatSource] = useState<HeatSourceChoice>("auto");
  const [heatRange, setHeatRange] = useState<HeatRange>("7d");
  const [heat, setHeat] = useState<HeatSummary>();
  const [heatError, setHeatError] = useState<string>();
  const [heatLoading, setHeatLoading] = useState(false);
  const [heatNonce, setHeatNonce] = useState(0);
  const [ai, setAi] = useState<SchemeAiState>();
  const [groupAi, setGroupAi] = useState<GroupAiState>();

  const dragRef = useRef<DragPayload | undefined>(undefined);
  const draftRef = useRef<ToolLazyConfig | undefined>(undefined);
  const editorRef = useRef<HTMLDialogElement>(null);
  const confirmRef = useRef<HTMLDialogElement>(null);
  draftRef.current = draft;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(undefined);
    try {
      const snap = await fetchSnapshot();
      const loaded = loadDraft(snap);
      setSnapshot(snap);
      setDraft(loaded.draft);
      setRevision(loaded.revision);
      setDirty(false);
      setSaveError(undefined);
      setNotice(undefined);
      setAi(undefined);
      setGroupAi(undefined);
      setEditorSchemeId(null);
      setExpandedGroups(new Set());
      setDescInvalid(new Set());
      setEditorError(undefined);
      setEditorNotice(undefined);
    } catch (error) {
      setLoadError(messageOf(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const presetOptions = useMemo<PresetInfo[]>(() => {
    if (snapshot === undefined) return [];
    if (snapshot.presets.length > 0) return snapshot.presets;
    return Object.keys(snapshot.config.presets).map((id) => ({ id, title: id }));
  }, [snapshot]);

  const toolInfo = useMemo(() => {
    const map = new Map<string, string | undefined>();
    if (snapshot === undefined) return map;
    const add = (list: ToolRow[]): void => {
      for (const tool of list) {
        if (
          !map.has(tool.name) ||
          (map.get(tool.name) === undefined && tool.description !== undefined)
        ) {
          map.set(tool.name, tool.description);
        }
      }
    };
    add(snapshot.tools);
    for (const list of Object.values(snapshot.presetTools)) add(list);
    for (const name of snapshot.knownTools ?? []) {
      if (!map.has(name)) map.set(name, undefined);
    }
    return map;
  }, [snapshot]);

  const allToolNames = useMemo(() => [...toolInfo.keys()], [toolInfo]);
  const knownSet = useMemo(() => new Set<string>(allToolNames), [allToolNames]);

  useEffect(() => {
    if (snapshot === undefined) return;
    let live = true;
    setHeatLoading(true);
    setHeatError(undefined);
    fetchHeat(heatSource, heatRange)
      .then((summary) => {
        if (!live) return;
        setHeat(summary);
        if (
          summary.entries.length === 0 &&
          summary.source === "local" &&
          snapshot.stats?.source === "none"
        ) {
          setHeatError(tr("localStatsUnavailable"));
        }
      })
      .catch((error: unknown) => {
        if (!live) return;
        setHeat(undefined);
        if (error instanceof ApiError && error.code === "context-unavailable") {
          setHeatError(tr("heatContextUnavailable"));
        } else {
          setHeatError(tr("heatFailed") + ": " + messageOf(error));
        }
      })
      .finally(() => {
        if (live) setHeatLoading(false);
      });
    return () => {
      live = false;
    };
  }, [snapshot, heatSource, heatRange, heatNonce, locale]);

  useEffect(() => {
    const dialog = editorRef.current;
    if (dialog === null) return;
    if (editorSchemeId !== null && !dialog.open) dialog.showModal();
    if (editorSchemeId === null && dialog.open) dialog.close();
  }, [editorSchemeId]);

  useEffect(() => {
    const dialog = confirmRef.current;
    if (dialog === null) return;
    if (confirmState !== undefined && !dialog.open) dialog.showModal();
    if (confirmState === undefined && dialog.open) dialog.close();
  }, [confirmState]);

  useEffect(() => {
    if (pendingGroupFocus === undefined) return;
    const node = document.querySelector(`[data-group-id="${pendingGroupFocus}"] .tl_group_title`);
    if (node instanceof HTMLInputElement) {
      node.focus();
      node.select();
    }
    setPendingGroupFocus(undefined);
  }, [pendingGroupFocus, draft]);

  useEffect(() => {
    if (pendingDescFocus === undefined) return;
    const node = document.querySelector(`[data-group-desc="${pendingDescFocus}"]`);
    if (node instanceof HTMLInputElement) {
      node.focus();
      node.scrollIntoView({ block: "center" });
    }
    setPendingDescFocus(undefined);
  }, [pendingDescFocus, draft]);

  const mark = (next: ToolLazyConfig): void => {
    setDraft(next);
    setDirty(true);
    setNotice(undefined);
    setSaveError(undefined);
  };

  if (snapshot === undefined || draft === undefined) {
    return (
      <div className="tl_root">
        <header className="tl_head">
          <div>
            <h2>{tr("title")}</h2>
            <p className="tl_muted">{tr("subtitle")}</p>
          </div>
        </header>
        {loading ? <p className="tl_muted">{tr("loadingData")}</p> : null}
        {loadError !== undefined ? (
          <div className="tl_banner tl_error">
            {tr("loadFailed")}: {loadError}
            <div className="tl_banner_actions">
              <button type="button" className="tl_btn tl_small" onClick={() => void load()}>
                {tr("reload")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  const issues = validateDraft(draft, knownSet.size === 0 ? undefined : knownSet);
  const heatMap = new Map((heat?.entries ?? []).map((entry) => [entry.name, entry]));
  const totalCalls = (heat?.entries ?? []).reduce((sum, entry) => sum + entry.n, 0);
  const generation = snapshot.generation?.default;
  const editorScheme = editorSchemeId === null ? undefined : schemeById(draft, editorSchemeId);
  const editorStats = schemeStats(editorScheme, knownSet);
  const editorGroupedMap = groupedTools(editorScheme);

  const save = async (): Promise<void> => {
    if (saving || issues.length > 0 || !dirty) return;
    setSaving(true);
    setSaveError(undefined);
    setNotice(undefined);
    try {
      const saved = await saveConfig(revision, draft);
      setRevision(saved.revision);
      setDraft(loadDraft({ config: saved.config, revision: saved.revision }).draft);
      setDirty(false);
      setNotice({ key: "saved" });
      try {
        const snap = await fetchSnapshot();
        setSnapshot(snap);
      } catch {
        // The saved draft stays usable even when the follow-up refresh fails.
      }
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 409) {
          setSaveError({ kind: "conflict", revision: error.revision });
        } else if (error.status === 422 && error.issues.length > 0) {
          setSaveError({ kind: "issues", issues: error.issues });
        } else {
          setSaveError({ kind: "other", message: error.message });
        }
      } else {
        setSaveError({ kind: "other", message: messageOf(error) });
      }
    } finally {
      setSaving(false);
    }
  };

  const requestReload = (): void => {
    if (!dirty) {
      void load();
      return;
    }
    setConfirmState({
      titleKey: "reload",
      messageKey: "discardConfirm",
      onConfirm: () => {
        void load();
      },
    });
  };

  const createScheme = (): void => {
    const base = tr("schemeDefaultTitle", { n: draft.schemes.length + 1 });
    const added = addScheme(
      draft,
      freeTitle(
        base,
        draft.schemes.map((item) => item.title),
      ),
    );
    mark(added.config);
    setAi(undefined);
    setGroupAi(undefined);
    openEditor(added.schemeId);
  };

  function openEditor(schemeId: string): void {
    setAi((current) => (current?.targetSchemeId === schemeId ? current : undefined));
    setEditorError(undefined);
    setEditorNotice(undefined);
    setDescInvalid(new Set());
    setToolQuery("");
    setExpandedGroups(new Set());
    setGroupAi(undefined);
    setHoverGroupId(undefined);
    setHoverTool(undefined);
    setReorderHover(null);
    setPoolHover(false);
    setEditorSchemeId(schemeId);
  }

  function requestCloseEditor(): void {
    const current = draftRef.current;
    if (current === undefined || editorSchemeId === null) {
      setEditorSchemeId(null);
      return;
    }
    const scheme = schemeById(current, editorSchemeId);
    if (scheme === undefined) {
      setEditorSchemeId(null);
      return;
    }
    const missing = scheme.groups.filter((group) => (group.description ?? "").trim().length === 0);
    if (missing.length > 0) {
      setExpandedGroups((current) => {
        const next = new Set(current);
        for (const group of missing) next.add(scheme.id + ":" + group.id);
        return next;
      });
      setDescInvalid(new Set(missing.map((group) => group.id)));
      const first = missing[0];
      if (first !== undefined) {
        setEditorError(
          tr("editorDescRequired", { title: first.title.trim() || tr("groupNamePlaceholder") }),
        );
        setPendingDescFocus(first.id);
      }
      return;
    }
    setEditorSchemeId(null);
  }

  const createGroup = (): void => {
    if (editorScheme === undefined) return;
    const base = tr("groupDefaultTitle", { n: editorScheme.groups.length + 1 });
    const added = addGroup(
      draft,
      editorScheme.id,
      freeTitle(
        base,
        editorScheme.groups.map((item) => item.title),
      ),
    );
    mark(added.config);
    setExpandedGroups((current) => {
      const next = new Set(current);
      next.add(editorScheme.id + ":" + added.groupId);
      return next;
    });
    setPendingGroupFocus(added.groupId);
    setDescInvalid(new Set());
    setEditorError(undefined);
  };

  const askDeleteScheme = (scheme: ToolScheme): void => {
    const title = scheme.title.trim() || tr("unnamedScheme");
    const bound = presetOptions.filter(
      (preset) => bindingOf(draft, preset.id).schemeId === scheme.id,
    );
    setConfirmState({
      titleKey: "deleteSchemeTitle",
      messageKey: bound.length > 0 ? "deleteSchemeBound" : "deleteSchemeQuestion",
      params: {
        title,
        count: bound.length,
        presets: bound.map((preset) => preset.title).join(locale === "en" ? ", " : "、"),
      },
      onConfirm: () => {
        mark(removeScheme(draftRef.current ?? draft, scheme.id));
        setAi(undefined);
        setGroupAi(undefined);
        if (editorSchemeId === scheme.id) setEditorSchemeId(null);
      },
    });
  };

  const askDeleteGroup = (scheme: ToolScheme, group: ToolGroup): void => {
    const title = group.title.trim() || tr("groupNamePlaceholder");
    setConfirmState({
      titleKey: "deleteGroupTitle",
      messageKey: group.toolNames.length > 0 ? "deleteGroupQuestionTools" : "deleteGroupQuestion",
      params: { title, count: group.toolNames.length },
      onConfirm: () => {
        mark(removeGroup(draftRef.current ?? draft, scheme.id, group.id));
        setGroupAi(undefined);
        setExpandedGroups((current) => {
          const next = new Set(current);
          next.delete(scheme.id + ":" + group.id);
          return next;
        });
      },
    });
  };

  const organize = async (scheme: ToolScheme): Promise<void> => {
    const groupedNames = [...new Set(scheme.groups.flatMap((group) => group.toolNames))];
    const names = groupedNames.length > 0 ? groupedNames : allToolNames;
    const tools: SuggestTool[] = names.map((name) => {
      const description = toolInfo.get(name);
      return { name, ...(description === undefined ? {} : { description }) };
    });
    if (tools.length === 0) {
      setAi({ loading: false, targetSchemeId: scheme.id, error: tr("aiNoTools") });
      return;
    }
    if (ai?.loading === true) return;
    setAi({ loading: true, targetSchemeId: scheme.id });
    try {
      const existing = {
        title: scheme.title,
        ...(scheme.description === undefined ? {} : { description: scheme.description }),
        groups: scheme.groups,
      };
      const preview = await suggestScheme(tools, existing, { locale: promptLocale() });
      setAi({
        loading: false,
        targetSchemeId: scheme.id,
        preview,
        noteCount: names.length,
        noteAll: groupedNames.length === 0,
      });
    } catch (error) {
      setAi({ loading: false, targetSchemeId: scheme.id, error: aiErrorText(error) });
    }
  };

  const applyAi = (replaceExisting: boolean): void => {
    if (editorScheme === undefined) return;
    const preview = ai?.preview;
    if (preview === undefined) return;
    mark(applyGeneratedScheme(draft, editorScheme.id, preview, { replaceExisting }));
    setExpandedGroups(new Set());
    setAi(undefined);
    setEditorNotice(tr(preview.groups.length === 0 ? "aiEmptyGroups" : "aiApplied"));
  };

  const renameGroup = async (scheme: ToolScheme, group: ToolGroup): Promise<void> => {
    const tools: SuggestTool[] = group.toolNames.map((name) => {
      const description = toolInfo.get(name);
      return { name, ...(description === undefined ? {} : { description }) };
    });
    if (tools.length === 0) {
      setGroupAi({
        schemeId: scheme.id,
        groupId: group.id,
        loading: false,
        error: tr("aiNoTools"),
      });
      return;
    }
    if (groupAi?.loading === true) return;
    setGroupAi({ schemeId: scheme.id, groupId: group.id, loading: true });
    try {
      const info = await suggestGroup(tools, { locale: promptLocale() });
      const current = draftRef.current;
      if (current !== undefined) {
        const withTitle = updateGroup(current, scheme.id, group.id, { title: info.title });
        mark(
          info.description === undefined
            ? withTitle
            : updateGroup(withTitle, scheme.id, group.id, { description: info.description }),
        );
      }
      setGroupAi({ schemeId: scheme.id, groupId: group.id, loading: false });
    } catch (error) {
      setGroupAi({
        schemeId: scheme.id,
        groupId: group.id,
        loading: false,
        error: aiErrorText(error),
      });
    }
  };

  /* ---------- drag and drop ---------- */

  const endDrag = (): void => {
    dragRef.current = undefined;
    setHoverGroupId(undefined);
    setHoverTool(undefined);
    setReorderHover(null);
    setPoolHover(false);
  };

  const startDrag = (event: ReactDragEvent, payload: DragPayload): void => {
    dragRef.current = payload;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(DRAG_MIME, encodeDrag(payload));
  };

  const dropOnGroup = (
    event: ReactDragEvent,
    scheme: ToolScheme,
    groupId: string,
    append: boolean,
  ): void => {
    const payload = dragRef.current;
    if (payload === undefined) return;
    event.preventDefault();
    if (payload.kind === "tool") {
      const target = scheme.groups.find((group) => group.id === groupId);
      if (target === undefined) {
        endDrag();
        return;
      }
      if (append || target.toolNames.length === 0) {
        mark(moveTool(draft, scheme.id, payload.toolName, groupId));
      }
    } else if (payload.kind === "group" && payload.groupId !== groupId) {
      const pos = reorderHover?.groupId === groupId ? reorderHover.pos : "after";
      const ids = scheme.groups.map((group) => group.id).filter((id) => id !== payload.groupId);
      const index = ids.indexOf(groupId);
      if (index >= 0) {
        ids.splice(pos === "after" ? index + 1 : index, 0, payload.groupId);
        mark(reorderGroups(draft, scheme.id, ids));
      }
    }
    endDrag();
  };

  const dropOnToolRow = (
    event: ReactDragEvent,
    scheme: ToolScheme,
    group: ToolGroup,
    targetTool: string,
    pos: "before" | "after",
  ): void => {
    const payload = dragRef.current;
    if (payload === undefined || payload.kind !== "tool" || payload.toolName === targetTool) return;
    event.preventDefault();
    event.stopPropagation();
    const names = group.toolNames;
    let at = names.indexOf(targetTool) + (pos === "after" ? 1 : 0);
    const from = names.indexOf(payload.toolName);
    if (from >= 0 && from < at) at -= 1;
    mark(moveTool(draft, scheme.id, payload.toolName, group.id, at));
    endDrag();
  };

  const dropOnPool = (event: ReactDragEvent, scheme: ToolScheme): void => {
    const payload = dragRef.current;
    if (payload === undefined || payload.kind !== "tool") return;
    event.preventDefault();
    if (
      payload.fromGroupId !== undefined ||
      scheme.groups.some((group) => group.toolNames.includes(payload.toolName))
    ) {
      mark(moveTool(draft, scheme.id, payload.toolName, undefined));
    }
    endDrag();
  };

  const schemeTitleOf = (scheme: ToolScheme): string => scheme.title.trim() || tr("unnamedScheme");

  /* ---------- render: header ---------- */

  const renderSchemeCard = (scheme: ToolScheme) => {
    const title = schemeTitleOf(scheme);
    const stats = schemeStats(scheme, knownSet);
    const bound = presetOptions.filter(
      (preset) => bindingOf(draft, preset.id).schemeId === scheme.id,
    );
    const pct = (value: number): string =>
      stats.total > 0 ? String((value / stats.total) * 100) + "%" : "0%";
    const segments: Array<{ key: string; count: number; title: string }> = [];
    if (stats.always > 0)
      segments.push({
        key: "always",
        count: stats.always,
        title: tr("legendAlways", { count: stats.always }),
      });
    if (stats.ondemand > 0)
      segments.push({
        key: "ondemand",
        count: stats.ondemand,
        title: tr("legendOndemand", { count: stats.ondemand }),
      });
    if (stats.loose > 0)
      segments.push({
        key: "loose",
        count: stats.loose,
        title: tr("legendLoose", { count: stats.loose }),
      });
    if (stats.off > 0)
      segments.push({ key: "off", count: stats.off, title: tr("legendOff", { count: stats.off }) });
    if (stats.groupDisabled > 0)
      segments.push({
        key: "gd",
        count: stats.groupDisabled,
        title: tr("legendGroupDisabled", { count: stats.groupDisabled }),
      });
    return (
      <article
        key={scheme.id}
        className="tl_scheme_card"
        data-scheme-id={scheme.id}
        aria-label={title}
      >
        <div className="tl_scheme_head">
          <div className="tl_scheme_title_wrap">
            <h3 className="tl_scheme_title">{title}</h3>
            <p className="tl_scheme_desc">
              {scheme.description !== undefined && scheme.description.trim().length > 0
                ? scheme.description
                : tr("noDescription")}
            </p>
          </div>
          <div className="tl_card_actions">
            <button
              type="button"
              className="tl_btn tl_small"
              aria-label={tr("editSchemeAria", { title })}
              onClick={() => openEditor(scheme.id)}
            >
              {tr("edit")}
            </button>
            <button
              type="button"
              className="tl_btn tl_small tl_danger"
              onClick={() => askDeleteScheme(scheme)}
            >
              {tr("delete")}
            </button>
          </div>
        </div>
        {scheme.groups.length > 0 ? (
          <div className="tl_group_chips">
            {scheme.groups.map((group) => (
              <span
                key={group.id}
                className="tl_group_chip"
                data-loading={group.loading}
                title={tr("groupLoadingAria", {
                  title: group.title.trim() || tr("groupNamePlaceholder"),
                })}
              >
                <span className="tl_dot" />
                <span className="tl_chip_title">
                  {group.title.trim() || tr("groupNamePlaceholder")}
                </span>
                <span className="tl_chip_count">{group.toolNames.length}</span>
              </span>
            ))}
          </div>
        ) : (
          <div className="tl_hint">{tr("noGroups")}</div>
        )}
        <div
          className="tl_scheme_summary"
          title={tr("summaryTitle", { effective: stats.effective, total: stats.total })}
        >
          <div className="tl_scheme_summary_top">
            <span className="tl_eff">
              {tr("summaryEffective", { effective: stats.effective, total: stats.total })}
            </span>
            <span className="tl_eff_sub">
              {tr("summaryGrouped", { grouped: stats.grouped, total: stats.total })}
            </span>
          </div>
          <div
            className="tl_meter"
            role="img"
            aria-label={tr("summaryAria", {
              effective: stats.effective,
              inactive: stats.inactive,
              total: stats.total,
            })}
          >
            {segments.map((segment) => (
              <span
                key={segment.key}
                data-seg={segment.key}
                style={{ width: pct(segment.count) }}
                title={segment.title}
              />
            ))}
          </div>
          <div className="tl_summary_legend">
            {stats.always > 0 ? (
              <span title={loadingHint("always")}>
                <i data-seg="always" />
                {tr("legendAlways", { count: stats.always })}
              </span>
            ) : null}
            {stats.ondemand > 0 ? (
              <span title={loadingHint("ondemand")}>
                <i data-seg="ondemand" />
                {tr("legendOndemand", { count: stats.ondemand })}
              </span>
            ) : null}
            {stats.loose > 0 ? (
              <span>
                <i data-seg="loose" />
                {tr("legendLoose", { count: stats.loose })}
              </span>
            ) : null}
            {stats.off > 0 ? (
              <span title={loadingHint("off")}>
                <i data-seg="off" />
                {tr("legendOff", { count: stats.off })}
              </span>
            ) : null}
            {stats.groupDisabled > 0 ? (
              <span>
                <i data-seg="gd" />
                {tr("legendGroupDisabled", { count: stats.groupDisabled })}
              </span>
            ) : null}
            {scheme.groups.length === 0 ? <span>{tr("schemeNoGroups")}</span> : null}
          </div>
        </div>
        <div className="tl_scheme_foot">
          {bound.length > 0 ? (
            <div className="tl_preset_tags" title={tr("usedByPresetHint")}>
              {bound.map((preset) => (
                <span key={preset.id} className="tl_preset_tag">
                  {preset.title}
                </span>
              ))}
            </div>
          ) : (
            <div className="tl_preset_tags">
              <span className="tl_hint">{tr("unusedByPreset")}</span>
            </div>
          )}
        </div>
      </article>
    );
  };

  const renderGroup = (scheme: ToolScheme, group: ToolGroup) => {
    const key = scheme.id + ":" + group.id;
    const collapsed = !expandedGroups.has(key);
    const groupTitle = group.title.trim() || tr("groupNamePlaceholder");
    const invalid = descInvalid.has(group.id);
    const otherGroups = scheme.groups.filter((item) => item.id !== group.id);
    const availableForAdd = allToolNames.filter((name) => !group.toolNames.includes(name));
    const rowKeyBase = scheme.id + ":" + group.id + ":";
    return (
      <section
        key={group.id}
        className={
          "tl_group" +
          (collapsed ? " tl_collapsed" : "") +
          (hoverGroupId === group.id ? " tl_drop_target" : "") +
          (reorderHover?.groupId === group.id ? " tl_drop_" + reorderHover.pos : "")
        }
        data-group-id={group.id}
        aria-label={groupTitle}
        onDragOver={(event) => {
          const payload = dragRef.current;
          if (payload === undefined) return;
          if (payload.kind === "group") {
            if (payload.groupId === group.id) return;
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            const pos = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
            setReorderHover({ groupId: group.id, pos });
            setHoverGroupId(undefined);
            return;
          }
          event.preventDefault();
          if ((event.target as HTMLElement).closest("[data-tool-row]") !== null) return;
          setHoverGroupId(group.id);
          setHoverTool(undefined);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          if (hoverGroupId === group.id) setHoverGroupId(undefined);
          if (reorderHover?.groupId === group.id) setReorderHover(null);
        }}
        onDrop={(event) => {
          const payload = dragRef.current;
          if (
            payload?.kind === "tool" &&
            (event.target as HTMLElement).closest("[data-tool-row]") !== null
          ) {
            return;
          }
          dropOnGroup(event, scheme, group.id, true);
        }}
      >
        <div className="tl_group_head">
          <span
            className="tl_grip"
            draggable
            aria-hidden="true"
            title={tr("groupGrip")}
            onDragStart={(event) => startDrag(event, { kind: "group", groupId: group.id })}
            onDragEnd={endDrag}
          >
            ⋮⋮
          </span>
          <button
            type="button"
            className="tl_icon_btn tl_chev"
            aria-expanded={!collapsed}
            aria-label={tr(collapsed ? "groupExpand" : "groupCollapse", { title: groupTitle })}
            onClick={() => {
              setExpandedGroups((current) => {
                const next = new Set(current);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              });
            }}
          >
            {collapsed ? "▸" : "▾"}
          </button>
          <input
            className="tl_input tl_group_title"
            value={group.title}
            placeholder={tr("groupNamePlaceholder")}
            aria-label={tr("groupNameLabel")}
            onChange={(event) =>
              mark(updateGroup(draft, scheme.id, group.id, { title: event.target.value }))
            }
          />
          <div
            className="tl_seg"
            role="radiogroup"
            aria-label={tr("groupLoadingAria", { title: groupTitle })}
          >
            {(["always", "ondemand", "off"] as const).map((loading) => (
              <label key={loading} title={loadingHint(loading)}>
                <input
                  type="radio"
                  name={"tl-loading-" + scheme.id + "-" + group.id}
                  value={loading}
                  checked={group.loading === loading}
                  onChange={() => {
                    if (group.loading !== loading) {
                      mark(updateGroup(draft, scheme.id, group.id, { loading }));
                    }
                  }}
                />{" "}
                <span>{loadingLabel(loading)}</span>
              </label>
            ))}
          </div>
          <span className="tl_badge">
            {tr("groupToolCount", { count: group.toolNames.length })}
          </span>
          <div className="tl_group_actions">
            <button
              type="button"
              className="tl_btn tl_small"
              title={tr("aiDescribeGroupHint")}
              disabled={groupAi?.loading === true && groupAi.groupId === group.id}
              onClick={() => void renameGroup(scheme, group)}
            >
              {groupAi?.loading === true && groupAi.groupId === group.id
                ? tr("aiDescribeGroupLoading")
                : tr("aiDescribeGroup")}
            </button>
            <button
              type="button"
              className="tl_btn tl_small tl_danger"
              aria-label={tr("groupDeleteAria", { title: groupTitle })}
              onClick={() => askDeleteGroup(scheme, group)}
            >
              {tr("groupDelete")}
            </button>
          </div>
        </div>
        {collapsed ? null : (
          <div className="tl_group_body">
            <input
              className={"tl_input tl_group_desc" + (invalid ? " tl_invalid" : "")}
              data-group-desc={group.id}
              value={group.description ?? ""}
              placeholder={tr("groupDescriptionPlaceholder")}
              aria-label={tr("groupDescriptionLabel")}
              aria-invalid={invalid}
              onChange={(event) => {
                if (event.target.value.trim().length > 0 && descInvalid.has(group.id)) {
                  setDescInvalid((current) => {
                    const next = new Set(current);
                    next.delete(group.id);
                    return next;
                  });
                  if (editorError !== undefined) setEditorError(undefined);
                }
                mark(updateGroup(draft, scheme.id, group.id, { description: event.target.value }));
              }}
            />
            <input
              className="tl_input tl_group_desc tl_group_sections"
              data-group-sections={group.id}
              value={(group.promptSections ?? []).join(", ")}
              placeholder={tr("groupPromptSectionsPlaceholder")}
              aria-label={tr("groupPromptSectionsLabel")}
              aria-describedby={rowKeyBase + "sections-hint"}
              onChange={(event) => {
                const raw = event.target.value;
                const next = raw
                  .split(",")
                  .map((name) => name.trim())
                  .filter((name, index, all) => name.length > 0 && all.indexOf(name) === index);
                mark(updateGroup(draft, scheme.id, group.id, { promptSections: next }));
              }}
            />
            <div className="tl_hint" id={rowKeyBase + "sections-hint"}>
              {tr("groupPromptSectionsHint")}
            </div>
            {groupAi?.schemeId === scheme.id &&
            groupAi.groupId === group.id &&
            groupAi.error !== undefined ? (
              <div className="tl_banner tl_warn">{groupAi.error}</div>
            ) : null}
            <ul className="tl_tool_list">
              {group.toolNames.length === 0 ? (
                <li className="tl_empty_hint">{tr("groupToolsEmpty")}</li>
              ) : null}
              {group.toolNames.map((toolName) => {
                const disabledInGroup = (group.disabledTools ?? []).includes(toolName);
                const description = toolInfo.get(toolName);
                const stat = heatMap.get(toolName);
                const rowKey = rowKeyBase + toolName;
                const before = hoverTool?.key === rowKey && hoverTool.pos === "before";
                const after = hoverTool?.key === rowKey && hoverTool.pos === "after";
                return (
                  <li
                    key={toolName}
                    className={
                      "tl_tool" +
                      (disabledInGroup ? " tl_tool_disabled" : "") +
                      (before ? " tl_drop_before" : "") +
                      (after ? " tl_drop_after" : "")
                    }
                    data-tool-row={rowKey}
                    onDragOver={(event) => {
                      const payload = dragRef.current;
                      if (
                        payload === undefined ||
                        payload.kind !== "tool" ||
                        payload.toolName === toolName
                      )
                        return;
                      event.preventDefault();
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      const pos = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
                      setHoverTool({ key: rowKey, pos });
                      setHoverGroupId(undefined);
                    }}
                    onDrop={(event) => {
                      const payload = dragRef.current;
                      if (
                        payload === undefined ||
                        payload.kind !== "tool" ||
                        payload.toolName === toolName
                      )
                        return;
                      const rect = event.currentTarget.getBoundingClientRect();
                      const pos = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
                      dropOnToolRow(event, scheme, group, toolName, pos);
                    }}
                  >
                    <span
                      className="tl_grip"
                      draggable
                      aria-hidden="true"
                      title={tr("toolGrip")}
                      onDragStart={(event) =>
                        startDrag(event, { kind: "tool", toolName, fromGroupId: group.id })
                      }
                      onDragEnd={endDrag}
                    >
                      ⋮⋮
                    </span>
                    <div className="tl_tool_text">
                      <div className="tl_tool_head">
                        <span className="tl_tool_name">{toolName}</span>
                        <span
                          className="tl_calls"
                          title={
                            stat === undefined
                              ? undefined
                              : tr("toolCallsTitle", { n: stat.n, sessions: stat.sessions })
                          }
                        >
                          {tr("toolCalls", { n: stat?.n ?? 0 })}
                        </span>
                        {disabledInGroup ? (
                          <span className="tl_badge tl_warn">{tr("toolDisabledBadge")}</span>
                        ) : null}
                      </div>
                      <div className="tl_tool_desc">{description ?? ""}</div>
                    </div>
                    <div className="tl_tool_actions">
                      <button
                        type="button"
                        className="tl_btn tl_small"
                        onClick={() =>
                          mark(toggleGroupToolDisabled(draft, scheme.id, group.id, toolName))
                        }
                      >
                        {disabledInGroup ? tr("enableInGroup") : tr("disableInGroup")}
                      </button>
                      <button
                        type="button"
                        className="tl_btn tl_small tl_danger"
                        onClick={() => mark(moveTool(draft, scheme.id, toolName, undefined))}
                      >
                        {tr("removeFromGroup")}
                      </button>
                      <select
                        className="tl_select tl_compact"
                        aria-label={tr("moveToGroupAria", { tool: toolName })}
                        title={tr("moveToGroup")}
                        value=""
                        disabled={otherGroups.length === 0}
                        onChange={(event) => {
                          const targetId = event.target.value;
                          if (targetId.length === 0) return;
                          mark(moveTool(draft, scheme.id, toolName, targetId));
                        }}
                      >
                        <option value="">{tr("moveToGroup")}</option>
                        {otherGroups.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.title.trim() || tr("groupNamePlaceholder")}
                          </option>
                        ))}
                      </select>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="tl_add_row">
              <select
                className="tl_select tl_compact"
                aria-label={tr("addToolAria", { title: groupTitle })}
                value=""
                disabled={availableForAdd.length === 0}
                onChange={(event) => {
                  const name = event.target.value;
                  if (name.length === 0) return;
                  mark(addToolToGroup(draft, scheme.id, group.id, name));
                }}
              >
                <option value="">
                  {availableForAdd.length > 0 ? tr("addToolPlaceholder") : tr("allToolsInGroup")}
                </option>
                {availableForAdd.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </section>
    );
  };

  const renderPresetCard = (preset: PresetInfo) => {
    const binding = bindingOf(draft, preset.id);
    const bound = schemeById(draft, binding.schemeId) !== undefined;
    return (
      <li
        key={preset.id}
        className="tl_preset_card"
        data-preset-id={preset.id}
        data-bound={bound ? "true" : "false"}
      >
        <div className="tl_preset_top">
          <span className="tl_preset_name">{preset.title}</span>
        </div>
        <label className="tl_bind_label">
          <span>{tr("presetScheme")}</span>
          <select
            className="tl_select"
            aria-label={tr("presetScheme") + " · " + preset.title}
            value={binding.schemeId ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              mark(setPresetScheme(draft, preset.id, value.length === 0 ? undefined : value));
            }}
          >
            <option value="">{tr("presetSchemeUnbound")}</option>
            {draft.schemes.map((item) => (
              <option key={item.id} value={item.id}>
                {schemeTitleOf(item)}
              </option>
            ))}
          </select>
        </label>
      </li>
    );
  };

  return (
    <div className="tl_root">
      <header className="tl_head">
        <div>
          <h2>{tr("title")}</h2>
          <p className="tl_muted">{tr("subtitle")}</p>
        </div>
        <div className="tl_actions">
          {dirty ? <span className="tl_unsaved">{tr("unsaved")}</span> : null}
          <button type="button" className="tl_btn" disabled={saving} onClick={requestReload}>
            {tr("reload")}
          </button>
          <button
            type="button"
            className="tl_btn tl_primary"
            disabled={saving || !dirty || issues.length > 0}
            onClick={() => void save()}
          >
            {saving ? tr("saving") : tr("save")}
          </button>
        </div>
      </header>
      {notice !== undefined ? (
        <div className="tl_banner tl_ok">{tr(notice.key, notice.params)}</div>
      ) : null}
      {saveError !== undefined ? (
        <div className="tl_banner tl_error">
          {saveError.kind === "conflict"
            ? tr("conflict", { revision: saveError.revision ?? revision })
            : saveError.kind === "other"
              ? tr("saveFailed") + ": " + saveError.message
              : tr("issues")}
          {saveError.kind === "conflict" ? (
            <div className="tl_banner_actions">
              <button type="button" className="tl_btn tl_small" onClick={() => void load()}>
                {tr("reloadNow")}
              </button>
            </div>
          ) : null}
          {saveError.kind === "issues" ? (
            <ul className="tl_issues">
              {saveError.issues.map((issue, index) => (
                <li key={issue.path + ":" + String(index)}>{issueText(issue)}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {issues.length > 0 ? (
        <div className="tl_banner tl_warn">
          {tr("issues")}
          <ul className="tl_issues">
            {issues.map((issue, index) => (
              <li key={issue.path + ":" + String(index)}>{issueText(issue)}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="tl_layout">
        <aside className="tl_panel tl_presets_panel" aria-labelledby="tl-presets-title">
          <div className="tl_panel_head">
            <h3 id="tl-presets-title">{tr("presets")}</h3>
            <span className="tl_hint">{tr("presetsDefaultOn")}</span>
          </div>
          {presetOptions.length === 0 ? (
            <div className="tl_banner tl_warn">{tr("noPresets")}</div>
          ) : (
            <ul className="tl_preset_list">{presetOptions.map(renderPresetCard)}</ul>
          )}
          <p className="tl_panel_note">{tr("presetNote")}</p>
        </aside>
        <main className="tl_panel tl_schemes_panel" aria-labelledby="tl-schemes-title">
          <div className="tl_panel_head">
            <div className="tl_panel_title">
              <h3 id="tl-schemes-title">{tr("schemes")}</h3>
              <span className="tl_hint">{tr("schemesCount", { count: draft.schemes.length })}</span>
            </div>
            <button type="button" className="tl_btn tl_primary" onClick={createScheme}>
              {tr("newScheme")}
            </button>
          </div>
          {draft.schemes.length === 0 ? (
            <div className="tl_empty_state">
              <p>{tr("noSchemes")}</p>
              <button type="button" className="tl_btn tl_primary" onClick={createScheme}>
                {tr("newFirstScheme")}
              </button>
            </div>
          ) : (
            <div className="tl_scheme_grid">{draft.schemes.map(renderSchemeCard)}</div>
          )}
        </main>
      </div>
      <details className="tl_panel tl_heat_panel">
        <summary>
          {tr("heatTitle")}
          {heat !== undefined ? " · " + tr("heatTotal", { count: totalCalls }) : ""}
        </summary>
        <div className="tl_panel_body">
          <div className="tl_heat_bar">
            <label className="tl_field tl_inline">
              <span>{tr("heatSource")}</span>
              <select
                className="tl_select tl_compact"
                value={heatSource}
                onChange={(event) => setHeatSource(event.target.value as HeatSourceChoice)}
              >
                <option value="auto">{tr("heatSourceAuto")}</option>
                <option value="local">{tr("heatSourceLocal")}</option>
                <option value="dsh-context">{tr("heatSourceContext")}</option>
              </select>
            </label>
            <label className="tl_field tl_inline">
              <span>{tr("heatRangeLabel")}</span>
              <select
                className="tl_select tl_compact"
                value={heatRange}
                onChange={(event) => setHeatRange(event.target.value as HeatRange)}
              >
                <option value="7d">{tr("heatRange7d")}</option>
                <option value="30d">{tr("heatRange30d")}</option>
                <option value="all">{tr("heatRangeAll")}</option>
              </select>
            </label>
            <button
              type="button"
              className="tl_btn tl_small"
              aria-label={tr("heatRefreshAria")}
              disabled={heatLoading}
              onClick={() => setHeatNonce((value) => value + 1)}
            >
              {tr("heatRefresh")}
            </button>
            {generation !== undefined ? (
              <span className="tl_hint">
                {tr("aiModelLine", { provider: generation.provider, model: generation.model })}
              </span>
            ) : (
              <span className="tl_hint">{tr("generationModel")}</span>
            )}
          </div>
          {heatLoading ? <p className="tl_muted">{tr("heatLoading")}</p> : null}
          {heatError !== undefined ? <div className="tl_banner tl_warn">{heatError}</div> : null}
          {heat !== undefined && !heatLoading ? (
            <>
              <p className="tl_hint">
                {heat.source === "dsh-context" ? tr("contextStatsSource") : tr("localStatsSource")}
                {" · " + tr("heatTotal", { count: totalCalls })}
              </p>
              {heat.entries.length === 0 ? (
                <p className="tl_empty tl_muted">{tr("heatEmpty")}</p>
              ) : (
                <ul className="tl_heat_list">
                  {heat.entries.map((entry) => (
                    <li
                      key={entry.name}
                      className="tl_heat_row"
                      title={tr("toolCallsTitle", { n: entry.n, sessions: entry.sessions })}
                    >
                      <span className="tl_heat_name">{entry.name}</span>
                      <span className="tl_heat_n">{tr("calls", { n: entry.n })}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </div>
      </details>
      <dialog
        ref={editorRef}
        className="tl_editor"
        aria-label={
          editorScheme === undefined
            ? tr("edit")
            : tr("editSchemeAria", { title: schemeTitleOf(editorScheme) })
        }
        onCancel={(event) => {
          event.preventDefault();
          requestCloseEditor();
        }}
        onClick={(event) => {
          if (event.target === editorRef.current) requestCloseEditor();
        }}
        onClose={() => {
          endDrag();
          setAi(undefined);
          setGroupAi(undefined);
          setEditorError(undefined);
          setEditorNotice(undefined);
          setDescInvalid(new Set());
        }}
      >
        {editorScheme === undefined ? null : (
          <>
            <div className="tl_editor_top">
              <div className="tl_editor_meta">
                <input
                  className="tl_input tl_title_input"
                  value={editorScheme.title}
                  placeholder={tr("schemeNamePlaceholder")}
                  aria-label={tr("schemeNameLabel")}
                  onChange={(event) =>
                    mark(updateScheme(draft, editorScheme.id, { title: event.target.value }))
                  }
                />
                <input
                  className="tl_input tl_desc_input"
                  value={editorScheme.description ?? ""}
                  placeholder={tr("schemeDescPlaceholder")}
                  aria-label={tr("schemeDescLabel")}
                  onChange={(event) =>
                    mark(updateScheme(draft, editorScheme.id, { description: event.target.value }))
                  }
                />
                <div className="tl_editor_stats">
                  <span>{tr("editorGroupsCount", { count: editorScheme.groups.length })}</span>
                  <span>
                    {tr("editorGroupedCount", {
                      grouped: editorStats.grouped,
                      total: editorStats.total,
                    })}
                  </span>
                  <span>{tr("editorEffective", { count: editorStats.effective })}</span>
                </div>
                {editorError !== undefined ? (
                  <div className="tl_editor_error">{editorError}</div>
                ) : null}
                {editorNotice !== undefined ? (
                  <div className="tl_editor_notice">{editorNotice}</div>
                ) : null}
              </div>
              <div className="tl_editor_actions">
                <button
                  type="button"
                  className="tl_btn tl_accent"
                  title={tr("aiOrganizeHint")}
                  disabled={ai?.loading === true}
                  onClick={() => void organize(editorScheme)}
                >
                  {ai?.loading === true && ai.targetSchemeId === editorScheme.id
                    ? tr("aiOrganizeLoading")
                    : tr("aiOrganize")}
                </button>
                <button type="button" className="tl_btn tl_primary" onClick={requestCloseEditor}>
                  {tr("editorDone")}
                </button>
                <button
                  type="button"
                  className="tl_btn tl_icon_only"
                  aria-label={tr("editorClose")}
                  title={tr("editorClose")}
                  onClick={requestCloseEditor}
                >
                  ✕
                </button>
              </div>
            </div>
            {ai !== undefined && ai.targetSchemeId === editorScheme.id ? (
              <div className="tl_ai_preview">
                {ai.loading ? <p className="tl_muted">{tr("aiLoading")}</p> : null}
                {ai.error !== undefined ? (
                  <div className="tl_banner tl_warn">{ai.error}</div>
                ) : null}
                {ai.preview !== undefined ? (
                  <>
                    <div className="tl_ai_head">
                      <span className="tl_badge tl_badge_accent">{tr("aiPreviewTitle")}</span>
                      <span className="tl_hint">
                        {tr(ai.noteAll === true ? "aiPreviewNoteAll" : "aiPreviewNoteExisting", {
                          count: ai.noteCount ?? 0,
                        })}
                      </span>
                    </div>
                    <div className="tl_ai_groups">
                      {ai.preview.groups.map((group, index) => (
                        <span
                          key={group.title + ":" + String(index)}
                          className="tl_group_chip"
                          title={(group.description ?? "") + "\n" + group.toolNames.join(", ")}
                        >
                          <span className="tl_dot" />
                          <span className="tl_chip_title">{group.title}</span>
                          <span className="tl_chip_count">{group.toolNames.length}</span>
                        </span>
                      ))}
                    </div>
                    <div className="tl_ai_actions">
                      <button
                        type="button"
                        className="tl_btn tl_primary tl_small"
                        onClick={() => applyAi(true)}
                      >
                        {tr("aiApplyReplace")}
                      </button>
                      <button
                        type="button"
                        className="tl_btn tl_small"
                        onClick={() => applyAi(false)}
                      >
                        {tr("aiApplyAppend")}
                      </button>
                      <button
                        type="button"
                        className="tl_btn tl_small"
                        onClick={() => setAi(undefined)}
                      >
                        {tr("aiCancel")}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
            <div className="tl_editor_body">
              <section className="tl_groups_col" aria-label={tr("groups")}>
                <div className="tl_col_head">
                  <h3>{tr("groups")}</h3>
                  <div className="tl_col_actions">
                    <span className="tl_hint">
                      {tr("groupsHint", {
                        groups: editorScheme.groups.length,
                        tools: editorStats.grouped,
                      })}
                    </span>
                    <button type="button" className="tl_btn tl_small" onClick={createGroup}>
                      {tr("addGroup")}
                    </button>
                  </div>
                </div>
                {editorScheme.groups.length === 0 ? (
                  <div className="tl_empty">{tr("groupsEmptyHint")}</div>
                ) : (
                  <div className="tl_group_list">
                    {editorScheme.groups.map((group) => renderGroup(editorScheme, group))}
                  </div>
                )}
              </section>
              <aside className="tl_tools_col" aria-label={tr("allTools")}>
                <div className="tl_col_head">
                  <h3>
                    {tr("allTools")}{" "}
                    <span className="tl_count">
                      {tr("allToolsCount", {
                        filtered: allToolNames.filter((name) => {
                          const query = toolQuery.trim().toLowerCase();
                          if (query.length === 0) return true;
                          return (
                            name.toLowerCase().includes(query) ||
                            (toolInfo.get(name) ?? "").toLowerCase().includes(query)
                          );
                        }).length,
                        total: allToolNames.length,
                      })}
                    </span>
                  </h3>
                </div>
                <p className="tl_tools_note">{tr("allToolsNote")}</p>
                {poolHover ? (
                  <p className="tl_tools_note tl_warn_text">{tr("dropRemoveHint")}</p>
                ) : null}
                <input
                  className="tl_input tl_search"
                  value={toolQuery}
                  placeholder={tr("searchTools")}
                  aria-label={tr("searchTools")}
                  onChange={(event) => setToolQuery(event.target.value)}
                />
                <div
                  className={"tl_all_tools" + (poolHover ? " tl_drop_remove" : "")}
                  onDragOver={(event) => {
                    const payload = dragRef.current;
                    if (payload === undefined || payload.kind !== "tool") return;
                    event.preventDefault();
                    if (
                      payload.fromGroupId !== undefined ||
                      editorGroupedMap.has(payload.toolName)
                    ) {
                      setPoolHover(true);
                    }
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    setPoolHover(false);
                  }}
                  onDrop={(event) => dropOnPool(event, editorScheme)}
                >
                  {allToolNames
                    .filter((name) => {
                      const query = toolQuery.trim().toLowerCase();
                      if (query.length === 0) return true;
                      return (
                        name.toLowerCase().includes(query) ||
                        (toolInfo.get(name) ?? "").toLowerCase().includes(query)
                      );
                    })
                    .map((name) => {
                      const loc = editorGroupedMap.get(name);
                      const label =
                        loc === undefined
                          ? tr("toolUngrouped")
                          : loc.disabledInGroup
                            ? tr("toolDisabledBadge")
                            : loadingLabel(loc.loading);
                      const groupTitle =
                        loc === undefined
                          ? undefined
                          : editorScheme.groups
                              .find((group) => group.id === loc.groupId)
                              ?.title.trim() || tr("groupNamePlaceholder");
                      return (
                        <div
                          key={name}
                          className={
                            "tl_tool_mini" + (loc !== undefined ? " tl_tool_mini_grouped" : "")
                          }
                          draggable
                          data-tool={name}
                          title={
                            name +
                            "\n" +
                            (toolInfo.get(name) ?? "") +
                            "\n" +
                            tr("toolCalls", { n: heatMap.get(name)?.n ?? 0 }) +
                            "\n" +
                            (loc === undefined
                              ? tr("toolNotGrouped")
                              : tr("toolGroupedIn", { group: groupTitle ?? "", loading: label }))
                          }
                          onDragStart={(event) =>
                            startDrag(event, { kind: "tool", toolName: name, fromPool: true })
                          }
                          onDragEnd={endDrag}
                        >
                          <div className="tl_tool_mini_head">
                            <span className="tl_tool_name">{name}</span>
                            <span className="tl_calls">
                              {tr("calls", { n: heatMap.get(name)?.n ?? 0 })}
                            </span>
                            <span
                              className="tl_mini_state"
                              data-loading={
                                loc === undefined
                                  ? undefined
                                  : loc.disabledInGroup
                                    ? "off"
                                    : loc.loading
                              }
                            >
                              {label}
                            </span>
                          </div>
                          <div className="tl_tool_mini_desc">{toolInfo.get(name) ?? ""}</div>
                        </div>
                      );
                    })}
                  {allToolNames.length === 0 ? (
                    <div className="tl_empty_hint">{tr("noTools")}</div>
                  ) : null}
                </div>
              </aside>
            </div>
          </>
        )}
      </dialog>
      <dialog
        ref={confirmRef}
        className="tl_confirm"
        aria-label={confirmState === undefined ? tr("confirm") : tr(confirmState.titleKey)}
        onCancel={(event) => {
          event.preventDefault();
          setConfirmState(undefined);
        }}
        onClose={() => setConfirmState(undefined)}
        onClick={(event) => {
          if (event.target === confirmRef.current) setConfirmState(undefined);
        }}
      >
        {confirmState === undefined ? null : (
          <>
            <h3>{tr(confirmState.titleKey)}</h3>
            <p>{tr(confirmState.messageKey, confirmState.params)}</p>
            <div className="tl_confirm_actions">
              <button type="button" className="tl_btn" onClick={() => setConfirmState(undefined)}>
                {tr("cancel")}
              </button>
              <button
                type="button"
                className="tl_btn tl_primary tl_danger_fill"
                onClick={() => {
                  const pending = confirmState;
                  setConfirmState(undefined);
                  pending.onConfirm();
                }}
              >
                {tr("confirm")}
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
