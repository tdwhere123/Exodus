import { animate, motion, useMotionValue } from "motion/react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "../cn";
import { observeResize } from "../dom/observeResize";
import { useExodusReducedMotion } from "./motionTokens";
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
const DRAG_ACTIVATION_PX = 3;
const OPTIMISTIC_ROLLBACK_MS = 2500;

/** Critically smooth snap spring: swift arrival with zero jittery bounce or recoil. */
const GLIDE_SPRING = {
  type: "spring",
  stiffness: 430,
  damping: 38,
  mass: 0.65,
} as const;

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
  startX: number;
  hasMoved: boolean;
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
  const spanRef = useRef<HTMLDivElement>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const xAnimationRef = useRef<ReturnType<typeof animate> | null>(null);
  const initializedTrackRef = useRef(false);
  const x = useMotionValue(0);

  const [spanWidth, setSpanWidth] = useState(0);
  const [dragPreviewIndex, setDragPreviewIndex] = useState<number | null>(null);
  const [pressed, setPressed] = useState(false);
  const [optimisticState, setOptimisticState] = useState<{
    readonly pending: TId | null;
    readonly basePropValue: TId | null | undefined;
    readonly levelsKey: string;
  }>({ pending: null, basePropValue: value, levelsKey: "" });

  const reducedMotion = useExodusReducedMotion();
  const levelsKey = levels.map((item) => item.id).join("\u0000");

  // Keep the chosen stop active immediately after click/drag release so async RPC round-trips
  // never cause the thumb to snap back to the old level before jumping forward again.
  const activeOptimistic =
    optimisticState.pending !== null &&
    optimisticState.levelsKey === levelsKey &&
    optimisticState.basePropValue === value &&
    optimisticState.pending !== value &&
    levels.some((item) => item.id === optimisticState.pending)
      ? optimisticState.pending
      : null;

  const effectiveValue = activeOptimistic ?? value;
  const matchedIndex =
    effectiveValue != null ? levels.findIndex((item) => item.id === effectiveValue) : -1;
  const committedIndex = matchedIndex >= 0 ? matchedIndex : 0;
  const maxIndex = Math.max(levels.length - 1, 1);
  const isDragging = dragPreviewIndex !== null;
  const previewIndex = isDragging ? dragPreviewIndex : committedIndex;
  const previewStop = levels[previewIndex] ?? levels[0];
  const committedRatio = levels.length > 1 ? committedIndex / maxIndex : 0;
  const previewRatio = levels.length > 1 ? previewIndex / maxIndex : 0;

  // Safety rollback if a parent command rejects without changing `value`.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- clears stale optimistic effort if async commit fails
  useEffect(() => {
    if (activeOptimistic === null) return;
    const timeoutId = window.setTimeout(() => {
      setOptimisticState((current) =>
        current.pending === activeOptimistic
          ? { pending: null, basePropValue: value, levelsKey }
          : current,
      );
    }, OPTIMISTIC_ROLLBACK_MS);
    return () => window.clearTimeout(timeoutId);
  }, [activeOptimistic, levelsKey, value]);

  const hasTrack = levels.length >= 2;
  // Measure travel span width once before paint and on resize so thumb + fill move purely via GPU `transform`.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads DOM track span width via ResizeObserver for GPU translateX positioning
  useLayoutEffect(() => {
    if (!hasTrack) return;
    const spanEl = spanRef.current;
    if (!spanEl) return;
    const measure = () => {
      const nextWidth = spanEl.getBoundingClientRect().width;
      if (nextWidth > 0) {
        setSpanWidth((current) => (Math.abs(current - nextWidth) < 0.5 ? current : nextWidth));
      }
    };
    measure();
    return observeResize(spanEl, measure);
  }, [hasTrack]);

  // Drive GPU `x` smoothly whenever committed stop or track width changes outside active pointer dragging.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- syncs imperative MotionValue `x` with committed stop target
  useLayoutEffect(() => {
    if (spanWidth <= 0 || dragSessionRef.current !== null) return;
    const targetX = committedRatio * spanWidth;
    xAnimationRef.current?.stop();
    xAnimationRef.current = null;
    if (!initializedTrackRef.current || reducedMotion) {
      initializedTrackRef.current = true;
      x.jump(targetX);
      return;
    }
    xAnimationRef.current = animate(x, targetX, GLIDE_SPRING);
  }, [committedRatio, reducedMotion, spanWidth, x]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- stops any active MotionValue animation on unmount
  useEffect(
    () => () => {
      xAnimationRef.current?.stop();
      xAnimationRef.current = null;
    },
    [],
  );

  if (levels.length === 0 || !previewStop) return null;

  const depth = resolveEffortDepthMetrics(levels, previewIndex);
  const isCompactAxis =
    levels.length >= 2 &&
    levels.length <= 5 &&
    levels.every((item) => (item.shortLabel ?? item.label).length <= 8);

  const animateTrackTo = (targetX: number) => {
    xAnimationRef.current?.stop();
    xAnimationRef.current = null;
    if (reducedMotion || spanWidth <= 0) {
      x.jump(targetX);
      return;
    }
    xAnimationRef.current = animate(x, targetX, GLIDE_SPRING);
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
    if (!chosen) return;
    if (spanWidth > 0) {
      const nextRatio = levels.length > 1 ? clamped / maxIndex : 0;
      animateTrackTo(nextRatio * spanWidth);
    }
    if (chosen.id !== effectiveValue) {
      setOptimisticState({ pending: chosen.id, basePropValue: value, levelsKey });
    }
    if (chosen.id !== value) {
      onValueChange(chosen.id);
    }
  };

  const resetDragState = () => {
    dragSessionRef.current = null;
    setDragPreviewIndex(null);
    setPressed(false);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0 || levels.length < 2) return;
    event.preventDefault();
    event.currentTarget.focus();
    safeSetPointerCapture(event.currentTarget, event.pointerId);

    const rawRatio = resolveRawRatio(event.clientX);
    const nearestIndex = Math.min(levels.length - 1, Math.max(0, Math.round(rawRatio * maxIndex)));
    dragSessionRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      hasMoved: false,
      rawRatio,
    };
    setPressed(true);
    setDragPreviewIndex(nearestIndex);
    if (spanWidth > 0) {
      animateTrackTo((nearestIndex / maxIndex) * spanWidth);
    }
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    if (!session.hasMoved && Math.abs(event.clientX - session.startX) < DRAG_ACTIVATION_PX) {
      return;
    }
    session.hasMoved = true;

    const rawRatio = resolveRawRatio(event.clientX);
    session.rawRatio = rawRatio;

    if (spanWidth > 0) {
      xAnimationRef.current?.stop();
      xAnimationRef.current = null;
      x.set(rawRatio * spanWidth);
    }

    const nearestIndex = Math.min(levels.length - 1, Math.max(0, Math.round(rawRatio * maxIndex)));
    setDragPreviewIndex((current) => (current === nearestIndex ? current : nearestIndex));
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    const finalRatio = resolveRawRatio(event.clientX);
    const chosenIndex = Math.min(levels.length - 1, Math.max(0, Math.round(finalRatio * maxIndex)));
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    resetDragState();
    commitByIndex(chosenIndex);
  };

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    resetDragState();
    if (spanWidth > 0) {
      animateTrackTo(committedRatio * spanWidth);
    }
  };

  const handleLostPointerCapture = () => {
    if (dragSessionRef.current !== null) {
      resetDragState();
      if (spanWidth > 0) {
        animateTrackTo(committedRatio * spanWidth);
      }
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

  const spanStyle = {
    "--effort-depth": `${Math.round(depth.depthRatio * 100)}%`,
    "--effort-sheen-opacity": depth.isOff ? 0 : Number((0.25 + 0.75 * previewRatio).toFixed(3)),
  } as CSSProperties;

  const trackPositionStyle = spanWidth > 0 ? { left: 0, x } : { left: `${previewRatio * 100}%` };

  return (
    <div
      data-slot="effort-slider-tray"
      data-disabled={disabled || undefined}
      className={cn(className)}
    >
      <div data-slot="effort-slider-head">
        <span data-slot="effort-slider-title">{title}</span>
        <span data-slot="effort-slider-value-slot">
          <span
            key={previewStop.id}
            data-slot="effort-slider-value"
            data-off={depth.isOff || undefined}
          >
            {previewStop.label}
          </span>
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
          data-pressed={pressed || undefined}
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
                const covered = index <= previewIndex;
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
                  style={trackPositionStyle}
                />
              </div>
            </div>
            <div ref={spanRef} data-slot="effort-slider-span" style={spanStyle}>
              <motion.div
                data-slot="effort-slider-thumb"
                data-off={depth.isOff || undefined}
                style={trackPositionStyle}
              />
            </div>
          </div>
        </div>
      ) : null}

      <div
        data-slot="effort-slider-stops"
        data-layout={isCompactAxis ? "axis" : "grid"}
        role="group"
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
              onClick={() => commitByIndex(index)}
            >
              {level.shortLabel ?? level.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
