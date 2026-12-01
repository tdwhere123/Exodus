export const EXODUS_THEME_IDS = ["ember", "grove", "ocean", "dark"] as const;

export type ExodusThemeId = (typeof EXODUS_THEME_IDS)[number];

export type ResolvedAppearance = "light" | "dark";

export const DEFAULT_EXODUS_THEME_ID: ExodusThemeId = "ember";

const EXODUS_TYPOGRAPHY_SCALES = ["compact", "default", "comfortable"] as const;

export type TypographyScale = (typeof EXODUS_TYPOGRAPHY_SCALES)[number];

export const DEFAULT_TYPOGRAPHY_SCALE: TypographyScale = "default";

export function isExodusThemeId(value: string): value is ExodusThemeId {
  return (EXODUS_THEME_IDS as readonly string[]).includes(value);
}

export function isDarkExodusTheme(theme: ExodusThemeId): boolean {
  return theme === "dark";
}

export function resolveExodusAppearance(theme: ExodusThemeId): ResolvedAppearance {
  return isDarkExodusTheme(theme) ? "dark" : "light";
}

export function isTypographyScale(value: string): value is TypographyScale {
  return (EXODUS_TYPOGRAPHY_SCALES as readonly string[]).includes(value);
}

export function resolveExodusThemeAttributes(theme: ExodusThemeId = DEFAULT_EXODUS_THEME_ID): {
  readonly "data-exodus-shell": "";
  readonly "data-exodus-theme": ExodusThemeId;
} {
  return {
    "data-exodus-shell": "",
    "data-exodus-theme": theme,
  };
}
