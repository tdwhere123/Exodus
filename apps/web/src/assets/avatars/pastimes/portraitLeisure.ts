import { armJoints } from "./portraitRig";
import { poseAt, drawPortraitDetails } from "../portraitDetails";
import type { BotLook } from "@exodus/contracts/bot";
import { inkEdge, ease, ink, line, oval, shape, skin, sleeve } from "./portraitBrush";

type Brush = CanvasRenderingContext2D;

const ivory = "#f8deb0";
const brass = "#d69945";
const deep = "#49251c";
const shade = "#59271944";
const glow = "#ffdf9c66";

type Chain = ReturnType<typeof armJoints>;

// Keep the collar and lapel in the original painting. Replace the resting
// arm from the shoulder cap down, so its silhouette and the armpit crease
// move together as the upper arm swings towards the camera.
export function fitLeisureBody(g: Brush, look: BotLook, f: number, plate?: ImageData) {
  upperSleeves(g, look, f, true, plate);
}

function upperSleeves(g: Brush, look: BotLook, f: number, trim: boolean, plate?: ImageData) {
  const t = poseAt(look.id, f).thorax;
  const a = Math.min(1, t),
    b = Math.max(0, t - 1);
  const suit = look.id === "finn";
  const left = armJoints(look.id, f, "left"),
    right = armJoints(look.id, f, "right");
  const leftEdge = suit ? 117 - 14 * a : 63 - 5 * a + 3 * b,
    rightEdge = suit ? 210 - 9 * a + 12 * b : 241 - 6 * a + 10 * b;
  for (const near of [true, false]) {
    const p = near ? left : right;
    const sign = near ? 1 : -1;
    const top = suit ? 231 : 228;
    const x0 = inkEdge(plate, top, near, (near ? leftEdge : rightEdge) + 3 * sign) - 3 * sign;
    const waist = suit
      ? near
        ? 92 - 12 * a - 11 * b
        : 253 - 9 * a + 4 * b
      : near
        ? 92 - 14 * b
        : 241;
    const side = (waist - x0) * sign;
    const ex = (p.ex - x0) * sign,
      ey = p.ey;
    const sx = (p.sx - x0) * sign,
      sy = p.sy;

    // The far sleeve recedes around the ribs with the camera raised.
    const inner = suit ? (near ? sx + 15 : sx - 6) : sx + 23;
    const cap = suit ? (near ? 21 : 10) : 29;
    const belly = suit ? ey : ey - 33;
    const lift = Math.min(1, Math.max(0, p.depth / 115));
    g.save();
    g.translate(x0, 0);
    g.scale(sign, 1);
    if (trim) {
      const armhole = `M2 ${top} Q${sx + cap} ${sy - 10} ${inner} ${sy + 20} Q${inner} ${belly - 17} ${side} ${belly}`;
      const seam = `Q${side - 1} 376 ${side - 5} 413`;
      g.globalCompositeOperation = "destination-out";
      shape(g, armhole + seam + `H-175V${top}Z`, ink, null);
      g.globalCompositeOperation = "source-over";
      line(g, `M${side} ${belly - 4} ${seam}`, ink, 4);
      g.restore();
      continue;
    }
    const radius = suit ? 31 : 33;
    const outer = `M3 ${top - 1} C${sx - 37 - 13 * lift} ${top + 23} ${ex - 31} ${belly - 43 + 8 * lift} ${ex - radius} ${belly}`;
    const end = suit ? `a31 31 0 0 0 62 0` : `l66 0`;
    const contour =
      outer +
      end +
      `Q${side + 4} ${belly + 2} ${side + 3} ${belly + 3} Q${inner + 4} ${belly - 13} ${inner + 4} ${sy + 20} Q${sx + cap + 4} ${sy - 10} 3 ${top - 1}Z`;
    shape(g, contour, sleeve(look), null);
    g.save();
    g.clip(new Path2D(contour));
    g.globalCompositeOperation = "source-atop";
    if (suit) weave(g, look, top, belly, ex);
    else if (look.outfit === 18) {
      for (let i = -54; i <= 68; i += 18) line(g, `M${i} 212 q-18 45 -8 128`, "#eed7a684", 4);
    } else if (look.outfit === 17) {
      shape(g, "M-68 256Q-18 213 25 260L60 220V200H-68Z", look.color === 7 ? "#644135" : "#ddab6d");
      line(g, "M-68 250Q-18 206 25 253L60 213", ivory, 2);
    }
    shape(
      g,
      `M${ex - 17} ${sy - 20}Q${ex - 34} ${sy + 12} ${ex - 24} ${belly + 27}H-115V199Z`,
      "#ffdf9c29",
      null,
    );
    line(g, `M${sx - 19} ${sy + 12}q6 -11 15 -14M${sx - 7} ${sy + 29}l15 -26`, "#ffdf9c33", 5);
    shape(
      g,
      `M${ex + 12} ${belly - 54} Q${ex + 32} ${belly - 21} ${ex + 8} ${belly + 28}L56 377V244Z`,
      "#401a1722",
      null,
    );
    if (suit) {
      g.translate(ex, ey);
      g.rotate(Math.atan2((p.wx - p.ex) * sign, ey - p.wy));
      shape(g, `M-29 -135 L-12 -93 L-17 9 Q-40 -26 -29 -135Z`, "#35191a52", null);
    }
    g.restore();
    line(g, outer + end, ink, 4.1);
    if (suit && !near)
      line(
        g,
        `M${inner + 3} ${sy + 19} Q${inner + 3} ${belly - 12} ${side + 1} ${belly + 2}`,
        "#3b231ebf",
        3,
      );
    shape(
      g,
      `M${sx - 8} ${sy - 9} Q${inner + 10} ${sy - 15} ${inner} ${sy + 23} Q${inner + 2} ${sy - 8} ${sx - 8} ${sy - 9}`,
      "#402019c7",
      null,
    );
    g.restore();
  }
}

function shirtCuff(g: Brush, look: BotLook, p: Chain, mirror: number) {
  g.save();
  g.translate(p.ex + 2 * mirror, p.ey - 35);
  g.scale(0.93 * mirror, 1);
  const contour = "M-33 10Q-44 -7 -32 -17Q-14 -29 19 -21Q45 -13 31 16Q6 3 -33 10Z";
  shape(g, contour, sleeve(look));
  g.save();
  g.clip(new Path2D(contour));
  g.globalCompositeOperation = "source-atop";
  if (look.outfit === 18)
    for (let i = -29; i < 38; i += 14) line(g, `M${i} -26q-5 12 -2 45`, ivory, 1.6);
  line(g, "M-33 -11Q-6 -25 30 -12", glow, 3);
  shape(g, "M-40 3Q-6 -7 27 6L38 -21L35 24H-37Z", shade, null);
  g.restore();
  g.restore();
}

function soundboard(g: Brush, vibration: number) {
  const arch =
    "M-90 -1C-91 -49 -44 -70 -17 -50C6 -34 15 -48 32 -41C64 -30 68 29 30 42C12 46 2 36 -16 49C-49 75 -89 45 -90 -1Z";
  g.save();
  g.translate(-6, 6);
  shape(g, arch, "#803e29", deep, 4.2);
  g.restore();
  shape(g, arch, "#eda951");
  g.save();
  g.scale(0.948, 0.935);
  line(g, arch, ivory, 2.6);
  g.restore();
  // The sound hole and bridge share the string plane.
  line(
    g,
    "M-68 -23Q-52 -26 -15 -23 M-76 -13L-42 -14 M-84 5L-54 4 M-74 20 Q-58 18 -34 20 M-53 37 Q-36 40 -22 36 M-65 28L-25 27 M14 -27L36 -26 M3 31L26 30",
    "#b04f2a50",
    1.6,
  );
  shape(
    g,
    "M-74 -22Q-60 -55 -24 -44Q-59 -43 -74 -22 M-67 31Q-50 41 -29 42Q-59 44 -67 31",
    glow,
    null,
  );
  oval(g, 0, 0, 22, 22, "#c76c32", deep, 2.6);
  oval(g, 0, 0, 18, 18, deep, ivory, 2.6);
  for (let i = 0; i < 17; i++) {
    const arc = (i * Math.PI * 2) / 17;
    oval(g, 20.5 * Math.cos(arc), 20.5 * Math.sin(arc), 0.92, 0.92, ivory, null);
  }
  shape(g, "M-48 -15L-37 -15Q-35 0 -37 15L-49 15Z", "#6d3823", deep, 2.5);
  line(g, "M-40 -10L-40 10", ivory, 2.6);
  shape(g, "M24 -13L122 -10L123 11L24 13Z", "#693323", deep, 3.4);
  for (const x of [31, 39, 48, 58, 69, 81, 94, 108]) {
    line(g, `M${x} -10 L${x} 10`, "#c49760", 1.35);
  }
  for (const x of [43, 64, 88]) oval(g, x, 0, 1.9, 2, ivory, null);
  for (const dir of [-1, 1]) {
    for (const x of [135, 151]) {
      line(g, `M${x} ${8 * dir}v${9 * dir}`, deep, 3.4);
      oval(g, x, dir * 18, 5, 3.6, ivory, ink, 2);
    }
  }
  shape(g, "M119 -10L157 -15Q163 -11 161 0Q163 12 158 14L119 10Z", "#a2532b", deep, 3.5);
  line(g, "M121 -10L121 10", ivory, 2.5);
  for (let i = 0; i < 4; i++) {
    const y = 4.3 * (i - 1.5);
    const end = i === 0 || i === 3 ? 136 : 151;
    line(
      g,
      `M-43 ${y}Q-8 ${y + vibration * Math.sin(i * 3)} 37 ${y} L119 ${y * 0.77}L${end} ${Math.sign(y) * 6}`,
      "#ffdfabbf",
      1.15,
    );
    oval(g, end, Math.sign(y) * 6, 2.6, 2.6, brass, deep, 1.6);
  }
}

// Both hands move in the instrument's reference frame. The sleeve openings
// stay anchored to the elbows while the wrist follows the chord and stroke.
function serenade(g: Brush, look: BotLook, f: number) {
  const palm = skin(look);
  const turn = ease(f, 17, 48);
  const playing = 1 - ease(f, 32, 52);
  const rhythm = Math.sin((f - 3) * 0.54);
  const lift = 3 * Math.sin(0.12 * f);
  const angle = -0.405 + 0.125 * turn + 0.018 * playing * rhythm;
  const x = 149 - 10 * turn;
  const y = 296 + 8 * turn + lift;
  const project = (a: number, b: number) =>
    [a * Math.cos(angle) + b * Math.sin(angle), b * Math.cos(angle) - a * Math.sin(angle)] as const;
  const plucking = armJoints("ellis", f, "left"),
    fretting = armJoints("ellis", f, "right");
  shirtCuff(g, look, plucking, 1);
  shirtCuff(g, look, fretting, -1);
  const [elbowX, elbowY] = project(fretting.ex - x, fretting.ey + 14 - y);
  const [fret] = project(fretting.hx - x, fretting.hy - y);
  const shift = fret - 86;
  const chord = (px: number, py: number) => {
    const [a, b] = project(fretting.ex + px - x, fretting.ey + py - 347 - y);
    return `${a - shift} ${b}`;
  };

  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.save();
  g.translate(shift, 0);
  const a = elbowX - shift;
  const b = elbowY;
  shape(
    g,
    `M${chord(6, 319)}Q${chord(17, 317)} ${chord(29, 321)} C${chord(36, 374)} ${chord(0, 390)} ${chord(-21, 357)}Q${a - 34} ${b - 28} 73 25Q62 19 68 12L95 -3L96 -18C97 -26 109 -27 110 -15Q110 7 113 20Q${chord(0, 315)} ${chord(7, 332)}`,
    palm,
  );
  shape(
    g,
    `M108 17Q${chord(-1, 319)} ${chord(7, 332)}L${chord(6, 336)}Q${chord(-6, 317)} 104 21Z`,
    shade,
    null,
  );
  // Sample the same curved outlines for the watch strap, including the
  // slight thumb-side taper when the fretting hand changes position.
  const edge = (start: number, bend: number, end: number, t: number) =>
    (1 - t) * (1 - t) * start + 2 * t * (1 - t) * bend + t * t * end;
  const [midX, midY] = project(fretting.ex - x, fretting.ey - 32 - y);
  const [rimX, rimY] = project(fretting.ex + 7 - x, fretting.ey - 15 - y);
  const left = edge(73, a - 34, a - 21, 0.235);
  const right = edge(113, midX - shift, rimX - shift, 0.255);
  const top = edge(25, b - 28, b - 6, 0.235) + 2;
  const bottom = edge(20, midY, rimY, 0.255) + 2;
  const band = `M${left + 4} ${top - 2} Q${(left + right) / 2} ${bottom - 6} ${right - 4} ${bottom}`;
  line(g, band, ink, 12);
  line(g, band, "#355555", 7.5);
  oval(g, left + 15, top - 7, 11.5, 12, brass, deep, 2.5);
  oval(g, left + 15, top - 7, 8, 8.5, ivory, ink, 1.7);
  line(g, `M${left + 12} ${top - 13}l3 6l5 1`, ink, 2);
  g.restore();
  soundboard(g, playing * rhythm * 2);
  g.save();
  g.translate(shift, 0);
  shape(
    g,
    "M71 23Q59 17 60 -3C60 -12 70 -14 73 -6C72 -17 84 -19 86 -8C87 -17 96 -13 98 -5C99 -11 107 -8 109 -1Q114 14 110 23",
    palm,
  );
  line(g, "M73 -6L75 7M86 -9L88 4M98 -5L100 6", "#6c331f", 2.7);
  line(g, "M65 -5L67 0M78 -9L79 -6 M92 -7L93 -5", glow, 2.8);
  g.restore();
  const [wx, wy] = project(plucking.wx - x, plucking.wy - y);
  g.translate(wx, wy);
  const arm = (px: number, py: number) => {
    const [a, b] = project(plucking.ex + px - x, plucking.ey + py - 347 - y);
    return `${a - wx} ${b - wy}`;
  };
  shape(
    g,
    `M${arm(-29, 322)}Q${arm(-8, 318)} ${arm(17, 322)}Q${arm(21, 350)} ${arm(-21, 360)}Z`,
    palm,
    null,
  );
  shape(g, "M37 -10Q59 -7 55 -3L41 9Z", "#366361", deep, 2);
  shape(
    g,
    `M${arm(-29, 321)}Q${arm(-15, 316)} ${arm(14, 321)} M${arm(1, 335)}Q${arm(25, 313)} -4 -16Q13 -30 34 -17Q54 -10 48 -3Q45 3 39 0Q49 7 42 12Q42 19 35 20Q32 28 17 22Q7 17 -1 16Q${arm(24, 373)} ${arm(-2, 373)}Q${arm(-35, 372)} ${arm(-29, 321)}`,
    palm,
  );
  shape(
    g,
    `M-5 10Q13 12 21 17L32 20Q24 25 0 14Q${arm(24, 370)} ${arm(-1, 370)}L${arm(-13, 366)}Q${arm(14, 366)} -5 10Z`,
    shade,
    null,
  );
  line(g, "M39 0Q36 -1 26 -5M42 12Q33 5 24 3M35 20Q28 14 21 12", "#6c331f", 2.65);
  line(g, "M-6 -10Q9 -21 21 -17", glow, 3.1);
  g.restore();
}

function weave(g: Brush, look: BotLook, top: number, end: number, x: number) {
  const h = end - top;
  g.save();
  g.translate(x, top);
  if (look.outfit === 17 || look.outfit === 18) {
    const weight = look.outfit === 17 ? 1.7 : 7;
    const step = look.outfit === 17 ? 16 : 42;
    for (let j = -45; j < 50; j += step) {
      line(
        g,
        `M${j} 7q-7 ${h * 0.4} -3 ${h + 35}`,
        look.outfit === 17 ? (look.color === 7 ? "#69463072" : "#efd2a67c") : "#321c1970",
        weight,
      );
      if (look.outfit === 18) line(g, `M${j + 6} 7q-7 ${h * 0.4} -3 ${h + 35}`, "#f6d09196", 1.8);
    }
    if (look.outfit === 18)
      for (let j = 30; j < h + 32; j += 42) {
        line(g, `M-37 ${j}q35 8 76 1`, "#321c1970", 7);
        line(g, `M-37 ${j + 6}q35 8 76 1`, "#f6d09196", 1.8);
      }
  }
  g.restore();
}

// Forearm lengths foreshorten as the camera travels down and away from the
// eye. Draw the cuff in wrist space, with the tweed grain along the sleeve.
function jacket(g: Brush, look: BotLook, p: Chain) {
  const { wx: x, wy: y, ex: elbowX, ey: elbowY } = p;
  g.save();
  g.translate(x, y);
  const pitch = Math.atan2(x - elbowX, elbowY - y);
  g.rotate(pitch);
  const h = Math.hypot(elbowX - x, elbowY - y);
  const near = pitch >= 0;
  const left = `M-22 8Q-34 ${h * 0.55} -31 ${h}`;
  const cap = `a31 31 0 0 0 62 0`;
  const right = `Q34 ${h * 0.6} 22 8`;
  const path = left + cap + right + "Z";
  const color = sleeve(look);
  shape(g, path, color, null);
  // The inner sleeve edge covers the upper arm. Fade the outer stroke
  // before the elbow so both sections of cloth share one turning point.
  const outer = `M-24 8 Q-35 ${h * 0.46} -32 ${h * 0.84} Q-30 ${h * 0.42} -20 7Z`;
  const start = near ? Math.PI - pitch : Math.PI;
  const end = near ? 0 : -pitch;
  g.beginPath();
  g.arc(0, h, 31, start, end, true);
  g.strokeStyle = ink;
  g.lineWidth = 3.6;
  g.stroke();
  line(g, near ? `M31 ${h}` + right : left, ink, 3.6);
  g.save();
  g.scale(near ? 1 : -1, 1);
  shape(g, outer, ink, null);
  g.restore();
  g.save();
  g.clip(new Path2D(path));
  g.globalCompositeOperation = "source-atop";
  weave(g, look, 0, h, 0);
  for (let j = 16; j < h; j += 39) {
    line(g, `M-28 ${j + 22}l18 -20M3 ${j + 30}l14 -23`, "#ffcf8a2b", 5.5);
  }
  shape(g, `M14 4Q42 ${h + 22} -24 ${h + 13}L-27 ${h + 39}L45 ${h + 49}L33 0Z`, "#311c253a", null);
  g.restore();
  line(g, `M-28 ${h - 12}q12 -9 26 -8 M-23 ${h - 4}q5 -6 16 -7`, "#311c2588", 3);
  shape(g, "M-22 -3 Q-1 -9 21 -4L23 10Q4 5 -23 12Z", ivory, ink, 3);
  oval(g, -16, 23, 3.7, 3.9, brass, ink, 2);
  g.restore();
  return pitch;
}
function camera(g: Brush, press: number, angle: number, focus: number) {
  shape(
    g,
    "M-60 -25Q-60 -33 -52 -33L-18 -33L-9 -45L12 -45L20 -33L50 -33Q59 -33 59 -24L59 26Q58 31 52 31L-52 31Q-59 31 -60 24Z",
    "#edd2a3",
  );
  shape(g, "M-58 -14L58 -15L58 23L-58 24Z", "#3c6664", ink, 2.8);
  line(g, "M-56 -25L-15 -25L-8 -38L10 -38M13 -29L17 -26H48", "#fff1cb", 3);
  line(g, "M-48 28H44", "#bf8650", 2);
  shape(g, "M29 -33L30 -39L48 -39L48 -33Z", brass, ink, 2.6);
  for (const x of [35, 41, 45]) line(g, `M${x} -38v4`, "#773a20", 1.2);
  shape(g, "M-20 -9Q-2 -28 20 -8L20 20Q0 30 -18 20Z", "#283c39", ink, 3);
  shape(g, "M-7 -33Q-7 -34 -3 -34L6 -34L6 -27L-7 -27Z", "#395253", ink, 2);
  oval(g, 39, -24, 3.9, 3.5, "#d36731", ink, 1.8);
  const lensWidth = 27 - 5 * angle;
  oval(g, 1, 3, 29, 29, "#ae8459", deep, 3.5);
  const extension = 3 + angle * 17;
  shape(g, `M0 -25L${extension} -25 V31H0`, "#455151", deep, 3);
  const rims = 3;
  for (let i = rims; i > 0; i--) {
    oval(g, extension * (1 - i / 4), 3, lensWidth, 27, "#474341", deep, 1.8);
  }
  g.save();
  g.translate(extension, 3);
  g.scale(lensWidth / 27, 1);
  g.rotate(focus * 0.67);
  oval(g, 0, 0, 27, 27, "#dab17c", deep, 3.2);
  oval(g, 0, 0, 22, 22, "#203739", deep, 2.8);
  oval(g, -1, -1, 16, 16, "#41686a", "#79a294", 1.7);
  oval(g, 1, 1, 11 - 9 * press, 11 - 9 * press, "#282323", null);
  shape(g, "M-18 -4Q-15 -19 0 -17Q-10 -8 -18 -4Z", "#f8dfafbe", null);
  oval(g, -6, -6, 4.5, 4.5, "#fcf0cf", null);
  line(g, "M4 14Q12 12 14 5", "#f6d194a3", 2.5);
  g.restore();
  shape(g, `M-41 -33v${-6 + 4 * press}h13L-28 -33Z`, brass, deep, 2);
}
function photograph(g: Brush, look: BotLook, f: number) {
  const palm = skin(look);
  const press = ease(f, 7, 10) - ease(f, 11, 15);
  const lower = ease(f, 14, 37);
  const nearArm = armJoints("finn", f, "left"),
    farArm = armJoints("finn", f, "right");
  const focusing = ease(f, 1, 7) - ease(f, 14, 24);
  const take = 1 - lower;
  // Both wrists belong to the same rigid camera. Recover its roll and
  // centre from the two grips instead of drifting through the fingers.
  const angle = Math.atan2(farArm.wy - nearArm.wy, farArm.wx - nearArm.wx) - Math.atan2(5, 113);
  const x = nearArm.wx + 58 * Math.cos(angle) + 35 * Math.sin(angle);
  const y = nearArm.wy + 58 * Math.sin(angle) - 35 * Math.cos(angle);
  const wx = (a: number, b: number) => x + a * Math.cos(angle) - b * Math.sin(angle);
  const wy = (a: number, b: number) => y + a * Math.sin(angle) + b * Math.cos(angle);
  const strap = `M${wx(-56, 0)} ${wy(-56, 0)} Q${nearArm.ex - 12} ${nearArm.ey - 28} ${nearArm.sx + 38} ${nearArm.sy - 37} M${wx(56, 0)} ${wy(56, 0)} Q${farArm.ex} ${farArm.ey - 29} ${farArm.sx - 24} ${farArm.sy - 33}`;
  line(g, strap, ink, 13);
  line(g, strap, "#a55e31", 8);
  g.setLineDash([4, 4]);
  line(g, strap, "#f8cf89", 2.05);
  g.setLineDash([]);
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  camera(g, press, take, focusing);
  g.restore();
  const farPitch = jacket(g, look, farArm) - angle;
  const nearPitch = jacket(g, look, nearArm) - angle;
  // The two shirt cuffs pivot independently of the camera. Project the
  // curved sleeve edge back into each local hand frame.
  const cuff = (pitch: number, d: number, h: number, x: number, y: number) =>
    `${Math.cos(pitch) * d + Math.sin(pitch) * h + x} ${Math.sin(pitch) * d - Math.cos(pitch) * h + y}`;
  const near = (d: number) => cuff(nearPitch, d, d ? 4 : 8, -58, 35);
  const far = (d: number) => cuff(farPitch, d, d ? 4 : 8, 0, 0);
  g.save();
  g.translate(x, y);
  g.rotate(angle);

  // Shutter finger settles on the top plate separately from the grip.
  shape(
    g,
    `M${near(-16)}Q-75 16 -77 -1Q-80 -18 -72 -23Q-63 ${-37 + press * 2} -45 ${-44 + press * 4}Q-29 ${-57 + press * 4} -26 ${-41 + press * 4}Q-26 ${-37 + press * 4} -35 ${-37 + press * 4}Q-48 -32 -50 -19 C-21 -23 -22 -10 -36 -7Q-21 -6 -31 4Q-28 15 -42 17Q-46 24 ${near(16)}Q${near(0)} ${near(-16)}`,
    palm,
  );
  line(g, "M-65 -12 Q-60 -16 -50 -19M-60 -3Q-46 -9 -36 -7M-58 9Q-46 3 -31 4", "#804325", 2.5);
  line(g, "M-70 -20 Q-57 -36 -41 -40M-56 -14L-40 -17", glow, 3.6);
  shape(g, "M-68 9Q-62 16 -45 13L-47 16Q-60 16 -67 12Z", shade, null);
  g.translate(55, 40);
  shape(
    g,
    `M${far(-16)}Q-29 -6 -36 -13Q-43 ${-22 + 6 * focusing} -32 ${-24 + 4 * focusing}L-15 -21Q-16 -29 -7 -35C-3 -45 5 -42 7 -37Q16 -44 20 -32Q25 -22 ${far(16)}Q${far(0)} ${far(-16)}`,
    palm,
  );
  shape(g, "M-25 -11 Q-17 -10 14 -12 Q2 -3 -11 -8Z", shade, null);
  g.translate(0, -6);
  line(g, "M-15 -15 Q-12 -10 -5 -9M7 -31Q2 -27 0 -20 M20 -26Q13 -23 12 -15", "#824121", 2.5);
  line(g, "M-31 -13L-23 -11M-10 -23L-7 -27", glow, 3);
  g.restore();
}
export function paintLeisure(g: Brush, look: BotLook, frame: number, plate?: ImageData) {
  g.save();
  g.lineCap = "round";
  g.lineJoin = "round";

  upperSleeves(g, look, frame, false, plate);
  if (look.accessories & 2) {
    g.save();
    g.scale(0.5, 0.5);
    drawPortraitDetails(g, { ...look, accessories: 2 }, frame);
    g.restore();
  }
  if (look.id === "ellis") serenade(g, look, frame);
  if (look.id === "finn") photograph(g, look, frame);
  g.restore();
}
