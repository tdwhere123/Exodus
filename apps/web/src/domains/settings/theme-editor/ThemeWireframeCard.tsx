import { useGT } from "gt-react";
import type { CSSProperties } from "react";

import { deriveExodusThemeTokens, type CustomExodusTheme } from "~/appearance/themeEngine";
import { Check, PencilSimple, Trash } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { resolveExodusThemeAttributes, type ExodusThemeId } from "~/ui/theme";
import "../settings.css";

const mix = (token: string, pct: number) => `color-mix(in srgb, ${token} ${pct}%, transparent)`;
const COL = "absolute flex flex-col box-border";
const BAR = "block rounded-(--ex-radius-inline)";

interface ThemeWireframePreviewProps {
  readonly presetId?: ExodusThemeId | undefined;
  readonly customTheme?: CustomExodusTheme | undefined;
  readonly compact?: boolean;
}

export function ThemeWireframePreview({
  presetId,
  customTheme,
  compact = false,
}: ThemeWireframePreviewProps) {
  const attrs = presetId ? resolveExodusThemeAttributes(presetId) : undefined;
  const style = customTheme ? (deriveExodusThemeTokens(customTheme) as CSSProperties) : undefined;

  return (
    <span
      {...attrs}
      data-ex-theme-preview=""
      data-slot="settings-theme-swatch"
      data-compact={compact ? "" : undefined}
      style={style}
      className="relative block aspect-16/10 w-full overflow-hidden rounded-(--ex-radius-control) border-0 bg-(--ex-canvas) data-[compact]:aspect-22/9"
      aria-hidden="true"
    >
      <span
        className={`${COL} inset-y-0 left-0 w-[24%] gap-1 border-r border-(--ex-border) bg-(--ex-rail) px-1 py-1.5`}
      >
        <span className={`${BAR} h-1.5 w-[78%] bg-(--ex-surface) ring-1 ring-(--ex-border)`} />
        <span
          className={`${BAR} h-1.5 w-full`}
          style={{ background: mix("var(--ex-accent)", 28) }}
        />
        {[82, 64].map((w, i) => (
          <span
            key={w}
            className={`${BAR} h-1.25 ${i ? "opacity-65" : ""}`}
            style={{ width: `${w}%`, background: mix("var(--ex-text-muted)", 22) }}
          />
        ))}
      </span>
      <span className={`${COL} inset-y-0 inset-x-[24%] gap-1.25 px-1.5 pt-1.75 pb-1.5`}>
        <span className="block h-2.25 w-[58%] self-end rounded-(--ex-radius-control) bg-(--ex-bubble-user)" />
        {[84, 60].map((w, i) => (
          <span
            key={w}
            className={`${BAR} h-1 ${i ? "opacity-75" : ""}`}
            style={{ width: `${w}%`, background: mix("var(--ex-text-muted)", 28) }}
          />
        ))}
        <span className="mt-auto flex h-3.25 items-center justify-between rounded-(--ex-radius-control) border border-(--ex-border) bg-(--ex-surface) px-1">
          <span
            className="block h-0.75 w-[46%] rounded-(--ex-radius-pill)"
            style={{ background: mix("var(--ex-text-muted)", 30) }}
          />
          <span className="block size-1.75 rounded-(--ex-radius-pill) bg-(--ex-action-bg)" />
        </span>
      </span>
      <span
        className={`${COL} top-1.5 right-1.25 bottom-1.5 w-[21%] gap-1 rounded-(--ex-radius-control) border border-(--ex-border) bg-(--ex-surface) px-1 py-1.25 shadow-(--ex-shadow-subtle)`}
      >
        {["bg-(--ex-diff-add)", "bg-(--ex-accent)", "bg-(--ex-warning)"].map((bg) => (
          <span key={bg} className="flex items-center gap-0.75">
            <span className={`size-1 flex-none rounded-(--ex-radius-pill) ${bg}`} />
            <span
              className={`${BAR} h-0.75 flex-1`}
              style={{ background: mix("var(--ex-text-muted)", 25) }}
            />
          </span>
        ))}
      </span>
    </span>
  );
}

interface ThemeWireframeCardProps {
  readonly radioGroupName: string;
  readonly label: string;
  readonly selected: boolean;
  readonly disabled?: boolean;
  readonly presetId?: ExodusThemeId | undefined;
  readonly customTheme?: CustomExodusTheme | undefined;
  readonly onSelect: () => void;
  readonly onEdit?: () => void;
  readonly onDelete?: () => void;
}

export function ThemeWireframeCard({
  radioGroupName,
  label,
  selected,
  disabled = false,
  presetId,
  customTheme,
  onSelect,
  onEdit,
  onDelete,
}: ThemeWireframeCardProps) {
  const gt = useGT();
  return (
    <div
      className={[
        "relative flex min-w-0 flex-col overflow-hidden rounded-(--ex-radius-row)",
        "border border-transparent bg-(--ex-well-bg) transition-colors",
        "not-data-disabled:hover:bg-(--ex-hover-fill-strong)",
      ].join(" ")}
      data-slot="theme-wireframe-card"
      data-selected={selected ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
    >
      <label
        className="relative flex w-full cursor-pointer flex-col"
        data-slot="theme-wireframe-select"
      >
        <input
          type="radio"
          name={radioGroupName}
          checked={selected}
          disabled={disabled}
          className="absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
          onChange={onSelect}
        />
        <span className="relative block px-1.5 pt-1.5">
          <ThemeWireframePreview presetId={presetId} customTheme={customTheme} />
          {selected ? (
            <span
              className="absolute top-2.5 right-2.5 inline-flex size-4.5 items-center justify-center rounded-(--ex-radius-pill) bg-(--ex-accent) text-(--ex-action-fg) shadow-(--ex-shadow-subtle)"
              aria-hidden="true"
            >
              <Check size={11} weight="bold" />
            </span>
          ) : null}
        </span>
        <span
          className={`flex min-h-7 items-center justify-between gap-1.5 px-2 pt-1.25 pb-1.5 ${onEdit || onDelete ? "pe-11.5" : ""}`}
          data-slot="theme-wireframe-footer"
        >
          <span className="truncate text-(length:--ex-text-caption) leading-(--ex-leading-caption) font-medium text-(--ex-text)">
            {label}
          </span>
        </span>
      </label>
      {onEdit || onDelete ? (
        <div
          className="absolute right-1 bottom-1 inline-flex items-center gap-0.5"
          data-slot="theme-wireframe-actions"
        >
          {onEdit ? (
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt("Edit {name}", { name: label })}
              onClick={onEdit}
            >
              <PencilSimple size={12} weight="regular" aria-hidden="true" />
            </Button>
          ) : null}
          {onDelete ? (
            <Button
              size="icon-micro"
              variant="ghost-destructive"
              aria-label={gt("Delete {name}", { name: label })}
              onClick={onDelete}
            >
              <Trash size={12} weight="regular" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
