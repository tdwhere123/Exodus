import { cup } from "../portraitHeadwear";
import { armJoints, earcups } from "./portraitRig";
import type { BotLook } from "@exodus/contracts/bot";
import { inkEdge, ease, ink, line, oval, shape, skin, sleeve } from "./portraitBrush";
import { poseAt } from "../portraitDetails";

type Pen = CanvasRenderingContext2D;
const cream = "#fce5b2",
  honey = "#e3a249",
  shade = "#54271c43",
  light = "#fff1c060";

// Both original crossed forearms are part of the painting. Keep the knitted
// yoke down to the deltoids, then continue each contour to its bent elbow.
function yoke(f: number) {
  const l = armJoints("noah", f, "left"),
    r = armJoints("noah", f, "right");
  return Math.round((l.sy + r.sy) / 2) + 10;
}

export function fitListeningBody(ctx: Pen, f: number) {
  const y = yoke(f);
  ctx.clearRect(0, y + 18, 320, 400 - y - 18);
}

function upperArms(g: Pen, look: BotLook, f: number, plate?: ImageData) {
  const wool = sleeve(look);
  const l = armJoints("noah", f, "left"),
    r = armJoints("noah", f, "right");
  const y = yoke(f),
    a = inkEdge(plate, y, true, l.sx - 40),
    b = inkEdge(plate, y, false, r.sx + 36);
  const w = l.sx - 16,
    u = r.sx - 8;
  const near = `M${a} ${y} C${a - 5} 288 ${l.ex - 41} ${l.ey - 22} ${l.ex - 38} ${l.ey} Q${l.ex - 37} ${l.ey + 25} ${w} ${l.ey + 29} L${w + 4} 410`;
  const far = `M${u - 3} 410 L${u} ${r.ey + 22} C${r.ex - 7} ${r.ey + 40} ${r.ex + 31} ${r.ey + 26} ${r.ex + 32} ${r.ey} C${r.ex + 34} ${r.ey - 38} ${b + 10} 297 ${b} ${y}`;
  const body = new Path2D(near + "L" + far.slice(1) + "Z");
  g.save();
  g.clip(body);
  g.fillStyle = wool;
  g.fillRect(0, y, 320, 400 - y);
  g.globalCompositeOperation = "source-atop";
  if (look.outfit === 17) {
    for (let k = 0; k < 4; k++) {
      const stripe = r.sy + 23 + 31 * k;
      line(g, `M0 ${stripe - 14}Q${r.sx} ${stripe + 10} 320 ${stripe - 10}`, cream, 8);
    }
  }
  shape(
    g,
    `M${r.sx} ${r.sy} Q${r.ex - 14} ${r.ey} ${r.ex + 31} ${r.ey - 16} L${r.ex + 44} 399 L${u - 18} 405Z`,
    shade,
    null,
  );
  line(
    g,
    `M${r.sx + 12} ${r.sy + 28}l16 -20M${r.ex + 10} ${r.ey - 57}l13 -18 M${r.ex + 9} ${r.ey - 45}l8 -12`,
    "#ffde9942",
    4,
  );
  // Feather the seam over the original dyed yoke. The sleeve stripes
  // share this mask, so there is no horizontal cut along the shoulders.
  const blend = g.createLinearGradient(0, y, 0, y + 16);
  blend.addColorStop(0, ink);
  blend.addColorStop(1, ink + "00");
  g.globalCompositeOperation = "destination-out";
  g.fillStyle = blend;
  g.fillRect(0, y, 320, 16);
  g.restore();
  line(g, near, ink, 4.7);
  line(g, far, ink, 4.7);
}

function headphones(
  g: Pen,
  look: BotLook,
  f: number,
  skull: number,
  release: number,
  plate?: ImageData,
) {
  const { x, y, farX: rx, farY: ry } = earcups(f);
  const side = 1 - skull * 0.5;
  let hair = 9;
  if (plate) {
    for (let j = 0; j < 76; j++) {
      let run = 0;
      for (let i = 55; i <= 245; i++) {
        if (plate.data[4 * (j * plate.width + i) + 3]! > 140) run++;
        if (run >= 9) break;
      }
      if (run >= 9) {
        hair = j;
        break;
      }
    }
  }
  const reach = Math.max(0, Math.min(1, (skull - 1) / 0.75));
  const top = Math.max(9, hair + 0.55 + side * 3.9);
  const center = (x + rx) / 2 - 17 * side + release;
  const near = `M${x + 1} ${y - 2} C${x - 8} ${y - 56} ${center - 51} ${top} ${center} ${top}`;
  const far = ` C${center + 43 - 19 * side} ${top} ${rx + 6 - 10 * side} ${ry - 64 + side * 24} ${rx + 2} ${ry - 3}`;
  const walnut = look.hat !== 1;
  line(g, near + far, ink, 14);
  line(g, near + far, walnut ? "#a3613f" : "#416762", 8.2);
  line(g, near, "#edc09094", 2.4);
  line(g, `M${center} ${top}` + far, "#edc09062", 1.6);
  g.save();
  g.translate(rx, ry);
  g.rotate(0.07 + 0.18 * side);
  g.scale(-(0.51 + 0.35 * reach), 0.93 + 0.07 * reach);
  cup(g, walnut);
  g.restore();
  g.save();
  g.translate(x, y);
  g.rotate(0.12 * side - 0.1 - 0.16 * release);
  g.scale(0.86 + 0.13 * side, 1);
  cup(g, walnut);
  g.restore();
}

// Noah lifts one ear clear of the cushion to hear the visitor.
export function paintListening(g: Pen, look: BotLook, f: number, plate?: ImageData) {
  const { skull: s, thorax: t } = poseAt("noah", f);
  const { x: earX, y: earY } = earcups(f);
  const beat = Math.sin(0.48 * f) * (1 - ease(f, 18, 32));
  const away =
    ease(f, 23, 40) - 0.43 * ease(f, 43, 61) + 0.12 * ease(f, 64, 77) - 0.12 * ease(f, 77, 93);
  const { ex, ey, wx: wrist, wy: cuff, hx, hy, depth } = armJoints("noah", f, "left");
  const rotation = Math.atan2(hx - wrist, cuff - hy);
  const x = hx + 19 * Math.cos(rotation) + 15 * Math.sin(rotation);
  const y = hy + 19 * Math.sin(rotation) - 15 * Math.cos(rotation);
  const hand = skin(look),
    cloth = sleeve(look);
  upperArms(g, look, f, plate);
  headphones(g, look, f, s, away, plate);
  const cable = `M${earX} ${earY + 8} C${earX} ${earY + 110} ${183 - 14 * t - 15 * away} 180 ${164 - 13 * t} 258`;
  line(g, cable, ink, 4.8);
  line(g, cable, look.hat === 1 ? "#66928a" : "#927454", 1.75);
  record(g, look, t, f);
  const radius = 35 + Math.min(3, depth / 32);
  const base = `M${wrist - 24} ${cuff + 5} Q${wrist} ${cuff - 5} ${wrist + 24} ${cuff + 6}
 C${wrist + 22} ${cuff + 43} ${ex + radius + 4} ${ey - 39} ${ex + radius} ${ey}
 C${ex + radius - 1} ${ey + 46} ${ex - radius + 2} ${ey + 54} ${ex - radius} ${ey}
 Q${ex - radius - 3} ${ey - 39} ${wrist - 24} ${cuff + 5}Z`;
  g.save();
  g.translate(5, 1);
  g.globalCompositeOperation = "source-atop";
  shape(g, base, "#35192039", null);
  g.restore();
  shape(g, base, cloth);
  g.save();
  g.clip(new Path2D(base));
  if (look.outfit === 17) {
    for (let k = 0; k < 6; k++) {
      const yy = cuff + 18 + 31 * k;
      line(g, `M0 ${yy - 9} Q${wrist} ${yy + 22} 187 ${yy - 13}`, cream, 8);
    }
  }
  if (look.outfit === 18) {
    g.save();
    g.translate(wrist, cuff + 38);
    line(g, "M-54 -15Q-3 -1 53 -7 M-54 12Q3 26 52 15", cream, 2.3);
    for (let j = 0; j < 6; j++) {
      line(g, "M0 9L0 -5", "#ffd48b", 2.5);
      g.translate(0, 3);
      g.rotate(Math.PI / 3);
      g.translate(0, -3);
    }
    g.restore();
  }
  shape(
    g,
    `M${wrist + 26} ${cuff + 20} Q${ex + 35} ${ey + 24} ${ex - 28} ${ey + 24} L${ex - 21} ${ey + 40}H175V246Z`,
    shade,
    null,
  );
  line(g, `M${ex - 27} ${ey + 7}q9 -14 25 -17 M${ex - 32} ${ey - 6}q16 -14 25 -14`, shade, 3.7);
  for (let k = 0; k < 4; k++) {
    const yy = cuff + 28 + 39 * k;
    const xx = wrist + 5 * k - 16;
    shape(g, `M${xx} ${yy}l18 -15 -7 11 -14 13Z`, "#ffeeaf35", null);
  }
  g.restore();
  g.save();
  g.translate(x, y);
  g.rotate(rotation);
  // Palm and thumb sit over the pad. The raised index anticipates the beat.
  const raise = beat * 3.4 + ease(f, 17, 25) * 5;
  shape(
    g,
    `M-37 90L-37 46Q-49 29 -44 7L-40 -6 Q-36 -15 -31 -11L-24 -21 Q-18 -28 -13 -23L-6 ${-26 - raise} C3 ${-31 - raise} 6 ${-24 - raise} 2 ${-19 - raise} L-7 -3 L4 -11 C13 -18 18 -8 11 -1L-2 17 C7 16 11 8 16 12 Q23 16 15 25L-2 43L-2 94Z`,
    hand,
  );
  line(g, "M-31 -11L-35 3 M-13 -23L-23 -2M-7 -3L-13 7 M-2 17Q-11 19 -16 28", ink, 2.7);
  line(g, "M-41 16L-39 9 M-30 -1L-26 -9", light, 2.7);
  shape(g, "M-44 9Q-43 33 -31 42L-28 78L-38 76L-37 46Q-48 28 -44 9Z", shade, null);
  shape(g, "M-39 57Q-21 65 -2 59L-1 73Q-16 81 -40 72Z", "#955332", ink, 2.7);
  oval(g, -22, 67, 12, 12, honey, ink, 2.6);
  oval(g, -22, 67, 8.4, 8.4, cream, ink, 1.3);
  line(g, "M-21 61L-22 67L-18 69", ink, 1.9);
  g.restore();
  g.save();
  g.translate(wrist, cuff);
  g.rotate(Math.atan2(wrist - ex, cuff < ey ? ey - cuff : 1) * 0.75);
  shape(g, "M-25 -5Q-1 2 24 -1L27 22 Q0 26 -28 17Z", cloth);
  for (let i = -20; i < 25; i += 6) line(g, `M${i} ${i * 0.12 + 3}l-1 12`, shade, 2.4);
  g.restore();
}

// A record jacket sits between the two arms. The lower thumb rests on the
// printed cover, leaving a small arc of the black disc above the sleeve.
function record(g: Pen, look: BotLook, t: number, f: number) {
  const r = armJoints("noah", f, "right");
  const angle = -0.085 + 0.012 * t;
  const x = r.hx - 29 * Math.cos(angle) - 13 * Math.sin(angle);
  const y = r.hy - 29 * Math.sin(angle) + 13 * Math.cos(angle);
  const hand = skin(look),
    cloth = sleeve(look);
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  oval(g, 0, -37, 69, 66, "#352e2c", ink, 4);
  for (let j = 0; j < 5; j++) {
    const r = 62 - j * 5;
    line(
      g,
      `M${-0.81 * r} ${-37 - 0.57 * r}Q0 ${-37 - 1.46 * r} ${0.84 * r} ${-37 - 0.55 * r}`,
      "#c9a78751",
      1.5,
    );
  }
  shape(g, "M-34 -91Q-20 -101 -8 -101L4 -49Z", "#f1cdbb2b", null);
  shape(g, "M-77 -77Q-1 -73 77 -77V84L-77 83Z", "#c5643e");
  line(g, "M-68 -69Q-1 -65 69 -69V75", cream, 2);
  oval(g, 8, -7, 44, 44, "#efa84c", cream, 2.5);
  oval(g, 13, -17, 18, 18, cream, null);
  shape(g, "M-72 8L-35 -28Q-31 -33 -26 -27L-8 -4L6 -10L33 19L69 38V75H-72Z", "#3e696b", ink, 2.3);
  shape(g, "M-54 -7L-31 -29L-13 -8L-30 -19Z", cream, null);
  shape(g, "M-72 42Q-28 17 2 16L35 -2L69 20V75H-72Z", "#324249", ink, 2.3);
  line(g, "M-53 36Q-5 17 3 26T-20 52Q-37 69 17 70 M-60 42L-24 30", cream, 3);
  line(g, "M-20 -47q6 -2 9 3q3 -7 8 -6M-2 -54q5 0 7 3q2 -5 6 -5", ink, 2.5);
  g.translate(-3, -21);
  shape(
    g,
    "M80 65L68 46Q47 46 31 29Q19 19 24 14Q19 7 25 2Q21 -5 30 -9Q25 -19 37 -20Q49 -21 59 -15Q69 -11 76 -4Q88 5 85 21L101 46Z",
    hand,
  );
  line(g, "M30 -9 Q43 -10 53 -3M25 2Q41 3 48 10M24 14Q35 15 45 22", ink, 2.6);
  shape(g, "M30 24Q51 41 72 36L89 48L73 53Q54 47 49 44Z", shade, null);
  line(g, "M38 -15L43 -15M32 -5L40 -4", light, 2.4);
  g.restore();
  const { ex, ey, wx, wy, depth } = r;
  const edge = 30 + Math.min(2, depth / 50);
  const start = `M${wx - 24} ${wy + 18} Q${wx - 9} ${wy - 11} ${wx + 18} ${wy - 15}`;
  const outer = `Q${ex + edge} ${ey - 21} ${ex + edge} ${ey} C${ex + edge} ${ey + 40} ${ex - 34} ${ey + 43} ${ex - 37} ${ey + 9}`;
  const hem = start + outer + ` Q${wx - 23} ${wy + 38} ${wx - 24} ${wy + 18}Z`;
  shape(g, hem, cloth, null);
  line(
    g,
    `M${ex + edge} ${ey} C${ex + edge} ${ey + 40} ${ex - 34} ${ey + 43} ${ex - 37} ${ey + 9}Q${wx - 23} ${wy + 38} ${wx - 24} ${wy + 18}`,
    ink,
    3.9,
  );
  line(g, `M${wx + 18} ${wy - 15} Q${ex + 22} ${ey - 23} ${ex + 26} ${ey - 16}`, shade, 4);
  g.save();
  g.clip(new Path2D(hem));
  shape(g, `M${wx - 20} ${wy + 24} q23 36 72 14 l-14 36h-74Z`, shade, null);
  if (look.outfit === 17) line(g, `M${wx - 10} ${wy + 42} q4 -24 50 -38`, cream, 8);
  line(g, `M${ex - 10} ${ey + 16} l14 -14 M${ex + 5} ${ey + 8} l7 -7`, light, 3);
  g.restore();
  shape(g, start + `l7 14Q${wx - 3} ${wy + 6} ${wx - 17} ${wy + 31}Z`, cloth);
  for (let j = 0; j < 6; j++) line(g, `M${wx - 18 + j * 6} ${wy + 16 - j * 5} l3 5`, shade, 2.4);
}
