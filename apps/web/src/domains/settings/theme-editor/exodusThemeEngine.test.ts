/* oxlint-disable exodus/no-hardcoded-color-literals -- unit tests assert custom theme hex derivation and contrast floors */
import { describe, expect, it } from "vite-plus/test";

import { contrastRatio } from "~/ui/color-picker/colorMath";
import {
  applyCustomThemeTokens,
  createCustomThemeDraft,
  deriveExodusThemeTokens,
  EXODUS_BASE_PRESETS,
  type CustomExodusTheme,
} from "./exodusThemeEngine";

describe("exodusThemeEngine", () => {
  it("preserves curated Ember and Dark base presets with full contrast floors", () => {
    const emberTokens = deriveExodusThemeTokens(createCustomThemeDraft("ember"));
    expect(emberTokens["--ex-canvas"]).toBe(EXODUS_BASE_PRESETS.ember.canvas);
    expect(emberTokens["--ex-accent"]).toBe(EXODUS_BASE_PRESETS.ember.accent);
    expect(
      contrastRatio(emberTokens["--ex-text"]!, emberTokens["--ex-canvas"]!),
    ).toBeGreaterThanOrEqual(10);
    expect(
      contrastRatio(emberTokens["--ex-text-muted"]!, emberTokens["--ex-canvas"]!),
    ).toBeGreaterThanOrEqual(4.5);

    const darkTokens = deriveExodusThemeTokens(createCustomThemeDraft("dark"));
    expect(darkTokens["--ex-canvas"]).toBe(EXODUS_BASE_PRESETS.dark.canvas);
    expect(darkTokens["--ex-accent"]).toBe(EXODUS_BASE_PRESETS.dark.accent);
    expect(
      contrastRatio(darkTokens["--ex-text"]!, darkTokens["--ex-canvas"]!),
    ).toBeGreaterThanOrEqual(10);
    expect(
      contrastRatio(darkTokens["--ex-text-muted"]!, darkTokens["--ex-canvas"]!),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("derives readable light and dark custom palettes with guaranteed contrast floors", () => {
    const warmSand: CustomExodusTheme = {
      id: "warm-sand",
      name: "Warm Sand",
      basePreset: "ember",
      canvas: "#f4ead8",
      accent: "#b5523b",
    };
    const lightTokens = deriveExodusThemeTokens(warmSand);
    expect(lightTokens["--ex-canvas"]).toBe("#f4ead8");
    expect(lightTokens["--ex-accent"]).toBe("#b5523b");
    expect(
      contrastRatio(lightTokens["--ex-text"]!, lightTokens["--ex-canvas"]!),
    ).toBeGreaterThanOrEqual(10);
    expect(
      contrastRatio(lightTokens["--ex-text-muted"]!, lightTokens["--ex-canvas"]!),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(lightTokens["--ex-action-fg"]!, lightTokens["--ex-action-bg"]!),
    ).toBeGreaterThanOrEqual(4.5);

    const midnightSlate: CustomExodusTheme = {
      id: "midnight-slate",
      name: "Midnight Slate",
      basePreset: "dark",
      canvas: "#10151c",
      accent: "#72b8d4",
    };
    const darkTokens = deriveExodusThemeTokens(midnightSlate);
    expect(darkTokens["--ex-canvas"]).toBe("#10151c");
    expect(darkTokens["--ex-accent"]).toBe("#72b8d4");
    expect(
      contrastRatio(darkTokens["--ex-text"]!, darkTokens["--ex-canvas"]!),
    ).toBeGreaterThanOrEqual(10);
    expect(
      contrastRatio(darkTokens["--ex-text-muted"]!, darkTokens["--ex-canvas"]!),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("applies custom surface overrides while lifting low-contrast text overrides above accessible floors", () => {
    const custom: CustomExodusTheme = {
      id: "custom-override",
      name: "Custom Override",
      basePreset: "ember",
      canvas: "#f8f4ec",
      accent: "#3d6b58",
      overrides: {
        rail: "#e6dfd1",
        surface: "#fffdf9",
        bubbleUser: "#dfe8e2",
        text: "#d9d2c7",
        textMuted: "#e2ddd5",
      },
    };
    const tokens = deriveExodusThemeTokens(custom);
    expect(tokens["--ex-rail"]).toBe("#e6dfd1");
    expect(tokens["--ex-surface"]).toBe("#fffdf9");
    expect(tokens["--ex-bubble-user"]).toBe("#dfe8e2");
    expect(contrastRatio(tokens["--ex-text"]!, tokens["--ex-canvas"]!)).toBeGreaterThanOrEqual(7);
    expect(
      contrastRatio(tokens["--ex-text-muted"]!, tokens["--ex-canvas"]!),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("handles applyCustomThemeTokens safely when DOM is absent", () => {
    expect(() =>
      applyCustomThemeTokens(
        deriveExodusThemeTokens(createCustomThemeDraft("ocean")),
        "/* noop */",
      ),
    ).not.toThrow();
    expect(() => applyCustomThemeTokens(null)).not.toThrow();
  });
});
