import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useRef, useState, type PointerEvent } from "react";

import {
  deriveThemePreviewPalette,
  EXODUS_BASE_PRESETS,
  type CustomExodusTheme,
  type CustomExodusThemeOverrides,
} from "~/appearance/themeEngine";
import { previewCustomExodusThemeDom } from "~/appearance/themeRuntime";
import { ColorPicker } from "~/ui/color-picker/ColorPicker";
import { ArrowCounterClockwise, CaretDown, DotsSixVertical, Palette, X } from "~/ui/icons";
import { EXODUS_EASE_SMOOTH } from "~/ui/motion/motionTokens";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import type { ExodusThemeId } from "~/ui/theme";
import { ThemeWireframePreview } from "./ThemeWireframeCard";
import "../settings.css";

type BaseMode = "light" | "dark";
type OverrideKey = keyof CustomExodusThemeOverrides;

export interface ThemeEditorDrawerProps {
  readonly open: boolean;
  readonly initialTheme: CustomExodusTheme;
  readonly isEditingExisting?: boolean;
  readonly onRestorePreview?: () => void;
  readonly onCancel: () => void;
  readonly onSave: (theme: CustomExodusTheme) => void;
}

interface ColorRoleFieldProps {
  readonly label: string;
  readonly value: string;
  readonly isOverridden?: boolean;
  readonly onChange: (hex: string) => void;
  readonly onClear?: () => void;
}

function ColorRoleField({
  label,
  value,
  isOverridden = false,
  onChange,
  onClear,
}: ColorRoleFieldProps) {
  const gt = useGT();
  return (
    <div data-slot="theme-editor-color-row">
      <div data-slot="theme-editor-color-label-group">
        <span data-slot="theme-editor-color-label">{label}</span>
        {isOverridden && onClear ? (
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={gt("Reset {label}", { label })}
            onClick={onClear}
          >
            <ArrowCounterClockwise size={11} weight="regular" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      <div data-slot="theme-editor-color-control">
        <span data-slot="theme-editor-hex-readout">{value.toUpperCase()}</span>
        <ColorPicker label={label} value={value} side="left" align="center" onChange={onChange} />
      </div>
    </div>
  );
}

export function ThemeEditorDrawer({
  open,
  initialTheme,
  isEditingExisting = false,
  onRestorePreview,
  onCancel,
  onSave,
}: ThemeEditorDrawerProps) {
  const gt = useGT();
  const prefersReducedMotion = useReducedMotion();
  const titleId = useId();
  const nameInputId = useId();
  const cssInputId = useId();

  const [draft, setDraft] = useState<CustomExodusTheme>(initialTheme);
  const [syncedId, setSyncedId] = useState(initialTheme.id);
  const [wasOpen, setWasOpen] = useState(open);
  const [showAdvanced, setShowAdvanced] = useState(
    Boolean(
      initialTheme.customCss?.trim() ||
      (initialTheme.overrides && Object.keys(initialTheme.overrides).length > 0),
    ),
  );
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragOriginRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly originX: number;
    readonly originY: number;
  } | null>(null);

  const committedRef = useRef(false);
  const restorePreviewRef = useRef(onRestorePreview);

  if (open && (!wasOpen || syncedId !== initialTheme.id)) {
    setWasOpen(true);
    setSyncedId(initialTheme.id);
    setDraft(initialTheme);
    setOffset({ x: 0, y: 0 });
    setShowAdvanced(
      Boolean(
        initialTheme.customCss?.trim() ||
        (initialTheme.overrides && Object.keys(initialTheme.overrides).length > 0),
      ),
    );
  } else if (!open && wasOpen) {
    setWasOpen(false);
  }

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps unmount restoration callback fresh without re-triggering live preview
  useEffect(() => {
    restorePreviewRef.current = onRestorePreview;
  }, [onRestorePreview]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- resets commit flag on open and restores the active theme only when the drawer closes or unmounts without saving
  useEffect(() => {
    if (!open) return;
    committedRef.current = false;
    return () => {
      if (!committedRef.current) {
        restorePreviewRef.current?.();
      }
    };
  }, [open]);

  const {
    id: draftId,
    basePreset: draftBasePreset,
    canvas: draftCanvas,
    accent: draftAccent,
    overrides: draftOverrides,
    customCss: draftCustomCss,
  } = draft;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- syncs live-preview CSS custom properties and base preset to documentElement when visual draft fields change
  useEffect(() => {
    if (!open) return;
    previewCustomExodusThemeDom(
      {
        id: draftId,
        name: "",
        basePreset: draftBasePreset,
        canvas: draftCanvas,
        accent: draftAccent,
        overrides: draftOverrides,
        customCss: draftCustomCss,
      },
      draftBasePreset,
    );
  }, [open, draftId, draftBasePreset, draftCanvas, draftAccent, draftOverrides, draftCustomCss]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- registers a capture-phase Escape listener so the drawer dismisses before the parent Settings overlay closes
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector('[data-slot="popover-popup"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onCancel();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onCancel]);

  const derived = deriveThemePreviewPalette(draft);
  const baseMode: BaseMode = draft.basePreset === "dark" ? "dark" : "light";

  const updateDraft = (updater: (current: CustomExodusTheme) => CustomExodusTheme) => {
    setDraft(updater);
  };

  const handleModeChange = (nextMode: BaseMode) => {
    const nextBasePreset: ExodusThemeId =
      nextMode === "dark"
        ? "dark"
        : initialTheme.basePreset === "dark"
          ? "ember"
          : initialTheme.basePreset;
    const presetColors = EXODUS_BASE_PRESETS[nextBasePreset];
    updateDraft((current) => ({
      ...current,
      basePreset: nextBasePreset,
      canvas: presetColors.canvas,
      overrides: undefined,
    }));
  };

  const setOverride = (key: OverrideKey, value: string | undefined) => {
    updateDraft((current) => {
      const nextOverrides: Partial<Record<OverrideKey, string | undefined>> = {
        ...current.overrides,
      };
      if (value === undefined) {
        delete nextOverrides[key];
      } else {
        nextOverrides[key] = value;
      }
      return {
        ...current,
        overrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
      };
    });
  };

  const handleReset = () => {
    const presetColors = EXODUS_BASE_PRESETS[draft.basePreset];
    updateDraft((current) => ({
      ...current,
      canvas: presetColors.canvas,
      accent: presetColors.accent,
      overrides: undefined,
      customCss: undefined,
    }));
  };

  const handleSave = () => {
    committedRef.current = true;
    const resolvedName = draft.name.trim() || gt("Custom theme");
    onSave({
      ...draft,
      name: resolvedName,
      customCss: draft.customCss?.trim() ? draft.customCss : undefined,
    });
  };

  const handleHeaderPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOriginRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
    };
  };

  const handleHeaderPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || origin.pointerId !== event.pointerId) return;
    setOffset({
      x: origin.originX + (event.clientX - origin.startX),
      y: origin.originY + (event.clientY - origin.startY),
    });
  };

  const handleHeaderPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (dragOriginRef.current?.pointerId === event.pointerId) {
      dragOriginRef.current = null;
    }
  };

  const enterTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.26, ease: EXODUS_EASE_SMOOTH };
  const exitTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.16, ease: EXODUS_EASE_SMOOTH };

  return (
    <AnimatePresence>
      {open ? (
        <motion.aside
          key="theme-editor-drawer"
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          data-slot="theme-editor-drawer"
          data-ex-glass="dropdown"
          initial={prefersReducedMotion ? false : { opacity: 0, x: 24 }}
          animate={{ opacity: 1, x: offset.x, y: offset.y }}
          exit={
            prefersReducedMotion
              ? { opacity: 0 }
              : { opacity: 0, x: offset.x + 20, transition: exitTransition }
          }
          transition={enterTransition}
        >
          <div
            data-slot="theme-editor-header"
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
          >
            <div data-slot="theme-editor-heading">
              <DotsSixVertical
                size={14}
                weight="regular"
                aria-hidden="true"
                data-slot="theme-editor-drag-grip"
              />
              <Palette size={15} weight="regular" aria-hidden="true" />
              <h3 id={titleId} data-slot="theme-editor-title">
                {isEditingExisting ? <T>Edit theme</T> : <T>Customize theme</T>}
              </h3>
            </div>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Close theme editor")}
              onClick={onCancel}
            >
              <X size={14} weight="regular" aria-hidden="true" />
            </Button>
          </div>

          <div data-slot="theme-editor-body">
            <div data-slot="theme-editor-preview-box">
              <ThemeWireframePreview customTheme={draft} compact />
            </div>

            <div data-slot="theme-editor-field">
              <label htmlFor={nameInputId} data-slot="theme-editor-field-label">
                <T>Theme name</T>
              </label>
              <Input
                id={nameInputId}
                size="sm"
                value={draft.name}
                placeholder={gt("Warm Study")}
                onValueChange={(name) => setDraft((current) => ({ ...current, name }))}
              />
            </div>

            <div data-slot="theme-editor-mode-row">
              <span data-slot="theme-editor-field-label">
                <T>Base mode</T>
              </span>
              <SegmentedControl
                ariaLabel={gt("Base mode")}
                value={baseMode}
                onValueChange={handleModeChange}
                items={[
                  { id: "light", label: <T>Light</T> },
                  { id: "dark", label: <T>Dark</T> },
                ]}
              />
            </div>

            <div data-slot="theme-editor-section">
              <ColorRoleField
                label={gt("Background")}
                value={derived.canvas}
                onChange={(canvas) => updateDraft((current) => ({ ...current, canvas }))}
              />
              <ColorRoleField
                label={gt("Accent")}
                value={derived.accent}
                onChange={(accent) => updateDraft((current) => ({ ...current, accent }))}
              />
            </div>

            <div data-slot="theme-editor-advanced">
              <button
                type="button"
                data-slot="theme-editor-advanced-toggle"
                aria-expanded={showAdvanced}
                onClick={() => setShowAdvanced((openState) => !openState)}
              >
                <span>
                  <T>Advanced</T>
                </span>
                <CaretDown
                  size={13}
                  weight="regular"
                  aria-hidden="true"
                  data-slot="theme-editor-caret"
                  data-open={showAdvanced ? "" : undefined}
                />
              </button>

              <RevealDisclosure open={showAdvanced}>
                <div data-slot="theme-editor-advanced-body">
                  <ColorRoleField
                    label={gt("Rail")}
                    value={derived.rail}
                    isOverridden={Boolean(draft.overrides?.rail)}
                    onChange={(value) => setOverride("rail", value)}
                    onClear={() => setOverride("rail", undefined)}
                  />
                  <ColorRoleField
                    label={gt("Surface")}
                    value={derived.surface}
                    isOverridden={Boolean(draft.overrides?.surface)}
                    onChange={(value) => setOverride("surface", value)}
                    onClear={() => setOverride("surface", undefined)}
                  />
                  <ColorRoleField
                    label={gt("Text")}
                    value={derived.text}
                    isOverridden={Boolean(draft.overrides?.text)}
                    onChange={(value) => setOverride("text", value)}
                    onClear={() => setOverride("text", undefined)}
                  />
                  <ColorRoleField
                    label={gt("Muted text")}
                    value={derived.textMuted}
                    isOverridden={Boolean(draft.overrides?.textMuted)}
                    onChange={(value) => setOverride("textMuted", value)}
                    onClear={() => setOverride("textMuted", undefined)}
                  />
                  <ColorRoleField
                    label={gt("User bubble")}
                    value={derived.bubbleUser}
                    isOverridden={Boolean(draft.overrides?.bubbleUser)}
                    onChange={(value) => setOverride("bubbleUser", value)}
                    onClear={() => setOverride("bubbleUser", undefined)}
                  />

                  <div data-slot="theme-editor-field">
                    <label htmlFor={cssInputId} data-slot="theme-editor-field-label">
                      <T>Custom CSS</T>
                    </label>
                    <Textarea
                      id={cssInputId}
                      size="sm"
                      rows={3}
                      spellCheck={false}
                      data-slot="theme-editor-css-input"
                      value={draft.customCss ?? ""}
                      placeholder={gt("/* Optional CSS overrides */")}
                      onChange={(event) => {
                        const customCss = event.currentTarget.value;
                        updateDraft((current) => ({ ...current, customCss }));
                      }}
                    />
                  </div>
                </div>
              </RevealDisclosure>
            </div>
          </div>

          <div data-slot="theme-editor-footer">
            <Button size="xs" variant="ghost-muted" onClick={handleReset}>
              <ArrowCounterClockwise size={13} weight="regular" aria-hidden="true" />
              <T>Reset</T>
            </Button>
            <div data-slot="theme-editor-footer-actions">
              <Button size="xs" variant="ghost" onClick={onCancel}>
                <T>Cancel</T>
              </Button>
              <Button size="xs" variant="default" onClick={handleSave}>
                <T>Save theme</T>
              </Button>
            </div>
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
