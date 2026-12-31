import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

export const PairingFailurePeer = Context.Reference<string | null | undefined>(
  "@exodus/server/access/session/PairingFailurePeer",
  { defaultValue: () => undefined },
);
type FailureWindow = { readonly startedAt: number; readonly count: number };
type FailureWindows = ReadonlyMap<string, FailureWindow>;
const WINDOW_MS = 10_000;
const MAX_WINDOWS = 128;

// Small process-local pause on definitive unknown-code failures, not a hard limiter.
// Successful exchanges and known-code rejections do not wait here.
export function advancePairingFailureWindow(
  current: FailureWindows,
  peer: string | null,
  now: number,
): readonly [number, FailureWindows] {
  const next = new Map(current);
  for (const [key, window] of next) {
    if (now < window.startedAt || now - window.startedAt >= WINDOW_MS) next.delete(key);
  }
  let key = peer ?? "unknown";
  if (!next.has(key) && next.size >= MAX_WINDOWS - 1) key = "overflow";
  const previous = next.get(key);
  const count = Math.min(10, (previous?.count ?? 0) + 1);
  next.set(key, { startedAt: previous?.startedAt ?? now, count });
  return [Math.max(0, count - 2) * 250, next];
}

export const makePairingFailurePacing = Effect.gen(function* () {
  const windows = yield* Ref.make<FailureWindows>(new Map());
  return Effect.gen(function* () {
    const peer = yield* PairingFailurePeer;
    if (peer === undefined) return;
    const now = yield* Clock.currentTimeMillis;
    const waitMs = yield* Ref.modify(windows, (current) =>
      advancePairingFailureWindow(current, peer, now),
    );
    if (waitMs > 0) yield* Effect.sleep(Duration.millis(waitMs));
  });
});
