import { parseBotLook } from "@exodus/contracts/bot";
import { expect, it } from "vite-plus/test";
import {
  resolvePaintedPortrait,
  portraitManifest,
} from "~/assets/avatars/painted/portraitFramePack";
import {
  motionClipUrl,
  motionManifest,
  paintedMotionState,
  resolveMotionClip,
  resolveMotionMicro,
  type PaintedMotionState,
} from "~/assets/avatars/painted/portraitMotion";

const states = ["idle", "attention", "thinking", "waiting", "resting"] as const;
it("covers five states and rotated authored alternatives for each established character", () => {
  let count = 0;
  for (const id of Object.keys(portraitManifest.characters)) {
    const pack = resolvePaintedPortrait(parseBotLook(id)!)!;
    const actor = motionManifest.actors[id]!;
    for (const state of states) {
      const pool = actor.pools[state];
      expect(pool.length).toBeGreaterThan(0);
      for (let index = 0; index < pool.length; index++) {
        const clip = resolveMotionClip(pack, state, index)!;
        expect(clip).toBe(actor.clips[pool[index]!]);
        expect(motionClipUrl(clip)).toBeTruthy();
        expect(clip.times.every((ms) => ms > 0 && ms <= 2_000)).toBe(true);
        count++;
      }
    }
    expect(motionClipUrl(resolveMotionMicro(pack)!)).toBeTruthy();
  }
  expect(count).toBe(52);
});

it("only uses the explicitly authored alternate geometry and never drops a selected accessory or color", () => {
  for (const fit of motionManifest.fits) {
    const base = parseBotLook(fit.actor)!;
    const look = {
      ...base,
      hair: fit.hair,
      outfit: fit.outfit + 19,
      accessories: fit.glasses ? 1 : 0,
    };
    const pack = resolvePaintedPortrait(look)!;
    expect(resolveMotionClip(pack, fit.state, 0)).toBe(fit);
    expect(motionClipUrl(fit)).toBeTruthy();
    expect(
      resolveMotionClip(resolvePaintedPortrait({ ...look, color: 11 })!, fit.state, 0),
    ).toBeUndefined();
    expect(
      resolveMotionClip(resolvePaintedPortrait({ ...look, ear: 3 })!, fit.state, 0),
    ).toBeUndefined();
    expect(resolveMotionMicro(pack)).toBeUndefined();
  }
  const mira = parseBotLook("mira")!;
  expect(
    resolveMotionClip(resolvePaintedPortrait({ ...mira, hair: 3, outfit: 23 })!, "idle", 0),
  ).toBeUndefined();
  expect(
    resolveMotionClip(resolvePaintedPortrait({ ...mira, accessories: 1 })!, "idle", 0),
  ).toBeUndefined();
  expect(motionManifest.fits).toHaveLength(8);
});

it.each([
  ["idle", "idle"],
  ["listening", "attention"],
  ["replying", "attention"],
  ["speaking", "attention"],
  ["thinking", "thinking"],
  ["reading", "thinking"],
  ["working", "thinking"],
  ["waiting", "waiting"],
  ["resting", "resting"],
] as const)(
  "maps existing activity %s to presentation %s",
  (activity, state: PaintedMotionState) => {
    expect(paintedMotionState(activity)).toBe(state);
  },
);
