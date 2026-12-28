import { hasPastime } from "../portraitDetails";
import { fitListeningBody, paintListening } from "./portraitListening";
import type { BotLook } from "@exodus/contracts/bot";
import { fitStudioBody, paintStudio } from "./portraitStudio";
import { paintCompanions } from "./portraitCompanions";
import { fitLeisureBody, paintLeisure } from "./portraitLeisure";
import { fitOutdoorBody, paintOutdoors } from "./portraitOutdoors";

type Brush = CanvasRenderingContext2D;
function surface() {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 400;
  return canvas.getContext("2d");
}

// A stationary paper grain keeps the small foreground forms from shimmering
// as they move. The page is shared by all portraits at the same camera scale.
let paper: Brush | null;
function grain() {
  if (paper) return paper;
  const ctx = surface();
  if (!ctx) return null;
  const pixels = ctx.createImageData(320, 400);
  let seed = 18237;
  for (let i = 0; i < pixels.data.length; i += 4) {
    seed = (Math.imul(1664525, seed) + 1013904223) | 0;
    const light = seed > 0;
    pixels.data[i] = light ? 255 : 68;
    pixels.data[i + 1] = light ? 235 : 38;
    pixels.data[i + 2] = light ? 194 : 24;
    pixels.data[i + 3] = Math.abs(seed >> 24) * 0.165;
  }
  ctx.putImageData(pixels, 0, 0);
  ctx.lineCap = "round";
  for (let i = 0; i < 800; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) | 0;
    const x = (seed & 511) - 20,
      y = (seed >>> 10) & 511;
    ctx.strokeStyle = seed > 0 ? "#ffebbd0e" : "#55240d0a";
    ctx.lineWidth = 2 + ((seed >>> 20) & 3);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 6, y - 10, x + 10, y - 14);
    ctx.stroke();
  }
  paper = ctx;
  return ctx;
}

let foreground: Brush | null;

export function paintLife(ctx: Brush, look: BotLook, frame: number, plate?: ImageData) {
  if (!hasPastime(look)) return;
  const { id } = look;
  if (id === "mira" || id === "clara" || id === "xi") return;
  const g = (foreground ??= surface());
  if (!g) return;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (id === "noah") fitListeningBody(ctx, frame);
  else if (id === "ren" || id === "ada") fitStudioBody(ctx, look, frame, plate);
  else if (id === "ellis" || id === "finn") fitLeisureBody(ctx, look, frame, plate);
  else if (id === "lan" || id === "hugo") fitOutdoorBody(ctx, look, frame, plate);
  ctx.restore();
  g.clearRect(0, 0, 320, 400);
  g.save();
  g.lineJoin = "round";
  g.lineCap = "round";
  if (id === "ren" || id === "ada") paintStudio(g, look, frame);
  else if (id === "arun" || id === "nila") paintCompanions(g, look, frame);
  else if (id === "ellis" || id === "finn") paintLeisure(g, look, frame, plate);
  else if (id === "noah") paintListening(g, look, frame, plate);
  else paintOutdoors(g, look, frame);
  g.restore();
  const texture = grain();
  if (texture) {
    g.globalCompositeOperation = "source-atop";
    g.drawImage(texture.canvas, 0, 0);
    g.globalCompositeOperation = "source-over";
  }
  ctx.drawImage(g.canvas, 0, 0);
}
