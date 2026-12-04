import { AnimatePresence, motion } from "motion/react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { cn } from "../cn";
import { CRISP_TRANSITION, INSTANT_TRANSITION, useExodusReducedMotion } from "./motionTokens";
import "./reasoning-effort-slider.css";

export interface ReasoningEffortStop<TId extends string = string> {
  readonly id: TId;
  readonly label: string;
  readonly shortLabel?: string | undefined;
}

export interface ReasoningEffortSliderProps<TId extends string = string> {
  readonly levels: readonly ReasoningEffortStop<TId>[];
  readonly value: TId | null | undefined;
  readonly onValueChange: (id: TId) => void;
  readonly title: ReactNode;
  readonly ariaLabel: string;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly sliderTestId?: string | undefined;
  readonly stopTestId?: ((id: TId) => string) | undefined;
  readonly stopRole?: "button" | "menuitemradio" | undefined;
}

const THUMB_INSET_PX = 14;

const SNAP_SPRING = { type: "spring", stiffness: 500, damping: 35, mass: 0.65 } as const;
const DRAG_FOLLOW_SPRING = { type: "spring", stiffness: 820, damping: 46, mass: 0.32 } as const;
const JELLY_SPRING = { type: "spring", stiffness: 620, damping: 28, mass: 0.45 } as const;

export function isOffEffortStop(id: string | null | undefined): boolean {
  if (!id) return false;
  const normalized = id.trim().toLowerCase();
  return normalized === "off" || normalized === "none";
}

/**
 * Monotonic magnetic soft-snap curve across `stopCount` detents (`0 .. 1`):
 * gently resists leaving each detent `i / (N - 1)` while preserving continuity halfway between stops.
 */
export function applyMagneticDetent(rawRatio: number, stopCount: number): number {
  const clamped = Math.min(1, Math.max(0, rawRatio));
  if (stopCount < 2) return 0;
  const step = 1 / (stopCount - 1);
  const nearestIndex = Math.round(clamped * (stopCount - 1));
  const detent = nearestIndex * step;
  const halfStep = step / 2;
  const u = Math.min(1, Math.max(-1, (clamped - detent) / halfStep));
  const easedU = 0.55 * u + 0.45 * u * u * u;
  return Math.min(1, Math.max(0, detent + easedU * halfStep));
}

export interface EffortDepthMetrics {
  readonly isOff: boolean;
  readonly depthRatio: number;
}

export function resolveEffortDepthMetrics<TId extends string>(
  levels: readonly ReasoningEffortStop<TId>[],
  index: number,
): EffortDepthMetrics {
  const clampedIndex = Math.min(Math.max(0, index), Math.max(levels.length - 1, 0));
  const stop = levels[clampedIndex];
  if (!stop || isOffEffortStop(stop.id)) {
    return { isOff: true, depthRatio: 0 };
  }

  let reasoningStopCount = 0;
  let reasoningOrdinal = 0;
  for (let i = 0; i < levels.length; i += 1) {
    if (!isOffEffortStop(levels[i]!.id)) {
      reasoningStopCount += 1;
      if (i <= clampedIndex) reasoningOrdinal += 1;
    }
  }

  const depthRatio = reasoningStopCount > 1 ? (reasoningOrdinal - 1) / (reasoningStopCount - 1) : 1;

  return {
    isOff: false,
    depthRatio,
  };
}

function safeSetPointerCapture(
  target: Element & { setPointerCapture?: (pointerId: number) => void },
  pointerId: number,
) {
  try {
    target.setPointerCapture?.(pointerId);
  } catch {
    // Synthetic pointer events in unit tests may lack an active browser pointer session.
  }
}

function safeReleasePointerCapture(
  target: Element & { releasePointerCapture?: (pointerId: number) => void },
  pointerId: number,
) {
  try {
    target.releasePointerCapture?.(pointerId);
  } catch {
    // Ignore when capture was already released by the browser.
  }
}

interface DragSession {
  pointerId: number;
  lastX: number;
  lastTime: number;
  rawRatio: number;
}

export function ReasoningEffortSlider<TId extends string = string>({
  levels,
  value,
  onValueChange,
  title,
  ariaLabel,
  disabled = false,
  className,
  sliderTestId,
  stopTestId,
  stopRole = "button",
}: ReasoningEffortSliderProps<TId>) {
  const hitRef = useRef<HTMLDivElement>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const decayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [dragRawRatio, setDragRawRatio] = useState<number | null>(null);
  const [pressed, setPressed] = useState(false);
  const [stretch, setStretch] = useState(0);

  const reducedMotion = useExodusReducedMotion();

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- clears any pending pointer-velocity stretch decay timer on unmount
  useEffect(
    () => () => {
      if (decayTimerRef.current !== null) {
        clearTimeout(decayTimerRef.current);
        decayTimerRef.current = null;
      }
    },
    [],
  );

  if (levels.length === 0) return null;

  const matchedIndex = value != null ? levels.findIndex((item) => item.id === value) : -1;
  const committedIndex = matchedIndex >= 0 ? matchedIndex : 0;
  const maxIndex = Math.max(levels.length - 1, 1);

  const isDragging = dragRawRatio !== null;
  const previewIndex = isDragging
    ? Math.min(levels.length - 1, Math.max(0, Math.round(dragRawRatio * maxIndex)))
    : committedIndex;
  const previewStop = levels[previewIndex] ?? levels[0]!;
  const displayRatio = isDragging
    ? applyMagneticDetent(dragRawRatio, levels.length)
    : levels.length > 1
      ? committedIndex / maxIndex
      : 0;
  const ratioPct = `${displayRatio * 100}%`;

  const depth = resolveEffortDepthMetrics(levels, previewIndex);
  const isCompactAxis =
    levels.length >= 2 &&
    levels.length <= 5 &&
    levels.every((item) => (item.shortLabel ?? item.label).length <= 8);

  const clearDecayTimer = () => {
    if (decayTimerRef.current !== null) {
      clearTimeout(decayTimerRef.current);
      decayTimerRef.current = null;
    }
  };

  const resetDragVisuals = () => {
    clearDecayTimer();
    dragSessionRef.current = null;
    setDragRawRatio(null);
    setPressed(false);
    setStretch(0);
  };

  const resolveRawRatio = (clientX: number): number => {
    const el = hitRef.current;
    if (!el || levels.length <= 1) return 0;
    const rect = el.getBoundingClientRect();
    const useInset = rect.width > THUMB_INSET_PX * 2;
    const origin = useInset ? rect.left + THUMB_INSET_PX : rect.left;
    const span = useInset ? rect.width - THUMB_INSET_PX * 2 : Math.max(1, rect.width);
    return Math.min(1, Math.max(0, (clientX - origin) / span));
  };

  const commitByIndex = (nextIndex: number) => {
    if (disabled || levels.length === 0) return;
    const clamped = Math.min(levels.length - 1, Math.max(0, nextIndex));
    const chosen = levels[clamped];
    if (chosen && chosen.id !== value) {
      onValueChange(chosen.id);
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0 || levels.length < 2) return;
    event.preventDefault();
    event.currentTarget.focus();
    safeSetPointerCapture(event.currentTarget, event.pointerId);

    const rawRatio = resolveRawRatio(event.clientX);
    dragSessionRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastTime: performance.now(),
      rawRatio,
    };
    setPressed(true);
    setStretch(0);
    setDragRawRatio(rawRatio);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    const now = performance.now();
    const dt = Math.max(1, now - session.lastTime);
    const velocity = Math.abs(event.clientX - session.lastX) / dt;
    const rawRatio = resolveRawRatio(event.clientX);

    session.lastX = event.clientX;
    session.lastTime = now;
    session.rawRatio = rawRatio;

    setDragRawRatio(rawRatio);

    if (!reducedMotion) {
      const nextStretch = Math.min(0.15, velocity * 0.085);
      setStretch(nextStretch);
      clearDecayTimer();
      decayTimerRef.current = setTimeout(() => {
        decayTimerRef.current = null;
        setStretch(0);
      }, 72);
    }
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    const finalRatio = resolveRawRatio(event.clientX);
    const chosenIndex = Math.round(finalRatio * maxIndex);
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    resetDragVisuals();
    commitByIndex(chosenIndex);
  };

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    resetDragVisuals();
  };

  const handleLostPointerCapture = () => {
    if (dragSessionRef.current !== null) {
      resetDragVisuals();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || levels.length < 2) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      commitByIndex(committedIndex - 1);
    } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      commitByIndex(committedIndex + 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      commitByIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      commitByIndex(levels.length - 1);
    }
  };

  const thumbScaleX = reducedMotion
    ? 1
    : isDragging && stretch > 0.005
      ? 1 + stretch
      : pressed
        ? 0.95
        : 1;
  const thumbScaleY = reducedMotion
    ? 1
    : isDragging && stretch > 0.005
      ? Math.max(0.93, 1 - stretch * 0.42)
      : pressed
        ? 0.95
        : 1;

  const positionTransition = reducedMotion
    ? INSTANT_TRANSITION
    : isDragging
      ? DRAG_FOLLOW_SPRING
      : SNAP_SPRING;

  const spanStyle = {
    "--effort-depth": `${Math.round(depth.depthRatio * 100)}%`,
    "--effort-sheen-opacity": depth.isOff ? 0 : Number((0.25 + 0.75 * displayRatio).toFixed(3)),
  } as CSSProperties;

  return (
    <div
      data-slot="effort-slider-tray"
      data-disabled={disabled || undefined}
      className={cn(className)}
    >
      <div data-slot="effort-slider-head">
        <span data-slot="effort-slider-title">{title}</span>
        <span data-slot="effort-slider-value-slot">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={previewStop.id}
              data-slot="effort-slider-value"
              data-off={depth.isOff || undefined}
              initial={reducedMotion ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
            >
              {previewStop.label}
            </motion.span>
          </AnimatePresence>
        </span>
      </div>

      {levels.length >= 2 ? (
        <div
          ref={hitRef}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={ariaLabel}
          aria-valuemin={0}
          aria-valuemax={levels.length - 1}
          aria-valuenow={previewIndex}
          aria-valuetext={previewStop.label}
          aria-disabled={disabled || undefined}
          data-slot="effort-slider-hit"
          data-dragging={isDragging || undefined}
          data-testid={sliderTestId}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={handleLostPointerCapture}
          onKeyDown={handleKeyDown}
        >
          <div data-slot="effort-slider-capsule" aria-hidden="true">
            <div data-slot="effort-slider-pips">
              {levels.map((level, index) => {
                const pipRatio = index / maxIndex;
                const covered = pipRatio <= displayRatio + 0.085;
                return (
                  <span
                    key={level.id}
                    data-slot="effort-slider-pip"
                    data-covered={covered || undefined}
                    style={{ left: `${pipRatio * 100}%` }}
                  />
                );
              })}
            </div>
            <div
              data-slot="effort-slider-fill-clip"
              data-off={depth.isOff || undefined}
              style={spanStyle}
            >
              <div data-slot="effort-slider-fill-span">
                <motion.div
                  data-slot="effort-slider-fill"
                  data-off={depth.isOff || undefined}
                  initial={false}
                  animate={{ left: ratioPct }}
                  transition={positionTransition}
                />
              </div>
            </div>
            <div data-slot="effort-slider-span" style={spanStyle}>
              <motion.div
                data-slot="effort-slider-thumb"
                data-off={depth.isOff || undefined}
                initial={false}
                animate={{
                  left: ratioPct,
                  scaleX: thumbScaleX,
                  scaleY: thumbScaleY,
                }}
                transition={{
                  left: positionTransition,
                  scaleX: reducedMotion ? INSTANT_TRANSITION : JELLY_SPRING,
                  scaleY: reducedMotion ? INSTANT_TRANSITION : JELLY_SPRING,
                }}
              />
            </div>
          </div>
        </div>
      ) : null}

      <div
        data-slot="effort-slider-stops"
        data-layout={isCompactAxis ? "axis" : "grid"}
        role={stopRole === "menuitemradio" ? "group" : "group"}
        style={
          isCompactAxis
            ? undefined
            : { gridTemplateColumns: `repeat(${Math.max(levels.length, 1)}, minmax(0, 1fr))` }
        }
      >
        {levels.map((level, index) => {
          const isActive = index === previewIndex;
          const align = index === 0 ? "start" : index === levels.length - 1 ? "end" : "center";
          const axisCenterStyle =
            isCompactAxis && align === "center"
              ? {
                  left: `calc(${THUMB_INSET_PX}px + (100% - ${THUMB_INSET_PX * 2}px) * ${index / maxIndex})`,
                }
              : undefined;
          return (
            <button
              key={level.id}
              type="button"
              role={stopRole === "menuitemradio" ? "menuitemradio" : undefined}
              aria-checked={stopRole === "menuitemradio" ? isActive : undefined}
              aria-pressed={stopRole === "button" ? isActive : undefined}
              disabled={disabled}
              data-slot="effort-slider-stop"
              data-align={align}
              data-active={isActive || undefined}
              data-testid={stopTestId ? stopTestId(level.id) : undefined}
              style={axisCenterStyle}
              onClick={() => {
                if (!disabled && level.id !== value) {
                  onValueChange(level.id);
                }
              }}
            >
              {level.shortLabel ?? level.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
