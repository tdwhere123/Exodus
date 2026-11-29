export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface HsvColor {
  readonly h: number;
  readonly s: number;
  readonly v: number;
}

const HEX_SHORT_RE = /^#([0-9a-f]{3})$/i;
const HEX_LONG_RE = /^#([0-9a-f]{6})$/i;

export const FALLBACK_HEX_COLOR = rgbToHex({ r: 0, g: 0, b: 0 });

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function clampChannel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(255, Math.max(0, Math.round(value)));
}

export function isValidHexColor(value: string): boolean {
  const trimmed = value.trim();
  return HEX_LONG_RE.test(trimmed) || HEX_SHORT_RE.test(trimmed);
}

export function normalizeHexColor(value: string): string | null {
  const trimmed = value.trim();
  const longMatch = HEX_LONG_RE.exec(trimmed);
  if (longMatch?.[1]) return `#${longMatch[1].toLowerCase()}`;
  const shortMatch = HEX_SHORT_RE.exec(trimmed);
  if (!shortMatch?.[1]) return null;
  const [r, g, b] = shortMatch[1].toLowerCase();
  return `#${r}${r}${g}${g}${b}${b}`;
}

export function hexToRgb(hex: string): RgbColor | null {
  const normalized = normalizeHexColor(hex);
  if (!normalized) return null;
  const numeric = Number.parseInt(normalized.slice(1), 16);
  return {
    r: (numeric >> 16) & 255,
    g: (numeric >> 8) & 255,
    b: numeric & 255,
  };
}

export function rgbToHex(rgb: RgbColor): string {
  const channels = [clampChannel(rgb.r), clampChannel(rgb.g), clampChannel(rgb.b)];
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

export function parseRgbString(value: string): RgbColor | null {
  const normalized = value
    .trim()
    .replace(/^rgb\(\s*/i, "")
    .replace(/\s*\)$/, "");
  const parts = normalized.split(/[,\s]+/).filter(Boolean);
  if (parts.length !== 3) return null;
  const channels = parts.map(Number);
  if (channels.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255)) {
    return null;
  }
  return {
    r: channels[0] ?? 0,
    g: channels[1] ?? 0,
    b: channels[2] ?? 0,
  };
}

export function formatRgbString(rgb: RgbColor): string {
  return `${clampChannel(rgb.r)}, ${clampChannel(rgb.g)}, ${clampChannel(rgb.b)}`;
}

export function hexToHsv(hex: string): HsvColor {
  const rgb = hexToRgb(hex);
  if (!rgb) return { h: 0, s: 0, v: 0 };

  const red = rgb.r / 255;
  const green = rgb.g / 255;
  const blue = rgb.b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;

  let hue = 0;
  if (delta !== 0) {
    if (max === red) {
      hue = ((green - blue) / delta) % 6;
    } else if (max === green) {
      hue = (blue - red) / delta + 2;
    } else {
      hue = (red - green) / delta + 4;
    }
    hue *= 60;
    if (hue < 0) hue += 360;
  }

  return {
    h: hue,
    s: max === 0 ? 0 : delta / max,
    v: max,
  };
}

export function hsvToHex(hue: number, saturation: number, value: number): string {
  const normalizedHue = Number.isFinite(hue) ? ((hue % 360) + 360) % 360 : 0;
  const s = clampUnit(saturation);
  const v = clampUnit(value);
  const chroma = v * s;
  const x = chroma * (1 - Math.abs(((normalizedHue / 60) % 2) - 1));
  const match = v - chroma;

  const [red, green, blue] =
    normalizedHue < 60
      ? [chroma, x, 0]
      : normalizedHue < 120
        ? [x, chroma, 0]
        : normalizedHue < 180
          ? [0, chroma, x]
          : normalizedHue < 240
            ? [0, x, chroma]
            : normalizedHue < 300
              ? [x, 0, chroma]
              : [chroma, 0, x];

  return rgbToHex({
    r: (red + match) * 255,
    g: (green + match) * 255,
    b: (blue + match) * 255,
  });
}

function linearizeChannel(channelByte: number): number {
  const normalized = channelByte / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  return (
    0.2126 * linearizeChannel(rgb.r) +
    0.7152 * linearizeChannel(rgb.g) +
    0.0722 * linearizeChannel(rgb.b)
  );
}

export function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const lumA = relativeLuminance(foregroundHex);
  const lumB = relativeLuminance(backgroundHex);
  return (Math.max(lumA, lumB) + 0.05) / (Math.min(lumA, lumB) + 0.05);
}

export function mixHexColors(colorA: string, colorB: string, weightA = 0.5): string {
  const rgbA = hexToRgb(colorA);
  const rgbB = hexToRgb(colorB);
  if (!rgbA || !rgbB) {
    return normalizeHexColor(colorA) ?? normalizeHexColor(colorB) ?? FALLBACK_HEX_COLOR;
  }
  const wA = clampUnit(weightA);
  const wB = 1 - wA;
  return rgbToHex({
    r: rgbA.r * wA + rgbB.r * wB,
    g: rgbA.g * wA + rgbB.g * wB,
    b: rgbA.b * wA + rgbB.b * wB,
  });
}
