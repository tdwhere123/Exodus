import { T, useGT } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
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
import { EXODUS_EASE_SMOOTH, useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import type { ExodusThemeId } from "~/ui/theme";
import { ThemePalettePreview } from "./ThemePaletteCard";
import "../settings.css";

type OverrideKey = keyof CustomExodusThemeOverrides;
const LBL =
  "text-(length:--ex-text-caption) font-medium leading-(--ex-leading-caption) text-(--ex-text-muted)";
const WELL =
  "flex min-w-0 flex-col gap-2.5 rounded-(--ex-radius-card) bg-(--ex-well-bg) px-3 py-2.5";

function ColorRow({
  label,
  value,
  overridden = false,
  onChange,
  onClear,
}: {
  readonly label: string;
  readonly value: string;
  readonly overridden?: boolean;
  readonly onChange: (hex: string) => void;
  readonly onClear?: () => void;
}) {
  const gt = useGT();
  return (
    <div className="flex min-h-7 items-center justify-between gap-2.5">
      <div className="inline-flex min-w-0 items-center gap-1.25">
        <span className="text-(length:--ex-text-caption) font-medium text-(--ex-text)">
          {label}
        </span>
        {overridden && onClear ? (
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
      <div className="inline-flex items-center gap-2">
        <span className="rounded-(--ex-radius-control) bg-(--ex-field-bg) px-1.75 py-0.5 font-mono text-(length:--ex-text-micro) text-(--ex-text-muted) tabular-nums">
          {value.toUpperCase()}
        </span>
        <ColorPicker label={label} value={value} side="left" align="center" onChange={onChange} />
      </div>
    </div>
  );
}

const hasAdv = (t: CustomExodusTheme) =>
  Boolean(t.customCss?.trim() || (t.overrides && Object.keys(t.overrides).length > 0));

export function ThemeEditorDrawer({
  open,
  initialTheme,
  isEditingExisting = false,
  onRestorePreview,
  onCancel,
  onSave,
}: {
  readonly open: boolean;
  readonly initialTheme: CustomExodusTheme;
  readonly isEditingExisting?: boolean;
  readonly onRestorePreview?: () => void;
  readonly onCancel: () => void;
  readonly onSave: (theme: CustomExodusTheme) => void;
}) {
  const gt = useGT();
  const rm = useExodusReducedMotion();
  const titleId = useId();
  const nameId = useId();
  const cssId = useId();

  const [state, setState] = useState(() => ({
    draft: initialTheme,
    syncedId: initialTheme.id,
    wasOpen: open,
    showAdv: hasAdv(initialTheme),
    offset: { x: 0, y: 0 },
  }));
  const drag = useRef<{
    id: number;
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    rect: DOMRect;
  } | null>(null);
  const committed = useRef(false);
  const restoreRef = useRef(onRestorePreview);

  if (open && (!state.wasOpen || state.syncedId !== initialTheme.id)) {
    setState({
      draft: initialTheme,
      syncedId: initialTheme.id,
      wasOpen: true,
      showAdv: hasAdv(initialTheme),
      offset: { x: 0, y: 0 },
    });
  } else if (!open && state.wasOpen) {
    setState((s) => ({ ...s, wasOpen: false }));
  }

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps unmount restoration callback fresh without re-triggering live preview
  useEffect(() => {
    restoreRef.current = onRestorePreview;
  }, [onRestorePreview]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- resets commit flag on open and restores active theme on close without saving
  useEffect(() => {
    if (!open) return;
    committed.current = false;
    return () => {
      if (!committed.current) restoreRef.current?.();
    };
  }, [open]);

  const { draft } = state;
  const patchDraft = (fn: (cur: CustomExodusTheme) => CustomExodusTheme) =>
    setState((s) => ({ ...s, draft: fn(s.draft) }));

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- syncs live-preview CSS tokens to documentElement when draft visual fields change
  useEffect(() => {
    if (open) previewCustomExodusThemeDom({ ...draft, name: "" }, draft.basePreset);
  }, [open, draft]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- registers capture-phase Escape listener so drawer dismisses before overlay
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.key !== "Escape" ||
        document.querySelector('[data-slot="popover-popup"]')
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onCancel]);

  const derived = deriveThemePreviewPalette(draft);
  const setOverride = (k: OverrideKey, val: string | undefined) =>
    patchDraft((c) => {
      const next: Partial<Record<OverrideKey, string | undefined>> = { ...c.overrides };
      if (val === undefined) delete next[k];
      else next[k] = val;
      return { ...c, overrides: Object.keys(next).length > 0 ? next : undefined };
    });

  const advRoles = [
    ["rail", gt("Rail"), derived.rail],
    ["surface", gt("Surface"), derived.surface],
    ["text", gt("Text"), derived.text],
    ["textMuted", gt("Muted text"), derived.textMuted],
    ["bubbleUser", gt("User bubble"), derived.bubbleUser],
  ] as const;

  const enter = rm ? { duration: 0 } : { duration: 0.26, ease: EXODUS_EASE_SMOOTH };
  const exitT = rm ? { duration: 0 } : { duration: 0.16, ease: EXODUS_EASE_SMOOTH };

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
          className="fixed right-5 flex flex-col overflow-hidden rounded-(--ex-radius-floating) border border-(--ex-glass-border,var(--ex-border)) text-(--ex-text)"
          initial={rm ? false : { opacity: 0, x: 24 }}
          animate={{ opacity: 1, x: state.offset.x, y: state.offset.y }}
          exit={rm ? { opacity: 0 } : { opacity: 0, x: state.offset.x + 20, transition: exitT }}
          transition={enter}
        >
          <div
            className="flex cursor-grab touch-none items-center justify-between gap-2 px-3.5 py-3 select-none active:cursor-grabbing"
            onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
              if (e.button !== 0 || !e.isPrimary || (e.target as HTMLElement).closest("button"))
                return;
              const rect = e.currentTarget.parentElement?.getBoundingClientRect();
              if (!rect) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = {
                id: e.pointerId,
                sx: e.clientX,
                sy: e.clientY,
                ox: state.offset.x,
                oy: state.offset.y,
                rect,
              };
            }}
            onPointerMove={(e: PointerEvent<HTMLDivElement>) => {
              const o = drag.current;
              if (o && o.id === e.pointerId)
                setState((s) => ({
                  ...s,
                  offset: {
                    x:
                      o.ox +
                      Math.max(
                        8 - o.rect.left,
                        Math.min(e.clientX - o.sx, window.innerWidth - o.rect.right - 8),
                      ),
                    y:
                      o.oy +
                      Math.max(
                        8 - o.rect.top,
                        Math.min(e.clientY - o.sy, window.innerHeight - o.rect.bottom - 8),
                      ),
                  },
                }));
            }}
            onLostPointerCapture={(e) => {
              if (drag.current?.id === e.pointerId) drag.current = null;
            }}
          >
            <div className="inline-flex min-w-0 items-center gap-1.5 text-(--ex-text)">
              <DotsSixVertical
                size={14}
                weight="regular"
                aria-hidden="true"
                className="text-(--ex-text-muted)"
              />
              <Palette size={15} weight="regular" aria-hidden="true" />
              <h3
                id={titleId}
                className="m-0 text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-medium"
              >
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

          <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto p-3.5">
            <ThemePalettePreview customTheme={draft} compact />
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={nameId} className={LBL}>
                <T>Theme name</T>
              </label>
              <Input
                id={nameId}
                size="sm"
                value={draft.name}
                placeholder={gt("Warm Study")}
                onValueChange={(name) => patchDraft((c) => ({ ...c, name }))}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className={LBL}>
                <T>Base mode</T>
              </span>
              <SegmentedControl
                ariaLabel={gt("Base mode")}
                value={draft.basePreset === "dark" ? "dark" : "light"}
                onValueChange={(mode) => {
                  const basePreset: ExodusThemeId =
                    mode === "dark"
                      ? "dark"
                      : initialTheme.basePreset === "dark"
                        ? "ember"
                        : initialTheme.basePreset;
                  patchDraft((c) => ({
                    ...c,
                    basePreset,
                    canvas: EXODUS_BASE_PRESETS[basePreset].canvas,
                    overrides: undefined,
                  }));
                }}
                items={[
                  { id: "light", label: <T>Light</T> },
                  { id: "dark", label: <T>Dark</T> },
                ]}
              />
            </div>
            <div className={WELL}>
              <ColorRow
                label={gt("Background")}
                value={derived.canvas}
                onChange={(canvas) => patchDraft((c) => ({ ...c, canvas }))}
              />
              <ColorRow
                label={gt("Accent")}
                value={derived.accent}
                onChange={(accent) => patchDraft((c) => ({ ...c, accent }))}
              />
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <button
                type="button"
                className="flex w-full items-center justify-between rounded-(--ex-radius-control) px-1 py-1.5 text-(length:--ex-text-caption) leading-(--ex-leading-caption) font-medium text-(--ex-text-muted) transition-colors hover:bg-(--ex-hover-fill) hover:text-(--ex-text)"
                data-slot="theme-editor-advanced-toggle"
                aria-expanded={state.showAdv}
                onClick={() => setState((s) => ({ ...s, showAdv: !s.showAdv }))}
              >
                <span>
                  <T>Advanced</T>
                </span>
                <CaretDown
                  size={13}
                  weight="regular"
                  aria-hidden="true"
                  data-slot="theme-editor-caret"
                  data-open={state.showAdv ? "" : undefined}
                />
              </button>
              <RevealDisclosure open={state.showAdv}>
                <div className={WELL}>
                  {advRoles.map(([k, lbl, val]) => (
                    <ColorRow
                      key={k}
                      label={lbl}
                      value={val}
                      overridden={Boolean(draft.overrides?.[k])}
                      onChange={(v) => setOverride(k, v)}
                      onClear={() => setOverride(k, undefined)}
                    />
                  ))}
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <label htmlFor={cssId} className={LBL}>
                      <T>Custom CSS</T>
                    </label>
                    <Textarea
                      id={cssId}
                      size="sm"
                      rows={3}
                      spellCheck={false}
                      data-slot="theme-editor-css-input"
                      value={draft.customCss ?? ""}
                      placeholder={gt("/* Optional CSS overrides */")}
                      onChange={(e) => {
                        const customCss = e.currentTarget.value;
                        patchDraft((c) => ({ ...c, customCss }));
                      }}
                    />
                  </div>
                </div>
              </RevealDisclosure>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-(--ex-border) bg-(--ex-well-bg) px-3.5 py-2.5">
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => {
                const p = EXODUS_BASE_PRESETS[draft.basePreset];
                patchDraft((c) => ({
                  ...c,
                  canvas: p.canvas,
                  accent: p.accent,
                  overrides: undefined,
                  customCss: undefined,
                }));
              }}
            >
              <ArrowCounterClockwise size={13} weight="regular" aria-hidden="true" />
              <T>Reset</T>
            </Button>
            <div className="inline-flex items-center gap-1.5">
              <Button size="xs" variant="ghost" onClick={onCancel}>
                <T>Cancel</T>
              </Button>
              <Button
                size="xs"
                variant="default"
                onClick={() => {
                  committed.current = true;
                  onSave({
                    ...draft,
                    name: draft.name.trim() || gt("Custom theme"),
                    customCss: draft.customCss?.trim() ? draft.customCss : undefined,
                  });
                }}
              >
                <T>Save theme</T>
              </Button>
            </div>
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
