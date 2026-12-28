import { armJoints } from "./portraitRig";
import type { BotLook } from "@exodus/contracts/bot";
import { inkEdge, ease, ink, line, oval, shape, skin, sleeve } from "./portraitBrush";
import { poseAt } from "../portraitDetails";

type Pen = CanvasRenderingContext2D;
const cream = "#fce5b2",
  honey = "#e3a249",
  shade = "#54271c43",
  light = "#fff1c060";

function armPose(look: BotLook, f: number) {
  const { sx, sy, ex, ey, wx, wy, hx, hy, depth } = armJoints(look.id, f, "right");
  const lan = look.id === "lan";
  // The grip on the focusing ring is 52 px above Hugo's wrist.
  const windFrame = Math.max(1, f - 5);
  const angle = lan
    ? 0.09 + 0.128 * ease(windFrame, 30, 56) + 0.045 * Math.sin(0.102 * windFrame)
    : Math.atan2(hx - wx, wy - hy);
  const x = lan ? hx : hx - 65 * Math.cos(angle) + 11 * Math.sin(angle);
  const y = lan ? hy : hy - 65 * Math.sin(angle) - 11 * Math.cos(angle);
  return { x, y, angle, sx, sy, depth, elbowX: ex, elbowY: ey, wristX: wx, wristY: wy };
}

// Retain the painted shoulder and the relaxed arm on the far side. Remove
// just the hanging sleeve from the raised side, ending at the underarm.
function fitPinwheelSleeve(g: Pen, look: BotLook, f: number, plate?: ImageData) {
  const { elbowX: x, elbowY: y, depth } = armPose(look, f);
  const seam = inkEdge(plate, 390, false, 307) - 68;
  const top = 287;
  const shoulder = inkEdge(plate, top, false, 288);
  const edge = x + 33 + Math.min(2, depth / 56);
  const cap = `M${shoulder} ${top} C${shoulder + 7} ${top + 16} ${edge} ${y - 19} ${edge} ${y}`;
  const side = `M${seam - 3} ${y + 7} Q${seam - 5} ${y + 26} ${seam} 403`;
  g.save();
  g.globalCompositeOperation = "destination-out";
  shape(g, cap + `V${y + 10}H327V${top}Z`, ink, null);
  shape(g, side + `H327V${y + 7}Z`, ink, null);
  g.globalCompositeOperation = "destination-over";
  shape(g, cap + `H${seam - 8}V${top}Z`, sleeve(look), null);
  g.restore();
  line(g, cap, "#805333", 4);
  line(g, side, "#805333", 4.8);
}
export function fitOutdoorBody(g: Pen, look: BotLook, f: number, plate?: ImageData) {
  if (look.id === "lan") return fitPinwheelSleeve(g, look, f, plate);
  // Hugo looks through the telescope with his upper arm pointing
  // at the viewer. Its projected length recovers as he puts it down.
  // A single boundary follows the shoulder through the foreshortening.
  const { sx, elbowX: ex, elbowY: ey } = armPose(look, f);
  const y = 251;
  const x = inkEdge(plate, y, false, sx + 30);
  const extension = ease(ey, 289, 353);
  const waist = inkEdge(plate, 371, false, 290) - 36 - 14 * extension;
  const seam = `M${waist} ${ey} Q${waist + 2} 373 ${waist + 5} 410`;
  const outer = `M${x} ${y} C${x + 12} ${y + Math.min(16, (ey - y) * 0.38)} ${ex + 33} ${ey - 14} ${ex + 33} ${ey}`;
  g.save();
  g.globalCompositeOperation = "destination-out";
  shape(g, seam + `H330V${ey}Z`, ink, null);
  shape(g, outer + ` V${ey + 2} H330 V${y}Z`, ink, null);
  g.globalCompositeOperation = "destination-over";
  shape(g, outer + ` H${waist - 16} L${x - 28} ${y}Z`, sleeve(look), null);
  g.restore();
  // A short cloth fold remains visible behind the raised elbow.
  g.save();
  g.globalCompositeOperation = "source-atop";
  g.globalAlpha = 1 - extension;
  shape(
    g,
    `M${sx - 10} ${y + 1} Q${sx + 4} ${y + 27} ${ex - 7} ${ey + 29} Q${sx - 3} ${y + 31} ${sx - 10} ${y + 1}`,
    shade,
    null,
  );
  g.restore();
  line(g, seam, "#40282a", 4.6);
  line(g, outer, "#40282a", 4.1);
}

function forearm(g: Pen, look: BotLook, f: number) {
  const { wristX, wristY, elbowX, elbowY, depth } = armPose(look, f);
  const dx = elbowX - wristX,
    dy = elbowY - wristY;
  const len = Math.hypot(dx, dy),
    lan = look.id === "lan";
  const cloth = sleeve(look),
    seam = lan ? "#86552e" : "#41282b";
  const swell = Math.min(2, depth / 56);
  const r = 33 + swell;
  g.save();
  g.translate(wristX, wristY);
  g.rotate(Math.atan2(-dx, dy));
  const a = `M-21 -2 Q-33 ${len * 0.43} ${-r} ${len}`;
  const b = `M${-r} ${len} A${r} ${r} 0 0 0 ${r} ${len} Q36 ${len * 0.6} 21 -2`;
  const arm = `${a} A${r} ${r} 0 0 0 ${r} ${len} Q36 ${len * 0.6} 21 -2Z`;
  shape(g, arm, cloth, null);
  line(g, b, seam, 4);
  line(g, `M-21 -1Q-32 ${len * 0.6} ${-r + 1} ${len}`, lan ? "#85542fd4" : "#39212cc4", 3.6);
  g.save();
  g.clip(new Path2D(arm));
  g.globalCompositeOperation = "source-atop";
  shape(
    g,
    `M20 5 Q29 ${len + 15} -19 ${len + 27}L-12 ${len + 40} H50V0Z`,
    lan ? "#a05f2724" : shade,
    null,
  );
  if (look.outfit === 17 && !lan) {
    for (let x = -21; x < 30; x += 21) {
      for (let y = 10; y < len + 24; y += 25) {
        line(g, `M${x - 4} ${y}c-5 10 14 16 8 25 M${x + 4} ${y}c5 10 -14 16 -8 25`, light, 2.3);
      }
    }
  } else {
    for (let y = 24; y < len + 10; y += 24) {
      const x = -11 + Math.sin(y) * 10;
      shape(g, `M${x} ${y}l12 -10 -4 9 -17 14Z`, light, null);
    }
  }
  line(g, `M-34 ${len - 10} q7 -11 20 -14 M-33 ${len - 4}q7 -5 13 -6`, shade, 3.5);
  g.restore();
  g.restore();
}

function cuff(g: Pen, look: BotLook, f: number) {
  const { wristX, wristY, elbowX, elbowY } = armPose(look, f);
  const lan = look.id === "lan";
  g.save();
  g.translate(wristX, wristY);
  g.rotate(Math.atan2(wristX - elbowX, elbowY - wristY));
  shape(g, "M-22 -3 Q-5 -8 21 -4 L24 11 Q2 8 -24 14Z", sleeve(look), lan ? "#825632" : ink, 3.6);
  if (lan) line(g, "M-20 7Q-2 3 21 5", shade, 2.6);
  else for (let i = -18; i <= 18; i += 6) line(g, `M${i} -2l1 10`, shade, 2);
  g.restore();
}

function pinwheel(g: Pen, look: BotLook, f: number) {
  const { x, y, angle } = armPose(look, f);
  const { thorax: t } = poseAt("lan", f);
  const windFrame = Math.max(1, f - 5);
  const wind =
    0.04 * windFrame +
    5.8 * ease(windFrame, -8, 28) +
    4.3 * ease(windFrame, 21, 64) +
    1.45 * ease(windFrame, 69, 108);
  const hand = skin(look);
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  line(g, "M0 57L0 3", ink, 8);
  line(g, "M0 56L0 5", "#d6934e", 4);
  g.restore();
  forearm(g, look, f);
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  // Bamboo axle with cut paper, a brass drawing pin, and two trailing ribbons.
  line(g, "M0 9L0 -68", ink, 8);
  line(g, "M0 9L0 -68", "#d6934e", 4);
  line(g, "M-1 -20L-1 -64", cream, 1.4);
  g.save();
  g.translate(0, -68);
  g.scale(0.86, 0.86);
  const flicker = Math.sin(0.22 * windFrame) * 6;
  shape(g, `M-3 6Q-10 35 -28 ${52 + flicker}L-18 49L-15 58Q-6 45 4 7Z`, "#a1432b", ink, 2);
  shape(g, `M0 4Q13 37 ${-1 + flicker} 72L8 64L13 72Q23 40 4 2Z`, "#e7a338", ink, 2);
  g.scale(0.75 + 0.05 * t, 0.87);
  g.rotate(wind);
  const paper = ["#b84632", "#e29a33", "#3f7f79", "#da6243"];
  const folds = ["#7e3529", "#b7672a", "#265552", "#a03f2f"];
  for (let n = 0; n < 4; n++) {
    shape(g, "M0 0Q-8 -29 -34 -41L32 -41L0 0Z", paper[n]!, ink, 3);
    shape(g, "M0 0Q-7 -30 -34 -41Q-9 -16 0 0Z", folds[n]!, ink, 2.4);
    line(g, "M-19 -36L18 -36 M-2 -14L6 -22", cream, 1.6);
    for (let k = -1; k < 2; k++) oval(g, k * 7 - 1, -29, 1.8, 1.8, cream, null);
    shape(g, "M-26 -38L22 -39L11 -34Z", light, null);
    g.rotate(Math.PI / 2);
  }
  oval(g, 0, 0, 7, 7, honey, ink, 2.6);
  oval(g, -2, -2, 2.5, 2.5, cream, null);
  g.restore();

  g.restore();
  const { wristX: w, wristY: v, elbowX, elbowY } = armPose(look, f);
  const phi = Math.atan2(w - elbowX, elbowY - v);
  const ix = Math.cos(phi) * 17,
    iy = Math.sin(phi) * 17;
  shape(
    g,
    `M${x - 14} ${y + 11} Q${x + 2} ${y + 24} ${w - ix} ${v - iy + 5}
 L${w + ix} ${v + iy + 5} Q${x + 28} ${y + 1} ${x + 14} ${y - 9} Q${x - 2} ${y - 27} ${x - 14} ${y + 11}Z`,
    hand,
  );
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  shape(
    g,
    "M17 -9Q10 -19 -8 -17C-20 -17 -22 -9 -17 -6Q-24 -3 -18 4Q-22 11 -15 14Q-18 22 -7 23L10 24",
    hand,
  );
  line(g, "M-17 -6Q-7 -7 3 -4M-18 4Q-7 3 0 5M-15 14Q-7 13 -2 15", ink, 2.6);
  line(g, "M-10 -13L-3 -13", light, 2.5);
  g.restore();

  cuff(g, look, f);
}

function telescope(g: Pen, look: BotLook, f: number) {
  const { x, y, angle: theta } = armPose(look, f);
  const hand = skin(look);
  forearm(g, look, f);
  g.save();
  g.translate(x, y);
  g.rotate(theta);
  shape(
    g,
    "M38 0Q37 -17 50 -21 C56 -35 70 -32 76 -21 Q95 -21 93 -1L81 28L82 62L49 63Q50 54 38 32Z",
    hand,
  );
  shape(g, "M-3 -9L112 -23L112 23L-3 9Z", "#d29850");
  shape(g, "M4 2L110 2L110 22L4 9Z", "#8a5033", null);
  shape(g, "M6 -6L107 -16L107 -9L6 -3Z", cream, null);
  shape(g, "M-6 -11 Q-4 -15 6 -13L8 12Q2 16 -6 11Z", "#53352b", ink, 2.6);
  shape(g, "M27 -15L79 -20L80 20L27 15Z", "#3f6563", ink, 3);
  for (const [u, v] of [
    [25, 16],
    [78, 21],
    [99, 25],
  ] as const) {
    shape(g, `M${u} -${v}h7v${v * 2}h-7Z`, honey, ink, 2.6);
    line(g, `M${u + 2} ${-v + 3}v${v - 4}`, cream, 2);
  }
  oval(g, 112, 0, 11, 25, honey, ink, 3.5);
  oval(g, 114, 0, 7.5, 20, "#286369", ink, 2);
  shape(g, "M108 1Q113 -25 119 -11L109 8Z", "#e6f5d2a3", null);
  // Separated knuckles along the scalloped brass focus ring.
  shape(
    g,
    "M79 51Q93 36 92 14Q96 -7 86 -11Q80 -16 76 -10 C73 -20 65 -21 61 -14Q53 -22 48 -13C41 -18 35 -13 36 -4L38 16C26 4 18 15 29 26Q40 40 46 50L46 67L83 67Z",
    hand,
  );
  line(g, "M48 -13Q46 -6 50 5M61 -14L63 4M76 -10L77 5M38 16Q45 16 49 25", ink, 2.7);
  line(g, "M53 -9L54 -4M67 -10L68 -6", light, 3.5);
  g.restore();
  cuff(g, look, f);
}

export function paintOutdoors(g: Pen, look: BotLook, frame: number) {
  if (look.id === "lan") pinwheel(g, look, frame);
  else if (look.id === "hugo") telescope(g, look, frame);
}
