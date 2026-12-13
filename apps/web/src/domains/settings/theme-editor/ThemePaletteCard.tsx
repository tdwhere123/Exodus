import { useGT } from "gt-react";
import type { CSSProperties } from "react";

import { deriveExodusThemeTokens, type CustomExodusTheme } from "~/appearance/themeEngine";
import { Check, PencilSimple, Trash } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { resolveExodusThemeAttributes, type ExodusThemeId } from "~/ui/theme";
import "../settings.css";

interface ThemePalettePreviewProps {
  readonly presetId?: ExodusThemeId | undefined;
  readonly customTheme?: CustomExodusTheme | undefined;
  readonly compact?: boolean;
}

export function ThemePalettePreview({
  presetId,
  customTheme,
  compact = false,
}: ThemePalettePreviewProps) {
  const attrs = presetId ? resolveExodusThemeAttributes(presetId) : undefined;
  const style = customTheme ? (deriveExodusThemeTokens(customTheme) as CSSProperties) : undefined;

  return (
    <span
      {...attrs}
      data-ex-theme-preview=""
      data-slot="settings-theme-swatch"
      data-palette-swatch={presetId ? (presetId === "dark" ? "dark" : "light") : undefined}
      data-compact={compact ? "" : undefined}
      style={style}
      aria-hidden="true"
    />
  );
}

interface ThemePaletteCardProps {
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

export function ThemePaletteCard({
  radioGroupName,
  label,
  selected,
  disabled = false,
  presetId,
  customTheme,
  onSelect,
  onEdit,
  onDelete,
}: ThemePaletteCardProps) {
  const gt = useGT();
  return (
    <div
      className={[
        "relative flex min-w-0 flex-col overflow-hidden rounded-(--ex-radius-row)",
        "border border-transparent bg-transparent transition-colors",
        "not-data-disabled:hover:bg-(--ex-hover-fill-strong)",
      ].join(" ")}
      data-slot="theme-palette-card"
      data-selected={selected ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
    >
      <label
        className="relative flex w-full cursor-pointer flex-col"
        data-slot="theme-palette-select"
      >
        <input
          type="radio"
          name={radioGroupName}
          checked={selected}
          disabled={disabled}
          className="absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
          onChange={onSelect}
        />
        <span className="pointer-events-none relative flex justify-center p-3">
          <ThemePalettePreview presetId={presetId} customTheme={customTheme} />
          {selected ? (
            <span
              className="absolute bottom-2.5 left-[calc(50%+10px)] inline-flex size-3.5 items-center justify-center rounded-(--ex-radius-pill) bg-(--ex-accent) text-(--ex-action-fg) shadow-(--ex-shadow-subtle)"
              aria-hidden="true"
            >
              <Check size={9} weight="bold" />
            </span>
          ) : null}
        </span>
        <span
          className={`flex min-h-7 items-center justify-center gap-1.5 px-2 pt-1.25 pb-1.5 ${onEdit || onDelete ? "pe-11.5 justify-start" : ""}`}
          data-slot="theme-palette-footer"
        >
          <span className="truncate text-(length:--ex-text-caption) leading-(--ex-leading-caption) font-medium text-(--ex-text)">
            {label}
          </span>
        </span>
      </label>
      {onEdit || onDelete ? (
        <div
          className="absolute right-1 bottom-1 inline-flex items-center gap-0.5"
          data-slot="theme-palette-actions"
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
