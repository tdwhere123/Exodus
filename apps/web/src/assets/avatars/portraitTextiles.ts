import type { BotLook } from "@exodus/contracts/bot";
import { portraitPigments } from "./portraitDetails";
import { garmentMap } from "./portraitDrape";

type Brush = CanvasRenderingContext2D;
export const textileColours: Record<BotLook["id"], readonly [string, string]> = {
  mira: ["#415f61", "#526a89"],
  clara: ["#926075", "#537c70"],
  xi: ["#50668a", "#a2573d"],
  noah: ["#395866", "#774236"],
  arun: ["#4b6860", "#664457"],
  nila: ["#445c51", "#95483e"],
  lan: ["#96483e", "#425770"],
  finn: ["#435267", "#875c41"],
  ren: ["#825237", "#486062"],
  ada: ["#b4533e", "#e4ad51"],
  ellis: ["#45677a", "#587058"],
  hugo: ["#b48449", "#415c68"],
};
const ink = "#4a2a21",
  cream = "#f4daac",
  ochre = "#e3a74e";
function stroke(g: Brush, d: string, color: string, width: number) {
  g.strokeStyle = color;
  g.lineWidth = width;
  g.stroke(new Path2D(d));
}
function paintShape(g: Brush, d: string, color: string) {
  g.fillStyle = color;
  // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- CanvasRenderingContext2D.fill paints a path.
  g.fill(new Path2D(d));
}
function seam(g: Brush, d: string, color: string) {
  paintShape(g, d, color);
  stroke(g, d, ink, 3.5);
}
function dot(g: Brush, x: number, y: number, r: number, color: string) {
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(x, y, r, r * 0.94, -0.2, 0, Math.PI * 2);
  g.fill();
}
function vine(g: Brush, x: number, y: number, s: number, angle: number, light: string) {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.scale(s, s);
  stroke(g, "M0 1 Q-6 -16 2 -35", light, 1.6);
  paintShape(
    g,
    "M-2 -8 Q-14 -8 -15 -19 Q-6 -18 -2 -8 M-2 -15 Q0 -26 10 -26 Q8 -17 -2 -15 M-1 -22 Q-11 -25 -10 -34 Q-2 -31 -1 -22 M1 -33 Q-3 -42 5 -46 Q10 -40 1 -33",
    light,
  );
  dot(g, 7, -8, 3, "#da8748");
  dot(g, 9, -34, 2.6, ochre);
  g.restore();
}
function flowers(g: Brush, daisy: boolean, petal: string, sprig = false) {
  for (let row = 0; row < 7; row++)
    for (let col = -1; col < 9; col++) {
      g.save();
      g.translate(col * 45 + (row % 2) * 24 + 15, 201 + row * 36 + Math.sin(col * 7 + row * 3) * 4);
      g.rotate(Math.sin(row * 11 + col * 2) * 0.58);
      if (sprig) {
        g.rotate((col + row) % 2 ? 1.06 : -1.12);
        paintShape(g, "M5 2Q10 -4 13 -3Q12 3 5 2 M2 4 Q4 10 -2 10Q-2 6 2 4", "#c9c583");
        for (let i = 0; i < 4; i++) {
          g.rotate(Math.PI / 2);
          paintShape(g, "M0 0 C-9 -5 1 -10 0 0", row % 2 ? "#f0ac79" : petal);
        }
        dot(g, 0, 0, 1.8, "#93492e");
        dot(g, -6, 7, 1.7, cream);
      } else if (daisy) {
        paintShape(g, "M6 3 Q6 10 13 8 Q13 2 6 3 M-4 7 Q-10 5 -11 11 Q-5 12 -4 7", "#b3bf87");
        for (let i = 0; i < 5; i++) {
          g.rotate(1.2566);
          paintShape(g, "M0 0 C-8 -8 6 -12 0 0", petal);
        }
        dot(g, 0, 0, 2.5, ochre);
      } else {
        stroke(g, "M-4 4 Q-3 -1 3 -6 Q7 -4 6 5", "#405638", 1.55);
        paintShape(g, "M3 -6 Q-2 -13 -8 -8 Q-5 -4 3 -6", "#50663e");
        dot(g, -4, 4, 4, "#9d372b");
        dot(g, 6, 5, 3.6, "#b6452e");
        dot(g, -5, 3, 1, "#ffdb91");
      }
      g.restore();
    }
}
function checks(g: Brush, step: number, scale: number, colour: string) {
  for (let i = -6; i < 18; i++) {
    const a = i * step;
    const strip = `M${a} 140 q-3 122 2 312 M-74 ${a} q232 8 469 -2`;
    stroke(g, strip, "#2a161963", scale);
    stroke(g, strip, colour, 1.5);
    stroke(
      g,
      `M${a + step * 0.32} 140 q-3 122 2 312 M-74 ${a + step * 0.32} q232 8 469 -2`,
      "#f5cf887a",
      2,
    );
  }
}
function fairIsle(g: Brush, y: number, size: number, light: string) {
  g.save();
  g.translate(160, y);
  g.scale(size, size);
  const bow = (y0: number) => `M-230 ${y0 - 55} Q0 ${y0 + 55} 230 ${y0 - 55}`;
  for (const side of [-1, 1]) {
    stroke(g, bow(side * 25), "#43241d99", 6);
    stroke(g, bow(side * 25), light, 2.6);
    stroke(g, bow(side * 32), "#eeb26eac", 2.2);
  }
  for (let i = -6; i <= 6; i++) {
    g.save();
    const x = i * 36;
    g.translate(x, -0.00104 * x * x);
    g.rotate(-x * 0.00208);
    if (i % 2 === 0) {
      for (let k = 0; k < 8; k++) {
        g.rotate(0.7854);
        paintShape(g, "M0 -18 L3 -9 L0 -3 L-3 -9 Z", light);
      }
      dot(g, 0, 0, 2.6, ochre);
    } else {
      paintShape(g, "M-8 0 L0 -10 L8 0 L0 10Z", ochre);
      dot(g, 0, 0, 3, light);
      dot(g, 0, -17, 2.2, light);
      dot(g, 0, 17, 2.2, light);
    }
    g.restore();
  }
  g.restore();
}

function apron(g: Brush, id: BotLook["id"], cloth: string) {
  const mira = id === "mira",
    xi = id === "xi";
  const strap = mira
    ? "M81 200 Q96 251 100 296 L118 299 Q111 242 101 195Z M212 207 Q213 250 207 298 L225 302 Q230 247 233 213Z"
    : xi
      ? "M61 211 Q86 244 86 287 L103 288 Q105 237 84 198Z M205 203 Q199 245 190 289 L207 292 Q223 249 227 208Z"
      : "M72 183 Q91 246 87 294 L107 296 Q110 239 92 182Z M210 193 Q231 243 215 296 L235 299 Q252 233 233 190Z";
  const bib = mira
    ? "M94 284 Q159 292 229 282 L236 418 H88Z"
    : xi
      ? "M85 275 Q139 281 189 274 L184 384 H88Z"
      : "M85 282 Q162 287 237 283 Q239 354 274 411 H46 Q85 352 85 282Z";
  seam(g, strap, xi ? "#8c5634" : cloth);
  seam(g, bib, cloth);
  const x = xi ? 96 : 99,
    y = xi ? 286 : 294;
  stroke(g, `M${x - 9} ${y - 4} q60 6 ${mira ? 132 : xi ? 112 : 145} 0`, "#e8bd8490", 2);
  for (const k of [x, xi ? 196 : mira ? 218 : 226]) {
    dot(g, k, y, 5.6, ink);
    dot(g, k, y - 0.2, 3.9, "#d9a15c");
    dot(g, k - 1, y - 1, 1.6, cream);
  }
  if (!mira) {
    const x0 = xi ? 103 : 130;
    g.save();
    g.translate(x0, xi ? 318 : 346);
    if (!xi) {
      seam(g, "M50 2 L53 -29 L58 -34 L61 -28 L58 3Z", ochre);
      seam(g, "M38 4 L32 -20 Q24 -29 31 -39 Q40 -33 38 -21 L45 4Z", "#d7ac77");
      paintShape(g, "M29 -26 Q26 -32 31 -38 Q39 -34 37 -26Z", "#5a6e69");
    }
    seam(g, "M0 0 Q37 3 71 0 L68 36 Q47 48 3 39Z", cloth);
    stroke(g, "M4 6 Q30 10 69 6 M7 13L8 34 Q35 43 63 33L65 12", "#eaca938f", 1.8);
    if (xi) vine(g, 32, 33, 0.55, 0.36, cream);
    g.restore();
  }
}

function cut(g: Brush, id: BotLook["id"], second: boolean, cloth: string, light: string) {
  const pale = light === ink;
  const base =
    !second && (id === "mira" || id === "xi" || id === "ren")
      ? id === "xi"
        ? "#d7bc8e"
        : id === "ren"
          ? "#a6b3aa"
          : "#e9c594"
      : cloth;
  g.fillStyle = base;
  g.fillRect(-64, 144, 448, 288);
  switch (id) {
    case "mira":
    case "xi":
    case "ren":
      if (!second) apron(g, id, cloth);
      else if (id === "mira") flowers(g, true, pale ? "#fff5dc" : cream);
      else if (id === "xi") checks(g, 39, 13, "#ffe7bda6");
      else {
        paintShape(
          g,
          "M0 135 H330 V278 Q271 246 220 258 L165 270 L117 256 Q62 245 0 276Z",
          pale ? "#61433799" : "#21313886",
        );
        stroke(g, "M0 276 Q62 245 117 256 L165 270 L220 258 Q271 246 330 278", ink, 3.2);
        stroke(g, "M0 269 Q62 238 117 249 L165 263 L220 251 Q271 239 330 271", "#e9ca8baf", 2.1);
        seam(g, "M104 278 L145 282 L146 324 Q128 338 105 325Z", cloth);
        stroke(g, "M105 290 Q126 298 145 292", "#382822ad", 2.4);
        dot(g, 125, 288, 3, ochre);
      }
      break;
    case "clara":
      if (second) flowers(g, true, "#ffe8c2", true);
      else {
        paintShape(g, "M119 180 L168 250 L216 178Z", "#73443a72");
        const bow = pale ? "#7f392a" : "#efcd93";
        seam(
          g,
          "M165 255 Q145 257 139 292 L149 287 L156 296 Q148 271 168 259 Q182 285 180 305 L188 295 L198 300 Q193 266 172 254Z",
          bow,
        );
        seam(
          g,
          "M168 255 Q126 225 123 250 Q114 272 168 260 Q215 282 213 251 Q210 232 168 255Z",
          bow,
        );
        stroke(g, "M139 251 L164 257 M193 253 L174 258", "#9c603c", 2.7);
        seam(g, "M161 252 Q167 249 175 252 L176 263 Q168 267 162 264Z", bow);
      }
      break;
    case "ada":
      if (second) flowers(g, false, light);
      else
        for (let i = -3; i < 17; i++) {
          const x = i * 26;
          stroke(
            g,
            `M${x} 160 q-4 109 3 250 M-64 ${x} q224 8 448 0`,
            pale ? "#78473565" : "#ffe9c079",
            12,
          );
        }
      break;
    case "arun":
      if (second) {
        stroke(g, "M90 179 L159 279 L231 178", ink, 9);
        stroke(g, "M90 179 L159 279 L231 178", cream, 4);
        stroke(g, "M61 207 Q96 235 97 312 M254 214 Q219 265 220 318", ochre, 5);
        stroke(g, "M160 279 L160 394", light, 2.3);
        seam(g, "M173 286 L204 280 L204 288 L173 294Z", ochre);
      } else {
        for (let i = -3; i <= 3; i++)
          for (let r = 0; r < 4; r++) {
            g.save();
            g.translate(159 + i * 54, 195 + r * 67);
            paintShape(
              g,
              "M0 -31 L24 0 L0 31 L-24 0Z",
              (i + r) % 2 === 0 ? "#dca559e6" : "#d5d8abcc",
            );
            g.restore();
          }
        g.setLineDash([3, 3]);
        for (let i = -4; i < 5; i++)
          stroke(g, `M${132 + i * 54} 195l160 201 M${132 + i * 54} 195l-160 201`, cream, 1.9);
        g.setLineDash([]);
      }
      break;
    case "noah":
      if (second) fairIsle(g, 267, 0.92, light);
      else
        for (let i = 0; i < 7; i++) {
          const y = 240 + i * 27;
          stroke(g, `M-40 ${y - 20} Q162 ${y + 21} 359 ${y - 20}`, pale ? "#34505b" : "#f0d5a9", 8);
        }
      break;
    case "finn":
      if (second) checks(g, 48, 8, "#efcc8ba1");
      else
        for (let i = -4; i < 22; i++) {
          const x = i * 16;
          stroke(
            g,
            `M${x} 197 q${(x - 153) * 0.09} 88 ${(x - 153) * 0.04} 217`,
            pale ? "#69463072" : "#eed6a67e",
            1.8,
          );
        }
      break;
    case "lan":
      if (!second) checks(g, 45, 15, "#f6cc8cc2");
      else {
        stroke(g, "M32 314 Q123 366 270 314", ochre, 3);
        for (let i = 0; i < 5; i++)
          vine(g, 99 + i * 28, 332 - i * 1.4, 0.92, i % 2 ? 0.33 : -0.24, light);
        for (let i = 0; i < 6; i++)
          vine(g, 94 + i * 24, 237 - Math.abs(i - 3) * 3, 0.52, 0.72, light);
      }
      break;
    case "nila":
      if (second) fairIsle(g, 290, 0.82, light);
      else {
        for (let i = 0; i < 4; i++) {
          vine(g, 67 + 4 * i, 390 - i * 44, 0.99, 0.07, light);
          vine(g, 196 + i * 1.5, 384 - i * 42, 0.92, 0.03, light);
        }
      }
      break;
    case "ellis":
      if (second) {
        for (let i = -4; i < 24; i++) {
          const x = i * 18;
          stroke(g, `M${x} 164 q${(x - 155) * 0.14} 132 3 247`, "#eed7a683", 4);
        }
      } else {
        seam(
          g,
          "M-20 150H342V242 Q258 220 217 262 Q173 235 157 250 Q124 235 92 262 Q47 220 -20 243Z",
          pale ? "#644135" : "#ddab6d",
        );
        stroke(
          g,
          "M-20 236 Q47 213 92 255 Q124 228 157 243 Q173 228 217 255 Q258 213 342 235",
          cream,
          2,
        );
        for (const a of [92, 217]) dot(g, a, 247, 4, ink);
      }
      break;
    case "hugo":
      if (second) {
        for (let j = 0; j < 3; j++) {
          g.save();
          g.translate(0, 264 + j * 43);
          for (let i = -2; i <= 8; i++) {
            g.save();
            g.translate(i * 42, 0);
            stroke(g, "M-1 1 L21 23 L43 1", j === 1 ? ochre : light, j === 1 ? 10 : 7);
            stroke(g, "M-1 11 L21 33 L43 11", "#452c238c", 2.5);
            dot(g, 21, 2, 3, light);
            g.restore();
          }
          g.restore();
        }
      } else
        for (let x = 18; x < 330; x += 39) {
          for (let y = 250; y < 428; y += 32) {
            g.save();
            g.translate(x, y);
            stroke(g, "M-7 0Q-8 8 0 16T7 32 M7 0Q8 9 0 16T-7 32", "#4d272549", 6);
            stroke(g, "M-7 0Q-8 8 0 16T7 32 M7 0Q8 9 0 16T-7 32", "#f4d9a69c", 3.4);
            g.restore();
          }
        }
  }
}

// Cache the dry fabric, not a dressed frame. A swatch can be used through
// the entire performance, even when the character changes hairstyle.
const fabric = new Map<string, Uint8ClampedArray>();
function textile(look: BotLook) {
  const key = [look.id, look.outfit, look.color].join("/");
  const cached = fabric.get(key);
  if (cached) return cached;
  const tile = document.createElement("canvas");
  tile.width = 448;
  tile.height = 288;
  const g = tile.getContext("2d");
  if (!g) return;
  const second = look.outfit === 18;
  const cloth = portraitPigments.wool[look.color - 1] ?? textileColours[look.id][second ? 1 : 0];
  const light = look.color === 7 ? ink : cream;
  g.translate(64, -144);
  g.lineCap = "round";
  g.lineJoin = "round";
  cut(g, look.id, second, cloth, light);
  const data = g.getImageData(0, 0, 448, 288).data;
  if (fabric.size >= 16) fabric.delete(fabric.keys().next().value!);
  fabric.set(key, data);
  return data;
}

export function dressPortrait(image: ImageData, look: BotLook, frame: number, midtone: number) {
  const cloth = textile(look);
  if (!cloth) return;
  const p = garmentMap(look.id, frame);
  const scarf = look.id === "lan";
  const tone = scarf ? 104 : midtone;
  const pixels = image.data;
  for (let y = 166; y < 400; y++) {
    const v = (y - 290) / 100;
    const hem = Math.abs(v) > 0.68 ? Math.sign(v) * (0.68 + 0.28 * (Math.abs(v) - 0.68)) : v;
    const a = p[1]! + v * (p[3]! + p[6]! * hem);
    const b = p[2]! + v * p[5]!;
    const c = p[7]! + v * (p[9]! + p[12]! * v);
    const d = p[8]! + v * p[11]!;
    for (let x = 0; x < 320; x++) {
      const i = (640 * y + x) * 4;
      const m = i + 1280;
      if (scarf && !pixels[m + 3]) continue;
      // Mira's folded shoulder is visible through the loose end of
      // her braid in the original painted texture.
      if (
        look.id === "mira" &&
        x < 160 &&
        y > 215 &&
        y < 309 &&
        pixels[m]! > 115 &&
        pixels[m]! * 0.299 + pixels[m + 1]! * 0.587 + pixels[m + 2]! * 0.114 > 125 &&
        pixels[i]! > 143 &&
        pixels[i + 1]! - pixels[i + 2]! < 32 &&
        pixels[i]! - pixels[i + 2]! > 68
      ) {
        pixels[m] = 76;
        pixels[m + 1] = 149;
        pixels[m + 2] = 253;
      }
      const red = pixels[m]!,
        green = pixels[m + 1]!,
        blue = pixels[m + 2]!;
      const opacity = scarf
        ? Math.min(
            1,
            (blue - 50) / 68,
            1 - (Math.max(red, green, blue) - Math.min(red, green, blue)) / 40,
          )
        : (blue - Math.max(red, green) - 10) / 75;
      // Xi’s wood buttons use the neutral prop pass, even under the bib.
      const button =
        look.id === "xi" && look.outfit === 17 && green < 153 && blue >= 130 && red <= 150;
      if (opacity <= 0 && !button) continue;
      const raw = (pixels[i]! * 77 + pixels[i + 1]! * 150 + pixels[i + 2]! * 29) / 256;
      const black = look.id === "arun" ? 84 : Math.min(67, tone * 0.61);
      const strength = Math.min(1, opacity, (raw - black) / Math.max(18, tone * 0.25));
      const u = (x - 160) / 100;
      const bound = Math.abs(u) > 0.7 ? Math.sign(u) * (0.7 + 0.23 * (Math.abs(u) - 0.7)) : u;
      const sx = Math.max(0, Math.min(446, x + 64 + a + u * (b + bound * p[4]!)));
      const sy = Math.max(0, Math.min(286, y - 144 + c + u * (d + bound * p[10]!)));
      const column = Math.floor(sx),
        row = Math.floor(sy);
      const j = (row * 448 + column) * 4;
      const dx = sx - column,
        dy = sy - row;
      // The new bib sits in front of the shirt opening. Preserve sleeve and
      // hand outlines outside it, but cover the old buttons and pockets.
      const px = sx - 64,
        py = sy + 144;
      const cover =
        look.outfit === 17 &&
        ((look.id === "mira" && py >= 290 && py < 341 && px > 126 && px < 207) ||
          (look.id === "xi" && py >= 281 && py < 368 && px > 124 && px < 178) ||
          (look.id === "ren" && py >= 283 && px > 101 && px < 247) ||
          (look.id === "clara" && py >= 245 && py <= 282 && px > 150 && px < 186));
      const weight = cover ? (button ? 1 : Math.min(1, opacity)) : strength;
      if (weight <= 0) continue;
      const shade =
        1 + (((cover ? Math.max(tone * 0.94, raw) : raw) - tone) / Math.max(84, tone)) * 0.86;
      for (let k = 0; k < 3; k++) {
        const n = j + k;
        const top = cloth[n]! * (1 - dx) + cloth[n + 4]! * dx;
        const bottom = cloth[n + 1792]! * (1 - dx) + cloth[n + 1796]! * dx;
        pixels[i + k] =
          pixels[i + k]! * (1 - weight) + weight * shade * (top * (1 - dy) + bottom * dy);
      }
    }
  }
}
