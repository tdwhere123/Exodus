import { randomUUID } from "~/host/identity/clientIds";
import { normalizeHexColor } from "~/ui/color-picker/colorMath";
import { resolveExodusThemeAttributes, type ExodusThemeId } from "~/ui/theme";
import type { CSSProperties } from "react";

export const palettes = {
  grove: { zh: "青瓷", en: "Celadon" },
  ocean: { zh: "夜航", en: "Nightfall" },
  ember: { zh: "暖纸", en: "Ember" },
} as const;
export const schemes = ["light", "dark"] as const;
export type Scheme = (typeof schemes)[number];
export type Mode = Scheme | "system";
export type Palette = keyof typeof palettes | `custom-${string}`;
export type Choices = Record<Scheme, Palette>;
export const defaultPalettes: Choices = { light: "grove", dark: "ocean" };

export interface DeskColors {
  tint: string;
  accent: string;
}
export interface CustomPalette extends Record<Scheme, DeskColors> {
  id: `custom-${string}`;
  name: string;
}

export interface DeskPalette {
  readonly choices: Choices;
  readonly custom: readonly CustomPalette[];
  readonly mode: Mode;
  readonly onModeChange?: ((mode: Mode) => void) | undefined;
  readonly onPick: (scheme: Scheme, palette: Palette) => void;
  readonly onSave: (theme: CustomPalette) => void;
  readonly onRemove: (theme: CustomPalette) => void;
}

export function paletteTheme(scheme: Scheme, palette: Palette): ExodusThemeId {
  if (scheme === "dark") return "dark";
  return palette === "ember" || palette === "ocean" ? palette : "grove";
}

export function pigmentTokens(scheme: Scheme, colors?: DeskColors) {
  return colors
    ? {
        [`--desk-${scheme}-tint`]: colors.tint,
        [`--desk-${scheme}-accent`]: colors.accent,
      }
    : {};
}

export function swatchProps(scheme: Scheme, id: Palette, colors?: DeskColors) {
  return {
    ...resolveExodusThemeAttributes(paletteTheme(scheme, id)),
    "data-ex-theme-preview": "",
    "data-palette-swatch": scheme,
    "data-pigment": id,
    style: pigmentTokens(scheme, colors) as CSSProperties,
  };
}

export const maxNameLength = 32;

export function exportPalette({ name, light, dark }: CustomPalette) {
  return JSON.stringify({ format: "exodus.palette", version: 1, name, light, dark }, null, 2);
}

function readColors(value: unknown): DeskColors | null {
  if (!value || typeof value !== "object") return null;
  const tint = "tint" in value && typeof value.tint === "string" && normalizeHexColor(value.tint);
  const accent =
    "accent" in value && typeof value.accent === "string" && normalizeHexColor(value.accent);
  return tint && accent ? { tint, accent } : null;
}

export function importPalette(text: string): CustomPalette | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const colors = readPalette(data);
  return colors ? { ...colors, id: `custom-${randomUUID()}` } : null;
}

function readPalette(data: unknown) {
  if (
    !data ||
    typeof data !== "object" ||
    !("format" in data) ||
    data.format !== "exodus.palette" ||
    !("version" in data) ||
    data.version !== 1 ||
    !("name" in data) ||
    typeof data.name !== "string" ||
    !("light" in data) ||
    !("dark" in data)
  )
    return null;

  const name = data.name.trim();
  const light = readColors(data.light);
  const dark = readColors(data.dark);
  if (!name || name.length > maxNameLength || !light || !dark) return null;
  return { name, light, dark };
}

export type PaletteLocale = "zh" | "en";
export function paletteLabel(copy: Record<PaletteLocale, string>, locale: PaletteLocale) {
  return copy[locale];
}

export type PalettePreferences = Pick<DeskPalette, "mode" | "choices" | "custom">;

export function presetPreferences(
  id: ExodusThemeId,
  previous?: PalettePreferences,
): PalettePreferences {
  const choices = previous?.choices ?? defaultPalettes;
  const mode = id === "dark" ? "dark" : "light";
  return {
    mode,
    choices: { ...choices, [mode]: id === "dark" ? "ocean" : id },
    custom: previous?.custom ?? [],
  };
}

export function decodePalettePreferences(text: string): PalettePreferences | null {
  const data = JSON.parse(text);
  if (!data || !["light", "dark", "system"].includes(data.mode) || !Array.isArray(data.custom))
    return null;
  const custom: CustomPalette[] = [];
  for (const entry of data.custom) {
    if (
      !entry ||
      typeof entry.id !== "string" ||
      !/^custom-[a-zA-Z0-9-]+$/.test(entry.id) ||
      custom.some((t) => t.id === entry.id)
    )
      return null;
    const colors = readPalette({ ...entry, format: "exodus.palette", version: 1 });
    if (!colors) return null;
    custom.push({ ...colors, id: entry.id });
  }
  if (
    !schemes.every(
      (s) =>
        (typeof data.choices?.[s] === "string" && Object.hasOwn(palettes, data.choices[s])) ||
        custom.some((t) => t.id === data.choices?.[s]),
    )
  )
    return null;
  return {
    choices: { light: data.choices.light, dark: data.choices.dark },
    custom,
    mode: data.mode,
  };
}

export function paletteControls(
  value: PalettePreferences,
  change: (value: PalettePreferences) => void,
): DeskPalette {
  const { choices, custom, mode } = value;
  return {
    ...value,
    onModeChange: (mode) => change({ ...value, mode }),
    onPick: (scheme, palette) =>
      change({
        ...value,
        mode: mode === "system" ? mode : scheme,
        choices: { ...choices, [scheme]: palette },
      }),
    onSave: (theme) => {
      const edit = custom.some((c) => c.id === theme.id);
      change({
        ...value,
        custom: edit ? custom.map((c) => (c.id === theme.id ? theme : c)) : [...custom, theme],
        choices: edit ? choices : { light: theme.id, dark: theme.id },
      });
    },
    onRemove: ({ id }) =>
      change({
        ...value,
        custom: custom.filter((c) => c.id !== id),
        choices: {
          light: choices.light === id ? defaultPalettes.light : choices.light,
          dark: choices.dark === id ? defaultPalettes.dark : choices.dark,
        },
      }),
  };
}
