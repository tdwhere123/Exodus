import { DEFAULT_INTERFACE_FONT_SIZE, DEFAULT_CODE_FONT_SIZE } from "@exodus/contracts/host";

export const defaultTypography = {
  ui: { family: "misans", size: DEFAULT_INTERFACE_FONT_SIZE },
  code: { family: "jetbrains", size: DEFAULT_CODE_FONT_SIZE },
  spacing: "standard" as "standard" | "compact" | "relaxed",
  weight: "regular" as "regular" | "medium",
  wrap: true,
};
export type Typography = typeof defaultTypography;
const interFamily = "Inter Variable";
export function fontOption(family: string | undefined, fallback: string) {
  if (!family) return fallback;
  if (family === interFamily && fallback === "misans") return "inter";
  if (family === "system-ui" || family === "ui-monospace") return "system";
  return "installed:" + family;
}
function fontPreference(option: string, system: string) {
  if (option === "system") return system;
  if (option === "inter") return interFamily;
  return option.startsWith("installed:") ? option.slice(10) : "";
}

export function typographyPreferences({ ui, code, weight, spacing, wrap }: Partial<Typography>) {
  return {
    ...(ui && {
      fontFamilySans: fontPreference(ui.family, "system-ui"),
      fontSizeInterface: ui.size,
    }),
    ...(code && {
      fontFamilyCode: fontPreference(code.family, "ui-monospace"),
      fontSizeCode: code.size,
    }),
    ...(weight && { readingWeight: weight }),
    ...(spacing && { readingSpacing: spacing }),
    ...(wrap !== undefined && { wordWrap: wrap }),
  };
}
