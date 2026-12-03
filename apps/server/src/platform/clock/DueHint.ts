import * as Effect from "effect/Effect";

// Backstop for a write path that forgets to invalidate; the tick still runs every few minutes.
export const DUE_HINT_MAX_AGE_MS = 10 * 60 * 1_000;

export interface DueHint {
  readonly invalidate: Effect.Effect<void>;
  readonly version: Effect.Effect<number>;
  readonly isIdle: (nowMs: number) => Effect.Effect<boolean>;
  readonly record: (readVersion: number, dueAtMs: number, nowMs: number) => Effect.Effect<void>;
  readonly peekDueAtMs: () => number | null;
  /** Drops a reached deadline without bumping `version`, so an in-flight `record` still lands. */
  readonly consumeIfDue: (nowMs: number) => void;
}

const liveHints = new Set<DueHint>();

/** Completes the scheduler's sleep when a hint is invalidated. Bound by `Scheduler`. */
let notifyDueWork: Effect.Effect<void> = Effect.void;
let currentSleepUntilMs = Number.POSITIVE_INFINITY;

export const bindDueWorkWake = (wake: Effect.Effect<void>): void => {
  notifyDueWork = wake;
};

/** No-op unless `wake` is still the bound notifier, so a later Scheduler keeps its Queue. */
export const unbindDueWorkWake = (wake: Effect.Effect<void>): void => {
  if (notifyDueWork !== wake) return;
  notifyDueWork = Effect.void;
  currentSleepUntilMs = Number.POSITIVE_INFINITY;
};

export const setCurrentSleepUntilMs = (ms: number): void => {
  currentSleepUntilMs = ms;
};

export const earliestDueAtMs = (
  nowMs: number,
  capMs: number = DUE_HINT_MAX_AGE_MS,
  undispatchedRetryMs: number = 1_000,
): number => {
  let earliest = nowMs + capMs;
  for (const hint of liveHints) {
    const dueAtMs = hint.peekDueAtMs();
    // Consumed/in-flight work has no peek; sleeping 0ms on it would spin the loop.
    if (dueAtMs === null) continue;
    if (dueAtMs > nowMs) {
      earliest = Math.min(earliest, dueAtMs);
      continue;
    }
    // Still peeked and already due: this tick did not dispatch it (became due after
    // consumePastDue / isIdle). Retry with a floor instead of dropping to the 10min cap.
    earliest = Math.min(earliest, nowMs + undispatchedRetryMs);
  }
  return earliest;
};

export const consumePastDue = (nowMs: number): void => {
  for (const hint of liveHints) hint.consumeIfDue(nowMs);
};

/**
 * Remembers when a poller next has work so idle scheduler ticks skip SQL.
 * `invalidate` after every write that can move work earlier; a tick records
 * only if no write happened since it read `version`.
 *
 * Untracked until `track` / `acquire`; otherwise `earliestDueAtMs` never sees it.
 */
export const make = (): DueHint => {
  let version = 0;
  let hint: { readonly dueAtMs: number; readonly checkedAtMs: number } | null = null;
  return {
    invalidate: Effect.sync(() => {
      version++;
      hint = null;
    }).pipe(Effect.andThen(Effect.suspend(() => notifyDueWork))),
    version: Effect.sync(() => version),
    isIdle: (nowMs: number) =>
      Effect.sync(
        () =>
          hint !== null && hint.dueAtMs > nowMs && nowMs - hint.checkedAtMs < DUE_HINT_MAX_AGE_MS,
      ),
    record: (readVersion: number, dueAtMs: number, nowMs: number) =>
      Effect.suspend(() => {
        if (readVersion !== version) return Effect.void;
        hint = { dueAtMs, checkedAtMs: nowMs };
        return dueAtMs < currentSleepUntilMs ? notifyDueWork : Effect.void;
      }),
    peekDueAtMs: () => hint?.dueAtMs ?? null,
    consumeIfDue: (nowMs) => {
      if (hint !== null && hint.dueAtMs <= nowMs) hint = null;
    },
  };
};

export const track = (hint: DueHint): DueHint => {
  liveHints.add(hint);
  return hint;
};

export const drop = (hint: DueHint): void => {
  liveHints.delete(hint);
};

/** Tracks the hint and drops it when the current scope closes. */
export const acquire = () =>
  Effect.sync(() => track(make())).pipe(
    Effect.tap((hint) => Effect.addFinalizer(() => Effect.sync(() => drop(hint)))),
  );
