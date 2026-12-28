/**
 * dsh-tool-lazy settings page.
 *
 * Schemes and general settings edit a draft with explicit save. Agent preset
 * scheme bindings belong to the current profile and save immediately.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { DragEvent as ReactDragEvent } from "react";
import {
  ApiError,
  fetchHeat,
  fetchSnapshot,
  saveConfig,
  savePresetBinding,
  suggestGroup,
  suggestScheme,
} from "./api.js";
import { missingToolNames } from "../schema.js";
import type { GeneratedScheme, HeatSourceChoice, Issue, SuggestTool } from "./api.js";
import type { HeatRange, HeatSummary } from "../heat.js";
import type {
  GroupLoading,
  PresetBinding,
  ToolGroup,
  ToolLazyConfig,
  ToolScheme,
} from "../schema.js";
import { MAX_DESCRIPTION, MAX_GROUP_TITLE, MAX_SCHEME_TITLE } from "../schema.js";
import { Settings, PromptSections } from "./Settings.js";
import { getActiveLocale, promptLocale, subscribeLocale, tr } from "./i18n.js";
import type { LocaleKey } from "./i18n.js";
import {
  addGroup,
  addScheme,
  addToolToGroup,
  applyGeneratedScheme,
  bindingOf,
  clearMissingTools,
  presetChoices,
  encodeDrag,
  groupedTools,
  loadDraft,
  moveTool,
  removeGroup,
  removeScheme,
  reorderGroups,
  schemeById,
  schemeStats,
  toggleGroupToolDisabled,
  updateGroup,
  updateScheme,
  validateDraft,
} from "./model.js";
import type { DraftIssue, DragPayload, PresetInfo, SnapshotData } from "./model.js";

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
  confirmKey?: LocaleKey;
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

function schemeTitleOf(scheme: ToolScheme): string {
  return scheme.title.trim() || tr("unnamedScheme");
}

interface ToolRow {
  name: string;
  description?: string;
}

export function App() {
  const locale = useSyncExternalStore(subscribeLocale, getActiveLocale, getActiveLocale);
  const [snapshot, setSnapshot] = useState<SnapshotData>();
  const [draft, setDraft] = useState<ToolLazyConfig>();
  const [presetBindings, setPresetBindings] = useState<Record<string, PresetBinding>>({});
  const [bindingSaving, setBindingSaving] = useState<Record<string, boolean>>({});
  const [bindingError, setBindingError] = useState<string>();
  const [bindingNotice, setBindingNotice] = useState<string>();
  const bindingsVersion = useRef(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [invalidLimit, setInvalidLimit] = useState<string>();
  const dirty =
    invalidLimit !== undefined ||
    (draft !== undefined && JSON.stringify(draft) !== JSON.stringify(snapshot?.config));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<SaveError>();
  const [notice, setNotice] = useState<Notice>();
  const [editorSchemeId, setEditorSchemeId] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [showErrors, setShowErrors] = useState(false);
  const [showMissingDetails, setShowMissingDetails] = useState(false);
  const [onlyLoose, setOnlyLoose] = useState(false);
  const [editorNotice, setEditorNotice] = useState<string>();
  const [toolQuery, setToolQuery] = useState("");
  const [focusTarget, setFocusTarget] = useState<{ groupId?: string; field: string }>();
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
  const editorVersion = useRef(0);
  const loadVersion = useRef(0);
  const editorStart = useRef<ToolLazyConfig | undefined>(undefined);
  draftRef.current = draft;

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setLoadError(undefined);
    try {
      const snap = await fetchSnapshot();
      if (version !== loadVersion.current) return;
      const loaded = loadDraft(snap);
      setSnapshot(snap);
      setDraft(loaded.draft);
      setPresetBindings(snap.presetBindings ?? {});
      bindingsVersion.current++;
      setBindingError(undefined);
      setBindingNotice(undefined);
      setBindingSaving({});
      setRevision(loaded.revision);
      setInvalidLimit(undefined);
      setSaveError(undefined);
      setNotice(undefined);
      setAi(undefined);
      setGroupAi(undefined);
      setEditorSchemeId(null);
      setExpandedGroups(new Set());
      setShowErrors(false);
      setEditorNotice(undefined);
    } catch (error) {
      if (version === loadVersion.current) setLoadError(messageOf(error));
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const presetOptions = useMemo(
    () => (snapshot ? presetChoices({ ...snapshot, presetBindings }) : []),
    [snapshot, presetBindings],
  );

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
    const dialog = editorRef.current;
    if (!focusTarget || !dialog?.open) return;
    const { groupId, field } = focusTarget;
    const container =
      groupId === undefined
        ? dialog
        : dialog.querySelector(`[data-group-id="${CSS.escape(groupId)}"]`);
    const node = container?.querySelector<HTMLElement>(field);
    node?.focus();
    node?.scrollIntoView({ block: "nearest" });
    if (node instanceof HTMLInputElement && field === ".tl_group_title") node.select();
    setFocusTarget(undefined);
  }, [focusTarget]);

  const mark = (next: ToolLazyConfig): void => {
    setDraft(next);
    draftRef.current = next;
    setEditorNotice(undefined);
    setNotice(undefined);
    setSaveError(undefined);
  };

  const changeBinding = async (presetId: string, schemeId: string | undefined): Promise<void> => {
    if (bindingSaving[presetId]) return;
    const expected = presetBindings[presetId]?.schemeId ?? null;
    if (expected === (schemeId ?? null)) return;
    setBindingSaving((prev) => ({ ...prev, [presetId]: true }));
    setBindingError(undefined);
    setBindingNotice(undefined);
    try {
      const saved = await savePresetBinding(presetId, schemeId, expected);
      bindingsVersion.current++;
      setPresetBindings(saved.presetBindings);
      setBindingNotice(tr(saved.applied ? "presetSaved" : "savedNotApplied"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setBindingError(tr("presetConflict"));
        try {
          const snap = await fetchSnapshot();
          setPresetBindings(snap.presetBindings ?? {});
          setSnapshot((prev) => (prev ? { ...prev, presetBindings: snap.presetBindings } : prev));
        } catch {
          // Keep prior bindings when refresh fails.
        }
      } else {
        setBindingError(tr("presetSaveFailed") + ": " + messageOf(error));
      }
    } finally {
      setBindingSaving((prev) => {
        const next = { ...prev };
        delete next[presetId];
        return next;
      });
    }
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
  const missingTools = missingToolNames(draft, knownSet);
  const missingGroups = draft.schemes.flatMap((scheme) =>
    scheme.groups
      .map((group) => ({
        schemeId: scheme.id,
        groupId: group.id,
        scheme: schemeTitleOf(scheme),
        group: group.title.trim() || tr("groupNamePlaceholder"),
        tools: group.toolNames.filter((name) => !knownSet.has(name)),
      }))
      .filter((entry) => entry.tools.length > 0),
  );
  const heatMap = new Map((heat?.entries ?? []).map((entry) => [entry.name, entry]));
  const totalCalls = (heat?.entries ?? []).reduce((sum, entry) => sum + entry.n, 0);
  const busy = saving || loading;
  const cleanupUnavailable = snapshot.knownTools === undefined || snapshot.knownTools.length === 0;
  const cleanupDisabled = busy || cleanupUnavailable;
  const requestCleanup = (scope?: {
    schemeId: string;
    groupId: string;
    toolName?: string;
  }): void => {
    if (cleanupDisabled || loading || loadError !== undefined) return;
    const selected =
      scope === undefined
        ? missingGroups
        : missingGroups.filter(
            (entry) => entry.schemeId === scope.schemeId && entry.groupId === scope.groupId,
          );
    const names = selected.flatMap((entry) =>
      scope?.toolName === undefined
        ? entry.tools
        : entry.tools.filter((name) => name === scope.toolName),
    );
    if (names.length === 0) return;
    const scheme = selected[0]?.scheme;
    const group = selected[0]?.group;
    const uniqueNames = [...new Set(names)];
    const params: Record<string, string | number> = {
      tools: uniqueNames.length,
      groups: selected.length,
      names: uniqueNames.join(locale === "en" ? ", " : "、"),
      ...(scheme === undefined ? {} : { scheme }),
      ...(group === undefined ? {} : { group }),
      ...(scope?.toolName === undefined ? {} : { tool: scope.toolName }),
    };
    setConfirmState({
      titleKey:
        scope?.toolName !== undefined
          ? "cleanupMissingToolTitle"
          : scope !== undefined
            ? "cleanupMissingGroupTitle"
            : "cleanupMissingTitle",
      messageKey:
        scope?.toolName !== undefined
          ? "cleanupMissingToolConfirm"
          : scope !== undefined
            ? "cleanupMissingGroupConfirm"
            : "cleanupMissingConfirm",
      params,
      confirmKey: "cleanupConfirm",
      onConfirm: () => {
        const current = draftRef.current;
        if (current !== undefined) mark(clearMissingTools(current, knownSet, scope));
        setShowErrors(false);
        setNotice({ key: "cleanupMissingDraft" });
      },
    });
  };
  const canSave = !busy && dirty && !issues.length && invalidLimit === undefined;
  const editorScheme = editorSchemeId === null ? undefined : schemeById(draft, editorSchemeId);
  const editorStats = schemeStats(editorScheme, knownSet);
  const editorGroupedMap = groupedTools(editorScheme);
  const editorIssues = issues.filter((issue) => issue.schemeId === editorSchemeId);
  const firstIssue = showErrors ? editorIssues[0] : undefined;
  const query = toolQuery.trim().toLowerCase();
  const visibleTools = editorScheme
    ? allToolNames.filter(
        (name) =>
          (!onlyLoose || !editorGroupedMap.has(name)) &&
          (!query ||
            name.toLowerCase().includes(query) ||
            (toolInfo.get(name) ?? "").toLowerCase().includes(query)),
      )
    : [];
  const groupNames = new Map(
    editorScheme?.groups.map((g) => [g.id, g.title.trim() || tr("groupNamePlaceholder")]),
  );
  const canAppend = ai?.preview?.groups.some((group) =>
    group.toolNames.some((name) => !editorGroupedMap.has(name)),
  );

  const save = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(undefined);
    setNotice(undefined);
    const bindingVersionBeforeSave = bindingsVersion.current;
    try {
      const { applied, ...saved } = await saveConfig(revision, draft);
      setRevision(saved.revision);
      setDraft(loadDraft(saved).draft);
      setSnapshot({ ...snapshot, ...saved });
      setNotice({ key: applied ? "saved" : "savedNotApplied" });
      try {
        const snap = await fetchSnapshot();
        if (bindingVersionBeforeSave === bindingsVersion.current) {
          setPresetBindings(snap.presetBindings ?? {});
          setSnapshot({ ...snap, ...saved });
        }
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
    if (busy) return;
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

  function openEditor(schemeId: string, groupId?: string): void {
    editorVersion.current++;
    editorStart.current = draft;
    setAi(undefined);
    setShowErrors(false);
    setOnlyLoose(false);
    setEditorNotice(undefined);
    setToolQuery("");
    setExpandedGroups(new Set(groupId === undefined ? [] : [schemeId + ":" + groupId]));
    if (groupId !== undefined) setFocusTarget({ groupId, field: ".tl_group_title" });
    setGroupAi(undefined);
    setHoverGroupId(undefined);
    setHoverTool(undefined);
    setReorderHover(null);
    setPoolHover(false);
    setEditorSchemeId(schemeId);
  }

  function revealIssue(issue: DraftIssue): void {
    if (!issue.schemeId) return;
    if (editorSchemeId !== issue.schemeId) openEditor(issue.schemeId, issue.groupId);
    else if (issue.groupId) {
      const key = issue.schemeId + ":" + issue.groupId;
      setExpandedGroups((current) => new Set(current).add(key));
    }
    setShowErrors(true);
    const field = !issue.groupId
      ? ".tl_title_input"
      : issue.path.endsWith(".description")
        ? ".tl_group_desc"
        : issue.message === "group has no tools"
          ? ".tl_add_row select"
          : ".tl_group_title";
    setFocusTarget({ groupId: issue.groupId, field });
  }

  function finishEditor(): void {
    if (editorIssues.length) {
      revealIssue(editorIssues[0]);
      return;
    }
    editorVersion.current++;
    setEditorSchemeId(null);
  }

  function cancelEditor(): void {
    const start = editorStart.current;
    const close = () => {
      editorVersion.current++;
      if (start) mark(start);
      setEditorSchemeId(null);
    };
    if (JSON.stringify(start) === JSON.stringify(draft)) close();
    else
      setConfirmState({
        titleKey: "discardEdit",
        messageKey: "discardEditConfirm",
        onConfirm: close,
      });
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
    setFocusTarget({ groupId: added.groupId, field: ".tl_group_title" });
  };

  const askDeleteScheme = (scheme: ToolScheme): void => {
    const title = scheme.title.trim() || tr("unnamedScheme");
    const bound = presetOptions.filter(
      (preset) => bindingOf(presetBindings, preset.id).schemeId === scheme.id,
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
    const version = editorVersion.current;
    setAi({ loading: true, targetSchemeId: scheme.id });
    try {
      const existing = {
        title: scheme.title,
        ...(scheme.description === undefined ? {} : { description: scheme.description }),
        groups: scheme.groups,
      };
      const preview = await suggestScheme(tools, existing, { locale: promptLocale() });
      if (version !== editorVersion.current) return;
      setAi({
        loading: false,
        targetSchemeId: scheme.id,
        preview,
        noteCount: names.length,
        noteAll: groupedNames.length === 0,
      });
    } catch (error) {
      if (version !== editorVersion.current) return;
      setAi({ loading: false, targetSchemeId: scheme.id, error: aiErrorText(error) });
    }
  };

  const applyAi = (replaceExisting: boolean): void => {
    if (editorScheme === undefined) return;
    const preview = ai?.preview;
    if (preview === undefined) return;
    const next = applyGeneratedScheme(draft, editorScheme.id, preview, { replaceExisting });
    if (next === draft) {
      setEditorNotice(tr("aiEmptyGroups"));
      return;
    }
    const apply = () => {
      editorVersion.current++;
      mark(next);
      setExpandedGroups(new Set());
      setAi(undefined);
      setGroupAi(undefined);
      setEditorNotice(tr("aiApplied"));
    };
    if (replaceExisting && editorScheme.groups.length) {
      setConfirmState({
        titleKey: "aiApplyReplace",
        messageKey: "replaceConfirm",
        onConfirm: apply,
      });
    } else apply();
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
    const version = editorVersion.current;
    setGroupAi({ schemeId: scheme.id, groupId: group.id, loading: true });
    try {
      const info = await suggestGroup(tools, { locale: promptLocale() });
      if (editorVersion.current !== version) return;
      const current = draftRef.current;
      const latest =
        current && schemeById(current, scheme.id)?.groups.find((g) => g.id === group.id);
      if (current && latest && JSON.stringify(latest) === JSON.stringify(group)) {
        mark(updateGroup(current, scheme.id, group.id, info));
      } else if (latest) setEditorNotice(tr("aiSkipped"));
      setGroupAi({ schemeId: scheme.id, groupId: group.id, loading: false });
    } catch (error) {
      if (editorVersion.current !== version) return;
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

  /* ---------- render: header ---------- */

  const renderSchemeCard = (scheme: ToolScheme) => {
    const title = schemeTitleOf(scheme);
    const stats = schemeStats(scheme, knownSet);
    const bound = presetOptions.filter(
      (preset) => bindingOf(presetBindings, preset.id).schemeId === scheme.id,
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
            {scheme.description?.trim() ? (
              <p className="tl_scheme_desc">{scheme.description}</p>
            ) : null}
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
              aria-label={tr("delete") + " " + title}
              onClick={() => askDeleteScheme(scheme)}
            >
              {tr("delete")}
            </button>
          </div>
        </div>
        {scheme.groups.length > 0 ? (
          <div className="tl_group_chips">
            {scheme.groups.map((group) => (
              <button
                type="button"
                onClick={() => openEditor(scheme.id, group.id)}
                key={group.id}
                className="tl_group_chip"
                data-loading={group.loading}
                title={loadingHint(group.loading)}
                aria-label={tr("editGroup", {
                  title: group.title,
                  mode: loadingLabel(group.loading),
                })}
              >
                <span className="tl_dot" />
                <span className="tl_chip_title">
                  {group.title.trim() || tr("groupNamePlaceholder")}
                </span>
                <span className="tl_chip_count">{group.toolNames.length}</span>
              </button>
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
            {segments.map((segment) => (
              <span
                key={segment.key}
                title={
                  segment.key === "always" || segment.key === "ondemand" || segment.key === "off"
                    ? loadingHint(segment.key)
                    : undefined
                }
              >
                <i data-seg={segment.key} />
                {segment.title}
              </span>
            ))}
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
    const groupIssues = showErrors
      ? editorIssues.filter((issue) => issue.groupId === group.id)
      : [];
    const invalid = groupIssues.some((issue) => issue.path.endsWith(".description"));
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
            maxLength={MAX_GROUP_TITLE}
            aria-invalid={groupIssues.some((issue) => issue.path.endsWith(".title"))}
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
              disabled={groupAi?.loading === true || !group.toolNames.length}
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
            <label className="tl_field">
              <span>{tr("groupDescriptionPlaceholder")}</span>
              <input
                className={"tl_input tl_group_desc" + (invalid ? " tl_invalid" : "")}
                required
                maxLength={MAX_DESCRIPTION}
                data-group-desc={group.id}
                value={group.description ?? ""}
                placeholder={tr("groupDescriptionPlaceholder")}
                aria-label={tr("groupDescriptionLabel")}
                aria-invalid={invalid}
                onChange={(event) => {
                  mark(
                    updateGroup(draft, scheme.id, group.id, { description: event.target.value }),
                  );
                }}
              />
            </label>
            <PromptSections
              group={group}
              onChange={(promptSections) =>
                mark(updateGroup(draft, scheme.id, group.id, { promptSections }))
              }
            />
            {groupIssues.length ? (
              <div className="tl_editor_error">{groupIssues.map(issueText).join(" · ")}</div>
            ) : null}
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
                const unavailable = !knownSet.has(toolName);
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
                      (unavailable ? " tl_tool_unavailable" : "") +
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
                        {unavailable ? (
                          <span className="tl_badge tl_warn">{tr("toolUnavailableBadge")}</span>
                        ) : null}
                      </div>
                      <div className="tl_tool_desc">{description ?? ""}</div>
                    </div>
                    <div className="tl_tool_actions">
                      {!unavailable ? (
                        <button
                          type="button"
                          className="tl_btn tl_small"
                          aria-label={
                            tr(disabledInGroup ? "enableInGroup" : "disableInGroup") +
                            " " +
                            toolName
                          }
                          onClick={() =>
                            mark(toggleGroupToolDisabled(draft, scheme.id, group.id, toolName))
                          }
                        >
                          {disabledInGroup ? tr("enableInGroup") : tr("disableInGroup")}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="tl_btn tl_small tl_danger"
                        aria-label={tr("removeFromGroup") + " " + toolName}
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
                    {editorGroupedMap.has(name)
                      ? " — " +
                        tr("moveFrom", {
                          title: groupNames.get(editorGroupedMap.get(name)?.groupId ?? "") ?? "",
                        })
                      : ""}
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
    const binding = bindingOf(presetBindings, preset.id);
    const bound = schemeById(snapshot.config, binding.schemeId) !== undefined;
    const savingThis = bindingSaving[preset.id] === true;
    return (
      <li
        key={preset.id}
        className="tl_preset_card"
        data-preset-id={preset.id}
        data-bound={bound ? "true" : "false"}
      >
        <div className="tl_preset_top">
          <span className="tl_preset_name">{preset.title}</span>
          {bound && binding.schemeId ? (
            <button
              className="tl_text_btn"
              type="button"
              aria-label={tr("editSchemeAria", { title: preset.title })}
              onClick={() => {
                if (binding.schemeId) openEditor(binding.schemeId);
              }}
            >
              {tr("edit")}
            </button>
          ) : null}
        </div>
        <label className="tl_bind_label">
          <select
            className="tl_select"
            aria-label={tr("presetScheme") + " · " + preset.title}
            value={binding.schemeId ?? ""}
            disabled={savingThis}
            onChange={(event) => {
              const value = event.target.value;
              void changeBinding(preset.id, value.length === 0 ? undefined : value);
            }}
          >
            <option value="">{tr("presetSchemeUnbound")}</option>
            {!bound && binding.schemeId ? (
              <option value={binding.schemeId}>
                {tr("presetSchemeMissingOption", { id: binding.schemeId })}
              </option>
            ) : null}
            {snapshot.config.schemes.map((item) => (
              <option key={item.id} value={item.id}>
                {schemeTitleOf(item)}
              </option>
            ))}
          </select>
        </label>
        {savingThis ? <span className="tl_hint">{tr("presetSaving")}</span> : null}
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
          <span role="status" className={dirty && notice === undefined ? "tl_unsaved" : "tl_hint"}>
            {loading
              ? tr("loadingData")
              : notice !== undefined
                ? tr(notice.key, notice.params)
                : dirty
                  ? tr("unsaved")
                  : ""}
          </span>
          <button type="button" className="tl_btn" disabled={busy} onClick={requestReload}>
            {tr("reload")}
          </button>
        </div>
      </header>
      {loadError ? (
        <div role="alert" className="tl_banner tl_error">
          {tr("loadFailed")}: {loadError}
        </div>
      ) : null}
      {bindingError !== undefined ? (
        <div role="alert" className="tl_banner tl_error">
          {bindingError}
        </div>
      ) : null}
      {bindingNotice !== undefined && bindingError === undefined ? (
        <div role="status" className="tl_hint">
          {bindingNotice}
        </div>
      ) : null}
      {saveError !== undefined ? (
        <div role="alert" className="tl_banner tl_error">
          {saveError.kind === "conflict"
            ? tr("conflict", { revision: saveError.revision ?? revision })
            : saveError.kind === "other"
              ? tr("saveFailed") + ": " + saveError.message
              : tr("issues")}
          {saveError.kind === "conflict" ? (
            <div className="tl_banner_actions">
              <button
                type="button"
                className="tl_btn tl_small"
                disabled={busy}
                onClick={requestReload}
              >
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
            {issues.map((issue, index) => {
              const scheme = schemeById(draft, issue.schemeId);
              const group = scheme?.groups.find((item) => item.id === issue.groupId);
              return (
                <li key={issue.path + ":" + String(index)}>
                  {scheme ? (
                    <button
                      type="button"
                      className="tl_text_btn"
                      disabled={busy}
                      onClick={() => revealIssue(issue)}
                    >
                      {schemeTitleOf(scheme)}
                      {group
                        ? " / " + (group.title.trim() || tr("groupNamePlaceholder"))
                        : ""}:{" "}
                      {issueText(issue)}
                    </button>
                  ) : (
                    issue.path.replace(/^preset:/, "") + ": " + issueText(issue)
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {!loading && loadError === undefined && missingTools.length > 0 ? (
        <section
          className="tl_banner tl_warn"
          aria-label={tr("missingToolsTitle", { count: missingTools.length })}
        >
          <h3>{tr("missingToolsTitle", { count: missingTools.length })}</h3>
          <p>{tr("missingToolsHint")}</p>
          <div className="tl_banner_actions">
            <button
              type="button"
              className="tl_btn tl_small"
              aria-expanded={showMissingDetails}
              aria-controls="tl-missing-tools"
              onClick={() => setShowMissingDetails((value) => !value)}
            >
              {showMissingDetails
                ? tr("missingToolsCollapse")
                : tr("missingToolsDetails", { count: missingGroups.length })}
            </button>
            <button
              type="button"
              className="tl_btn tl_small tl_danger"
              disabled={cleanupDisabled}
              title={cleanupUnavailable ? tr("missingToolsUnavailable") : undefined}
              onClick={() => requestCleanup()}
            >
              {tr("cleanupMissing")}
            </button>
          </div>
          {showMissingDetails ? (
            <div id="tl-missing-tools" className="tl_missing_list">
              {missingGroups.map((entry) => (
                <div key={entry.schemeId + ":" + entry.groupId} className="tl_missing_group">
                  <div className="tl_missing_head">
                    <h4>
                      {entry.scheme} / {entry.group}
                    </h4>
                    <button
                      type="button"
                      className="tl_text_btn tl_danger_text"
                      disabled={cleanupDisabled}
                      aria-label={tr("cleanupMissingGroupAria", {
                        scheme: entry.scheme,
                        group: entry.group,
                        count: entry.tools.length,
                      })}
                      onClick={() =>
                        requestCleanup({
                          schemeId: entry.schemeId,
                          groupId: entry.groupId,
                        })
                      }
                    >
                      {tr("cleanupMissingGroup", { count: entry.tools.length })}
                    </button>
                  </div>
                  <ul className="tl_missing_names">
                    {entry.tools.map((name) => (
                      <li key={name} className="tl_missing_item">
                        <code>{name}</code>
                        <button
                          type="button"
                          className="tl_text_btn tl_danger_text"
                          disabled={cleanupDisabled}
                          aria-label={tr("cleanupMissingToolAria", {
                            tool: name,
                            scheme: entry.scheme,
                            group: entry.group,
                          })}
                          onClick={() =>
                            requestCleanup({
                              schemeId: entry.schemeId,
                              groupId: entry.groupId,
                              toolName: name,
                            })
                          }
                        >
                          {tr("cleanupMissingTool")}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
      <fieldset className="tl_workspace" disabled={busy}>
        <div className="tl_layout">
          <aside className="tl_panel tl_presets_panel" aria-labelledby="tl-presets-title">
            <div className="tl_panel_head">
              <h3 id="tl-presets-title">{tr("presets")}</h3>
              <span className="tl_hint">
                {tr("boundCount", {
                  count: presetOptions.filter((p) =>
                    schemeById(snapshot.config, bindingOf(presetBindings, p.id).schemeId),
                  ).length,
                  total: presetOptions.length,
                })}
              </span>
            </div>
            {presetOptions.length === 0 ? (
              <div className="tl_banner tl_warn">{tr("noPresets")}</div>
            ) : (
              <ul className="tl_preset_list">{presetOptions.map(renderPresetCard)}</ul>
            )}
          </aside>
          <main className="tl_panel tl_schemes_panel" aria-labelledby="tl-schemes-title">
            <div className="tl_panel_head">
              <div className="tl_panel_title">
                <h3 id="tl-schemes-title">{tr("schemes")}</h3>
                <span className="tl_scheme_info" tabIndex={0} aria-label={tr("schemesSharedHint")}>
                  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                    <circle
                      cx="8"
                      cy="8"
                      r="7"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.4"
                    />
                    <path
                      d="M8 7.2v4M8 4.6h.01"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                  <span role="tooltip" className="tl_scheme_info_tip">
                    {tr("schemesSharedHint")}
                  </span>
                </span>
                <span className="tl_hint">
                  {tr("schemesCount", { count: draft.schemes.length })}
                </span>
              </div>
              <div className="tl_schemes_actions">
                {draft.schemes.length ? (
                  <button type="button" className="tl_btn" onClick={createScheme}>
                    {tr("newScheme")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="tl_btn tl_primary"
                  disabled={!canSave}
                  onClick={() => void save()}
                >
                  {saving ? tr("saving") : tr("save")}
                </button>
              </div>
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
        <Settings
          draft={draft}
          defaults={snapshot.generation}
          invalidLimit={invalidLimit}
          onInvalidLimit={setInvalidLimit}
          onChange={mark}
        />
      </fieldset>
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
          cancelEditor();
        }}
        onClick={(event) => {
          if (event.target === editorRef.current) cancelEditor();
        }}
        onClose={() => {
          endDrag();
          setAi(undefined);
          setGroupAi(undefined);
          setEditorNotice(undefined);
        }}
      >
        {editorScheme === undefined ? null : (
          <>
            <div className="tl_editor_top">
              <div className="tl_editor_meta">
                <input
                  className="tl_input tl_title_input"
                  maxLength={MAX_SCHEME_TITLE}
                  aria-invalid={showErrors && editorIssues.some((issue) => !issue.groupId)}
                  value={editorScheme.title}
                  placeholder={tr("schemeNamePlaceholder")}
                  aria-label={tr("schemeNameLabel")}
                  onChange={(event) =>
                    mark(updateScheme(draft, editorScheme.id, { title: event.target.value }))
                  }
                />
                <input
                  className="tl_input tl_desc_input"
                  maxLength={MAX_DESCRIPTION}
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
                {firstIssue ? (
                  <button
                    type="button"
                    className="tl_text_btn tl_editor_error"
                    onClick={() => revealIssue(firstIssue)}
                  >
                    {firstIssue.groupId ? groupNames.get(firstIssue.groupId) + ": " : ""}
                    {issueText(firstIssue)}
                  </button>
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
                <button type="button" className="tl_btn" onClick={cancelEditor}>
                  {tr("cancel")}
                </button>
                <button type="button" className="tl_btn tl_primary" onClick={finishEditor}>
                  {tr("editorDone")}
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
                        disabled={!ai.preview.groups.some((g) => g.toolNames.length)}
                        onClick={() => applyAi(true)}
                      >
                        {tr("aiApplyReplace")}
                      </button>
                      <button
                        type="button"
                        className="tl_btn tl_small"
                        disabled={!canAppend}
                        title={!canAppend ? tr("nothingToAppend") : undefined}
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
                    {editorScheme.groups.length ? (
                      <button
                        type="button"
                        className="tl_text_btn"
                        onClick={() =>
                          setExpandedGroups(
                            expandedGroups.size
                              ? new Set()
                              : new Set(
                                  editorScheme.groups.map((g) => editorScheme.id + ":" + g.id),
                                ),
                          )
                        }
                      >
                        {tr(expandedGroups.size ? "collapseAll" : "expandAll")}
                      </button>
                    ) : null}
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
                        filtered: visibleTools.length,
                        total: allToolNames.length,
                      })}
                    </span>
                  </h3>
                  <label className="tl_filter">
                    <input
                      type="checkbox"
                      checked={onlyLoose}
                      onChange={(event) => setOnlyLoose(event.target.checked)}
                    />
                    {tr("onlyLoose")}
                  </label>
                </div>
                <p className="tl_tools_note">{tr("allToolsNote")}</p>
                {poolHover ? (
                  <p className="tl_tools_note tl_warn_text">{tr("dropRemoveHint")}</p>
                ) : null}
                <input
                  type="search"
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
                  {visibleTools.map((name) => {
                    const loc = editorGroupedMap.get(name);
                    const label =
                      loc === undefined
                        ? tr("toolUngrouped")
                        : loc.disabledInGroup
                          ? tr("toolDisabledBadge")
                          : loadingLabel(loc.loading);
                    const groupTitle = loc && groupNames.get(loc.groupId);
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
                        {editorScheme.groups.length ? (
                          <select
                            draggable={false}
                            className="tl_select tl_compact tl_assign"
                            aria-label={tr("assignTool", { tool: name })}
                            value={loc?.groupId ?? ""}
                            onChange={(e) =>
                              mark(
                                moveTool(draft, editorScheme.id, name, e.target.value || undefined),
                              )
                            }
                          >
                            <option value="">
                              {loc ? tr("removeFromGroup") : tr("moveToGroup")}
                            </option>
                            {editorScheme.groups.map((group) => (
                              <option key={group.id} value={group.id}>
                                {groupNames.get(group.id)}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </div>
                    );
                  })}
                  {!visibleTools.length ? (
                    <div className="tl_empty_hint" role="status">
                      {tr(allToolNames.length ? "noMatches" : "noTools")}
                    </div>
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
        aria-label={
          confirmState === undefined
            ? tr("confirm")
            : tr(confirmState.titleKey, confirmState.params)
        }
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
            <h3>{tr(confirmState.titleKey, confirmState.params)}</h3>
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
                {tr(confirmState.confirmKey ?? "confirm")}
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
