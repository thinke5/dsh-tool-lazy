import { useId, useState } from "react";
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
  const override = generation?.provider && generation.model ? generation : undefined;
  const selected = override ?? host;
  const incomplete = generation !== undefined && !override;
  const summary = selected ? `${selected.provider} / ${selected.model}` : tr("generationModel");
  const fields = [
    ["provider", 120],
    ["model", 160],
    ["reasoningEffort", 80],
  ] as const;
  return (
    <details className="tl_panel tl_settings">
      <summary>
        {tr("settingsTitle")}{" "}
        <span className="tl_hint">
          {summary} ·{" "}
          {invalidLimit !== undefined
            ? tr("invalidLimit")
            : limit === undefined
              ? tr("keepAll")
              : tr("keepCount", { count: limit })}
        </span>
      </summary>
      <div className="tl_panel_body">
        <div className="tl_settings_grid">
          {fields.map(([field, max]) => (
            <label key={field} className="tl_field">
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
                aria-describedby={id + "-model"}
                onChange={(event) => onChange(updateGeneration(draft, field, event.target.value))}
              />
            </label>
          ))}
          <label className="tl_field">
            <span>{tr("keepLabel")}</span>
            <input
              className="tl_input"
              inputMode="numeric"
              placeholder={tr("keepAll")}
              value={invalidLimit ?? limit ?? ""}
              aria-invalid={invalidLimit !== undefined}
              aria-describedby={id + "-limit"}
              onChange={(event) => {
                const raw = event.target.value;
                const next = updateRetention(draft, raw);
                onInvalidLimit(next ? undefined : raw);
                if (next) onChange(next);
              }}
            />
          </label>
        </div>
        <div className="tl_settings_help">
          <div id={id + "-model"} className="tl_hint">
            {tr("modelHint")}{" "}
            {incomplete ? (
              <strong role="status" className="tl_warn_text">
                {tr("incompleteModel")}
              </strong>
            ) : null}
          </div>
          <div id={id + "-limit"} className="tl_hint">
            {invalidLimit !== undefined ? (
              <strong role="alert" className="tl_editor_error">
                {tr("invalidLimit")}{" "}
              </strong>
            ) : null}
            {tr("keepHint")}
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
      </div>
    </details>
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
