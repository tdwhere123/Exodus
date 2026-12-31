import {
  formatBotLook,
  parseBotLook,
  normalizeBotLook,
  PAINTED_BOT_PORTRAIT_IDS,
} from "@exodus/contracts/bot";
import { describe, expect, it } from "vite-plus/test";
import {
  resolvePaintedPortrait,
  portraitManifest,
} from "~/assets/avatars/painted/portraitFramePack";
import { recolorPixels } from "~/assets/avatars/painted/paintPortrait";

describe("painted wardrobe", () => {
  it("resolves all 155 exact authored geometry combinations and never substitutes a different look", () => {
    let count = 0;
    for (const id of PAINTED_BOT_PORTRAIT_IDS) {
      const base = normalizeBotLook(parseBotLook(id)!);
      const c = portraitManifest.characters[id]!;
      for (let hair = 0; hair < c.hairCount; hair++)
        for (let outfit = 19; outfit <= 23; outfit++) {
          const look = { ...base, hair, outfit };
          const pack = resolvePaintedPortrait(parseBotLook(formatBotLook(look))!)!;
          expect(pack.pose.hair).toBe(hair);
          expect(pack.pose.outfit).toBe(outfit - 19);
          expect(pack.artSrc).toBeTruthy();
          expect(pack.maskSrc).toBeTruthy();
          expect(
            pack.pose.eyes.every((p) => p.every((v) => Number.isFinite(v) && v >= 0 && v <= 512)),
          ).toBe(true);
          count++;
        }
    }
    expect(count).toBe(155);
    expect(portraitManifest.accessories.clips).toHaveLength(8);
    expect(portraitManifest.accessories.earrings).toHaveLength(6);
    expect(portraitManifest.accessories.glasses).toHaveLength(10);
  });
  it("retains the two reserved IDs without redirecting them to another character", () => {
    expect(resolvePaintedPortrait(parseBotLook("lan")!)).toBeUndefined();
    expect(resolvePaintedPortrait(parseBotLook("hugo")!)).toBeUndefined();
    expect(resolvePaintedPortrait(parseBotLook("ren")!)?.id).toBe("ren");
  });
  it("changes only covered material pixels and preserves opacity", () => {
    const pixels = new Uint8ClampedArray([80, 100, 120, 255, 200, 150, 110, 255, 80, 100, 120, 0]);
    const masks = new Uint8ClampedArray([0, 255, 0, 255, 0, 0, 0, 255, 0, 255, 0, 255]);
    const original = pixels.slice();
    recolorPixels(pixels, masks, { hairColor: 0, skin: 0, color: 12 });
    expect(Array.from(pixels.slice(0, 3))).not.toEqual(Array.from(original.slice(0, 3)));
    expect(Array.from(pixels.slice(3))).toEqual(Array.from(original.slice(3)));
  });
});
