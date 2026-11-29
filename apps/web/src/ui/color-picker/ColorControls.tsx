import { T, useGT } from "gt-react";
import {
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";

import { cn } from "../cn";
import type { HsvColor } from "./colorMath";
import "./color-picker.css";

const SV_OVERLAY_GRADIENT =
  // oxlint-disable-next-line exodus/no-hardcoded-color-literals -- functional HSV saturation/value gradient overlay
  "linear-gradient(to top, #000000, transparent), linear-gradient(to right, #ffffff, transparent)";
const HUE_SPECTRUM_GRADIENT =
  // oxlint-disable-next-line exodus/no-hardcoded-color-literals -- functional HSV hue spectrum track
  "linear-gradient(to right, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)";

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function usePointerDrag(
  update: (event: PointerEvent<HTMLDivElement>) => void,
  onInteractionEnd?: () => void,
  focusTarget?: RefObject<HTMLElement | null>,
) {
  const [isDragging, setIsDragging] = useState(false);
  const pointerIdRef = useRef<number | null>(null);

  const stopDragging = (event: PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== event.pointerId) return;
    pointerIdRef.current = null;
    setIsDragging(false);
    onInteractionEnd?.();
  };

  return {
    thumbTransition: isDragging
      ? undefined
      : "left 80ms linear, top 80ms linear, background-color 80ms linear",
    handlers: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (pointerIdRef.current !== null || event.button !== 0) return;
        pointerIdRef.current = event.pointerId;
        (focusTarget?.current ?? event.currentTarget).focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        setIsDragging(true);
        update(event);
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        if (pointerIdRef.current === event.pointerId) update(event);
      },
      onPointerUp: stopDragging,
      onPointerCancel: stopDragging,
      onLostPointerCapture: stopDragging,
    },
  };
}

export interface ColorSaturationValuePlaneProps {
  readonly label: string;
  readonly value: HsvColor;
  readonly onChange: (value: HsvColor) => void;
  readonly onInteractionEnd?: () => void;
  readonly className?: string;
}

export function ColorSaturationValuePlane({
  label,
  value,
  onChange,
  onInteractionEnd,
  className,
}: ColorSaturationValuePlaneProps) {
  const gt = useGT();
  const instructionsId = useId();
  const saturationRef = useRef<HTMLInputElement>(null);

  const { handlers, thumbTransition } = usePointerDrag(
    (event) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      onChange({
        ...value,
        s: clampUnit((event.clientX - bounds.left) / bounds.width),
        v: 1 - clampUnit((event.clientY - bounds.top) / bounds.height),
      });
    },
    onInteractionEnd,
    saturationRef,
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>, axis: "s" | "v") => {
    const step = event.shiftKey ? 0.1 : 0.02;
    let nextValue: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        nextValue = clampUnit(value[axis] + step);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        nextValue = clampUnit(value[axis] - step);
        break;
      case "Home":
        nextValue = 0;
        break;
      case "End":
        nextValue = 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    onChange({ ...value, [axis]: nextValue });
  };

  // oxlint-disable-next-line exodus/no-hardcoded-color-literals -- functional HSV plane base hue
  const hueBackground = `hsl(${value.h} 100% 50%)`;

  return (
    <div
      role="group"
      aria-label={gt("{label} saturation and brightness", { label })}
      data-slot="color-picker-sv-plane"
      className={cn(className)}
      style={{
        backgroundColor: hueBackground,
        backgroundImage: SV_OVERLAY_GRADIENT,
      }}
      {...handlers}
    >
      <span id={instructionsId} className="sr-only">
        <T>
          Use arrow keys to adjust saturation or brightness. Hold Shift for larger steps. Use Home
          and End for minimum and maximum. Press Tab to switch axes.
        </T>
      </span>
      {(
        [
          [
            "s",
            gt("{label} saturation", { label }),
            gt("Saturation {value}%", { value: Math.round(value.s * 100) }),
          ],
          [
            "v",
            gt("{label} brightness", { label }),
            gt("Brightness {value}%", { value: Math.round(value.v * 100) }),
          ],
        ] as const
      ).map(([axis, axisLabel, axisReadout]) => (
        <label key={axis} className="contents">
          <input
            ref={axis === "s" ? saturationRef : undefined}
            type="range"
            min={0}
            max={100}
            step="any"
            value={value[axis] * 100}
            aria-label={axisLabel}
            aria-describedby={instructionsId}
            aria-valuetext={`${Math.round(value[axis] * 100)}%`}
            data-slot="color-picker-range"
            className="sr-only"
            onKeyDown={(event) => handleKeyDown(event, axis)}
            onChange={(event) =>
              onChange({ ...value, [axis]: event.currentTarget.valueAsNumber / 100 })
            }
          />
          <span aria-hidden="true" data-slot="color-picker-axis-readout">
            {axisReadout}
          </span>
        </label>
      ))}
      <span
        data-slot="color-picker-sv-thumb"
        style={{
          left: `calc(${value.s} * (100% - 12px) + 6px)`,
          top: `calc(${1 - value.v} * (100% - 12px) + 6px)`,
          transition: thumbTransition,
        }}
      />
    </div>
  );
}

export interface ColorHueSliderProps {
  readonly label: string;
  readonly value: number;
  readonly onChange: (hue: number) => void;
  readonly onInteractionEnd?: () => void;
  readonly className?: string;
}

export function ColorHueSlider({
  label,
  value,
  onChange,
  onInteractionEnd,
  className,
}: ColorHueSliderProps) {
  const { handlers, thumbTransition } = usePointerDrag((event) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    onChange(clampUnit((event.clientX - bounds.left) / bounds.width) * 360);
  }, onInteractionEnd);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      onChange(event.key === "Home" ? 0 : 360);
      return;
    }
    if (!["ArrowDown", "ArrowLeft", "ArrowRight", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    const direction = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : -1;
    onChange((value + direction * step + 360) % 360);
  };

  // oxlint-disable-next-line exodus/no-hardcoded-color-literals -- functional HSV hue thumb swatch
  const thumbColor = `hsl(${value} 100% 50%)`;

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(value)}
      data-slot="color-picker-hue-slider"
      className={cn(className)}
      onKeyDown={handleKeyDown}
      {...handlers}
    >
      <span
        aria-hidden="true"
        data-slot="color-picker-hue-track"
        style={{ backgroundImage: HUE_SPECTRUM_GRADIENT }}
      />
      <span
        data-slot="color-picker-hue-thumb"
        style={{
          left: `calc(${value / 360} * (100% - 16px) + 8px)`,
          backgroundColor: thumbColor,
          transition: thumbTransition,
        }}
      />
    </div>
  );
}
