export const defaultTypography = {
  ui: { family: "misans", size: 12 },
  code: { family: "jetbrains", size: 12 },
  spacing: "standard" as "standard" | "compact" | "relaxed",
  weight: "regular" as "regular" | "medium",
  wrap: true,
};
export type Typography = typeof defaultTypography;
