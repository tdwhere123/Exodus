import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as MutableRef from "effect/MutableRef";
import * as Ref from "effect/Ref";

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

export interface DueHintCoordinator {
  readonly hints: Ref.Ref<ReadonlySet<DueHint>>;
  readonly sleepUntilMs: Ref.Ref<number>;
  readonly wake: Effect.Effect<void>;
}

export const DueHintCoordinator = Context.Reference<DueHintCoordinator | undefined>(
  "@exodus/server/platform/clock/DueHintCoordinator",
  { defaultValue: () => undefined },
);

const attachSync = (hint: DueHint, coordinator: DueHintCoordinator, coordinators: Ref.Ref<ReadonlySet<DueHintCoordinator>>) => {
  const attached = Ref.getUnsafe(coordinators);
  if (attached.has(coordinator)) return;
  const nextAttached = new Set(attached);
  nextAttached.add(coordinator);
  MutableRef.set(coordinators.ref, nextAttached);
  MutableRef.update(coordinator.hints.ref, (current) => {
    if (current.has(hint)) return current;
    const next = new Set(current);
    next.add(hint);
    return next;
  });
};

export const attachToCoordinator = (hint: DueHint, coordinator: DueHintCoordinator): void => {
  const target = hintCoordinators.get(hint);
  if (target === undefined) {
    MutableRef.update(coordinator.hints.ref, (current) => {
      if (current.has(hint)) return current;
      const next = new Set(current);
      next.add(hint);
      return next;
    });
    return;
  }
  if (Ref.getUnsafe(target.dropped)) return;
  attachSync(hint, coordinator, target.coordinators);
};

export const detachFromCoordinator = (hint: DueHint, coordinator: DueHintCoordinator): void => {
  MutableRef.update(coordinator.hints.ref, (current) => {
    if (!current.has(hint)) return current;
    const next = new Set(current);
    next.delete(hint);
    return next;
  });
  const target = hintCoordinators.get(hint);
  if (target !== undefined) {
    MutableRef.update(target.coordinators.ref, (current) => {
      if (!current.has(coordinator)) return current;
      const next = new Set(current);
      next.delete(coordinator);
      return next;
    });
  }
};

// WeakMap keyed by hint instance only bridges synchronous track/drop with the scoped coordinators;
// no DueHint instance is retained past its own lifetime and independent runtimes share zero state.
const hintCoordinators = new WeakMap<
  DueHint,
  {
    readonly coordinators: Ref.Ref<ReadonlySet<DueHintCoordinator>>;
    readonly dropped: Ref.Ref<boolean>;
  }
>();

export const earliestDueAtMs = (
  nowMs: number,
  capMs: number = DUE_HINT_MAX_AGE_MS,
  undispatchedRetryMs: number = 1_000,
  hints: Iterable<DueHint> = [],
): number => {
  let earliest = nowMs + capMs;
  for (const hint of hints) {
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

export const consumePastDue = (nowMs: number, hints: Iterable<DueHint> = []): void => {
  for (const hint of hints) hint.consumeIfDue(nowMs);
};

/**
 * Remembers when a poller next has work so idle scheduler ticks skip SQL.
 * `invalidate` after every write that can move work earlier; a tick records
 * only if no write happened since it read `version`.
 *
 * Scoped to the active `DueHintCoordinator` (`Scheduler`) in context when acquired or invoked.
 */
export const make = (): DueHint => {
  const state = Ref.makeUnsafe<{
    readonly version: number;
    readonly hint: { readonly dueAtMs: number; readonly checkedAtMs: number } | null;
  }>({ version: 0, hint: null });
  const coordinators = Ref.makeUnsafe<ReadonlySet<DueHintCoordinator>>(new Set());
  const dropped = Ref.makeUnsafe(false);

  const ensureAttached = Effect.gen(function* () {
    if (yield* Ref.get(dropped)) return;
    const coordinator = yield* DueHintCoordinator;
    if (coordinator !== undefined) {
      attachSync(self, coordinator, coordinators);
    }
  });

  const self: DueHint = {
    invalidate: Effect.gen(function* () {
      yield* ensureAttached;
      yield* Ref.update(state, (current) => ({
        version: current.version + 1,
        hint: null,
      }));
      for (const coordinator of yield* Ref.get(coordinators)) {
        yield* coordinator.wake;
      }
    }),
    version: ensureAttached.pipe(
      Effect.andThen(Effect.map(Ref.get(state), (current) => current.version)),
    ),
    isIdle: (nowMs: number) =>
      ensureAttached.pipe(
        Effect.andThen(
          Effect.map(
            Ref.get(state),
            (current) =>
              current.hint !== null &&
              current.hint.dueAtMs > nowMs &&
              nowMs - current.hint.checkedAtMs < DUE_HINT_MAX_AGE_MS,
          ),
        ),
      ),
    record: Effect.fn("DueHint.record")(function* (
      readVersion: number,
      dueAtMs: number,
      nowMs: number,
    ) {
      yield* ensureAttached;
      const recorded = yield* Ref.modify(state, (current) =>
        readVersion !== current.version
          ? ([false, current] as const)
          : ([
              true,
              { version: current.version, hint: { dueAtMs, checkedAtMs: nowMs } },
            ] as const),
      );
      if (!recorded) return;
      for (const coordinator of yield* Ref.get(coordinators)) {
        const sleepUntilMs = yield* Ref.get(coordinator.sleepUntilMs);
        if (dueAtMs < sleepUntilMs) {
          yield* coordinator.wake;
        }
      }
    }),
    peekDueAtMs: () => Ref.getUnsafe(state).hint?.dueAtMs ?? null,
    consumeIfDue: (nowMs) => {
      MutableRef.update(state.ref, (current) =>
        current.hint !== null && current.hint.dueAtMs <= nowMs
          ? { ...current, hint: null }
          : current,
      );
    },
  };
  hintCoordinators.set(self, { coordinators, dropped });
  return self;
};

export const track = (hint: DueHint): DueHint => {
  const entry = hintCoordinators.get(hint);
  if (entry !== undefined) {
    MutableRef.set(entry.dropped.ref, false);
  }
  return hint;
};

export const drop = (hint: DueHint): void => {
  const entry = hintCoordinators.get(hint);
  if (entry === undefined) return;
  MutableRef.set(entry.dropped.ref, true);
  const active = Ref.getUnsafe(entry.coordinators);
  for (const coordinator of active) {
    MutableRef.update(coordinator.hints.ref, (current) => {
      if (!current.has(hint)) return current;
      const next = new Set(current);
      next.delete(hint);
      return next;
    });
  }
  MutableRef.set(entry.coordinators.ref, new Set());
};

/** Attaches a hint to the current `Scheduler`'s `DueHintCoordinator` and drops it when the scope closes. */
export const acquire = Effect.fn("DueHint.acquire")(function* () {
  const hint = make();
  const coordinator = yield* DueHintCoordinator;
  if (coordinator !== undefined) {
    attachToCoordinator(hint, coordinator);
  }
  yield* Effect.addFinalizer(() => Effect.sync(() => drop(hint)));
  return hint;
});
