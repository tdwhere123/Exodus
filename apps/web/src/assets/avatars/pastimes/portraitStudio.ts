import { poseAt } from "../portraitDetails";
import type { BotLook } from "@exodus/contracts/bot";
import { inkEdge, shape, oval, line, ease, ink, skin, sleeve } from "./portraitBrush";
import { armJoints, contact } from "./portraitRig";

type Arm = ReturnType<typeof armJoints>;
type Brush = CanvasRenderingContext2D;

const shade = "#662c1939";
const sun = "#ffdd9f70";
const brass = "#e9a34a";
const mint = "#4f978c";

// A thin film catches different colours on opposite sides. The highlights
// break the rim and the centres let the paper underneath show through.
function bubble(g: Brush, x: number, y: number, r: number) {
  if (r < 0.8) return;
  g.save();
  g.translate(x, y);
  g.scale(r / 20, r / 20);
  const wash = g.createLinearGradient(-10, -19, 12, 19);
  wash.addColorStop(0, "#73c6c6aa");
  wash.addColorStop(0.3, "#99d4c340");
  wash.addColorStop(0.57, "#fbedd523");
  wash.addColorStop(0.85, "#faad8677");
  wash.addColorStop(1, "#c78cab97");
  g.fillStyle = wash;
  g.beginPath();
  g.ellipse(0, 0, 19.8, 20, 0.25, 0, Math.PI * 2);
  g.fill();
  line(g, "M-18 8 C-27 -13 0 -31 15 -13 Q21 -7 20 1", "#518f99", 1.95);
  line(g, "M20 1 C18 21 -8 28 -18 8", "#bf7765", 1.9);
  line(g, "M-17 3 Q-16 9 -10 13 M13 -9 Q16 -6 16 -2", "#fad796", 2.4);
  line(g, "M-14 -6 Q-12 -12 -6 -14 M-1 -15 L0 -15 M8 14 Q13 12 15 7", "#fffbed", 3.6);
  g.restore();
}

function jar(g: Brush, hand: string, bend: number) {
  // The narrow mouth sits inside a broad lip, the cork is out.
  shape(
    g,
    "M-16 -42 L16 -42 L16 -28 C26 -22 26 -18 26 -10 L25 33 Q25 46 5 46 L-7 46 Q-26 45 -26 32 L-26 -8 Q-27 -22 -16 -28Z",
    mint,
  );
  shape(
    g,
    "M12 -23 Q22 -22 24 -12 V29 Q26 43 10 44 L-8 44 Q-22 43 -23 36 Q14 40 14 26Z",
    "#2250538c",
    null,
  );
  shape(g, "M-19 -42 Q-18 -48 14 -46 Q22 -46 19 -36 Q16 -33 -18 -36Z", brass, ink, 2.8);
  oval(g, 0, -44, 16, 3.8, "#473730", ink, 2.1);
  line(g, "M-17 -46 Q-7 -49 13 -47 M-13 -39 L-6 -39", "#ffe2a5", 2.2);
  line(g, "M-14 -26 Q-20 -23 -21 -16 M-20 -11 L-20 -6", "#d8e5b6", 3.4);
  oval(g, 4, 8, 15.7, 18, "#ecd196", "#834228", 2.3);
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    oval(g, 4 + 8 * Math.sin(a), 8 - 8 * Math.cos(a), 2.6, 4.7, "#b54b34", null, 1, a);
  }
  oval(g, 4, 8, 3.2, 3.2, brass, null);
  // The inside and outside of the wrist meet the forearm at its own
  // angle. The bottle turns independently inside the closed grip.
  const dx = 17 * Math.cos(bend);
  const dy = 17 * Math.sin(bend);
  shape(
    g,
    `M${-36 - dx} ${25 - dy} Q-40 6 -32 0 Q-17 -11 -9 -7 Q-3 -3 -12 3 Q-1 -1 -1 7 Q0 11 -7 13 Q0 14 -1 20 Q-2 23 -8 25 Q-1 32 -11 36 Q-20 39 ${-36 + dx} ${25 + dy}`,
    hand,
    ink,
    3.45,
  );
  line(g, "M-12 3 Q-24 5 -30 12 M-7 13 Q-19 14 -26 21 M-8 25 Q-17 27 -23 32", ink, 2.5);
  shape(g, "M-9 33 Q-17 38 -25 39 L-35 49 L-22 40Z", shade, null);
}

function roll(arm: Arm, left: boolean, turn: number) {
  const { sx, sy, ex, ey, depth } = arm;
  const near = Math.min(1, Math.abs(depth) / 115);
  const fraction = 0.51 - 0.045 * near;
  return {
    x: sx + (ex - sx) * fraction + (left ? 0 : 11 * (1 - turn)),
    y: sy + (ey - sy) * fraction,
    angle: Math.atan2(sx - ex, ey - sy) * 0.83,
    width: (left ? 78 - 8 * turn : 54 + 16 * turn) + 2 * near,
  };
}

// Keep the painted shoulder cap. The sleeve contour rolls around the
// upper-arm bone and follows its elbow back to the side of the jacket.
export function fitStudioBody(g: Brush, look: BotLook, f: number, plate?: ImageData) {
  const ada = look.id === "ada";
  const turn = poseAt(look.id, f).thorax / 2;
  for (const side of ["left", "right"] as const) {
    const arm = armJoints(look.id, f, side);
    const { sx, sy, ex, ey, depth } = arm;
    const left = side === "left";
    const d = left ? -1 : 1;
    const seam = ada
      ? left
        ? 132 - 34 * turn
        : 244 - 20 * turn
      : left
        ? inkEdge(plate, 375, true, 18) + 56
        : inkEdge(plate, 375, false, 292) - 40;
    const waist = ada ? 375 : 372;
    const edge = ada ? 14 : 6;
    const pivot = roll(arm, left, turn);
    const cuffY = ada ? pivot.y : ey;
    const cuffX = ada ? pivot.x : ex;
    const wide = ada ? pivot.width * 0.415 : 24;
    const cap = inkEdge(plate, 255, left, sx + d * (left ? 38 : 31));
    const outer = cuffX + d * wide;
    const under = cuffX - d * wide;
    const shadeDepth = Math.min(1, Math.abs(depth) / 120);

    const top = `M${cap} 255 C${cap + 7 * d} 271 ${outer} ${cuffY - 31} ${outer} ${cuffY}`;
    const creaseX = seam + d * (ada ? 3 : 7);
    const creaseY = ada ? pivot.y - 8 : Math.min(316, ey - 30);
    const inside = ` Q${under - 10 * d} ${creaseY + 21} ${creaseX} ${creaseY}`;
    const arc = ` C${outer} ${cuffY + 18} ${under} ${cuffY + 16} ${under} ${cuffY}` + inside;
    const sideLine = ada
      ? ` Q${seam - d * 6} 345 ${seam} ${waist} L${seam + edge * d} 404`
      : ` C${seam - d * 3} 337 ${seam - d * 4} 382 ${seam + edge * d} 404`;
    g.save();
    g.lineCap = "butt";
    g.globalCompositeOperation = "destination-out";
    const cut = `M${creaseX} ${creaseY}${sideLine}`;
    shape(g, top + arc + sideLine + ` H${left ? -2 : 322} V255Z`, ink, null);
    g.globalCompositeOperation = "destination-over";
    const cloth = ada && !look.color && !look.outfit ? "#e89736" : sleeve(look);
    shape(g, top + arc + ` Q${sx - d * 25} ${sy + 16} ${sx} ${sy - 17}Z`, cloth, null);
    g.globalCompositeOperation = "source-over";
    if (!ada && look.outfit !== 17) {
      // The original sleeve crease runs to the bottom of the jacket. Fade
      // it into a shallow pleat under the new elbow, keeping the placket.
      g.save();
      g.globalCompositeOperation = "source-atop";
      const edge = seam - d * (left ? 22 : 10);
      g.translate(edge, 373);
      g.scale(1, 1.85);
      const wash = g.createRadialGradient(0, 0, 6, 0, 0, 35);
      wash.addColorStop(0, cloth + "bf");
      wash.addColorStop(0.55, cloth + "b0");
      wash.addColorStop(1, cloth + "00");
      g.fillStyle = wash;
      g.fillRect(-36, -36, 72, 72);
      g.scale(1, 1 / 1.85);
      g.translate(0, -9);
      g.scale(-d, 1);
      shape(g, "M-12 7 L-18 38 L-1 38 Q-6 30 -12 7Z", shade, null);
      shape(g, "M-12 19 L0 6 L-3 12 L-13 23 Z", sun, null);
      g.restore();
    }
    line(g, cut, ink, 4.3);
    line(g, top, ink, 4.2);
    g.lineCap = "round";
    if (!ada) {
      line(g, `M${under} ${cuffY}` + inside, ink, 3.6);
    }
    // Compressed folds sit inside the sleeve. Only a short crease shows
    // where the fabric pulls away from the rib cage under the armpit.
    g.translate(sx, sy);
    g.rotate(Math.atan2(sx - ex, ey - sy));
    g.scale(-d, 1);
    g.globalCompositeOperation = "source-atop";
    const ax = 20 + 5 * shadeDepth;
    shape(g, `M-10 -23 Q${ax} -16 30 28 Q${ax + 3} -10 -10 -23`, "#55261d66", null);
    shape(g, "M-21 26 Q-16 7 -2 4 Q-13 12 -17 26Z", "#ffd59242", null);
    if (!ada) {
      shape(g, `M${ax + 3} 14 Q${ax + 11} 29 30 58 Q29 28 ${ax + 3} 14Z`, "#3d1e1963", null);
      shape(g, "M-20 30 Q-11 16 1 12 Q-3 15 -20 30Z", "#ffdfa631", null);
    }

    g.restore();
  }
}

function rolledSleeve(g: Brush, look: BotLook, { x, y, angle, width }: ReturnType<typeof roll>) {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.scale(width / 80, 1);
  const cloth = look.color || look.outfit ? sleeve(look) : "#e89736";
  const cuff =
    "M-41 -5 Q-37 -17 -25 -17 Q0 -20 32 -14 Q43 -11 43 1 Q43 13 36 18 Q6 11 -37 16 Q-45 12 -41 -5Z";
  shape(g, cuff, cloth);
  const crop = new Path2D(cuff);
  g.clip(crop);
  if (look.outfit === 17)
    line(g, "M-31 -20 L-24 20 M-5 -20 L2 20 M21 -20 L28 20 M-46 -7 L43 -5", "#ffe9c079", 12);
  if (look.outfit === 18) {
    line(g, "M-29 7 L-26 -5 L-17 4 M18 -7 L13 3 M18 -7 L23 3", "#65743c", 2);
    for (const a of [-29, -17, 13, 23]) oval(g, a, a < 0 ? 6 : 3, 3.6, 3.5, "#b34b33", ink, 1.5);
  }
  line(g, "M-39 11 Q-5 7 37 13", "#5f311735", 5);
  line(g, "M-30 -12 Q-15 -15 14 -10", "#ffedb648", 4);
  g.restore();
}

function bareArm(g: Brush, look: BotLook, arm: Arm, left: boolean, turn: number) {
  const hand = skin(look);
  const { ex, ey, wx, wy } = arm;
  const cuff = roll(arm, left, turn);
  const r = cuff.width * 0.37;
  const { x, y } = cuff;
  shape(
    g,
    `M${x - r} ${y - 5} Q${ex - 27} ${ey - 25} ${ex - 26} ${ey} C${ex - 26} ${ey + 34} ${ex + 26} ${ey + 34} ${ex + 26} ${ey} Q${ex + 26} ${ey - 20} ${x + r} ${y - 5}Z`,
    hand,
  );
  g.save();
  g.translate(x, y);
  g.rotate(cuff.angle);
  shape(g, `M${-r + 3} 9 Q0 14 ${r - 2} 9 L${r - 4} 26 Q0 22 ${-r + 4} 25Z`, shade, null);
  g.restore();
  rolledSleeve(g, look, cuff);
  const len = Math.hypot(wx - ex, wy - ey);
  g.save();
  g.translate(ex, ey);
  g.rotate(Math.atan2(wx - ex, ey - wy));
  shape(
    g,
    `M-26 1 Q-28 ${-0.3 * len} -17 ${-len} L17 ${-len} Q29 ${-0.44 * len} 26 2 Q25 27 -1 27 Q-26 25 -26 1`,
    hand,
    null,
  );
  line(
    g,
    `M-17 ${-len} Q-28 ${-0.3 * len} -26 1 C-25 33 24 35 26 2 Q29 ${-0.44 * len} 17 ${-len}`,
    ink,
    3.7,
  );
  shape(
    g,
    `M11 ${-len} Q22 ${-0.32 * len} 18 6 Q15 20 -5 24 Q23 26 24 1 Q25 ${-0.44 * len} 15 ${-len}Z`,
    shade,
    null,
  );
  g.restore();
}

function soaps(g: Brush, look: BotLook, f: number) {
  const hand = skin(look);
  const turn = poseAt(look.id, f).thorax / 2;

  const bottle = armJoints(look.id, f, "left");
  const wand = armJoints(look.id, f, "right");
  bareArm(g, look, bottle, true, turn);
  g.save();
  g.translate(bottle.hx, bottle.hy);
  const bottleTilt = Math.atan2(bottle.hy - bottle.wy, bottle.hx - bottle.wx) + Math.atan2(25, 36);
  g.rotate(bottleTilt);
  jar(g, hand, Math.atan2(bottle.wx - bottle.ex, bottle.ey - bottle.wy) - bottleTilt);
  g.restore();
  const { wx, wy, hx: x, hy: y } = wand;
  const tilt = Math.atan2(wy - y, wx - x) - Math.atan2(19, 3);
  bareArm(g, look, wand, false, turn);
  g.save();
  g.translate(x, y);
  g.rotate(tilt);
  shape(g, "M-10 24 Q-28 14 -22 -7 Q-20 -19 -11 -19 Q0 -28 12 -17 Q24 -13 19 19 L18 27", hand);
  shape(g, "M-4 -62 Q0 -68 4 -62 L5 23 Q2 28 -4 22Z", brass, ink, 2.8);
  oval(g, 0, -79, 14.5, 17.2, "#c8e1c449", ink, 6.6);
  // A crescent of soap remains on the rim as the last bubble drifts off.
  shape(g, "M-11 -77 Q-4 -67 10 -77 Q8 -66 -1 -65 Q-10 -66 -11 -77Z", "#80b8b8ad", null);
  line(g, "M-8 -74 Q-3 -70 3 -73 M6 -74 L7 -75", "#fff4c6cc", 1.8);
  oval(g, 0, -79, 14.5, 17.2, null, brass, 3.3);
  line(g, "M-11 -86 Q-8 -92 -4 -92", "#fff2be", 2.3);
  oval(g, 0, -59, 6, 4, mint, ink, 2);
  line(g, "M-1 -52 L-1 -37", "#ffe8ad", 1.7);
  // Curled fingertips on this side of the wand, thumb crossing the shaft.
  shape(
    g,
    "M14 22 Q19 17 20 2 Q22 -10 12 -15 L-2 -19 Q-12 -20 -11 -13 Q-11 -9 -4 -7 Q-15 -10 -15 -2 Q-16 1 -9 5 Q-15 6 -13 12 Q-12 16 -4 17 Q-5 25 7 24",
    hand,
    ink,
    3.1,
  );
  line(g, "M-4 -7 L9 -3 M-9 5 L8 8 M-4 17 L8 18", ink, 2.4);
  shape(
    g,
    "M-18 12 Q-29 -1 -19 -14 Q-10 -26 1 -23 Q8 -20 3 -14 L-7 -6 Q-3 3 -7 10",
    hand,
    ink,
    3.15,
  );
  line(g, "M-19 -6 Q-18 -13 -12 -16", sun, 2.5);
  g.restore();
  // A slim enamel bangle, with the same brass rims as the bottle.
  g.save();
  const bend = Math.atan2(wx - wand.ex, wand.ey - wy);
  g.translate(wx, wy);
  g.rotate(bend);
  g.translate(0, 21);
  shape(g, "M-19 -6 Q1 2 20 -6 Q24 -5 21 4 Q0 13 -20 5 Q-24 -2 -19 -6", mint, ink, 2.8);
  line(g, "M-18 -3 Q2 4 19 -3", "#f6ce84", 1.7);
  oval(g, -5, 3, 4, 4, brass, ink, 1.5);
  g.restore();

  for (const [born, r, drift] of [
    [-24, 11, 12],
    [-7, 17, 22],
    [8, 12, 8],
    [19, 20, 18],
  ] as const) {
    const age = f - born;
    if (age < 0 || age >= 51) continue;
    const size = r * (0.4 + 0.6 * ease(age, 0, 10));
    const origin = contact("bubbles", born);
    const bx =
      origin.x +
      (273 - origin.x) * ease(age, 0, 17) +
      drift * ease(age, 0, 21) +
      4 * Math.sin(age * 0.17 + born);
    const by = origin.y + (134 - origin.y) * ease(age, 0, 18) - 2.18 * age;
    g.save();
    g.globalAlpha *= ease(age, 0, 3) * (1 - ease(age, 40, 51));
    bubble(g, bx, by, size);
    g.restore();
  }
}

// The pencil and the marks share page coordinates. The hand can follow
// the sketchpad while it tilts without the graphite skating over the page.
const roof = [
  [-38, 5],
  [-17, -13],
  [-3, 3],
  [17, 2],
  [4, -15],
  [-17, -13],
] as const;
function sketchpad(g: Brush, f: number) {
  shape(
    g,
    "M-68 -52 Q3 -57 68 -52 L70 49 Q68 57 60 57 L-64 55 Q-70 55 -70 48Z",
    "#387570",
    ink,
    3.8,
  );
  shape(g, "M-66 -50 L64 -51 L65 49 Q-12 52 -67 48Z", "#dcb782", ink, 2.6);
  shape(g, "M-65 -53 Q5 -56 63 -53 L63 44 Q24 47 -65 44Z", "#fff1ca", "#683c28", 2.5);
  line(g, "M-60 -43 Q4 -47 61 -43", "#d6b992", 1.8);
  for (let j = -5; j <= 5; j++) {
    const x = 10 * j;
    oval(g, x, -47, 2.4, 2.2, "#643623", null);
    line(g, `M${x} -47 q-2 -12 3 -11 q3 0 3 4`, "#4e3324", 2.65);
  }

  // Washes from the observation drawing, then the last few roof strokes.
  shape(
    g,
    "M-53 2 Q-29 -17 -18 -13 Q-1 -12 21 -23 Q26 -26 50 -11 L50 -3 Q19 -10 8 0Z",
    "#acb897",
    null,
  );
  line(g, "M-50 -3 Q-30 -18 -14 -15 Q-2 -13 17 -23 Q25 -29 48 -13", "#61705a", 1.8);
  oval(g, -32, -26, 8.7, 8.8, "#eeaa52", null);
  shape(
    g,
    "M-55 23 Q-25 12 5 19 Q36 15 47 11 L50 20 Q30 20 15 24 Q-12 25 -55 30Z",
    "#d8bb69",
    null,
  );
  line(
    g,
    "M-55 22 Q-37 15 -15 16 M5 19 Q29 16 48 10 M-53 30 Q-48 27 -35 28 M22 26 L40 22",
    "#657355",
    1.85,
  );
  for (const [x, y, h] of [
    [-47, 17, 20],
    [24, 15, 30],
    [34, 12, 38],
  ] as const) {
    line(g, `M${x} ${y} l-1 -13`, "#563e2e", 2);
    shape(
      g,
      `M${x} ${y - 6} q-8 1 -1 ${6 - h} q11 ${h - 4} 1 ${h - 6}Z`,
      "#568079",
      "#455041",
      1.4,
    );
  }
  const pen = "#673e29";
  shape(g, "M-34 3 L-17 -12 L-5 1 L14 1 L14 17 L-34 19Z", "#efbe80", null);
  shape(g, "M-17 -12 L4 -14 L16 2 L-4 3Z", "#c95c3d", null);
  line(
    g,
    "M-34 3 L-34 19 L12 18 L12 3 M-5 4 L-5 18 M-26 18 V8 H-18 V17 M3 8 L5 8 L5 11 L3 11Z M-18 0 L-17 0",
    pen,
    2.25,
  );
  line(
    g,
    "M-24 20 Q-38 28 -15 30 Q-4 32 -17 38 M-17 20 Q-28 24 -10 26 Q9 30 -1 37",
    "#b37648",
    1.95,
  );
  line(g, "M4 -32 q4 -1 6 2 q3 -6 8 -5 M-13 -28 q4 -1 6 2 q2 -5 6 -4", pen, 1.65);
  const trace = 5 * ease(f, 1, 26);
  let x: number = roof[0][0],
    y: number = roof[0][1];
  for (let j = 1; j < roof.length; j++) {
    const [px, py] = roof[j]!;
    const t = Math.min(1, Math.max(0, trace - j + 1));
    const nx = x + (px - x) * t,
      ny = y + (py - y) * t;
    line(g, `M${x} ${y} L${nx} ${ny}`, pen, 2.45);
    x = nx;
    y = ny;
  }
}

function pencilHand(g: Brush, hand: string) {
  shape(
    g,
    "M-48 47 Q-41 32 -37 21 Q-32 5 -21 -3 L-9 -12 Q-5 -16 2 -12 L14 -4 Q25 1 20 15 Q18 31 -1 36 L-20 55Z",
    hand,
  );
  shape(g, "M-34 49 L-13 26 Q1 34 18 16 Q15 29 -2 34 L-20 53", shade, null);
  // Graphite, exposed cedar, a vermilion barrel and a red cap.
  shape(g, "M-57 -60 L-49 -66 L32 21 L39 35 L24 29Z", "#b54e35", ink, 3);
  line(g, "M-47 -57 L26 20", "#ed9865", 2.2);
  shape(g, "M25 28 L31 22 L39 35Z", "#f9d098", ink, 2);
  shape(g, "M34 33 L36 30 L40 36Z", ink, ink, 1.65);
  shape(g, "M-59 -62 Q-61 -66 -53 -69 L-42 -59 L-50 -52Z", "#49827d", ink, 2.7);
  line(g, "M-48 -50 L-40 -56", "#663d27", 5.8);
  line(g, "M-48 -50 L-40 -56", "#edd5aa", 2.6);
  shape(
    g,
    "M-27 7 Q-23 -3 -13 -11 Q-4 -17 6 -12 L17 -5 Q23 1 17 6 L14 7 Q14 13 9 15 Q9 21 3 23 Q3 29 -7 30",
    hand,
    ink,
    3,
  );
  line(g, "M-2 -1 L14 7 M-6 9 L9 15 M-9 18 L3 23", ink, 2.3);
  shape(g, "M-37 24 Q-33 0 -16 -2 L-4 -1 Q7 2 4 9 Q3 14 -12 12 Q-11 20 -19 24", hand, ink, 3.1);
  line(g, "M-28 8 Q-23 1 -15 2", sun, 2.8);
}

// The cuff follows the forearm even when the palm rolls on the pencil.
function workSleeve(g: Brush, cloth: string, arm: Arm) {
  const { wx: x, wy: y, ex, ey } = arm;
  const dx = x - ex,
    dy = ey - y;
  const len = Math.hypot(dx, dy);
  g.save();
  g.translate(x, y);
  g.rotate(Math.atan2(dx, dy));
  shape(
    g,
    `M-21 4 Q-32 ${0.52 * len} -30 ${len - 6} C-24 ${len + 34} 24 ${len + 33} 29 ${len - 1} Q34 ${0.62 * len} 22 5Z`,
    cloth,
    ink,
    3.8,
  );
  shape(
    g,
    `M-24 11 Q-29 ${0.63 * len} -27 ${len - 4} Q-20 ${0.63 * len} -13 18 L22 20 L21 11Z`,
    "#46211b43",
    null,
  );
  shape(g, `M2 20 Q-4 ${0.6 * len} -15 ${len} Q3 ${0.63 * len} 9 21Z`, "#ffe8bf39", null);
  // Closing the elbow folds the cloth on its inside and pulls on the cuff.
  const fold = Math.max(0, (arm.sx - ex) * 0.17);
  shape(
    g,
    `M27 ${len - 14} q${-11 - fold} 11 -26 7 q11 7 24 -2Z M21 ${len + 3} q-10 4 -16 0 q10 8 15 4Z`,
    "#38201c50",
    null,
  );
  shape(g, `M-18 ${len - 5} q5 -11 14 -16 l-10 14Z`, "#fff0c038", null);
  line(g, `M16 28 L10 ${0.78 * len}`, "#ffe9ae40", 3);
  shape(g, "M-24 -4 Q-4 -11 21 -4 Q27 -2 27 13 Q-8 9 -26 14 Q-29 4 -24 -4Z", cloth, ink, 3.2);
  line(g, "M-21 -1 Q-1 -7 18 -1", "#ffe3a54a", 2.3);
  oval(g, 16, 5, 3.8, 3.7, brass, ink, 1.9);
  g.restore();
}

function sketch(g: Brush, look: BotLook, f: number) {
  const hand = skin(look),
    cloth = sleeve(look);

  const pencil = armJoints(look.id, f, "left");
  const support = armJoints(look.id, f, "right");
  const { hx, hy, ex, ey, wx, wy } = support;
  const lift = ease(f, 32, 56) + 0.08 * (ease(f, 47, 56) - ease(f, 56, 68));

  // The supporting hand sets the board's origin. Its tilt is kept on
  // the original curve so a quarter-pixel wrist sample never rocks the page.
  const smile = ease(f, 62, 74) - ease(f, 74, 90);
  const tilt = -0.19 + 0.14 * lift + 0.035 * smile;
  const sy = 0.74 + 0.225 * lift;
  const sx = 1 - 0.06 * lift;
  const cx = hx - 64 * sx * Math.cos(tilt) - 10 * Math.sin(tilt);
  const cy = hy - 64 * sx * Math.sin(tilt) + 10 * Math.cos(tilt);

  shape(
    g,
    `M${hx + 22} ${hy + 37} Q${hx + 28} ${hy + 24} ${hx + 16} ${hy - 6} Q${hx + 5} ${hy - 38} ${hx - 25} ${hy - 16} L${hx - 27} ${hy + 36} L${hx - 7} ${hy + 47}`,
    hand,
  );
  shape(
    g,
    `M${wx - 24} ${wy + 7} Q${wx + 7} ${wy + 13} ${wx + 16} ${wy - 7} Q${ex + 32} ${ey - 20} ${ex + 26} ${ey + 3} C${ex + 21} ${ey + 36} ${ex - 22} ${ey + 33} ${ex - 29} ${ey + 1} L${wx - 24} ${wy + 17}Z`,
    cloth,
  );
  shape(
    g,
    `M${ex - 18} ${ey - 14} Q${ex - 16} ${ey + 10} ${ex - 1} ${ey + 20} Q${ex - 27} ${ey + 18} ${ex - 27} ${ey} Z`,
    "#45221b42",
    null,
  );
  line(
    g,
    `M${ex + 17} ${ey - 14} Q${ex + 12} ${ey - 4} ${ex + 2} ${ey + 7} M${ex + 18} ${ey - 6} L${ex + 12} ${ey + 3}`,
    "#ffde9e40",
    3.5,
  );
  shape(
    g,
    `M${wx - 25} ${wy + 7} Q${wx + 3} ${wy + 13} ${wx + 16} ${wy - 8} Q${wx + 23} ${wy - 3} ${wx + 23} ${wy + 8} Q${wx + 12} ${wy + 23} ${wx - 24} ${wy + 22}Z`,
    cloth,
    ink,
    3,
  );
  line(g, `M${ex + 19} ${ey + 2} q-7 10 -21 11 M${ex + 17} ${ey + 11}l-9 4`, shade, 3);
  line(g, `M${wx + 5} ${wy + 12} Q${wx + 12} ${wy + 8} ${wx + 17} ${wy}`, "#f4deb13c", 3);
  oval(g, wx, wy + 13, 3.7, 3.7, brass, ink, 1.9);
  g.save();
  g.translate(cx, cy);
  g.rotate(tilt);
  g.scale(sx, sy);
  sketchpad(g, f);
  g.restore();
  g.save();
  g.translate(hx, hy);
  g.rotate(tilt);
  shape(
    g,
    "M16 16 Q19 -14 4 -18 Q-1 -24 -18 -16 Q-25 -12 -20 -6 Q-23 2 -17 5 Q-19 10 -12 14 Q-12 22 3 24",
    hand,
    ink,
    3.1,
  );
  line(g, "M-20 -6 Q-8 -12 0 -10 M-17 5 Q-8 0 2 0 M-12 14 Q-5 11 4 11", ink, 2.6);
  line(g, "M-15 -14 L-9 -16 M-13 -4 L-8 -6", sun, 2.3);
  g.restore();

  const angle = Math.atan2(pencil.hy - pencil.wy, pencil.hx - pencil.wx) + Math.atan2(35, 32);
  g.save();
  g.translate(pencil.hx, pencil.hy);
  g.rotate(angle);
  pencilHand(g, hand);
  g.restore();
  workSleeve(g, cloth, pencil);
}
export function paintStudio(g: Brush, look: BotLook, frame: number) {
  if (look.id === "ada") soaps(g, look, frame);
  else if (look.id === "ren") sketch(g, look, frame);
}
