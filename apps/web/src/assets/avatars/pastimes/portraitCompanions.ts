import { contact } from "./portraitRig";
import type { BotLook } from "@exodus/contracts/bot";
import { ease, ink, line, oval, shape } from "./portraitBrush";

type Brush = CanvasRenderingContext2D;

const milk = "#ffebc7";
const wheat = "#e69c47";
const stripe = "#ab4d28";
const fur = "#fff2d8";
const pink = "#d68065";

function ear(g: Brush, x: number, side: number, angle: number) {
  g.save();
  g.translate(x, -15);
  g.scale(side, 1);
  g.rotate(angle);
  shape(g, "M-13 0 Q8 -20 12 -17 Q16 -15 11 11", wheat, ink, 3.3);
  shape(g, "M-4 -1 Q3 -9 9 -11 Q11 -8 7 4Z", pink, null);
  line(g, "M2 -4l5 -4", "#b85842", 1.7);
  g.restore();
}

function kittenFace(g: Brush, f: number, awake: number) {
  const twitch = ease(f, 10, 14) - ease(f, 14, 21) + 0.6 * (ease(f, 69, 72) - ease(f, 72, 78));
  const lift = ease(f, 24, 43) - 0.35 * ease(f, 43, 55);
  const tilt = ease(f, 51, 66) - 0.6 * ease(f, 76, 91);
  g.save();
  g.translate(12 + lift * 3, -34 - 17 * lift + Math.sin(f * 0.14));
  g.rotate(0.23 - 0.33 * lift - 0.18 * tilt);
  ear(g, -20, -1, twitch * 0.65 - 0.15 * lift);
  ear(g, 19, 1, 0.16 * twitch + 0.22 * (ease(f, 30, 34) - ease(f, 34, 40)));

  // Leave the gap between each ear and its temple uninked.
  shape(
    g,
    "M-32 -11 Q-34 -5 -35 3 C-37 20 -20 26 -2 26 C19 26 35 19 34 3 Q34 -5 30 -12 L6 -21 Q-2 -24 -9 -21Z",
    wheat,
    null,
  );
  shape(
    g,
    "M-35 7 Q-18 -1 -9 2 Q-3 3 1 -12 Q6 1 14 1 Q30 0 34 8 C30 23 13 26 -2 26 Q-32 25 -35 7",
    milk,
    null,
  );
  shape(
    g,
    "M-15 -19 Q-12 -13 -6 -11 L-7 -20 M-4 -21 Q-2 -12 1 -10 Q4 -14 4 -21 M8 -20 L8 -12 Q14 -15 16 -20 M-32 -6 Q-21 -5 -22 1 L-34 0 M32 -6 Q21 -4 21 1 L33 -1",
    stripe,
    null,
  );
  line(
    g,
    "M-33 -9 Q-35 -3 -35 3 C-37 20 -20 26 -2 26 C19 26 35 19 34 3 Q34 -5 31 -11 M-10 -20 Q0 -24 11 -20",
    ink,
    3.2,
  );
  line(g, "M-24 -17l4 -3 M17 -15l4 -3 M-26 -9l6 -5 M18 -3l5 -3", "#f8c97c", 2.5);
  line(g, "M-28 15 L-21 18 M-23 14L-16 17 M16 19L21 16", fur, 2);
  for (const side of [-1, 1]) {
    g.save();
    g.scale(side, 1);
    g.translate(0, 1.2);
    line(g, "M19 7 Q25 5 29 6 M20 11 L27 12", pink, 1.6);
    line(g, "M23 8 L40 5 M23 12 L38 15", ink, 1.6);
    if (awake < 0.28) line(g, "M9 -1 Q14 4 19 -1", ink, 2.8);
    else {
      oval(g, 14, -1, 3.5, 4.9 * awake, ink, null);
      if (awake > 0.7) oval(g, 13, -2.8, 1.02, 1.18, fur, null);
    }
    g.restore();
  }
  line(g, "M-7 10 Q-3 14 1 8 Q5 13 9 9", ink, 1.9);
  shape(g, "M-3 5 Q1 3 5 5 Q5 7 1 9 Q-3 7 -3 5Z", "#7b3a2b", ink, 1.1);
  g.restore();
}

function kitten(g: Brush, f: number) {
  const wakes = ease(f, 28, 35) - ease(f, 84, 92);
  const stretch = ease(f, 43, 59) - ease(f, 68, 86);
  const blink = ease(f, 63, 66) - ease(f, 67, 71);
  const purr = Math.sin(0.17 * f);
  oval(g, -21, 17, 13, 4, "#79362142", null, 0, -0.19);
  oval(g, 20 + 13 * stretch, 12 - 5 * stretch, 11, 4, "#7936213a", null);
  line(g, "M-38 13 Q-19 8 -1 6 T36 6", "#7330112e", 4.2);
  g.save();
  // Occlusion follows the bent fingers on the left and the inked top of
  // the near forearm. Only the two soft paws hang over that contour.
  g.clip(new Path2D("M-115 -120 H77 V18 Q56 -3 19 -1 Q-8 0 -46 12 Q-53 -16 -79 -28 H-115Z"));
  g.save();
  g.translate(-65, -30);
  g.rotate(0.14 * Math.sin(f * 0.18) - 0.24 * stretch);
  shape(
    g,
    "M11 13 C-37 14 -33 -34 -4 -35 Q12 -36 8 -24 Q7 -20 0 -20 C-11 -20 -12 -2 13 -3Z",
    wheat,
    ink,
    3.3,
  );
  shape(g, "M-13 -30 Q-7 -35 2 -33 Q11 -31 6 -25 Q5 -22 -3 -21 Q-7 -28 -13 -30", milk, null);
  line(g, "M-20 -22l9 3 M-21 -11l10 -2 M-12 0l6 -5", stripe, 3.8);
  g.restore();
  g.save();
  g.translate(0, purr * 1.5);
  shape(g, "M-75 25 C-74 -22 -67 -51 -35 -51 Q-8 -47 7 -43 C34 -40 42 -19 37 25Z", milk, ink, 3.5);
  shape(
    g,
    "M-70 -9 C-65 -54 -35 -60 -7 -39 C-28 -39 -21 -21 -42 -19 Q-55 -18 -70 -9Z",
    wheat,
    null,
  );
  shape(
    g,
    "M-57 -40 Q-51 -31 -46 -29 Q-46 -39 -50 -44 M-42 -49 Q-37 -40 -31 -36 L-33 -49",
    stripe,
    null,
  );
  shape(g, "M-67 -7 Q-16 -2 28 -18 L47 17 H-65Z", "#bc7a413d", null);
  g.restore();
  g.restore();
  kittenFace(g, f, wakes * (1 - blink));
  g.save();
  g.translate(-22, 4);
  shape(g, "M-10 -7 C-14 0 -15 15 -3 16 Q11 17 12 2 L12 -8", milk, ink, 3);
  line(g, "M-5 15L-5 10 M2 15L2 10", "#b47748", 1.9);
  g.restore();
  g.save();
  g.translate(20, -5);
  g.rotate(-stretch * 1.08);
  shape(g, "M-9 -4 C-11 5 -13 18 -2 20 C9 22 13 15 12 4 L10 -12", milk, ink, 3);
  line(g, "M-4 19 L-4 13 M3 19L3 14", "#b47748", 2);
  g.restore();
}

const tide = "#497f94",
  dusk = "#355467",
  pearl = "#f4e7c9",
  dawn = "#e38338";

function wing(g: Brush, angle: number, span: number, far: boolean) {
  g.save();
  g.rotate(angle);
  g.scale(1, span);
  shape(
    g,
    "M-6 -3 Q-1 -9 6 -2 Q11 5 9 18 Q8 28 5 26 L2 20 Q-2 27 -5 17 Q-12 10 -6 -3Z",
    far ? dusk : tide,
    ink,
    2.45,
  );
  if (!far) {
    shape(g, "M-6 10 Q1 14 9 8 Q9 21 6 25 L2 18 Q-1 22 -4 17Z", dusk, null);
    line(g, "M-6 7 Q1 11 8 5", pearl, 2.4);
    line(g, "M-4 1 Q1 4 5 0 M2 14 L4 19", "#9ab7ac", 1.65);
  }
  g.restore();
}

function songbird(g: Brush, f: number) {
  const land = ease(f, 1, 16),
    bounce = ease(f, 16, 19) - ease(f, 19, 23);
  const flutter = ease(f, 60, 68) - ease(f, 80, 92);
  const airborne = 1 - land + flutter;
  const spread = 1 - ease(f, 13, 23) + ease(f, 60, 67) - ease(f, 87, 96);
  const flap = (1 + Math.cos(f * 1.02)) * 0.5;
  const chirp = ease(f, 34, 38) - ease(f, 39, 43) + ease(f, 44, 47) - ease(f, 47, 51);
  const dip = ease(f, 22, 26) - ease(f, 26, 33) + ease(f, 86, 91) - ease(f, 91, 96);
  const perk = ease(f, 24, 35) - ease(f, 44, 57);
  const blink = ease(f, 20, 22) - ease(f, 23, 25) + ease(f, 89, 91) - ease(f, 92, 94);
  const h = 6 + Math.sin(f * 0.17) - bounce * 3 - dip * 1.3;
  // She lifts her hand to wave. The bird takes a short flight, matching
  // the return of her fingers before folding its wing.
  g.translate(
    -6 * (1 - ease(f, 12, 22)) + 3 * flutter,
    -48 * (1 - land) - flutter * 54 + airborne * 4 * Math.cos(f * 0.5),
  );
  for (const side of [-1, 1]) {
    g.save();
    g.translate(side * 6, side * 0.7 + 1 - airborne * 2);
    g.rotate(airborne * -0.47);
    line(g, "M2 -12 L0 0 Q-4 -2 -6 2 M0 0 Q3 0 4 2", ink, 2.2);
    g.restore();
  }
  g.translate(0, -h);
  g.save();
  g.translate(8, -13);
  g.rotate(-0.44 - 0.3 * airborne - 0.46 * ease(f, 23, 32) + 0.18 * Math.cos(f * 0.28));
  shape(g, "M-5 -1 Q-6 19 -1 29 L3 22 L6 26 Q8 17 5 -1Z", dusk, ink, 2.6);
  line(g, "M1 11 L0 20", "#8ca99c", 2);
  g.restore();
  if (spread > 0.04) {
    g.save();
    g.translate(-1, -22);
    wing(g, -1.5 - spread * (1.07 + 0.49 * flap), 0.82 + spread * 0.65, true);
    g.restore();
  }
  shape(
    g,
    "M-18 -28 Q-22 -24 -22 -17 C-21 3 5 5 14 -6 L20 -11 Q19 -28 5 -36 L-5 -37Z",
    pearl,
    ink,
    2.8,
  );
  shape(g, "M-19 -31 Q-25 -17 -15 -9 Q-9 -5 -2 -8 Q-1 -10 8 -11 L6 -29 Z", dawn, null);
  shape(g, "M-8 -29 Q-2 -34 4 -36 Q14 -31 18 -21 L11 -12 Q4 -22 -8 -29", tide, null);
  g.save();
  g.translate(-7, -32 + dip * 2);
  g.rotate(-0.13 + 0.39 * perk - 0.36 * dip);
  // Dark blue cap, a pale eyebrow and the russet throat are legible at 80 px.
  shape(g, "M-14 5 Q-20 -10 -5 -14 Q8 -19 15 -5 Q17 -1 16 7", tide, ink, 2.8);
  shape(g, "M-13 -2 Q-3 -10 11 -3 Q6 10 -12 7Z", pearl, null);
  shape(g, "M-12 4 Q-5 8 4 5 Q0 13 -10 14 L-14 8Z", dawn, null);
  shape(g, `M-11 4 L${-21 + 3 * chirp} ${4 + chirp * 6} L-13 7Z`, wheat, ink, 1.85);
  shape(g, "M-13 6 L-24 3 L-14 0Z", wheat, ink, 2);
  if (blink > 0.55) line(g, "M-8 0Q-5 4 -2 0", ink, 2.2);
  else {
    oval(g, -5, -0.4, 3, 3.6 * (1 - blink), ink, null);
    oval(g, -5.8, -1.7, 1, 1, fur, null);
  }
  line(g, "M-8 -9 Q-3 -13 3 -12", "#9ebdb8", 2);
  g.restore();
  g.save();
  g.translate(5, -21);
  g.scale(0.66 + 0.34 * ease(f, 21, 33) - 0.16 * flutter, 1);
  wing(g, -0.53 - spread * (0.67 + 1.9 * flap), 1 + 0.36 * spread, false);
  g.restore();
}

export function paintCompanions(g: Brush, look: BotLook, frame: number) {
  const { x, y } = contact(look.id === "arun" ? "arun" : "nila", frame);
  g.translate(x, y);
  if (look.id === "arun") kitten(g, Math.max(1, frame - 4));
  if (look.id === "nila") songbird(g, frame);
}
