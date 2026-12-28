import type { BotLook } from "@exodus/contracts/bot";
import { portraitPigments } from "./portraitDetails";

// The armholes, front opening and lower hem move independently as the shoulders
// turn. Sample the painted seams on the same three poses as the Blender bodice.
type Cut = readonly [
  neckX: number,
  neckY: number,
  neckHalfWidth: number,
  chestX: number,
  hemX: number,
  underarmLeft: number,
  underarmRight: number,
];

const patterns: Partial<Record<BotLook["id"], readonly [Cut, Cut, Cut]>> = {
  clara: [
    [151, 194, 42, 183, 173, 105, 218],
    [154, 194, 44, 181, 176, 101, 207],
    [163, 201, 49, 168, 163, 98, 229],
  ],
  mira: [
    [164, 218, 49, 187, 181, 93, 239],
    [163, 218, 48, 186, 182, 95, 236],
    [155, 218, 48, 165, 167, 80, 231],
  ],
  xi: [
    [157, 199, 50, 184, 181, 133, 222],
    [148, 199, 50, 166, 161, 114, 208],
    [141, 204, 46, 153, 151, 93, 196],
  ],
  ada: [
    [194, 218, 56, 218, 207, 144, 252],
    [183, 218, 56, 203, 198, 121, 241],
    [161, 218, 59, 168, 169, 88, 234],
  ],
  ellis: [
    [165, 197, 64, 201, 201, 120, 266],
    [159, 197, 60, 177, 186, 99, 249],
    [153, 197, 59, 160, 158, 76, 246],
  ],
};

type Ink = CanvasRenderingContext2D;

function panel(ctx: Ink, seam: Path2D, shade: string) {
  ctx.fillStyle = shade;
  ctx.fill(seam);

  ctx.setLineDash([]);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.lineWidth = 16;
  ctx.strokeStyle = "#462719";
  ctx.stroke(seam);
  ctx.lineWidth = 11;
  ctx.strokeStyle = "#906346";
  ctx.stroke(seam);

  ctx.lineWidth = 8;
  ctx.lineCap = "butt";
  ctx.strokeStyle = "#f1d29b";
  ctx.setLineDash([1.65, 4.9]);
  ctx.stroke(seam);
  ctx.setLineDash([]);
}

function cutFabric(ctx: Ink, p: (i: number) => number, lightFabric: boolean) {
  const x = p(0),
    y = p(1),
    r = p(2),
    sternum = p(3),
    hem = p(4);
  const yoke = new Path2D();
  const start = x - r - 6,
    finish = x + r + 6;
  yoke.moveTo(start, 151);
  yoke.lineTo(start, y);

  yoke.bezierCurveTo(x - r + 6, y + 49, sternum - 33, y + 53, sternum - 33, y + 96);
  yoke.quadraticCurveTo(hem - 37, 381, hem - 37, 414);
  yoke.lineTo(hem + 37, 414);
  yoke.quadraticCurveTo(hem + 40, 366, sternum + 33, y + 96);
  yoke.bezierCurveTo(sternum + 28, y + 63, x + r - 8, y + 43, finish, y);
  yoke.lineTo(finish, 151);
  panel(ctx, yoke, lightFabric ? "#70908b" : "#ffe5bb");
}

// The material pass separates skin and props, but folded cuffs share
// the cloth material. Clip their silhouettes in front of the new placket.
function foldedSleeves(ctx: Ink, look: BotLook, p: (i: number) => number) {
  const id = look.id;
  let cuffs: Path2D;
  if (id === "xi") {
    const left = p(5),
      right = p(6) - 8;
    cuffs = new Path2D(
      `M 0 332 H ${left - 14} Q${left + 21} 331 ${left + 11} 372 L${left + 7} 399 H0Z M320 263 L${right} 307 Q${right - 18} 348 278 378 H320Z`,
    );
  } else if (id === "clara") {
    const hand = p(3);
    cuffs = new Path2D(
      `M0 314 L${hand - 80} 317 Q${hand - 61} 329 ${hand - 30} 320 L${hand + 8} 339 Q${hand - 56} 390 76 387 H0Z M320 277 L${hand + 19} 308 Q${hand + 12} 401 306 391 H320Z`,
    );
  } else return;
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#fff";
  ctx.fill(cuffs);
}

let table: Ink | null = null;
export function paintOutfit(
  ctx: Ink,
  image: ImageData,
  look: BotLook,
  thorax: number,
  original: number,
) {
  const poses = patterns[look.id];
  if (look.outfit !== 1 || !poses) return;
  if (!table) {
    const surface = document.createElement("canvas");
    surface.width = 320;
    surface.height = 249;
    table = surface.getContext("2d", { willReadFrequently: true });
  }
  if (!table) return;
  const from = thorax < 1 ? 0 : 1;
  const a = poses[from],
    b = poses[from + 1]!;
  const point = (i: number) => a[i]! + (b[i]! - a[i]!) * (thorax - from);
  const pigment = portraitPigments.wool[look.color - 1];
  const rgb = pigment ? Number.parseInt(pigment.slice(1), 16) : 0;
  const base = rgb
    ? ((rgb >> 16) * 77 + ((rgb >> 8) & 255) * 150 + (rgb & 255) * 29) / 256
    : original;
  table.clearRect(0, 0, 320, 249);
  table.save();
  table.translate(0, -151);
  cutFabric(table, point, base > 185);
  foldedSleeves(table, look, point);
  table.restore();
  const swatch = table.getImageData(0, 0, 320, 249);
  const cloth = swatch.data;
  const paint = image.data;
  const minLight = Math.min(76, base * 0.64);
  // Clip to visible cloth only, preserving the ink over folds, buttons and cuffs.
  for (let y = 151; y < 400; y++) {
    for (let x = 0; x < 320; x++) {
      const i = (y * 640 + x) * 4;
      const j = ((y - 151) * 320 + x) * 4;
      if (!cloth[j + 3]) continue;
      const m = i + 1280;
      const blue = paint[m + 2]! - Math.max(paint[m + 1]!, paint[m]!);
      const light = (paint[i]! * 77 + paint[i + 1]! * 150 + paint[i + 2]! * 29) / 256;
      const wash = Math.min(1, Math.max(0, (light - minLight) / (base * 0.98 - minLight)));
      const value = 0.95 + ((light - base) / Math.max(170, base)) * 0.65;
      cloth[j + 3] =
        (cloth[j + 3]! * Math.min(1, Math.max(0, (blue - 10) / 70)) * wash * paint[i + 3]!) / 255;
      cloth[j] = cloth[j]! * value;
      cloth[j + 1] = cloth[j + 1]! * value;
      cloth[j + 2] = cloth[j + 2]! * value;
    }
  }
  table.putImageData(swatch, 0, 0);
  ctx.drawImage(table.canvas, 0, 151);
}
