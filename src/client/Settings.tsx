import { useEffect, useId, useState } from "react";
import { defaultPromptSectionsFor, MAX_PROMPT_SECTION_NAME } from "../schema.js";
import type { ToolGroup, ToolLazyConfig } from "../schema.js";
import { tr } from "./i18n.js";
import { parsePromptSections, updateGeneration, updateRetention } from "./model.js";
import type { SnapshotData } from "./model.js";

interface SettingsProps {
  draft: ToolLazyConfig;
  defaults: SnapshotData["generation"];
  invalidLimit?: string;
  onInvalidLimit: (raw?: string) => void;
  onChange: (next: ToolLazyConfig) => void;
}

function SettingHelp({ id, label, text }: { id: string; label: string; text: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [open]);

  return (
    <span
      className="tl_setting_help"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={tr("settingHelp", { label })}
        aria-controls={id}
        aria-expanded={open}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path
            d="M8 7.2v4M8 4.6h.01"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <span id={id} className="tl_setting_tip" role="tooltip" hidden={!open}>
        {text}
      </span>
    </span>
  );
}

export function Settings({
  draft,
  defaults,
  invalidLimit,
  onInvalidLimit,
  onChange,
}: SettingsProps) {
  const id = useId();
  const { generation, keepAfterCompaction: limit } = draft.settings;
  const host = defaults?.default;
  const incomplete = generation !== undefined && !(generation.provider && generation.model);
  const fields = [
    ["provider", 120],
    ["model", 160],
    ["reasoningEffort", 80],
  ] as const;
  return (
    <section className="tl_panel tl_settings" aria-labelledby={id + "-title"}>
      <div className="tl_panel_head">
        <h3 id={id + "-title"}>{tr("settingsTitle")}</h3>
      </div>
      <div className="tl_panel_body">
        <div className="tl_model_row" role="group" aria-labelledby={id + "-ai"}>
          <div className="tl_model_header">
            <div className="tl_setting_caption">
              <span id={id + "-ai"}>{tr("aiModel")}</span>
              <SettingHelp id={id + "-model"} label={tr("aiModel")} text={tr("modelHint")} />
            </div>
            <button
              type="button"
              className="tl_btn tl_small"
              disabled={!generation}
              onClick={() => {
                const settings = { ...draft.settings };
                delete settings.generation;
                onChange({ ...draft, settings });
              }}
            >
              {tr("resetModel")}
            </button>
          </div>
          <div className="tl_model_controls">
            {fields.map(([field, max]) => (
              <label key={field} className="tl_model_field">
                <span>{tr(field)}</span>
                <input
                  className="tl_input"
                  value={generation?.[field] ?? ""}
                  maxLength={max}
                  spellCheck={false}
                  placeholder={
                    field === "reasoningEffort"
                      ? tr("optional")
                      : (host?.[field] ?? tr("hostDefault"))
                  }
                  aria-describedby={incomplete ? `${id}-model ${id}-warning` : id + "-model"}
                  onChange={(event) => onChange(updateGeneration(draft, field, event.target.value))}
                />
              </label>
            ))}
          </div>
        </div>
        {incomplete ? (
          <strong id={id + "-warning"} role="status" className="tl_warn_text">
            {tr("incompleteModel")}
          </strong>
        ) : null}
        <div className="tl_context_row">
          <div className="tl_retention">
            <div className="tl_setting_caption">
              <label htmlFor={id + "-count"}>{tr("keepLabel")}</label>
              <SettingHelp id={id + "-limit"} label={tr("keepLabel")} text={tr("keepHint")} />
            </div>
            <input
              id={id + "-count"}
              className="tl_input"
              inputMode="numeric"
              placeholder={tr("keepAll")}
              value={invalidLimit ?? limit ?? ""}
              aria-invalid={invalidLimit !== undefined}
              aria-describedby={
                invalidLimit !== undefined ? `${id}-limit ${id}-error` : id + "-limit"
              }
              onChange={(event) => {
                const raw = event.target.value;
                const next = updateRetention(draft, raw);
                onInvalidLimit(next ? undefined : raw);
                if (next) onChange(next);
              }}
            />
          </div>
          <div className="tl_setting_caption">
            <label className="tl_field tl_inline tl_sdk_toggle" htmlFor={id + "-sdk"}>
              <input
                type="checkbox"
                id={id + "-sdk"}
                role="switch"
                aria-describedby={id + "-sdk-help"}
                checked={draft.settings.incrementalSdk !== false}
                onChange={(event) => {
                  const settings = { ...draft.settings, incrementalSdk: event.target.checked };
                  onChange({ ...draft, settings });
                }}
              />
              <span>{tr("incrementalSdk")}</span>
            </label>
            <SettingHelp
              id={id + "-sdk-help"}
              label={tr("incrementalSdk")}
              text={tr("incrementalSdkHint")}
            />
          </div>
        </div>
        {invalidLimit !== undefined ? (
          <strong id={id + "-error"} role="alert" className="tl_editor_error">
            {tr("invalidLimit")}
          </strong>
        ) : null}
      </div>
    </section>
  );
}

/** 保留尚未输完的分隔符，不能每次渲染都用解析后的数组重建输入值。 */
export function PromptSections({
  group,
  onChange,
}: {
  group: ToolGroup;
  onChange: (sections?: string[]) => void;
}) {
  const id = useId();
  const [raw, setRaw] = useState((group.promptSections ?? []).join(", "));
  const [custom, setCustom] = useState(Boolean(group.promptSections?.length));
  const mode = custom ? "custom" : group.promptSections === undefined ? "auto" : "none";
  const defaults = defaultPromptSectionsFor(group.toolNames);
  const parsed = parsePromptSections(raw);
  return (
    <div className="tl_sections">
      <label className="tl_field tl_inline">
        <span>{tr("groupPromptSectionsLabel")}</span>
        <select
          className="tl_select tl_compact"
          value={mode}
          onChange={(event) => {
            const next = event.target.value;
            setCustom(next === "custom");
            onChange(next === "auto" ? undefined : next === "none" ? [] : parsed);
          }}
        >
          <option value="auto">{tr("sectionsAuto")}</option>
          <option value="none">{tr("sectionsNone")}</option>
          <option value="custom">{tr("sectionsCustom")}</option>
        </select>
      </label>
      {custom ? (
        <>
          <input
            className="tl_input"
            value={raw}
            spellCheck={false}
            data-group-sections={group.id}
            aria-label={tr("sectionsCustom")}
            aria-describedby={id}
            placeholder={tr("groupPromptSectionsPlaceholder")}
            onChange={(event) => {
              setRaw(event.target.value);
              onChange(parsePromptSections(event.target.value));
            }}
          />
          <span id={id} className="tl_hint">
            {parsed.some((name) => name.length > MAX_PROMPT_SECTION_NAME)
              ? tr("sectionsLong", { max: MAX_PROMPT_SECTION_NAME })
              : tr("groupPromptSectionsHint")}
          </span>
        </>
      ) : mode === "auto" ? (
        <span className="tl_hint">{defaults.join(", ") || tr("noSectionMatch")}</span>
      ) : null}
    </div>
  );
}
