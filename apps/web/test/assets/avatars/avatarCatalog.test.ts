import {
  BUILT_IN_BOT_PORTRAIT_IDS,
  PAINTED_BOT_PORTRAIT_IDS,
  formatBotLook,
  parseBotLook,
} from "@exodus/contracts/bot";
// @effect-diagnostics nodeBuiltinImport:off - validates compiled avatar WebP assets on disk.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";
import {
  getNeighborAvatarById,
  NEIGHBOR_AVATARS,
  SELECTABLE_NEIGHBOR_AVATARS,
} from "~/assets/avatars/avatarCatalog";
import { resolveBotPortrait } from "~/assets/avatars/portraitMedia";

interface SharpMetadata {
  readonly width?: number;
  readonly height?: number;
  readonly channels?: number;
  readonly hasAlpha?: boolean;
}

interface SharpRawOutput {
  readonly data: Buffer;
  readonly info: { readonly width: number; readonly height: number; readonly channels: number };
}

type SharpFactory = (path: string) => {
  metadata(): Promise<SharpMetadata>;
  ensureAlpha(): {
    raw(): {
      toBuffer(options: { resolveWithObject: true }): Promise<SharpRawOutput>;
    };
  };
};

const testDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const avatarsDir = NodePath.resolve(testDir, "../../../src/assets/avatars");
const repoRoot = NodePath.resolve(testDir, "../../../../..");
const sharp = NodeModule.createRequire(NodePath.join(repoRoot, "scripts/package.json"))(
  "sharp",
) as SharpFactory;

const MAX_TOTAL_AVATAR_BYTES = 500 * 1024;

describe("avatarCatalog", () => {
  it("lists 12 neighbors evenly across young, middle, and senior generations", () => {
    expect(NEIGHBOR_AVATARS).toHaveLength(12);
    const ids = new Set(NEIGHBOR_AVATARS.map((entry) => entry.id));
    expect(ids.size).toBe(12);

    const byGeneration = {
      young: NEIGHBOR_AVATARS.filter((entry) => entry.generation === "young"),
      middle: NEIGHBOR_AVATARS.filter((entry) => entry.generation === "middle"),
      senior: NEIGHBOR_AVATARS.filter((entry) => entry.generation === "senior"),
    };
    expect(byGeneration.young).toHaveLength(4);
    expect(byGeneration.middle).toHaveLength(4);
    expect(byGeneration.senior).toHaveLength(4);

    const sources = NEIGHBOR_AVATARS.flatMap((entry) => [entry.headshot.src, entry.halfBody.src]);
    expect(sources.every((src) => typeof src === "string" && src.length > 0)).toBe(true);
    expect(new Set(sources).size).toBe(14);
    expect(SELECTABLE_NEIGHBOR_AVATARS.map(({ id }) => id)).toEqual([...PAINTED_BOT_PORTRAIT_IDS]);
  });

  it("looks up neighbors by id and returns undefined for unknown ids", () => {
    expect(getNeighborAvatarById("xi")?.displayName).toBe("Xi");
    expect(getNeighborAvatarById("arun")?.generation).toBe("middle");
    expect(getNeighborAvatarById("hugo")?.generation).toBe("senior");
    expect(getNeighborAvatarById("unknown-neighbor")).toBeUndefined();
  });

  it("keeps the material masks registered for all authored hair and wardrobe tiles", async () => {
    for (const entry of SELECTABLE_NEIGHBOR_AVATARS) {
      const path = NodePath.join(avatarsDir, "painted", "atlas", `${entry.id}-mask.webp`);
      const { data, info } = await sharp(path)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info.width).toBe(5 * 256);
      expect(info.height).toBe((entry.id === "mira" ? 4 : 3) * 256);
      for (let h = 0; h < info.height / 256; h++) {
        for (let o = 0; o < 5; o++) {
          let cloth = 0;
          for (let y = 0; y < 256; y++)
            for (let x = 0; x < 256; x++) {
              if (data[((h * 256 + y) * info.width + o * 256 + x) * 4 + 1]! >= 128) cloth++;
            }
          expect(
            cloth,
            `${entry.id} hair ${h} outfit ${o} must retain visible garment pigment`,
          ).toBeGreaterThan(2000);
        }
      }
    }
    // Previously the long/braided hair guard swallowed whole jackets, and exposed
    // cardigan necks were incorrectly classified as cloth. Check actual atlas pixels.
    const points = [
      ["mira", 3, 2, 139, 172, 0],
      ["mira", 2, 2, 139, 172, 0],
      ["nila", 2, 2, 135, 182, 0],
      ["arun", 2, 2, 130, 177, 0],
      ["mira", 3, 0, 158, 228, 1],
      ["nila", 2, 2, 180, 228, 1],
      ["mira", 3, 0, 72, 195, 2],
    ] as const;
    for (const [id, h, o, x, y, channel] of points) {
      const { data, info } = await sharp(
        NodePath.join(avatarsDir, "painted", "atlas", `${id}-mask.webp`),
      )
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const i = ((h * 256 + y) * info.width + o * 256 + x) * 4;
      expect(data[i + channel]!).toBeGreaterThan(160);
      for (let c = 0; c < 3; c++) if (c !== channel) expect(data[i + c]!).toBeLessThan(50);
    }
  });

  it("keeps the same person and saved look when switching between portrait sizes", () => {
    for (const entry of NEIGHBOR_AVATARS) {
      expect(resolveBotPortrait(entry.id, "headshot")?.src).toBe(entry.headshot.src);
      expect(resolveBotPortrait(entry.halfBody.src, "headshot")?.src).toBe(entry.headshot.src);
    }
    const token = formatBotLook({ ...parseBotLook("lan")!, outfit: 17, skin: 1 });
    const saved = getNeighborAvatarById(token)!;
    expect(resolveBotPortrait(saved.headshot.src, "half-body")).toEqual({
      src: saved.halfBody.src,
      look: parseBotLook(token),
      customized: true,
    });
  });

  it("ignores look fragments on unrelated and mismatched images", () => {
    const token = formatBotLook({ ...parseBotLook("lan")!, outfit: 17, skin: 1 });
    expect(
      resolveBotPortrait(`https://example.org/avatar.webp#${token}`, "headshot"),
    ).toBeUndefined();
    const mira = getNeighborAvatarById("mira")!;
    expect(resolveBotPortrait(`${mira.headshot.src}#${token}`, "headshot")).toBeUndefined();
  });

  it("keeps ten authored posters and four legacy transparent posters below 500 KiB", async () => {
    let totalBytes = 0;

    for (const entry of NEIGHBOR_AVATARS) {
      const painted = SELECTABLE_NEIGHBOR_AVATARS.some(({ id }) => entry.id === id);
      for (const variant of painted
        ? (["headshot"] as const)
        : (["headshot", "half-body"] as const)) {
        const filePath = painted
          ? NodePath.join(avatarsDir, "painted", "atlas", `${entry.id}-poster.webp`)
          : NodePath.join(avatarsDir, entry.generation, `${entry.id}-${variant}.webp`);
        expect(NodeFS.existsSync(filePath), `missing compiled WebP at ${filePath}`).toBe(true);

        const stat = NodeFS.statSync(filePath);
        totalBytes += stat.size;

        const instance = sharp(filePath);
        const meta = await instance.metadata();
        expect(meta.hasAlpha, `${filePath} should keep alpha transparency`).toBe(true);
        expect(meta.channels).toBe(4);

        const expectedMetrics = variant === "headshot" ? entry.headshot : entry.halfBody;
        expect(meta.width).toBe(expectedMetrics.width);
        expect(meta.height).toBe(expectedMetrics.height);
        expect(meta.width ?? 0).toBeGreaterThanOrEqual(150);
        expect(meta.height ?? 0).toBeGreaterThanOrEqual(painted ? 192 : 200);

        const aspect = (meta.width ?? 1) / (meta.height ?? 1);
        expect(aspect).toBeGreaterThan(0.5);
        expect(aspect).toBeLessThan(1.1);

        expect(expectedMetrics.opticalCenter.x).toBeGreaterThan(0.35);
        expect(expectedMetrics.opticalCenter.x).toBeLessThan(0.65);
        expect(expectedMetrics.opticalCenter.y).toBeGreaterThan(0.35);
        expect(expectedMetrics.opticalCenter.y).toBeLessThan(0.65);

        const { data, info } = await instance
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        let transparentBorderPixels = 0;
        for (let y = 0; y < info.height; y += 1) {
          for (let x = 0; x < info.width; x += 1) {
            const isBorder = x === 0 || x === info.width - 1 || y === 0 || y === info.height - 1;
            if (!isBorder) continue;
            const alpha = data[(y * info.width + x) * 4 + 3] ?? 255;
            if (alpha === 0) {
              transparentBorderPixels += 1;
            }
          }
        }
        expect(
          transparentBorderPixels,
          `${filePath} should have transparent exterior`,
        ).toBeGreaterThan(50);
      }
    }

    expect(totalBytes).toBeLessThan(MAX_TOTAL_AVATAR_BYTES);
  });
});

it("provides shipped artwork for every built-in Bot portrait contract ID", () => {
  expect(NEIGHBOR_AVATARS.map(({ id }) => id)).toEqual([...BUILT_IN_BOT_PORTRAIT_IDS]);
});
