import type { BotLook } from "@exodus/contracts/bot";
import {
  coiffure,
  costumes,
  hasPastime,
  poseForLook,
  portraitPigments as palette,
} from "./portraitDetails";
import { portraitLandmarks } from "./portraitJewelry";

type Ink = CanvasRenderingContext2D;
// Eye-local anchors sampled on each Blender rig. The far earpiece emerges
// during the second half of the turn, after the cheek clears its silhouette.
type Mount = readonly [
  crownX: number,
  crownY: number,
  earX: number,
  earY: number,
  farX: number,
  farY: number,
  radius: number,
  partX: number,
  partY: number,
];
const headwear: Record<BotLook["id"], readonly [Mount, Mount, Mount]> = {
  clara: [
    [-34, -130, -52, 7, 43, 5, 89, -3, -34],
    [-14, -111, -39, 18, 56, 16, 91, 1, -29],
    [7, -113, -28, 14, 68, 14, 96, -2, -32],
  ],
  ren: [
    [-34, -88, -54, 29, 44, 18, 76, -16, -36],
    [-16, -101, -48, 17, 54, 16, 77, -4, -44],
    [7, -98, -35, 17, 72, 17, 76, -2, -41],
  ],
  lan: [
    [-37, -78, -52, 64, 52, 40, 85, -19, -48],
    [-13, -110, -51, 24, 71, 21, 96, 3, -57],
    [19, -99, -41, 32, 88, 30, 94, 6, -55],
  ],
  nila: [
    [-49, -74, -45, 49, 43, 40, 84, -24, -38],
    [-29, -87, -50, 37, 48, 33, 83, -14, -39],
    [9, -89, -43, 20, 75, 20, 83, -1, -45],
  ],
  mira: [
    [-34, -125, -59, 1, 49, 6, 92, -6, -42],
    [-26, -97, -54, 30, 52, 28, 88, -15, -41],
    [12, -98, -31, 30, 82, 29, 89, 2, -49],
  ],
  finn: [
    [-33, -88, -38, 46, 56, 32, 88, -16, -43],
    [-27, -101, -44, 36, 55, 35, 90, -11, -44],
    [12, -99, -36, 36, 75, 35, 94, 1, -44],
  ],
  xi: [
    [-18, -78, -40, 43, 48, 40, 78, -14, -37],
    [-22, -96, -55, 30, 49, 31, 81, -7, -39],
    [11, -100, -40, 24, 72, 22, 84, 2, -45],
  ],
  ada: [
    [-37, -86, -46, 34, 55, 21, 90, -18, -36],
    [-27, -94, -45, 26, 56, 23, 95, -15, -37],
    [11, -98, -39, 26, 72, 26, 96, -2, -40],
  ],
  ellis: [
    [-28, -64, -59, 39, 59, 19, 75, -27, -31],
    [-20, -77, -55, 28, 65, 17, 79, -23, -40],
    [22, -79, -42, 23, 86, 23, 81, -7, -41],
  ],
  arun: [
    [-23, -66, -59, 44, 57, 22, 79, -31, -33],
    [-24, -76, -63, 33, 59, 21, 80, -31, -39],
    [23, -81, -47, 19, 93, 19, 80, -12, -46],
  ],
  hugo: [
    [-29, -70, -58, 44, 52, 19, 77, -33, -33],
    [-22, -79, -65, 36, 59, 24, 79, -30, -40],
    [21, -77, -46, 35, 89, 35, 82, -12, -39],
  ],
  noah: [
    [-32, -80, -45, 27, 68, 15, 80, -11, -38],
    [-16, -90, -43, 14, 71, 13, 81, -6, -40],
    [23, -88, -42, 14, 89, 14, 80, 4, -40],
  ],
};

const ink = "#47281e";
function draw(
  ctx: Ink,
  path: string | Path2D,
  fill: string | CanvasGradient,
  stroke: string | CanvasGradient = ink,
  width = 2.8,
) {
  const p = typeof path === "string" ? new Path2D(path) : path;
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill(p);
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.stroke(p);
  }
}

function mark(ctx: Ink, path: string, color: string, size: number) {
  draw(ctx, path, "", color, size);
}

function fringe(ctx: Ink, look: BotLook) {
  const pigment = palette.hair[look.hairColor - 1] ?? costumes[look.id].hair;
  const sparse = ["hugo", "arun", "ellis"].includes(look.id);
  if (sparse) {
    ctx.translate(0, -5);
    ctx.rotate(-0.12);
    ctx.scale(0.68, 0.72);
    // Preserve a receding hairline, blending into each painted temple.
    const root = ctx.createLinearGradient(-38, 10, -43, 52);
    root.addColorStop(0, pigment);
    root.addColorStop(1, pigment + "00");
    draw(ctx, "M-55 1 Q-76 36 -56 59 Q-36 43 -8 4", root, "");
  }
  const shade = ctx.createLinearGradient(0, -33, 0, -5);
  shade.addColorStop(0, pigment + (sparse ? "d9" : "70"));
  shade.addColorStop(1, pigment);
  const silver =
    look.hairColor === 3 || (!look.hairColor && ["ellis", "hugo", "nila", "lan"].includes(look.id));
  const edge = sparse
    ? ctx.createLinearGradient(-50, 20, 2, -1)
    : ctx.createLinearGradient(0, -29, 0, 8);
  const contour = silver ? "#76482f" : "#371e17";
  edge.addColorStop(0, contour + "14");
  edge.addColorStop(0.55, contour + "45");
  edge.addColorStop(1, contour + "d7");
  const gleam = silver ? "#fff2ce93" : "#ffda9b29";
  const shadow = silver ? "#7243294e" : "#1c111255";
  const tight = look.id === "noah" || look.id === "ada";
  if (tight) ctx.scale(0.85, 0.82);
  if (look.hair === 2) {
    draw(
      ctx,
      "M-56 3 Q-44 -25 -14 -26 C2 -38 45 -31 47 -7 Q41 -18 32 -13 Q38 -12 37 -4 Q30 -11 24 -5 C20 11 -9 29 -33 22 Q-22 22 -16 14 C-37 29 -60 17 -57 37 Q-75 20 -56 3Z",
      shade,
      edge,
      2.8,
    );
    draw(
      ctx,
      "M-57 37 Q-76 13 -38 14 Q-12 13 5 0 Q-5 10 -16 14 C-37 29 -61 17 -57 37 M-31 22 Q-3 15 22 -3 Q1 26 -31 22",
      shadow,
      "",
    );
    draw(
      ctx,
      "M-56 9 C-34 -17 3 -34 26 -23 Q7 -26 -7 -13 Q-29 4 -56 9 M-28 9 Q-5 0 8 -13 Q-2 3 -28 9",
      gleam,
      "",
    );
    mark(
      ctx,
      "M-45 3 Q-37 -13 -8 -23 M-36 15 Q-16 12 0 0 M-17 24 Q-4 21 11 11 M25 -12 Q31 -16 37 -14",
      shadow,
      2.1,
    );
    mark(ctx, "M-21 -4 Q-14 -13 2 -17 M-27 16 Q-20 16 -12 11", gleam, 2.5);
  } else {
    draw(
      ctx,
      "M-50 0 Q-54 -22 -28 -22 C-20 -40 9 -35 13 -27 C38 -36 58 -15 45 0 Q44 -10 29 -9 C40 1 29 25 11 19 Q24 17 16 5 Q10 -1 0 7 C-5 20 -21 20 -23 11 C-35 23 -45 16 -41 34 Q-58 25 -49 13 Q-67 13 -61 29 Q-74 6 -50 0Z",
      shade,
      edge,
      2.6,
    );
    draw(
      ctx,
      "M-42 34 Q-52 16 -31 12 Q-14 7 -27 -4 Q-8 6 -23 12 Q-45 21 -42 34 M-20 8 Q-7 16 -3 -1 Q16 -10 24 5 Q28 18 11 19 Q24 16 16 5 Q11 0 0 7 Q-14 24 -20 8",
      shadow,
      "",
    );
    mark(
      ctx,
      "M-45 -5 Q-47 -16 -32 -15 M-19 -19 Q-9 -33 7 -22 M16 -19 Q34 -26 39 -12 M-43 8 Q-34 2 -30 4 M9 -4 Q22 -4 23 9",
      gleam,
      4,
    );
    mark(
      ctx,
      "M-29 -23 Q-15 -22 -16 -7 M13 -26 Q8 -21 10 -13 M-41 -1 Q-21 -6 -22 9 M-11 0 Q-8 -7 0 -8 M27 -10 Q23 -13 21 -12",
      shadow,
      2.4,
    );
  }
}

function pin(ctx: Ink, kind: number) {
  if (kind === 5) {
    ctx.rotate(0.28);
    for (let i = 0; i < 8; i++) {
      ctx.rotate(Math.PI * 0.25);
      draw(ctx, "M-3 1 C-14 -17 3 -23 5 -13 Q6 -7 1 1Z", "#ffedc6", ink, 1.9);
      mark(ctx, "M0 -7 L-1 -10", "#e2b088", 1.9);
    }
    draw(ctx, "M-7 1 Q-7 -6 -1 -6 Q6 -7 7 -1 Q8 6 1 7 Q-7 7 -7 1", palette.goldEdge, ink, 2.1);
    mark(ctx, "M-3 -1 Q-1 -4 2 -3", palette.glint, 2.1);
  } else if (kind === 6) {
    draw(
      ctx,
      "M0 -5 C-1 -25 7 -25 7 -5 C31 -7 21 1 8 4 Q18 29 2 9 Q-16 27 -7 6 Q-31 -1 -6 -3Z",
      "#e47c56",
      ink,
      2.4,
    );
    mark(ctx, "M4 -12 L3 -6 M10 -1 L7 0 M6 6 L8 10 M-3 6 L-6 10 M-10 1 L-6 1", palette.gold, 2.2);
    mark(ctx, "M1 1 L2 1", palette.glint, 3.4);
  } else if (kind === 7) {
    ctx.rotate(-0.2);
    for (let i = 0; i < 2; i++) {
      ctx.scale(-1, 1);
      const bow = new Path2D("M-3 -3 Q14 -21 20 -13 Q25 -5 21 9 Q19 18 0 7Z");
      draw(ctx, bow, "#b44b4a");
      ctx.save();
      ctx.clip(bow);
      mark(ctx, "M10 -14L16 16 M0 -3L25 -8 M3 9L25 3", "#ffdda1a6", 3.3);
      mark(ctx, "M16 -17L22 14 M0 -7 L25 -12 M0 4 L25 -1", "#6d3c30ad", 1.5);
      ctx.restore();
      mark(ctx, "M1 2 L10 -1", palette.fineStroke, 2.7);
    }
    draw(ctx, "M-6 -5 Q-1 -8 5 -6 L6 4 Q5 9 -5 7Z", "#db6650", ink, 2.2);
  } else {
    ctx.rotate(-0.64);
    draw(ctx, "M-4 -43 Q0 -46 5 -43 L5 8 L0 21 L-5 9Z", "#efaa3a", ink, 2.5);
    draw(ctx, "M-5 -34 L-4 -43 Q0 -46 5 -43 L5 -34Z", "#d76a5b", ink, 2);
    draw(ctx, "M-5 -34 H5 V-28 H-5Z", "#aec0ab", ink, 1.8);
    mark(ctx, "M-1 -25 L-2 6", palette.glint, 2);
    draw(ctx, "M-5 9 L0 21 L5 9 L1 7 L-1 9Z", "#f1d49a", ink, 1.8);
    mark(ctx, "M0 17 L0 20", ink, 3.1);
  }
}

function cap(ctx: Ink, beret: boolean) {
  if (beret) {
    draw(ctx, "M-78 52 Q-80 71 -69 72 Q-2 50 72 51 Q84 51 80 32Z", "#68504b");
    draw(
      ctx,
      "M-76 60 C-133 60 -91 12 -32 4 Q-3 -2 24 3 C73 1 106 34 78 42 C34 42 -15 43 -76 60Z",
      "#a1493c",
      ink,
      3.4,
    );
    draw(
      ctx,
      "M-95 38 Q-92 54 -53 48 Q-4 35 78 42 Q25 40 -78 59 Q-102 59 -95 38 M35 7 Q68 19 52 32 Q79 27 35 7",
      "#72352f77",
      "",
    );
    draw(
      ctx,
      "M-84 42 Q-68 21 -39 18 Q-66 32 -84 42 M-18 25 Q-4 15 1 16 L-7 25 M17 32 Q34 10 39 15 Q36 19 17 32 M42 33 Q49 20 53 22 L49 29Z",
      "#ef9e5d48",
      "",
    );
    mark(ctx, "M-79 37 Q-58 17 -36 14 M-80 43 Q-70 43 -52 38 M25 29 L31 22", "#ffb2745c", 4);
    mark(ctx, "M-14 5 Q-42 17 -42 30 M-11 5 Q7 12 12 24 M-63 59 Q-3 45 71 46", "#692c2b91", 2.3);
    draw(ctx, "M-21 6 Q-30 -3 -34 3 Q-36 10 -21 10Z", "#8a443b", ink, 2.5);
  } else {
    draw(ctx, "M-85 52 Q-81 -2 -16 2 C27 -4 74 5 83 42 L81 53 L-87 65Z", "#386963", ink, 3.2);
    for (let i = -3; i <= 3; i++) {
      const x = i * 20;
      mark(ctx, `M${x} 39 Q${x * 0.9} 21 ${x * 0.53} 9`, "#143b4273", 3.5);
      mark(ctx, `M${x + 5} 31 Q${x * 0.8 + 5} 18 ${x * 0.52 + 5} 10`, "#b0d49d60", 3.3);
    }
    draw(
      ctx,
      "M-85 72 Q-94 65 -91 44 C-60 29 44 23 85 34 Q93 43 87 58 Q-4 47 -85 72Z",
      "#527b70",
      ink,
      3.2,
    );
    for (let i = -7; i <= 7; i++) {
      const x = i * 11,
        y = 30 - x * 0.06 + 0.0013 * x * x;
      mark(ctx, `M${x} ${y + 4} l2 15`, "#225451a6", 3.2);
      mark(ctx, `M${x + 4} ${y + 4} l2 10`, "#b9d2ab80", 2);
    }
    draw(ctx, "M-68 43 L-47 39 L-44 57 L-65 61Z", "#efd6a9", ink, 2.3);
    mark(ctx, "M-61 54 L-56 46 L-50 52", "#b7614a", 3);
  }
}

export function cup(ctx: Ink, walnut: boolean) {
  draw(ctx, "M-14 -3 Q-11 -26 4 -24 C22 -25 20 23 6 25 C-9 30 -16 12 -14 -3Z", "#453d39", ink, 3);
  draw(
    ctx,
    "M-18 -3 C-19 -29 11 -27 10 1 C14 30 -16 30 -18 -3Z",
    walnut ? "#b96835" : "#437570",
    ink,
    3.2,
  );
  draw(
    ctx,
    "M-13 -1 C-13 -21 5 -20 5 1 C5 22 -13 19 -13 -1Z",
    walnut ? "#efa948" : "#65a299",
    ink,
    2,
  );
  mark(ctx, "M-10 -6 Q-9 -11 -6 -11", "#c5d5b4", 2.7);
  mark(ctx, "M-5 4 L-5 -3 M0 2 L0 -1", walnut ? "#704633" : palette.gold, 2.8);
}

export function paintHeadwear(ctx: Ink, look: BotLook, frame: number): void {
  // Noah's headphones pass behind the listening hand in paintLife.
  const listeningGesture = look.id === "noah" && hasPastime(look);
  const hat = listeningGesture ? 0 : look.habit === 3 ? 1 : (look.hat ?? 0);
  const listening = hat === 1;
  if (!hat && !look.hair) return;
  const { leftX, leftY, rightX, rightY, skull } = poseForLook(look, frame);
  const poses = headwear[look.id];
  const first = skull < 1 ? 0 : 1;
  const a = poses[first],
    b = poses[first + 1]!;
  const point = (i: number) => a[i]! + (b[i]! - a[i]!) * (skull - first);
  const tilt = Math.atan2(rightY - leftY, rightX - leftX);
  const mesh = hat && hat < 5 && hasPastime(look) ? portraitLandmarks(look, frame) : undefined;
  const shift = look.id === "ren" ? 10 : look.id === "finn" ? 6 : 0;
  const x = leftX + point(0) - (look.id === "xi" ? (2 - skull) * 4.5 : 0) + (mesh ? shift : 0),
    y = mesh?.crownY ?? Math.max(5, leftY + point(1)),
    r = point(6);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const costume = costumes[look.id];
  const mount = (i: number) =>
    costume.poses[first][i]! +
    (costume.poses[first + 1]![i]! - costume.poses[first][i]!) * (skull - first);
  if (look.hair === 1) {
    ctx.save();
    ctx.translate(leftX + mount(0), leftY + mount(1));
    ctx.rotate(tilt * 0.38);
    coiffure(ctx, costume.style, palette.hair[look.hairColor - 1] ?? costume.hair, look.id);
    ctx.restore();
  } else if (look.hair >= 2) {
    ctx.save();
    // Follow the existing wave on Clara and leave Finn's outer curl intact.
    const inset = look.id === "clara" ? -12 : look.id === "finn" ? -4 : 0;
    ctx.translate(leftX + point(7), leftY + point(8) + inset);
    ctx.rotate(tilt * 0.55);
    if (look.id === "clara") {
      ctx.rotate(-0.18);
      ctx.scale(0.86, 0.8);
    } else if (look.id === "xi" && look.hair === 3) ctx.scale(0.88, 0.84);
    fringe(ctx, look);
    ctx.restore();
  }
  if (hat === 3 || hat === 4) {
    ctx.save();
    // Leave space for the tilted crown, even on the first reading pose.
    // The same head-space rotation is already applied to the whole canvas.
    const matrix = ctx.getTransform();
    const roll = Math.max(0, Math.atan2(matrix.b, matrix.a));
    const offset = (1 - skull / 2) * Math.min(1, roll * 1.8);
    ctx.translate(x - 13 * offset, Math.max(12, y - 10) + 6 * offset);
    ctx.rotate(tilt * 0.29 - 0.12 * offset);
    ctx.scale(r / 87, 0.95);
    // Project the crown ellipse onto the vertical screen axis. At the
    // reading tilt the highest point is near the temple, not the button.
    const capSpace = ctx.getTransform();
    const topEdge = capSpace.f + 29 * capSpace.d - Math.hypot(91 * capSpace.b, 34 * capSpace.d);
    if (topEdge < 2) ctx.translate(0, (2 - topEdge) / capSpace.d);
    // Tuck the raised curls under the crown. The lower edge stays inside
    // both silhouettes, leaving the sideburns and loose ends visible.
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.ellipse(0, -31, 87, 69, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    cap(ctx, hat === 3);
    ctx.restore();
  }
  if (listening || hat === 2) {
    // Mount the pads above the lobes. Xi's resting palm hides the far ear,
    // so the velvet band still follows the painted temple on that side.
    const drop = look.id === "hugo" ? 21 : look.id === "ellis" ? 18 : look.id === "mira" ? 11 : 15;
    const lx = mesh ? mesh.pos(1) - 3 : leftX + point(2);
    const ly = mesh ? mesh.pos(2) - drop : leftY + point(3);
    const reveal = Math.min(1, Math.max(0, (skull - 1.18) / 0.51));
    const rx =
      mesh && listening
        ? Math.max(mesh.pos(3) + 3, rightX + 32) - 16 * (1 - reveal)
        : leftX + point(4) - 8 * (1 - reveal);
    const ry = mesh && listening ? mesh.pos(4) - drop : leftY + point(5);
    const space = ctx.getTransform();
    const highestX = x - Math.sign(space.b) * r * 0.52;
    const top = Math.max(
      12,
      y + (look.id === "xi" ? 11 : mesh ? (look.id === "finn" ? 19 : 6) : 0),
      ((hat === 2 ? 13 : 10) - highestX * space.b - space.f) / space.d,
    );
    const side = 1 - skull * 0.5;
    const end = lx + 3,
      endY = ly - (listening ? 2 : 24);
    const near = `M${end} ${endY} C${end - r * 0.21} ${endY - 55} ${x - r * 0.84} ${top + 3} ${x} ${top}`;
    const velvet = hat === 2;
    const far = ` C${x + r * 0.54} ${top} ${rx + 12} ${Math.max(top + 12, ry - 60)} ${rx} ${ry - (velvet ? 36 : 2)}`;
    const full = near + far;
    function pad() {
      ctx.save();
      ctx.translate(rx, ry);
      ctx.scale(-0.84, 1);
      ctx.rotate(0.07);
      cup(ctx, false);
      ctx.restore();
    }
    if (reveal < 1) {
      // Let the actual silhouette hide the reverse side of the band. The
      // near pass clears the temple as it rotates towards the camera.
      ctx.save();
      ctx.globalCompositeOperation = "destination-over";
      if (listening) pad();
      mark(ctx, full, velvet ? "#9e414a" : "#416762", velvet ? 12 : 8.2);
      mark(ctx, full, ink, velvet ? 18 : 14);
      ctx.restore();
      const left = x + 4;
      const rim = rx + 33 - 66 * reveal;
      const mask = new Path2D();
      mask.rect(0, 0, 320, 400);
      mask.ellipse(
        (left + rim) / 2,
        ry,
        Math.max(1, (rim - left) / 2),
        Math.max(10, ry - top - 14),
        0,
        0,
        Math.PI * 2,
      );
      ctx.clip(mask, "evenodd");
    }
    mark(ctx, full, ink, velvet ? 18 : 14);
    mark(ctx, full, velvet ? "#9e414a" : "#416762", velvet ? 12 : 8.2);
    mark(ctx, near, velvet ? "#efbd7b79" : "#a5c6b47d", 2.9);
    mark(ctx, `M${x} ${top}${far}`, velvet ? "#e7815a75" : "#99b39b6a", 1.6);
    if (listening) {
      pad();
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(0.12 * side - 0.1);
      ctx.scale(0.82 + side * 0.21, 1);
      cup(ctx, false);
      ctx.restore();
    }
  }
  if (hat >= 5) {
    const clip = Boolean(look.accessories & 4);
    ctx.save();
    const sparse = look.id === "arun" || look.id === "ellis";
    ctx.translate(
      leftX + mount(0) + (clip ? (sparse ? 11 : 22) : 0),
      leftY + mount(1) - (clip ? (sparse ? 25 : 33) : 0),
    );
    if (clip && sparse) ctx.scale(0.73, 0.73);
    else if (hat === 8) ctx.scale(0.74, 0.74);
    else ctx.scale(0.83, 0.83);
    ctx.rotate(tilt * 0.48);
    pin(ctx, hat);
    ctx.restore();
  }
  ctx.restore();
}
