import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "../cn";
import { Popover, PopoverPopup, PopoverTrigger } from "../overlays/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../overlays/tooltip";
import { ColorHueSlider, ColorSaturationValuePlane } from "./ColorControls";
import {
  FALLBACK_HEX_COLOR,
  formatRgbString,
  hexToHsv,
  hexToRgb,
  hsvToHex,
  normalizeHexColor,
  parseRgbString,
  rgbToHex,
  type HsvColor,
} from "./colorMath";
import "./color-picker.css";

function createFrameCommitter() {
  let pending: { readonly color: string; readonly commit: (color: string) => void } | null = null;
  let frame: number | null = null;
  const flush = () => {
    if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    const next = pending;
    pending = null;
    next?.commit(next.color);
  };
  return {
    schedule(color: string, commit: (color: string) => void) {
      pending = { color, commit };
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        flush();
      });
    },
    flush,
  };
}

type FrameCommitter = ReturnType<typeof createFrameCommitter>;

function rgbDisplay(hex: string): string {
  const rgb = hexToRgb(hex);
  return rgb ? formatRgbString(rgb) : "0, 0, 0";
}

function ColorPickerPanel({
  label,
  value,
  committer,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly committer: FrameCommitter;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const normalizedValue = normalizeHexColor(value) ?? FALLBACK_HEX_COLOR;
  const [hsv, setHsv] = useState(() => hexToHsv(normalizedValue));
  const [hexDraft, setHexDraft] = useState(normalizedValue);
  const [rgbDraft, setRgbDraft] = useState(() => rgbDisplay(normalizedValue));
  const [isEditingText, setIsEditingText] = useState(false);
  const [syncedValue, setSyncedValue] = useState(normalizedValue);

  const currentColor = hsvToHex(hsv.h, hsv.s, hsv.v);
  const currentRgb = rgbDisplay(currentColor);

  if (syncedValue !== normalizedValue) {
    setSyncedValue(normalizedValue);
    if (!isEditingText) {
      setHexDraft(normalizedValue);
      setRgbDraft(rgbDisplay(normalizedValue));
    }
    if (currentColor !== normalizedValue) {
      setHsv(hexToHsv(normalizedValue));
    }
  }

  const commitHsv = (nextHsv: HsvColor) => {
    setHsv(nextHsv);
    const nextColor = hsvToHex(nextHsv.h, nextHsv.s, nextHsv.v);
    setHexDraft(nextColor);
    setRgbDraft(rgbDisplay(nextColor));
    committer.schedule(nextColor, onChange);
  };

  const handleHexChange = (nextRaw: string) => {
    setHexDraft(nextRaw);
    if (!/^#[0-9a-f]{6}$/i.test(nextRaw.trim())) return;
    const normalized = normalizeHexColor(nextRaw);
    if (!normalized) return;
    setHsv(hexToHsv(normalized));
    setRgbDraft(rgbDisplay(normalized));
    onChange(normalized);
  };

  const handleHexBlur = () => {
    setIsEditingText(false);
    const expanded = normalizeHexColor(hexDraft);
    if (expanded && expanded !== currentColor) {
      setHsv(hexToHsv(expanded));
      setHexDraft(expanded);
      setRgbDraft(rgbDisplay(expanded));
      onChange(expanded);
      return;
    }
    setHexDraft(currentColor);
    setRgbDraft(currentRgb);
  };

  const handleRgbChange = (nextRaw: string) => {
    setRgbDraft(nextRaw);
    const parsed = parseRgbString(nextRaw);
    if (!parsed) return;
    const nextHex = rgbToHex(parsed);
    setHsv(hexToHsv(nextHex));
    setHexDraft(nextHex);
    onChange(nextHex);
  };

  return (
    <div data-slot="color-picker-panel">
      <div data-slot="color-picker-header">
        <div data-slot="color-picker-heading">
          <p data-slot="color-picker-title">{label}</p>
          <p data-slot="color-picker-subtitle">
            <T>Choose a color</T>
          </p>
        </div>
        <span
          data-slot="color-picker-preview-swatch"
          style={{ backgroundColor: currentColor }}
          aria-hidden="true"
        />
      </div>
      <div data-slot="color-picker-body">
        <ColorSaturationValuePlane
          label={label}
          value={hsv}
          onChange={commitHsv}
          onInteractionEnd={committer.flush}
        />
        <ColorHueSlider
          label={gt("{label} hue", { label })}
          value={hsv.h}
          onChange={(hue) => commitHsv({ ...hsv, h: hue })}
          onInteractionEnd={committer.flush}
        />
        <div data-slot="color-picker-inputs">
          <label data-slot="color-picker-field">
            <span data-slot="color-picker-field-label">HEX</span>
            <span data-slot="color-picker-input-box">
              <span
                data-slot="color-picker-input-dot"
                style={{ backgroundColor: currentColor }}
                aria-hidden="true"
              />
              <input
                aria-label={gt("{label} hex value", { label })}
                data-slot="color-picker-input"
                spellCheck={false}
                value={hexDraft}
                onFocus={() => setIsEditingText(true)}
                onBlur={handleHexBlur}
                onChange={(event) => handleHexChange(event.currentTarget.value)}
              />
            </span>
          </label>
          <label data-slot="color-picker-field">
            <span data-slot="color-picker-field-label">RGB</span>
            <span data-slot="color-picker-input-box">
              <input
                aria-label={gt("{label} RGB value", { label })}
                data-slot="color-picker-input"
                spellCheck={false}
                value={rgbDraft}
                onFocus={() => setIsEditingText(true)}
                onBlur={() => {
                  setIsEditingText(false);
                  setHexDraft(currentColor);
                  setRgbDraft(currentRgb);
                }}
                onChange={(event) => handleRgbChange(event.currentTarget.value)}
              />
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}

export interface ColorPickerProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onEditStart?: () => void;
  readonly onEditCancel?: () => void;
  readonly onInteract?: () => void;
  readonly disabled?: boolean;
  readonly align?: "start" | "center" | "end";
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly className?: string;
}

export function ColorPicker({
  label,
  value,
  onChange,
  onEditStart,
  onEditCancel,
  onInteract,
  disabled = false,
  align = "end",
  side = "bottom",
  className,
}: ColorPickerProps) {
  const gt = useGT();
  const [committer] = useState(createFrameCommitter);
  const cancelledRef = useRef(false);
  const swatchColor = normalizeHexColor(value) ?? FALLBACK_HEX_COLOR;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- flushes any queued animation-frame commit on unmount when the popover closes abruptly
  useEffect(() => committer.flush, [committer]);

  return (
    <Popover
      onOpenChange={(open, eventDetails) => {
        cancelledRef.current = !open && eventDetails.reason === "escape-key";
        if (open) {
          onEditStart?.();
          return;
        }
        committer.flush();
        if (cancelledRef.current) onEditCancel?.();
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={gt("Choose {label} color", { label })}
                  data-slot="color-picker-trigger"
                  className={cn(className)}
                  onFocus={onInteract}
                  onPointerDown={onInteract}
                >
                  <span
                    data-slot="color-picker-trigger-swatch"
                    style={{ backgroundColor: swatchColor }}
                    aria-hidden="true"
                  />
                </button>
              }
            />
          }
        />
        <TooltipPopup side="top">{gt("Choose {label} color", { label })}</TooltipPopup>
      </Tooltip>
      <PopoverPopup align={align} padding="none" side={side} sideOffset={8}>
        <ColorPickerPanel
          committer={committer}
          label={label}
          value={swatchColor}
          onChange={(nextValue) => {
            if (!cancelledRef.current) onChange(nextValue);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}
