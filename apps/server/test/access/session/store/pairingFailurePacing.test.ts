import { expect, it } from "@effect/vitest";
import { advancePairingFailureWindow } from "../../../../src/access/session/store/pairingFailurePacing.ts";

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
