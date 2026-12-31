import {
  portraitManifest as manifest,
  type PaintedPortraitPack,
  type Point,
} from "./portraitFramePack";

import expressions from "./expressions/manifest.json";

const expressionUrls = import.meta.glob<string>("./expressions/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

const SIZE = 512;
const clamp = (n: number) => Math.max(0, Math.min(255, n));
const images = new Map<string, Promise<HTMLImageElement>>();
export function loadPortraitImage(src: string): Promise<HTMLImageElement> {
  const existing = images.get(src);
  if (existing) {
    images.delete(src);
    images.set(src, existing);
    return existing;
  }
  const image = new Image();
  image.decoding = "async";
  image.src = src;
  const pending = image.decode().then(() => image);
  images.set(src, pending);
  void pending.catch(() => {
    if (images.get(src) === pending) images.delete(src);
  });
  // One character atlas is enough for every hair/outfit option. Do not retain every decoded atlas.
  while (images.size > 6) images.delete(images.keys().next().value!);
  return pending;
}
function createCanvas(size = SIZE) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  return c;
}
const luma = (r: number, g: number, b: number) => 0.25 * r + 0.5 * g + 0.25 * b;
const colorPalette: Readonly<Record<number, readonly [number, number, number]>> = {
  5: [0.9, 1.08, 0.86],
  7: [1.11, 1.04, 0.88],
  8: [0.82, 0.98, 1.18],
  11: [1.23, 0.83, 0.82],
  12: [0.8, 1.15, 0.91],
};
/** Recolor only registered pigment coverage; original luminance and authored paper grain remain. */
export function recolorPixels(
  pixels: Uint8ClampedArray,
  masks: Uint8ClampedArray,
  appearance: Pick<PaintedPortraitPack["appearance"], "skin" | "hairColor" | "color">,
) {
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue;
    const s = masks[i]! / 255;
    const c = masks[i + 1]! / 255;
    const h = masks[i + 2]! / 255;
    const r = pixels[i]!,
      g = pixels[i + 1]!,
      b = pixels[i + 2]!;
    const l = luma(r, g, b);
    const delta = [0, 0, 0];
    if (appearance.skin === 1)
      for (let k = 0; k < 3; k++) delta[k]! += s * (255 - pixels[i + k]!) * 0.2;
    if (appearance.skin === 2) for (let k = 0; k < 3; k++) delta[k]! -= s * pixels[i + k]! * 0.23;
    if (appearance.hairColor === 1) {
      delta[0]! += h * 16;
      delta[1]! += h * 4;
      delta[2]! -= h * 2;
    }
    if (appearance.hairColor === 2)
      for (let k = 0; k < 3; k++) delta[k]! -= h * pixels[i + k]! * 0.2;
    if (appearance.hairColor === 3)
      for (let k = 0; k < 3; k++) delta[k]! += h * (l * 0.6 + 80 - pixels[i + k]!) * 0.67;
    const color = colorPalette[appearance.color];
    if (color) for (let k = 0; k < 3; k++) delta[k]! += c * (l * color[k]! - pixels[i + k]!) * 0.87;
    for (let k = 0; k < 3; k++) pixels[i + k] = clamp(pixels[i + k]! + delta[k]!);
  }
}
function drawAccessory(
  ctx: CanvasRenderingContext2D,
  sheet: HTMLImageElement,
  type: "glasses" | "earrings" | "clips",
  index: number,
  position: Point,
  width: number,
  height: number,
  anchor: Point,
  rotation = 0,
  cropWidth = 1,
) {
  const sprite = manifest.accessories[type][index];
  if (!sprite) return;
  ctx.save();
  ctx.translate(position[0], position[1]);
  ctx.rotate(rotation);
  ctx.drawImage(
    sheet,
    sprite.x,
    sprite.y,
    sprite.w * cropWidth,
    sprite.h,
    -width * anchor[0],
    -height * anchor[1],
    width,
    height,
  );
  ctx.restore();
}
function drawHalo(ctx: CanvasRenderingContext2D) {
  const gradient = ctx.createRadialGradient(256, 292, 25, 256, 292, 214);
  gradient.addColorStop(0, "rgba(173,192,160,.46)");
  gradient.addColorStop(0.52, "rgba(173,192,160,.43)");
  gradient.addColorStop(0.8, "rgba(173,192,160,.19)");
  gradient.addColorStop(1, "rgba(173,192,160,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, SIZE, SIZE);
}
/** Pose-specific eye crops use the authored micro-expression artwork. They never move the hair,
 * collar, silhouette or accessories, and are painted below the original accessory layer. */
async function drawBlink(ctx: CanvasRenderingContext2D, pack: PaintedPortraitPack) {
  const character = expressions.characters[pack.id as keyof typeof expressions.characters];
  const anchor = character?.anchors[pack.pose.hair * manifest.columns + pack.pose.outfit];
  if (!character || !anchor) return;
  const src = expressionUrls["./expressions/" + character.file];
  const maskSrc = expressionUrls["./expressions/" + character.mask];
  if (!src || !maskSrc) throw new Error("Portrait expression unavailable");
  const [art, mask] = await Promise.all([
    loadPortraitImage(src),
    pack.appearance.skin ? loadPortraitImage(maskSrc) : Promise.resolve(null),
  ]);
  const { tileWidth: w, tileHeight: h } = expressions;
  const tile = document.createElement("canvas");
  tile.width = w;
  tile.height = h;
  const tx = tile.getContext("2d", { willReadFrequently: true })!;
  const sx = pack.pose.outfit * w,
    sy = pack.pose.hair * h;
  tx.drawImage(art, sx, sy, w, h, 0, 0, w, h);
  const patch = tx.getImageData(0, 0, w, h);
  if (mask) {
    tx.clearRect(0, 0, w, h);
    tx.drawImage(mask, sx, sy, w, h, 0, 0, w, h);
    recolorPixels(patch.data, tx.getImageData(0, 0, w, h).data, {
      skin: pack.appearance.skin,
      color: 0,
      hairColor: 0,
    });
  }
  const [x, y] = anchor as [number, number];
  const pixels = ctx.getImageData(x, y, w, h);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const opacity = patch.data[i + 3]! / 255;
    if (!opacity || pixels.data[i + 3]! < 245) continue;
    for (let k = 0; k < 3; k++)
      pixels.data[i + k] = Math.round(
        pixels.data[i + k]! * (1 - opacity) + patch.data[i + k]! * opacity,
      );
  }
  ctx.putImageData(pixels, x, y);
}

/** The same renderer serves avatars, localized expressions and profile-card exports. */
export async function paintPortrait(
  pack: PaintedPortraitPack,
  canvas: HTMLCanvasElement,
  halo = false,
  expression?: "blink",
) {
  const look = pack.appearance;
  const recolor = Boolean(look.skin || look.hairColor || look.color);
  const accessorized = Boolean(look.accessories || look.ear || look.hat);
  const [art, mask, accessories] = await Promise.all([
    loadPortraitImage(pack.artSrc),
    recolor || accessorized ? loadPortraitImage(pack.maskSrc) : Promise.resolve(null),
    accessorized ? loadPortraitImage(pack.accessorySrc) : Promise.resolve(null),
  ]);
  const painted = createCanvas();
  const ctx = painted.getContext("2d", { willReadFrequently: true });
  const output = canvas.getContext("2d");
  if (!ctx || !output) throw new Error("Portrait canvas unavailable");
  const { hair, outfit } = pack.pose;
  const tile = manifest.tileSize;
  ctx.drawImage(art, outfit * tile, hair * tile, tile, tile, 0, 0, SIZE, SIZE);
  let masks: Uint8ClampedArray | undefined;
  if (mask) {
    const c = createCanvas(),
      x = c.getContext("2d")!;
    const t = manifest.maskSize;
    x.drawImage(mask, outfit * t, hair * t, t, t, 0, 0, SIZE, SIZE);
    masks = x.getImageData(0, 0, SIZE, SIZE).data;
    if (recolor) {
      const pixels = ctx.getImageData(0, 0, SIZE, SIZE);
      recolorPixels(pixels.data, masks, look);
      ctx.putImageData(pixels, 0, 0);
    }
  }
  if (expression === "blink") await drawBlink(ctx, pack);
  if (accessories) {
    if (look.accessories & 1) {
      // The second atlas row is the right-facing perspective. Lens centers
      // follow the measured pupils; the temple is occluded by real front hair.
      const index = (look.frames ?? 0) + 5;
      const sprite = manifest.accessories.glasses[index];
      if (sprite) {
        const [near, far] = pack.pose.eyes;
        const dx = far[0] - near[0],
          dy = far[1] - near[1];
        const scale = Math.hypot(dx, dy) / (0.41 * sprite.w);
        const layer = createCanvas(),
          lx = layer.getContext("2d")!;
        drawAccessory(
          lx,
          accessories,
          "glasses",
          index,
          near,
          sprite.w * scale,
          sprite.h * scale,
          [0.425, index === 8 ? 0.58 : 0.51],
          Math.atan2(dy, dx),
        );
        if (masks) {
          const d = lx.getImageData(0, 0, SIZE, SIZE);
          for (let i = 0; i < d.data.length; i += 4)
            if ((i / 4) % SIZE < near[0] - sprite.w * scale * 0.2)
              d.data[i + 3] = Math.round(d.data[i + 3]! * (1 - masks[i + 2]! / 255));
          lx.putImageData(d, 0, 0);
        }
        ctx.drawImage(layer, 0, 0);
      }
    }
    if (look.ear && pack.pose.ear) {
      const index = look.ear - 1,
        sprite = manifest.accessories.earrings[index];
      if (sprite) {
        const stud = [0, 1, 4].includes(index);
        if (stud) {
          const width = index === 4 ? 15 : 12;
          drawAccessory(
            ctx,
            accessories,
            "earrings",
            index,
            pack.pose.ear,
            width,
            (width * sprite.h) / (sprite.w * 0.72),
            [0.52, 0.48],
            0,
            0.72,
          );
        } else {
          const height = index === 3 ? 30 : index === 2 ? 27 : 15;
          drawAccessory(
            ctx,
            accessories,
            "earrings",
            index,
            [pack.pose.ear[0], pack.pose.ear[1] - 3],
            (height * sprite.w) / sprite.h,
            height,
            [0.5, 0.07],
            0.03,
          );
        }
      }
    }
    if (look.hat) {
      const index = look.hat - 1;
      const sprite = manifest.accessories.clips[index];
      const point = index === 5 || index === 6 ? pack.pose.tie : pack.pose.clip;
      if (point && sprite) {
        const width = index === 4 ? 32 : index === 5 ? 42 : index === 6 ? 34 : 43;
        drawAccessory(
          ctx,
          accessories,
          "clips",
          index,
          point,
          width,
          (width * sprite.h) / sprite.w,
          [0.5, 0.5],
          -0.14,
        );
      }
    }
  }
  output.clearRect(0, 0, canvas.width, canvas.height);
  if (halo) {
    output.save();
    output.scale(canvas.width / SIZE, canvas.height / SIZE);
    drawHalo(output);
    output.restore();
  }
  output.drawImage(painted, 0, 0, canvas.width, canvas.height);
}
