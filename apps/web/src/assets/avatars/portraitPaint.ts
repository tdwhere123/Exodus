import { portraitCrop } from "./portraitPerformance";
import type { BotLook } from "@exodus/contracts/bot";
import { paintLife } from "./pastimes/portraitLife";
import {
  paintActivity,
  separateHead,
  followGaze,
  type ActivitySheet,
  skinTones,
  usesActivity,
} from "./portraitActions";
import { dressPortrait } from "./portraitTextiles";
import { paintOutfit } from "./portraitOutfits";
import { paintHeadwear } from "./portraitHeadwear";
import { paintJewelry } from "./portraitJewelry";
import { drawPortraitDetails, portraitPigments, poseForLook, hasPastime } from "./portraitDetails";

// Midtone samples from the hair and cloth of the original twelve paintings.
// Measuring each material separately preserves the ink and paper highlights
// when, for example, changing dark coils to silver or pale linen to teal.
const midtones: Record<BotLook["id"], readonly [number, number]> = {
  ada: [55, 176],
  arun: [102, 112],
  clara: [97, 154],
  ellis: [207, 119],
  finn: [109, 87],
  hugo: [209, 92],
  lan: [211, 225],
  mira: [58, 111],
  nila: [215, 124],
  noah: [49, 89],
  ren: [56, 137],
  xi: [51, 159],
};

function wash(pigment: string | undefined, midtone: number) {
  if (!pigment) return null;
  const rgb = Number.parseInt(pigment.slice(1), 16);
  const target = [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
  const tones = new Uint8ClampedArray(256 * 3);
  // Widen the narrow brown range to keep film grain soft under silver.
  const lift = midtone < 120 && target[0]! > 210;
  const dark = lift ? Math.min(42, midtone * 0.23) : 22;
  const light = lift ? midtone * 1.2 : midtone;
  for (let level = 0; level < 256; level++) {
    const shade = Math.max(0, (level - dark) / (light - dark));
    for (let c = 0; c < 3; c++) {
      const ink = [52, 30, 24][c]!;
      const base = target[c]!;
      tones[level * 3 + c] =
        shade <= 1
          ? ink + (base - ink) * shade
          : base + (level - light) * (midtone > 150 ? 1.1 : 0.82);
    }
  }
  return tones;
}

let workbench: CanvasRenderingContext2D | null = null;
function materialPass(source: HTMLVideoElement | HTMLImageElement) {
  // One readback surface for the list, released from any individual portrait.
  if (!workbench) {
    const scratch = document.createElement("canvas");
    scratch.width = 640;
    scratch.height = 400;
    workbench = scratch.getContext("2d", { willReadFrequently: true });
  }
  if (!workbench) return null;
  workbench.drawImage(source, 0, 0);
  return workbench.getImageData(0, 0, 640, 400);
}

// The daily films store the material number in luminance to preserve
// single-pixel details (hairlines, fingertips and the shirt opening) in
// 4:2:0 video. Recover the same masks used by the older colour-key films.
function unpackMaterials(data: Uint8ClampedArray) {
  for (let row = 0; row < 400; row++) {
    const end = (row + 1) * 2560;
    for (let i = end - 1280; i < end; i += 4) {
      const luma = data[i + 1]!;
      // Keep the scarf apart from the ink on Lan's cheek and chin.
      data[i + 3] = luma >= 85 && luma < 111 ? 255 : 0;
      if (luma < 111) {
        const coverage = luma >= 68 ? 140 : luma < 5 ? 0 : 14 + luma * 1.54;
        data[i] = data[i + 1] = data[i + 2] = coverage;
      } else if (luma < 152) {
        data[i] = 251;
        data[i + 1] = 90;
        data[i + 2] = 109;
      } else if (luma < 208) {
        data[i] = 55;
        data[i + 1] = 198;
        data[i + 2] = 66;
      } else {
        data[i] = 76;
        data[i + 1] = 149;
        data[i + 2] = 253;
      }
    }
  }
}

// The two halves share one timebase. Left is the painting, right is a
// z-tested material pass: hair / skin / fabric in red / green / blue, grey
// for props and facial ink. All four inks have the same luma (140) so
// chroma subsampling cannot leak colour across the transparent silhouette.
function tint(image: ImageData, look: BotLook, frame: number, limit?: number[]) {
  const { base, target } = skinTones(look);
  const data = image.data;
  if (hasPastime(look)) unpackMaterials(data);
  const [hair, wool] = midtones[look.id];
  const hairTones = wash(portraitPigments.hair[look.hairColor - 1], hair);
  const tailored = look.outfit === 17 || look.outfit === 18;
  if (tailored) dressPortrait(image, look, frame, wool);
  const clothTones = tailored ? null : wash(portraitPigments.wool[look.color - 1], wool);
  for (let row = 0; row < 400; row++) {
    const start = row * 640 * 4;
    for (let i = start; i < start + 1280; i += 4) {
      const red = data[i + 1280]!;
      const green = data[i + 1281]!;
      const blue = data[i + 1282]!;
      const opacity = (red * 0.299 + green * 0.587 + blue * 0.114 - 14) * 2.3;
      if (limit && row * 2 >= limit[(i - start) / 4]!) {
        data[i + 3] = 0;
        continue;
      }
      data[i + 3] = opacity;
      if (opacity <= 0) continue;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      if (green > Math.max(red, blue) + 14) {
        if (!look.skin) continue;
        const strength = Math.min(
          1,
          (green - Math.max(red, blue)) / 90,
          Math.max(0, (r - 67) / 66),
        );
        if (look.skin === 1) {
          data[i] = r + (285 - r) * 0.38 * strength;
          data[i + 1] = g + (240 - g) * 0.38 * strength;
          data[i + 2] = b + (199 - b) * 0.38 * strength;
        } else if (look.skin === 2) {
          data[i] = r * (1 - 0.19 * strength);
          data[i + 1] = g * (1 - 0.32 * strength);
          data[i + 2] = b * (1 - 0.33 * strength);
        } else {
          // Preserve the local modelling of the cheeks and the painted eyelids.
          const depth = Math.min(1.1, Math.max(0.25, (r - 52) / (base[0] - 52)));
          data[i] = r + (target[0] - base[0]) * strength * depth;
          data[i + 1] = g + (target[1] - base[1]) * strength * depth;
          data[i + 2] = b + (target[2] - base[2]) * strength * depth;
        }
        continue;
      }
      const tones = red > blue ? hairTones : clothTones;
      if (!tones) continue;
      const saturation = Math.max(red, blue) - Math.max(green, Math.min(red, blue));
      if (saturation <= 12) continue;
      const mix = Math.min(1, (saturation - 12) / 65);
      let level = (r * 77 + g * 150 + b * 29) >> 8;
      // Protect the drawn edge at the hairline. A very dark original has
      // almost no luminance separation between hair and its contour.
      if (
        tones === hairTones &&
        (look.hairColor === 3 || look.hairColor === 6) &&
        hair < 120 &&
        level < 120
      ) {
        const m = i + 1280;
        const edge = Math.min(
          data[m - 8] ?? 0,
          data[m + 8] ?? 0,
          data[m - 5120] ?? 0,
          data[m + 5120] ?? 0,
        );
        if (edge < 160) level = Math.round(level * 0.56);
      }
      const offset = level * 3;
      data[i] = r + (tones[offset]! - r) * mix;
      data[i + 1] = g + (tones[offset + 1]! - g) * mix;
      data[i + 2] = b + (tones[offset + 2]! - b) * mix;
    }
  }
}

// The original shoulder hid the ends of these two locks. As the sitter
// leans over the page the missing hair becomes visible behind the ear.
function paintNape(ctx: CanvasRenderingContext2D, look: BotLook, frame: number, edge: number[]) {
  if (look.id !== "ren" && look.id !== "finn") return;
  const turn = poseForLook(look, frame).skull;
  if (turn >= 1.5) return;
  const theo = look.id === "ren";
  const root = theo ? 122 : 135;
  ctx.save();
  ctx.globalCompositeOperation = "destination-over";
  ctx.translate(root, edge[root]! / 2 - Math.max(0, turn - 0.5) * 14);
  ctx.fillStyle = portraitPigments.hair[look.hairColor - 1] ?? (theo ? "#44251d" : "#77391c");
  ctx.strokeStyle = theo ? "#3c241b" : "#582c1a";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  if (theo) {
    ctx.moveTo(-18, -23);
    ctx.lineTo(20, -26);
    ctx.lineTo(24, -7);
    ctx.quadraticCurveTo(15, 9, 0, 1);
    ctx.quadraticCurveTo(-12, -2, -18, -23);
  } else {
    ctx.moveTo(-18, -15);
    ctx.lineTo(22, -27);
    ctx.quadraticCurveTo(28, 1, 11, 2);
    ctx.quadraticCurveTo(9, 8, -5, 1);
    ctx.quadraticCurveTo(-14, -1, -18, -15);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

// Assemble clothing, hands and jewellery in camera space before cropping.
// Reuse one synchronous drawing surface across all small portraits.
let portraitSurface: HTMLCanvasElement | undefined;

export function paintPortrait(
  canvas: HTMLCanvasElement,
  source: HTMLVideoElement | HTMLImageElement,
  look: BotLook,
  frame: number,
  sheet?: ActivitySheet,
) {
  const crop = canvas.width !== 320 && hasPastime(look);
  if (crop && !portraitSurface) {
    portraitSurface = document.createElement("canvas");
    portraitSurface.width = 320;
    portraitSurface.height = 400;
  }
  const target = crop ? portraitSurface! : canvas;
  const ctx = target.getContext("2d");
  if (!ctx) return;
  const image = materialPass(source);
  if (!image) return;
  const activity = usesActivity(look) ? sheet : undefined;
  tint(
    image,
    look,
    frame,
    separateHead(look.id) ? undefined : activity?.limits[look.id][frame - 1],
  );
  const dx = (target.width - 320) / 2;
  if (activity) ctx.clearRect(0, 0, canvas.width, canvas.height);
  else ctx.putImageData(image, dx, 0, 0, 0, 320, 400);
  ctx.save();
  ctx.translate(dx, 0);
  if (activity) paintActivity(ctx, look, frame, activity, false);
  else if (look.outfit === 1)
    paintOutfit(ctx, image, look, poseForLook(look, frame).thorax, midtones[look.id][1]);
  ctx.save();
  if (activity && workbench) {
    if (look.accessories & 2) {
      ctx.save();
      ctx.scale(0.5, 0.5);
      drawPortraitDetails(ctx, { ...look, accessories: 2, hair: 0 }, frame);
      ctx.restore();
    }
    workbench.putImageData(image, 0, 0, 0, 0, 320, 400);
    // Filtering a rotated crop must not sample the adjacent material pass.
    workbench.clearRect(320, 0, 320, 400);
    followGaze(ctx, look, frame);
    paintNape(ctx, look, frame, activity.limits[look.id][frame - 1]!);
    ctx.drawImage(workbench.canvas, 0, 0, 320, 400, 0, 0, 320, 400);
  }
  paintJewelry(ctx, look, frame);
  paintHeadwear(ctx, look, frame);
  ctx.save();
  ctx.scale(0.5, 0.5);
  // The new jacket and rolled sleeve cover the original pin placement.
  const pinOnSleeve =
    target.width === 320 && (look.id === "finn" || look.id === "ellis") && hasPastime(look);
  drawPortraitDetails(
    ctx,
    activity || pinOnSleeve ? { ...look, accessories: look.accessories & ~2 } : look,
    frame,
  );
  ctx.restore();
  ctx.restore();
  if (activity) paintActivity(ctx, look, frame, activity, true);
  // Keep the lenses of the camera and binoculars out of tiny faces.
  else if (target.width === 320 && !(crop && (look.id === "finn" || look.id === "hugo"))) {
    paintLife(ctx, look, frame, image);
  }
  ctx.restore();
  if (crop) {
    const face = canvas.getContext("2d");
    if (!face) return;
    const [x, y, size] = portraitCrop[look.id];
    face.imageSmoothingQuality = "high";
    face.clearRect(0, 0, canvas.width, canvas.height);
    face.drawImage(target, x, y, size, size, 0, 0, canvas.width, canvas.height);
  }
  canvas.dataset.ready = "";
}
