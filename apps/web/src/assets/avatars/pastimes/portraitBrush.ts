import type { BotLook } from "@exodus/contracts/bot";
import { skinTones } from "../portraitActions";
import { costumes, portraitPigments } from "../portraitDetails";
import { textileColours } from "../portraitTextiles";

type Brush = CanvasRenderingContext2D;
export const ink = "#49291f";

export function ease(frame: number, start: number, end: number) {
  const t = Math.min(1, Math.max(0, (frame - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

export function skin(look: BotLook) {
  return (
    "#" +
    skinTones(look)
      .target.map((value) => Math.min(255, Math.round(value)).toString(16).padStart(2, "0"))
      .join("")
  );
}

export function sleeve(look: BotLook) {
  if (look.id === "ren" && look.outfit === 17) return "#a6b3aa";
  // Lan's two fabric swatches dye only her scarf.
  if (look.id === "lan")
    return look.outfit ? "#f5d7ad" : (portraitPigments.wool[look.color - 1] ?? "#f5d7ad");
  return (
    portraitPigments.wool[look.color - 1] ??
    (look.outfit ? textileColours[look.id][look.outfit === 18 ? 1 : 0] : costumes[look.id].wool)
  );
}

function mark(g: Brush, path: Path2D, fill: string | null, stroke: string | null, width: number) {
  if (fill) {
    g.fillStyle = fill;
    g.fill(path);
  }
  if (stroke && width > 0) {
    g.strokeStyle = stroke;
    g.lineWidth = width;
    g.stroke(path);
  }
}

export function shape(
  g: Brush,
  pathString: string,
  fill: string | null,
  stroke: string | null = ink,
  width = 3.6,
) {
  mark(g, new Path2D(pathString), fill, stroke, width);
}

export function line(g: Brush, pathString: string, stroke = ink, width = 2.5) {
  shape(g, pathString, null, stroke, width);
}

export function oval(
  g: Brush,
  x: number,
  y: number,
  rx: number,
  ry: number,
  fill: string | null,
  stroke: string | null = ink,
  width = 3.6,
  angle = 0,
) {
  const path = new Path2D();
  path.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
  mark(g, path, fill, stroke, width);
}

// Follow the painted sleeve rather than the rig's joint centre. Read only
// opaque runs in the left half of the decoded plate, averaging across the
// seam to reject the one-pixel fringe from the video mask.
export function inkEdge(plate: ImageData | undefined, y: number, left: boolean, fallback: number) {
  if (!plate) return fallback;
  const { data, width } = plate;
  const step = left ? 1 : -1;
  let sum = 0,
    count = 0;
  for (let row = y - 2; row <= y + 2; row++) {
    const at = 4 * row * width + 3;
    for (let x = left ? 0 : 319; left ? x < 155 : x > 165; x += step) {
      if (data[at + x * 4]! < 145 || data[at + (x + step * 3) * 4]! < 145) continue;
      sum += x + step;
      count++;
      break;
    }
  }
  return count ? sum / count : fallback;
}
