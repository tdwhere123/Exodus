import type { BotLook } from "@exodus/contracts/bot";
import atlasURL from "./activities.bin?url";
import { costumes, poseForLook, portraitPigments } from "./portraitDetails";

type Context = CanvasRenderingContext2D;
type RGB = readonly [number, number, number];
type Layer = [
  action: boolean,
  variants: number[],
  leftCuff: number,
  bone: number,
  depth: number,
  color: number,
  material: string,
  loops: number[],
  coordinates: number[],
  shapes: [number, number[]][],
];

export interface ActivitySheet {
  draws: Layer[];
  tracks: number[][];
  weights: number[][];
  bases: number[];
  limits: Record<BotLook["id"], number[][]>;
}

let pending: Promise<ActivitySheet> | undefined;
export function loadActivities() {
  return (pending ??= fetch(atlasURL)
    .then((response) => {
      if (!response.ok || !response.body) throw new Error("Portrait artwork unavailable");
      return new Response(
        response.body.pipeThrough(new DecompressionStream("gzip")),
      ).json() as Promise<ActivitySheet>;
    })
    .catch((error: unknown) => {
      pending = undefined;
      throw error;
    }));
}

export function separateHead(id: BotLook["id"]) {
  // The original forearm crosses Xi's cheek, and the book cuts across Mira's braid.
  return id === "xi" || id === "mira";
}

export function usesActivity(look: BotLook) {
  // Made-to-measure clothes stay on the full Blender performance.
  if (look.outfit === 17 || look.outfit === 18) return false;
  // Keep the original painted hands where the sitter already performs the
  // requested action. Their sleeves and contact shadows are part of the film.
  const native =
    !look.outfit ||
    (look.outfit === 1 && ["mira", "xi", "clara", "ada", "ellis"].includes(look.id));
  if (!native) return true;
  if ((look.id === "xi" && look.habit === 7) || (look.id === "mira" && look.habit === 1))
    return false;
  return look.habit > 0 && look.habit < 9;
}

// Each set of landmarks is in the same 320 × 400 camera as the portrait.
// Lay the shoulder line under the jaw, then solve the wrist independently.
type Fit = readonly [
  fabric: number,
  complexion: number,
  shoulder: number,
  width: number,
  nearEarX: number,
  nearEarY: number,
  frontEarX: number,
  frontEarY: number,
  lipX: number,
  lipY: number,
];
const fit: Record<BotLook["id"], Fit> = {
  ada: [5, 0xd57836, 203, 260, 139, 142, 101, 145, 212, 134],
  arun: [4, 0xea9954, 191, 282, 102, 132, 90, 121, 196, 117],
  clara: [5, 0xffbb89, 207, 249, 145, 162, 118, 146, 196, 187],
  ellis: [8, 0xaa572b, 199, 284, 108, 124, 91, 123, 201, 123],
  finn: [3, 0xffc18a, 212, 284, 141, 147, 109, 148, 218, 130],
  hugo: [2, 0xfbb474, 205, 279, 119, 131, 90, 129, 204, 132],
  lan: [13, 0xffb669, 215, 270, 135, 160, 101, 152, 224, 125],
  mira: [0, 0xd97931, 213, 262, 143, 149, 102, 146, 205, 182],
  nila: [1, 0xe99749, 216, 264, 141, 164, 89, 157, 190, 146],
  noah: [2, 0x985030, 187, 283, 116, 124, 92, 118, 200, 114],
  ren: [8, 0xe98f49, 190, 276, 111, 129, 104, 126, 192, 127],
  xi: [5, 0xffb76a, 192, 264, 122, 136, 101, 140, 196, 106],
};
const cuts = [0, 1, 4, 6, 0, 2, 3, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const motions = [-1, 0, 2, 3, 1, 4, 5, 6, 7, -1];
const complexion = [0xffdbb4, 0xf8af77, 0xed9b53, 0xce8048, 0xb56535, 0x894933];

function rgb(color: number): RGB {
  return [color >> 16, (color >> 8) & 255, color & 255];
}
export function skinTones(look: BotLook) {
  const base = rgb(fit[look.id][1]);
  const [r, g, b] = base;
  let target: RGB = base;
  if (look.skin === 1)
    target = [r * 0.62 + 285 * 0.38, g * 0.62 + 240 * 0.38, b * 0.62 + 199 * 0.38];
  if (look.skin === 2) target = [r * 0.81, g * 0.68, b * 0.67];
  if (look.skin >= 3) target = rgb(complexion[look.skin - 3]!);
  return { base, target };
}

function shade(color: number, base: number, target: RGB) {
  const [r, g, b] = rgb(color);
  const [x, y, z] = rgb(base);
  const luminosity = (r * 35 + g * 52 + b * 13) / (x * 35 + y * 52 + z * 13);
  function component(i: number, ratio: number) {
    const amount = luminosity * 0.68 + 0.32 * ratio;
    return Math.round(target[i]! * Math.min(1, amount) + Math.max(0, amount - 1) * 85);
  }
  return `rgb(${component(0, r / x)},${component(1, g / y)},${component(2, b / z)})`;
}

// A dry brush is built once in cloth coordinates. Short, broken bristles
// pick up the ochre light of the reference drawings. The weave moves with
// each sleeve and does not spill over its seam or over the face.
let weave: CanvasPattern | null = null;
function gouache(ctx: Context) {
  if (!weave) {
    const tile = document.createElement("canvas");
    tile.width = tile.height = 480;
    const pen = tile.getContext("2d");
    if (!pen) return;
    let seed = 8325;
    function random() {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    for (let row = -1; row <= 5; row++) {
      for (let col = -1; col <= 6; col++) {
        const x = col * 80 + (row % 2) * 33 + 32 * random();
        const y = row * 95 + 17 * random();
        pen.save();
        pen.translate(x, y);
        pen.rotate(-0.98 + random() * 0.36);
        const w = 38 + random() * 38;
        pen.fillStyle = random() > 0.28 ? "#ffcc80" : "#692e25";
        const opacity = 0.043 + random() * 0.055;
        for (let i = 0; i < 16; i++) {
          const length = w * (0.51 + random() * 0.61);
          const margin = (w - length) * 0.48 + random() * 11;
          const offset = i * 0.74;
          pen.globalAlpha = opacity * (0.32 + random() * 0.8);
          pen.beginPath();
          pen.moveTo(margin, offset);
          pen.quadraticCurveTo(w * 0.52, offset - 3, length + margin, offset);
          pen.quadraticCurveTo(w * 0.55, offset + 2.3, margin, offset);
          pen.fill();
        }
        pen.restore();
      }
    }
    weave = ctx.createPattern(tile, "repeat");
    weave?.setTransform(new DOMMatrix().scale(1.58));
  }
  if (weave) {
    ctx.fillStyle = weave;
    ctx.fill("evenodd");
  }
}

// Stable paper flecks sit on the clothing and skin only, never on the transparent margin.
let grain: CanvasPattern | null = null;
function texture(ctx: Context) {
  if (!grain) {
    const paper = document.createElement("canvas");
    paper.width = paper.height = 128;
    const brush = paper.getContext("2d");
    if (!brush) return;
    const noise = brush.createImageData(128, 128);
    let seed = 367;
    for (let i = 0; i < noise.data.length; i += 4) {
      seed = (Math.imul(1664525, seed) + 1013904223) | 0;
      const value = seed < 0 ? 255 : 34;
      noise.data[i] = value;
      noise.data[i + 1] = value * 0.9;
      noise.data[i + 2] = value * 0.72;
      noise.data[i + 3] = (seed >>> 27) * 0.43;
    }
    brush.putImageData(noise, 0, 0);
    grain = ctx.createPattern(paper, "repeat");
  }
  if (grain) {
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillStyle = grain;
    ctx.fillRect(0, 0, 320, 400);
  }
}

let easel: Context | null = null;
let buffer = new Float32Array(0);

// The collar belongs to the thorax, but the two upper corners of the neck
// move with the skull. Bend the skin, its outline and its wash together and
// leave all the stitches below the collar anchored to the shirt.
interface Nape {
  widen: number;
  lean: number;
  axis: number;
}
function outline(ctx: Context, layer: Layer, weights: number[][], index: number, nape?: Nape) {
  const [, , , , , , , loops, points, keys] = layer;
  let p: number[] | Float32Array = points;
  if (keys.length || nape) {
    if (buffer.length < points.length) buffer = new Float32Array(points.length);
    buffer.set(points);
    for (const [k, delta] of keys) {
      const w = weights[k]![index]! / 4096;
      if (w) for (let i = 0; i < points.length; i++) buffer[i] = buffer[i]! + w * delta[i]!;
    }
    if (nape) {
      for (let i = 0; i < points.length; i += 2) {
        const y = buffer[i + 1]! / 8;
        const t = Math.min(1, Math.max(0, (-y - 409) / 64));
        const u = t * t * (3 - 2 * t);
        const x = buffer[i]! / 8;
        buffer[i] =
          8 *
          (x +
            u * (x - nape.axis) * nape.widen +
            nape.lean * Math.min(1, Math.max(0, (-y - 444) / 89)));
        buffer[i + 1] = 8 * (y - Math.max(0, -y - 540) * 0.48);
      }
    }
    p = buffer;
  }
  ctx.beginPath();
  let n = 0;
  for (const size of loops) {
    const end = n + size * 2;
    ctx.moveTo(p[n]! / 8, p[n + 1]! / 8);
    for (n += 2; n < end; n += 2) ctx.lineTo(p[n]! / 8, p[n + 1]! / 8);
    ctx.closePath();
  }
  ctx.fill("evenodd");
}

// Fold the hands on the desk for a change of clothes without a prop.
// Local coordinates follow the two moving cuff openings on the prop controller.
function restingHands(ctx: Context, skin: RGB) {
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.fillStyle = shade(0xc66e35, 0xcc7036, skin);
  ctx.strokeStyle = "#48281d";
  ctx.lineWidth = 7;
  function hand(path: Path2D) {
    ctx.fill(path);
    ctx.stroke(path);
  }
  hand(
    new Path2D(
      "M198 -14 Q169 -43 136 -38 C100 -33 69 -13 37 4 L-16 28 Q-29 45 -12 51 Q-27 71 -6 77 Q-14 93 12 95 L91 86 C128 97 177 88 200 63 Q221 37 198 -14Z",
    ),
  );
  ctx.lineWidth = 4;
  ctx.stroke(new Path2D("M-12 51 Q15 37 52 32 M-6 77 Q38 55 76 58 M12 95 Q59 78 91 86"));
  ctx.fillStyle = shade(0xcc7036, 0xcc7036, skin);
  ctx.lineWidth = 7;
  hand(
    new Path2D(
      "M-212 -8 Q-194 -44 -149 -42 L-87 -53 Q-58 -55 -29 -42 L18 -21 Q33 -8 14 1 L45 11 Q78 29 51 39 Q62 56 34 59 Q36 78 4 74 Q-4 94 -43 84 L-123 65 Q-155 63 -182 80 Q-211 54 -212 -8Z",
    ),
  );
  ctx.lineWidth = 4;
  ctx.stroke(
    new Path2D(
      "M14 1 Q-8 -11 -41 -15 M51 39 Q0 14 -49 9 M34 59 Q-10 37 -63 32 M4 74 Q-33 61 -76 54",
    ),
  );
}

// Screen space samples from the jaw and shoulder poses in each Blender
// portrait. The ears and the collar do not turn at exactly the same time.
type Mantle = readonly [
  nod: number,
  profileY: number,
  quarterY: number,
  frontY: number,
  sideX: number,
  sideScale: number,
  neckSpan: number,
  forward: number,
];
const mantles: Record<BotLook["id"], Mantle> = {
  mira: [0, 209, 202, 207, 9, 0.88, 42, 8],
  clara: [0, 205, 204, 206, 7, 0.88, 43, 8],
  ren: [47, 186, 192, 195, 6, 0.87, 47, 6],
  xi: [46, 181, 196, 195, 4, 0.87, 46, 4],
  noah: [47, 184, 188, 191, 5, 0.9, 51, 6],
  ada: [41, 201, 202, 202, 13, 0.85, 49, 7],
  arun: [45, 190, 197, 201, 4, 0.89, 52, 4],
  ellis: [45, 187, 199, 202, 6, 0.89, 51, 6],
  finn: [45, 202, 208, 214, 9, 0.86, 48, 7],
  nila: [40, 207, 213, 219, 8, 0.84, 44, 5],
  hugo: [35, 191, 202, 211, 5, 0.85, 48, 5],
  lan: [38, 202, 210, 217, 7, 0.88, 45, 5],
};
function inclination(look: BotLook, frame: number, side: number) {
  if (!look.habit || look.habit === 9 || look.habit === 2) return 0;
  if (look.habit === 3) return Math.sin((frame - 2) * 0.23) * 2 * side;
  if (look.habit === 7) return -3 + side * 6;
  return mantles[look.id][0] * side;
}

export function followGaze(ctx: Context, look: BotLook, frame: number) {
  const side = 1 - poseForLook(look, frame).skull / 2;
  const degrees = inclination(look, frame, side);
  if (!degrees) return;
  const pivot = fit[look.id][2] - 86;
  // Allow room above the tilting crown, particularly Xi's cowlick.
  const clearance =
    look.id === "xi"
      ? 12
      : look.id === "ren"
        ? 10
        : look.id === "noah" || look.id === "nila"
          ? 8
          : 0;
  const dip = clearance * Math.min(1, Math.max(0, degrees / 22));
  ctx.translate(
    160 + 3 * side + Math.max(0, degrees) * 0.145,
    pivot + dip + Math.min(0, degrees) * 0.2,
  );
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.translate(-160, -pivot);
}

export function paintActivity(
  dest: Context,
  look: BotLook,
  frame: number,
  sheet: ActivitySheet,
  front: boolean,
) {
  if (!easel) {
    const surface = document.createElement("canvas");
    surface.width = 320;
    surface.height = 400;
    easel = surface.getContext("2d");
  }
  if (!easel) return;
  const ctx = easel;
  ctx.resetTransform();
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, 320, 400);
  const [baseCut, , , width, earX, earY, farX, farY, mouthX, mouthY] = fit[look.id];
  const { thorax, skull } = poseForLook(look, frame);
  const turn = skull / 2;
  const index = Math.round(
    frame <= 20 ? (frame - 1) * 3 : frame <= 53 ? 60 + 14.5 * thorax : 89 + (frame - 53) * 0.8,
  );
  const j = index * 8;
  const action = motions[look.habit]!;
  const cut = look.outfit ? cuts[look.outfit]! : baseCut;
  const lifted = action === 2 || action === 3 || action === 6;
  const pigment =
    portraitPigments.wool[look.color - 1] ?? (look.outfit ? undefined : costumes[look.id].wool);
  const cloth = rgb(pigment ? Number.parseInt(pigment.slice(1), 16) : sheet.bases[cut]!);
  const sleeve = cut === 4 || cut === 7 || cut === 11 ? rgb(0xe4c899) : cloth;
  const skin = skinTones(look).target;
  const [, startY, midY, endY, sideX, profileScale, span, reach] = mantles[look.id];
  const side = 1 - thorax / 2;
  const bend = inclination(look, frame, 1 - turn);
  const collarRise =
    cut === 2 ? 10 : cut === 13 ? 0 : cut === 15 ? 4 : cut === 7 || cut === 11 ? -4 : 0;
  const shoulder =
    startY * side * side +
    2 * midY * side * (1 - side) +
    endY * (1 - side) * (1 - side) +
    collarRise +
    Math.max(0, bend) * 0.28;
  const sx = (width * (1 - (1 - profileScale) * side)) / 794;
  const sy = (410 - shoulder) / 656;
  const center = 160 + sideX * side;
  const axis = -15 + (19 * thorax) / 2;
  const nape: Nape = {
    axis,
    lean: (reach * (1 - turn) - bend * 0.07 + (skull - thorax) * 4) / sx,
    widen: Math.min(0.27, span / (sx * (110 + (14 * thorax) / 2)) - 1),
  };
  // Give the cup time to meet the lips. The saucer remains anchored to the
  // other hand, which has already started to turn as the cup descends.
  const cupIndex = frame <= 33 ? Math.round(5 + (frame - 1) * 1.875) : Math.max(65, index);
  const lift = sheet.tracks[13]![cupIndex * 8 + 5]!;
  const sip = Math.min(1, Math.max(0, (949 - lift) / 449));
  const paperLift =
    action === 0 ? 9 : action === 1 || action === 4 ? 7 : action === 7 || action === 5 ? 6 : 0;
  const reachX = earX + (farX - earX) * turn;
  const reachY = earY + (farY - earY) * turn;
  for (const layer of sheet.draws) {
    const [activity, ids, cuff, bone, z, color, material] = layer;
    if (
      activity !== front ||
      (!ids.includes(-1) && !ids.includes(activity ? action : cut)) ||
      (cuff && lifted)
    )
      continue;
    const sample = bone === 13 || bone === 31 ? cupIndex : index;
    const key = sample * 8;
    const m = sheet.tracks[bone]!;
    let dx = 0,
      dy = 0;
    if (bone !== 2) dy = -paperLift * (0.52 + 0.48 * side);
    if (bone === 13 || bone === 31) {
      dx = (mouthX - center - 78 * sx) * sip;
      dy = (mouthY - shoulder + 78 * sy) * sip;
    } else if (bone === 27 || bone === 32) {
      dx = reachX - 4 - center + (146 + 39 * turn) * sx;
      dy = reachY - shoulder + (128 - 15 * turn) * sy;
    } else if (bone === 30 || bone === 33) {
      dx = reachX + 7 - center + (78 + 46 * turn) * sx;
      dy = reachY + 37 - shoulder + 91 * sy;
    }
    ctx.setTransform(sx, 0, 0, sy, center - 404 * sx, shoulder - 504 * sy);
    // Anchor the raised sleeve at its elbow while the cuff follows the hand.
    if (bone >= 31 && bone <= 33) {
      const wrist = bone === 31 ? lift + 48 : bone === 32 ? 477 : 549;
      const length = Math.max(135, 1000 - wrist);
      ctx.transform(
        1,
        0,
        -dx / sx / length,
        1 - dy / sy / length,
        (1000 * dx) / sx / length,
        (1000 * dy) / sy / length,
      );
    } else ctx.translate(dx / sx, dy / sy);
    ctx.transform(
      m[key]!,
      m[key + 1]!,
      m[key + 2]!,
      m[key + 3]!,
      m[key + 4]! + m[key + 6]! * z,
      m[key + 5]! + m[key + 7]! * z,
    );
    const edge = layer[7].length === 2 && layer[7][0] === layer[7][1];
    ctx.fillStyle =
      edge && (material === "coat" || material === "sleeve")
        ? "#482b24"
        : material === "skin"
          ? shade(color, 0xcc7036, skin)
          : material === "coat"
            ? shade(color, sheet.bases[cut]!, cloth)
            : material === "sleeve"
              ? shade(color, 0xa64d43, sleeve)
              : "#" + color.toString(16).padStart(6, "0");
    outline(
      ctx,
      layer,
      sheet.weights,
      sample,
      bone === 2 && z >= 27 && z <= 27.5 ? nape : undefined,
    );
    const loops = layer[7];
    const fill = loops.length === 1;
    if (
      fill &&
      ((bone === 2 &&
        (z === 0 ||
          z === 12 ||
          z === 14 ||
          (z > 27.5 && material === "coat" && loops[0]! > 115))) ||
        (bone === 3 && !activity && (z === -43 || z === -40)) ||
        (material === "sleeve" && z === 0))
    )
      gouache(ctx);
    // On the original painted sleeves the rim runs unbroken around
    // the elbow. A light sleeve can otherwise cover the underlying ink.
    if (bone === 2 && (z === 12 || z === 14)) {
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#512f24b0";
      ctx.lineWidth = 6;
      ctx.stroke();
    }
    // Restore the weight of the original pen at avatar size, including the
    // outside contour of the sleeves and the fine line under the chin.
    if (
      color === 0x46281e ||
      color === 0x885b40 ||
      (edge &&
        (material === "coat" || material === "sleeve") &&
        color >> 16 < ((material === "coat" ? sheet.bases[cut]! : 0xa64d43) >> 16) - 37)
    ) {
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#43241bc2";
      ctx.lineWidth = layer[8].length > 320 ? 4.1 : 2.1;
      ctx.stroke();
    }
  }
  if (front && action === -1) {
    const m = sheet.tracks[3]!;
    ctx.setTransform(sx, 0, 0, sy, center - 404 * sx, shoulder - 504 * sy);
    ctx.transform(
      m[j]!,
      m[j + 1]!,
      m[j + 2]!,
      m[j + 3]!,
      m[j + 4]! + m[j + 6]! * 165,
      m[j + 5]! + m[j + 7]! * 165,
    );
    restingHands(ctx, skin);
  }
  ctx.resetTransform();
  texture(ctx);
  dest.save();
  if (!front) dest.globalCompositeOperation = "destination-over";
  dest.drawImage(ctx.canvas, 0, 0);
  dest.restore();
}
