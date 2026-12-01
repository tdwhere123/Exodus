import { useGT } from "gt-react";
import type { CSSProperties } from "react";

import { deriveExodusThemeTokens, type CustomExodusTheme } from "~/appearance/themeEngine";
import { Check, PencilSimple, Trash } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { resolveExodusThemeAttributes, type ExodusThemeId } from "~/ui/theme";
import "../settings.css";

export interface ThemeWireframePreviewProps {
  readonly presetId?: ExodusThemeId | undefined;
  readonly customTheme?: CustomExodusTheme | undefined;
  readonly compact?: boolean;
}

export function ThemeWireframePreview({
  presetId,
  customTheme,
  compact = false,
}: ThemeWireframePreviewProps) {
  const themeAttributes = presetId ? resolveExodusThemeAttributes(presetId) : undefined;
  const customStyle = customTheme
    ? (deriveExodusThemeTokens(customTheme) as CSSProperties)
    : undefined;

  return (
    <span
      {...themeAttributes}
      data-ex-theme-preview=""
      data-slot="settings-theme-swatch"
      data-compact={compact ? "" : undefined}
      style={customStyle}
      aria-hidden="true"
    >
      <span data-slot="theme-wireframe-rail">
        <span data-slot="theme-wireframe-rail-header" />
        <span data-slot="theme-wireframe-nav-active" />
        <span data-slot="theme-wireframe-nav-item" />
        <span data-slot="theme-wireframe-nav-item" data-muted="" />
      </span>
      <span data-slot="theme-wireframe-main">
        <span data-slot="theme-wireframe-bubble-user" />
        <span data-slot="theme-wireframe-prose" />
        <span data-slot="theme-wireframe-prose" data-short="" />
        <span data-slot="theme-wireframe-composer">
          <span data-slot="theme-wireframe-composer-line" />
          <span data-slot="theme-wireframe-send-dot" />
        </span>
      </span>
      <span data-slot="theme-wireframe-panel">
        <span data-slot="theme-wireframe-panel-row">
          <span data-slot="theme-wireframe-dot" data-tone="add" />
          <span data-slot="theme-wireframe-panel-line" />
        </span>
        <span data-slot="theme-wireframe-panel-row">
          <span data-slot="theme-wireframe-dot" data-tone="accent" />
          <span data-slot="theme-wireframe-panel-line" />
        </span>
        <span data-slot="theme-wireframe-panel-row">
          <span data-slot="theme-wireframe-dot" data-tone="warn" />
          <span data-slot="theme-wireframe-panel-line" />
        </span>
      </span>
    </span>
  );
}

export interface ThemeWireframeCardProps {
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
  const hasActions = Boolean(onEdit || onDelete);

  return (
    <div
      data-slot="theme-wireframe-card"
      data-selected={selected ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
    >
      <label data-slot="theme-wireframe-select">
        <input
          type="radio"
          name={radioGroupName}
          checked={selected}
          disabled={disabled}
          onChange={onSelect}
        />
        <span data-slot="theme-wireframe-stage">
          <ThemeWireframePreview presetId={presetId} customTheme={customTheme} />
          {selected ? (
            <span data-slot="settings-theme-check" aria-hidden="true">
              <Check size={11} weight="bold" />
            </span>
          ) : null}
        </span>
        <span data-slot="theme-wireframe-footer">
          <span data-slot="theme-wireframe-name">{label}</span>
        </span>
      </label>
      {hasActions ? (
        <div data-slot="theme-wireframe-actions">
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
