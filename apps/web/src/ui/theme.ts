export const EXODUS_THEME_IDS = ["ember", "grove", "ocean", "dark"] as const;

export type ExodusThemeId = (typeof EXODUS_THEME_IDS)[number];

export const DEFAULT_EXODUS_THEME_ID: ExodusThemeId = "ember";

export function isExodusThemeId(value: string): value is ExodusThemeId {
  return (EXODUS_THEME_IDS as readonly string[]).includes(value);
}

export function isDarkExodusTheme(theme: ExodusThemeId): boolean {
  return theme === "dark";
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
