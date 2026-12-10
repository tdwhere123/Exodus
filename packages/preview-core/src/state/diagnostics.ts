// @effect-diagnostics globalDate:off globalTimers:off -- Pacing and sleep utilities run inside non-Effect Playwright callbacks.

export const DIAGNOSTIC_BUFFER_LIMIT = 200;
export const ACTION_TIMELINE_LIMIT = 50;

export const pushBounded = <A>(buffer: Array<A>, entry: A, limit = DIAGNOSTIC_BUFFER_LIMIT) => {
  buffer.push(entry);
  if (buffer.length > limit) buffer.splice(0, buffer.length - limit);
};

export const SCREENCAST_ACK_PACE_MS = 100;
export const SCREENCAST_SETTLE_MS = 200;
export const SCREENCAST_MOTION_FRAMES = 4;
const SCREENCAST_MOTION_WINDOW_MS = 300;
export const SCREENCAST_MOTION_QUALITY = 50;
export const VIEWER_STILL_TIMEOUT_MS = 2_000;
export const VIEWER_OUTPUT_LIMIT = 64;
export const RECORDING_SCREENCAST_OPTIONS = {
  format: "jpeg",
  quality: 90,
  everyNthFrame: 1,
} as const;
export const RECORDING_BINARY_EXPORT_MIN_BYTES = 8 * 1024 * 1024;
export const RECORDING_DOWNLOAD_TIMEOUT_MS = 5_000;
export const AGENT_CURSOR_MOVE_MS = 160;
export const AGENT_CURSOR_CLICK_LEAD_MS = 40;

/**
 * State a stalled viewer cannot miss compacts its backlog. Keeping the latest `control`
 * and `viewport` entries alongside the newest one-shot events ensures input mapping stays
 * valid without leaking stale dropped frames.
 */
export const compactViewerBacklog = <T extends { readonly _tag: string }>(
  queued: ReadonlyArray<T>,
  next: T,
  limit = VIEWER_OUTPUT_LIMIT,
): { readonly retained: ReadonlyArray<T>; readonly dropped: ReadonlyArray<T> } => {
  const items = [...queued, next];
  const state = (["control", "viewport"] as const).flatMap(
    (tag) => items.findLast((item) => item._tag === tag) ?? [],
  );
  const rest = items.filter(
    (item) => item._tag !== "frame" && item._tag !== "control" && item._tag !== "viewport",
  );
  const restBudget = Math.max(0, limit - state.length);
  return {
    retained: [...(restBudget === 0 ? [] : rest.slice(-restBudget)), ...state],
    dropped: queued,
  };
};

export const nextScreencastAckDelayMs = (
  arrivedAt: number,
  now: number,
  paceMs = SCREENCAST_ACK_PACE_MS,
) => Math.max(0, arrivedAt + paceMs - now);

export interface ScreencastMotionTracker {
  onFrame(arrivedAt: number, scrolledAt: number): number | null;
  onSettled(): { readonly restoreFullResolution: boolean; readonly emitStill: boolean };
  markPotentiallyDropped(): void;
}

export const createScreencastMotionTracker = (): ScreencastMotionTracker => {
  let motion = false;
  let mayHaveDropped = false;
  const recentFrames: Array<number> = [];
  return {
    markPotentiallyDropped() {
      mayHaveDropped = true;
    },
    onFrame(arrivedAt, scrolledAt) {
      recentFrames.push(arrivedAt);
      while (
        recentFrames.length > 0 &&
        recentFrames[0]! < arrivedAt - SCREENCAST_MOTION_WINDOW_MS
      ) {
        recentFrames.shift();
      }
      if (
        !motion &&
        recentFrames.length >= SCREENCAST_MOTION_FRAMES &&
        arrivedAt - scrolledAt < SCREENCAST_MOTION_WINDOW_MS
      ) {
        motion = true;
        return 0.5;
      }
      if (motion && arrivedAt - scrolledAt > SCREENCAST_SETTLE_MS) {
        motion = false;
        recentFrames.length = 0;
        return 1;
      }
      return null;
    },
    onSettled() {
      const wasDropped = mayHaveDropped;
      const wasMotion = motion;
      mayHaveDropped = false;
      if (motion) {
        motion = false;
        recentFrames.length = 0;
      }
      return {
        restoreFullResolution: wasMotion,
        emitStill: wasMotion || wasDropped,
      };
    },
  };
};

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

export const num = (value: unknown, fallback = 0) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

export const modifiersOf = (message: Record<string, unknown>) => {
  const value = num(message["modifiers"]);
  return Number.isInteger(value) && value >= 0 && value < 16 ? value : 0;
};

export const sleepUntil = (deadline: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now())));
