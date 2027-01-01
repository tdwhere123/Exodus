import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import {
  advancePairingFailureWindow,
  makePairingFailurePacing,
  MAX_ACTIVE_PAIRING_FAILURE_DELAYS,
  PairingFailurePeer,
} from "../../../../src/access/session/store/pairingFailurePacing.ts";

it("bounds failure windows, separates peers, and expires stale counts", () => {
  let state: Parameters<typeof advancePairingFailureWindow>[0] = new Map();
  const tally = (peer: string | null, now = 0) => {
    const [delay, next] = advancePairingFailureWindow(state, peer, now);
    state = next;
    return delay;
  };
  const peer = "192.0.2.1";
  expect([tally(peer), tally(peer), tally(peer)]).toEqual([0, 0, 250]);
  expect(tally("192.0.2.2")).toBe(0);
  expect(tally(null)).toBe(0);
  for (let i = 0; i < 12; i++) tally(peer);
  expect(tally(peer)).toBe(2000);
  for (let i = 1; i <= 150; i++) tally(`198.51.100.${i}`);
  expect(state.size).toBeLessThanOrEqual(128);
  expect(tally(peer, 10_000)).toBe(0);
  expect(state.size).toBe(1);
});

// Warm the controlled clock within the original ten-second window; every
// subsequent fixture call has the existing maximum two-second delay.
const makeSaturatedPeer = Effect.gen(function* () {
  const pace = (yield* makePairingFailurePacing).pipe(
    Effect.provideService(PairingFailurePeer, "fixture-peer"),
  );
  yield* pace;
  yield* pace;
  for (let n = 1; n <= 8; n++) {
    const worker = yield* pace.pipe(Effect.forkChild);
    yield* TestClock.adjust(n * 250);
    yield* Fiber.join(worker);
  }
  return pace;
});

it.effect("bounds active delays without allowing a queued failure to return early", () =>
  Effect.gen(function* () {
    const pace = yield* makeSaturatedPeer;
    const completed = yield* Ref.make(0);
    const delay = pace.pipe(Effect.andThen(Ref.update(completed, (count) => count + 1)));
    const workers = yield* Effect.forEach(
      Array.from({ length: MAX_ACTIVE_PAIRING_FAILURE_DELAYS + 1 }),
      () => delay.pipe(Effect.forkChild),
    );
    yield* TestClock.adjust("1999 millis");
    expect(yield* Ref.get(completed)).toBe(0);
    yield* TestClock.adjust("1 millis");
    expect(yield* Ref.get(completed)).toBe(MAX_ACTIVE_PAIRING_FAILURE_DELAYS);
    yield* TestClock.adjust("1999 millis");
    expect(yield* Ref.get(completed)).toBe(MAX_ACTIVE_PAIRING_FAILURE_DELAYS);
    yield* TestClock.adjust("1 millis");
    yield* Effect.forEach(workers, Fiber.join);
    expect(yield* Ref.get(completed)).toBe(MAX_ACTIVE_PAIRING_FAILURE_DELAYS + 1);
  }),
);

it.effect("releases a delay slot when its waiting request is interrupted", () =>
  Effect.gen(function* () {
    const pace = yield* makeSaturatedPeer;
    const completed = yield* Ref.make(0);
    const delay = pace.pipe(Effect.andThen(Ref.update(completed, (count) => count + 1)));
    const active = yield* Effect.forEach(
      Array.from({ length: MAX_ACTIVE_PAIRING_FAILURE_DELAYS }),
      () => delay.pipe(Effect.forkChild),
    );
    yield* TestClock.adjust("1 millis");
    const queued = yield* delay.pipe(Effect.forkChild);
    yield* TestClock.adjust("1 millis");
    yield* Fiber.interrupt(active[0]!);
    yield* TestClock.adjust("1998 millis");
    expect(yield* Ref.get(completed)).toBe(MAX_ACTIVE_PAIRING_FAILURE_DELAYS - 1);
    yield* TestClock.adjust("2 millis");
    yield* Fiber.join(queued);
    expect(yield* Ref.get(completed)).toBe(MAX_ACTIVE_PAIRING_FAILURE_DELAYS);
  }),
);
