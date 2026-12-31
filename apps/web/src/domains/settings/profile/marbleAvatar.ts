// oxlint-disable exodus/no-hardcoded-color-literals -- Built-in Marble avatar SVG palette.
/**
 * Exodus marble avatars — deterministic, framework-independent SVG.
 * No third-party dependencies. Copy this file directly into the project.
 */

export interface MarblePreset {
  readonly id: number;
  readonly name: string;
  readonly colors: readonly [string, string, string];
  /** Direction of the flowing colors, in degrees. */
  readonly angle: number;
  readonly flow: 0 | 1 | 2 | 3;
}

export const MARBLE_PRESETS: readonly MarblePreset[] = [
  { id: 1, name: "杏黄珊瑚", colors: ["#FFD77E", "#FF9C52", "#F36562"], angle: 15, flow: 0 },
  { id: 2, name: "西瓜青釉", colors: ["#F65B70", "#FF9680", "#32B9B1"], angle: 75, flow: 3 },
  { id: 3, name: "薰衣草桃", colors: ["#B49AF0", "#8B83E5", "#FFB39F"], angle: 200, flow: 2 },
  { id: 4, name: "晴空海盐", colors: ["#75D2D6", "#4C9FE5", "#C4E987"], angle: 300, flow: 0 },
  { id: 5, name: "琥珀金橙", colors: ["#FFD45C", "#FFAD32", "#F47C45"], angle: 135, flow: 1 },
  { id: 6, name: "珊瑚莓粉", colors: ["#FFAB83", "#F77583", "#DF70B6"], angle: 55, flow: 2 },
  { id: 7, name: "紫藤蓝", colors: ["#7DAAF2", "#A484E8", "#E7B2E9"], angle: 170, flow: 1 },
  { id: 8, name: "青柠翡翠", colors: ["#C5E47E", "#55CBA5", "#2DAEB5"], angle: 245, flow: 3 },
];

export interface MarbleOptions {
  /** Rendered width and height in CSS pixels. Default: 72. */
  readonly size?: number;
  /**
   * Must be unique for every avatar mounted on the same page.
   * In React, pass useId() for stable server-rendering.
   * If omitted, a unique process-local ID is generated.
   */
  readonly instanceId?: string;
  /** Optional accessible name. Without it the avatar is decorative. */
  readonly label?: string;
}

let sequence = 0;

const n = (value: number): string => String(Math.round(value * 100) / 100);

function randomFrom(seed: string): () => number {
  let state = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    state = Math.imul(state ^ seed.charCodeAt(i), 16777619) >>> 0;
  }
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Closed, smooth cubic Bézier curve through irregular radial points. */
function blob(random: () => number, rx: number, ry: number): string {
  const count = 7;
  const phase = random() * Math.PI * 2;
  const points = Array.from({ length: count }, (_, i) => {
    const a = (i / count) * Math.PI * 2;
    const r = 1 + 0.13 * Math.sin(2 * a + phase) + (random() - 0.5) * 0.12;
    return [Math.cos(a) * rx * r, Math.sin(a) * ry * r] as const;
  });

  const at = (i: number) => points[(i + count) % count]!;
  let d = `M${n(at(0)[0])} ${n(at(0)[1])}`;
  for (let i = 0; i < count; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    d +=
      ` C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)}` +
      ` ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)}` +
      ` ${n(p2[0])} ${n(p2[1])}`;
  }
  return d + " Z";
}

type Point = readonly [number, number];

function closedCurve(points: readonly Point[]): string {
  const at = (i: number): Point => points[(i + points.length) % points.length]!;
  let d = `M${n(at(0)[0])} ${n(at(0)[1])}`;
  for (let i = 0; i < points.length; i++) {
    const p0 = at(i - 1),
      p1 = at(i),
      p2 = at(i + 1),
      p3 = at(i + 2);
    d +=
      ` C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)}` +
      ` ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)}` +
      ` ${n(p2[0])} ${n(p2[1])}`;
  }
  return d + " Z";
}

type Layer =
  | {
      readonly kind: "wave" | "ribbon";
      readonly offset: number;
      readonly amplitude: number;
      readonly phase: number;
      readonly width?: number;
      readonly rotation: number;
    }
  | {
      readonly kind: "blob";
      readonly x: number;
      readonly y: number;
      readonly rx: number;
      readonly ry: number;
      readonly rotation: number;
    };

// Each composition has two flowing color layers over the base color.
const FLOWS: readonly (readonly [Layer, Layer])[] = [
  [
    { kind: "wave", offset: 2, amplitude: 19, phase: -0.5, rotation: 0 },
    { kind: "blob", x: 73, y: 88, rx: 34, ry: 30, rotation: -20 },
  ],
  [
    { kind: "ribbon", offset: 0, amplitude: 20, phase: 0.2, width: 43, rotation: -15 },
    { kind: "blob", x: 84, y: 91, rx: 39, ry: 30, rotation: 20 },
  ],
  [
    { kind: "wave", offset: 23, amplitude: 15, phase: 0.4, rotation: 0 },
    { kind: "wave", offset: 23, amplitude: 17, phase: -0.3, rotation: 165 },
  ],
  [
    { kind: "blob", x: 83, y: 35, rx: 47, ry: 67, rotation: 30 },
    { kind: "blob", x: 19, y: 69, rx: 34, ry: 43, rotation: -25 },
  ],
];

function layerPath(layer: Layer, random: () => number): string {
  if (layer.kind === "blob") return blob(random, layer.rx, layer.ry);
  const phase = layer.phase + (random() - 0.5) * 0.35;
  const curve = (x: number) =>
    50 + layer.offset + layer.amplitude * Math.sin(((x - 50) / 100) * Math.PI * 1.5 + phase);
  const xs = [-80, -40, 0, 25, 50, 75, 100, 140, 180];
  if (layer.kind === "wave") {
    return closedCurve([...xs.map((x): Point => [x, curve(x)]), [180, 190], [50, 190], [-80, 190]]);
  }
  const width = layer.width ?? 40;
  const upper = xs.map((x): Point => [x, curve(x) - width / 2]);
  const lower = [...xs]
    .reverse()
    .map((x): Point => [x, curve(x) + width / 2 + 5 * Math.cos((x - 50) / 35)]);
  return closedCurve([...upper, ...lower]);
}

function escapeXml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c]!,
  );
}

/**
 * Render one preset. For an arbitrary user-specific variation, pass a copy:
 *   { ...MARBLE_PRESETS[0]!, angle: 75 }
 * The preset itself remains deterministic.
 */
export function marbleAvatarSvg(preset: MarblePreset, options: MarbleOptions = {}): string {
  const size = options.size ?? 72;
  if (!Number.isFinite(size) || size <= 0) throw new Error("Avatar size must be positive.");
  if (!Number.isFinite(preset.angle)) throw new Error("Avatar angle must be finite.");
  if (!preset.colors.every((c) => /^#[0-9a-f]{6}$/i.test(c))) {
    throw new Error("Avatar colors must be six-digit hex colors.");
  }

  const uid =
    options.instanceId === undefined
      ? `marble-${++sequence}`
      : "marble-" +
        Array.from(new TextEncoder().encode(options.instanceId))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
  const clip = uid + "-clip";
  const blur = uid + "-blur";
  const random = randomFrom(`exodus-marble-${preset.id}`);
  const layers = FLOWS[preset.flow];
  if (!layers) throw new Error("Unknown marble flow.");

  const shapes = layers
    .map((layer, i) => {
      const dx = (random() - 0.5) * 4;
      const dy = (random() - 0.5) * 4;
      const scale = 0.98 + random() * 0.04;
      const path = layerPath(layer, random);
      const transform =
        layer.kind === "blob"
          ? `translate(${n(layer.x + dx)} ${n(layer.y + dy)}) rotate(${layer.rotation}) scale(${n(scale)})`
          : `translate(${n(dx)} ${n(dy)}) rotate(${layer.rotation} 50 50)`;
      return `<path d="${path}" fill="${preset.colors[i + 1]}" transform="${transform}"/>`;
    })
    .join("");

  const accessibility = options.label
    ? `role="img" aria-label="${escapeXml(options.label)}"`
    : 'aria-hidden="true"';

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(size)}" height="${n(size)}"` +
    ` viewBox="0 0 100 100" ${accessibility}` +
    ` style="display:block;flex-shrink:0;overflow:hidden;border-radius:50%">` +
    `<defs><clipPath id="${clip}" clipPathUnits="userSpaceOnUse"><circle cx="50" cy="50" r="50"/></clipPath>` +
    `<filter id="${blur}" filterUnits="userSpaceOnUse" x="-60" y="-60" width="220" height="220" color-interpolation-filters="sRGB">` +
    `<feGaussianBlur in="SourceGraphic" stdDeviation="8.5"/>` +
    `</filter></defs>` +
    `<g clip-path="url(#${clip})">` +
    `<rect x="-20" y="-20" width="140" height="140" fill="${preset.colors[0]}"/>` +
    `<g filter="url(#${blur})"><rect x="-60" y="-60" width="220" height="220" fill="${preset.colors[0]}"/>` +
    `<g transform="rotate(${n(preset.angle)} 50 50)">${shapes}</g></g>` +
    `</g></svg>`
  );
}
