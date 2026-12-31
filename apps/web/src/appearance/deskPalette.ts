import { Schema } from "effect";
import { CodeFontSize, InterfaceFontSize } from "@exodus/contracts/host";
import type { Typography } from "./deskTypography";
import { randomUUID } from "~/host/identity/clientIds";
import {
  normalizeHexColor,
  mixHexColors,
  contrastRatio,
  FALLBACK_HEX_COLOR,
  rgbToHex,
} from "~/ui/color-picker/colorMath";
import { resolveExodusThemeAttributes, type ExodusThemeId } from "~/ui/theme";
import type { CSSProperties } from "react";

export const palettes = {
  grove: { zh: "青瓷", en: "Celadon" },
  ocean: { zh: "夜航", en: "Nightfall" },
  ember: { zh: "暖纸", en: "Ember" },
  cloud: { zh: "云白", en: "Cloud" },
  mist: { zh: "薄荷蓝", en: "Mist" },
  wisteria: { zh: "灰紫藤", en: "Wisteria" },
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
/** Named and personal pigments use the same semantic token derivation. */
const namedPigments: Partial<Record<keyof typeof palettes, Record<Scheme, DeskColors>>> = {
  cloud: {
    light: { tint: "#A3AAB5", accent: "#4A5663" },
    dark: { tint: "#4C5965", accent: "#C6D2E0" },
  },
  mist: {
    light: { tint: "#69A8B6", accent: "#2D7180" },
    dark: { tint: "#396F7F", accent: "#A3DCE4" },
  },
  wisteria: {
    light: { tint: "#A59ABA", accent: "#755E8B" },
    dark: { tint: "#685776", accent: "#D8C7ED" },
  },
};
export function namedPigment(id: Palette, scheme: Scheme): DeskColors | undefined {
  return Object.hasOwn(namedPigments, id)
    ? namedPigments[id as keyof typeof palettes]?.[scheme]
    : undefined;
}

export interface CustomPalette extends Record<Scheme, DeskColors> {
  id: `custom-${string}`;
  name: string;
  strength?: number;
  typography?: Typography;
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

export function pigmentTokens(scheme: Scheme, colors?: DeskColors, strength = 100) {
  return colors
    ? {
        [`--desk-${scheme}-tint`]:
          strength === 100
            ? colors.tint
            : `color-mix(in srgb, ${colors.tint} ${strength}%, ${scheme === "light" ? paper : FALLBACK_HEX_COLOR})`,
        [`--desk-${scheme}-accent`]: colors.accent,
        "--desk-material": String(strength / 100),
      }
    : {};
}

export function swatchProps(scheme: Scheme, id: Palette, colors?: DeskColors, strength = 100) {
  return {
    ...resolveExodusThemeAttributes(paletteTheme(scheme, id)),
    "data-ex-theme-preview": "",
    "data-palette-swatch": scheme,
    "data-pigment": id,
    style: pigmentTokens(scheme, colors ?? namedPigment(id, scheme), strength) as CSSProperties,
  };
}

export const maxNameLength = 32;

const Colors = Schema.Struct({ tint: Schema.String, accent: Schema.String });
const Reading = Schema.Struct({
  ui: Schema.Struct({
    family: Schema.Literals(["misans", "inter", "system"]),
    size: InterfaceFontSize,
  }),
  code: Schema.Struct({
    family: Schema.Literals(["jetbrains", "system"]),
    size: CodeFontSize,
  }),
  spacing: Schema.Literals(["compact", "standard", "relaxed"]),
  weight: Schema.Literals(["regular", "medium"]),
  wrap: Schema.Boolean,
});
const fields = {
  format: Schema.Literal("exodus.palette"),
  name: Schema.String,
  light: Colors,
  dark: Colors,
};
const decodeFile = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({ ...fields, version: Schema.Literal(1) }),
    Schema.Struct({
      ...fields,
      version: Schema.Literal(2),
      strength: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
      typography: Schema.optionalKey(Reading),
    }),
  ]),
  { onExcessProperty: "error" },
);

export function portableTypography(value: Typography): Typography {
  const { ui, code, weight, spacing, wrap } = value;
  return {
    ui: { family: ui.family.startsWith("installed:") ? "system" : ui.family, size: ui.size },
    code: {
      family: code.family.startsWith("installed:") ? "system" : code.family,
      size: code.size,
    },
    weight,
    spacing,
    wrap,
  };
}

const paper = rgbToHex({ r: 255, g: 255, b: 255 });
// Use the deepest light wash and the dark surface, where accents must remain legible.
export function readablePalette({
  light,
  dark,
  strength = 100,
}: Pick<CustomPalette, Scheme | "strength">) {
  const wash = strength / 100;
  const rail = mixHexColors(light.tint, paper, 0.13 * wash);
  const pigment = mixHexColors(dark.tint, FALLBACK_HEX_COLOR, wash);
  const surface = mixHexColors(mixHexColors(pigment, paper, 0.65), FALLBACK_HEX_COLOR, 0.27);
  return contrastRatio(light.accent, rail) >= 4.5 && contrastRatio(dark.accent, surface) >= 4.5;
}

export function safePaletteName(name: string) {
  return name.length > 0 && name.length <= maxNameLength && !/[\\/<>\p{Cc}\p{Cf}]/u.test(name);
}

function paletteFile({ name, light, dark, strength, typography }: Omit<CustomPalette, "id">) {
  const colors = ({ tint, accent }: DeskColors) => ({ tint, accent });
  return {
    format: "exodus.palette",
    name: name.trim(),
    light: colors(light),
    dark: colors(dark),
    ...(strength === undefined && !typography
      ? { version: 1 }
      : {
          version: 2,
          strength: strength ?? 100,
          ...(typography && { typography: portableTypography(typography) }),
        }),
  };
}

export function exportPalette(theme: CustomPalette) {
  const file = decodeFile(paletteFile(theme));
  if (!safePaletteName(file.name) || !readPalette(file) || !readablePalette(file))
    throw new Error("Invalid theme");
  return JSON.stringify(file, null, 2);
}

export function importPalette(text: string): CustomPalette | null {
  if (text.length > 65536) return null;
  try {
    const theme = readPalette(decodeFile(JSON.parse(text)));
    return theme && safePaletteName(theme.name) && readablePalette(theme)
      ? { ...theme, id: `custom-${randomUUID()}` }
      : null;
  } catch {
    return null;
  }
}

function readPalette(data: ReturnType<typeof decodeFile>) {
  function colors(value: DeskColors) {
    const tint = normalizeHexColor(value.tint);
    const accent = normalizeHexColor(value.accent);
    return tint && accent ? { tint, accent } : null;
  }
  const name = data.name.trim();
  const light = colors(data.light);
  const dark = colors(data.dark);
  if (!name || name.length > maxNameLength || !light || !dark) return null;
  return {
    name,
    light,
    dark,
    ...(data.version === 2 && {
      strength: data.strength,
      ...(data.typography && { typography: data.typography }),
    }),
  };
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
    const { id, ...stored } = entry;
    const colors = readPalette(
      decodeFile({
        ...stored,
        format: "exodus.palette",
        ...(stored.typography || stored.strength !== undefined
          ? { version: 2, strength: stored.strength ?? 100 }
          : { version: 1 }),
      }),
    );
    if (!colors) return null;
    custom.push({ ...colors, id });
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
  change: (value: PalettePreferences, typography?: Typography) => void,
): DeskPalette {
  const { choices, custom, mode } = value;
  return {
    ...value,
    onModeChange: (mode) => change({ ...value, mode }),
    onPick: (scheme, palette) =>
      change(
        {
          ...value,
          mode: mode === "system" ? mode : scheme,
          choices: { ...choices, [scheme]: palette },
        },
        custom.find((item) => item.id === palette)?.typography,
      ),
    onSave: (theme) => {
      const edit = custom.some((c) => c.id === theme.id);
      change(
        {
          ...value,
          custom: edit ? custom.map((c) => (c.id === theme.id ? theme : c)) : [...custom, theme],
          choices: edit ? choices : { light: theme.id, dark: theme.id },
        },
        !edit || choices.light === theme.id || choices.dark === theme.id
          ? theme.typography
          : undefined,
      );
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
