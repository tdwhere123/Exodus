/* oxlint-disable exodus/no-hardcoded-color-literals -- unit tests assert hex, RGB, and HSV conversion values */
import { describe, expect, it } from "vite-plus/test";

import {
  contrastRatio,
  formatRgbString,
  hexToHsv,
  hexToRgb,
  hsvToHex,
  isValidHexColor,
  mixHexColors,
  normalizeHexColor,
  parseRgbString,
  relativeLuminance,
  rgbToHex,
} from "./colorMath";

describe("colorMath", () => {
  it("validates and normalizes short and long hex colors", () => {
    expect(isValidHexColor("#abc")).toBe(true);
    expect(isValidHexColor("#9A5234")).toBe(true);
    expect(isValidHexColor("9a5234")).toBe(false);
    expect(isValidHexColor("#12345")).toBe(false);

    expect(normalizeHexColor(" #AbC ")).toBe("#aabbcc");
    expect(normalizeHexColor("#9A5234")).toBe("#9a5234");
    expect(normalizeHexColor("not-a-color")).toBeNull();
  });

  it("round-trips hex and RGB representations and parses RGB strings", () => {
    expect(hexToRgb("#9a5234")).toEqual({ r: 154, g: 82, b: 52 });
    expect(hexToRgb("#0f8")).toEqual({ r: 0, g: 255, b: 136 });
    expect(hexToRgb("invalid")).toBeNull();

    expect(rgbToHex({ r: 154, g: 82, b: 52 })).toBe("#9a5234");
    expect(rgbToHex({ r: -10, g: 300, b: 127.6 })).toBe("#00ff80");

    expect(parseRgbString("154, 82, 52")).toEqual({ r: 154, g: 82, b: 52 });
    expect(parseRgbString("rgb(130, 186, 156)")).toEqual({ r: 130, g: 186, b: 156 });
    expect(parseRgbString("256, 0, 0")).toBeNull();
    expect(parseRgbString("12, 34")).toBeNull();
    expect(formatRgbString({ r: 130, g: 186, b: 156 })).toBe("130, 186, 156");
  });

  it("round-trips hex and HSV across primaries, greys, and Exodus accents", () => {
    const samples = [
      "#000000",
      "#ffffff",
      "#808080",
      "#ff0000",
      "#00ff00",
      "#0000ff",
      "#ffff00",
      "#00ffff",
      "#ff00ff",
      "#9a5234",
      "#2c6a51",
      "#325e88",
      "#82ba9c",
    ];
    for (const sample of samples) {
      const hsv = hexToHsv(sample);
      expect(hsvToHex(hsv.h, hsv.s, hsv.v)).toBe(sample);
    }

    expect(hsvToHex(360, 1, 1)).toBe("#ff0000");
    expect(hsvToHex(-60, 1, 1)).toBe("#ff00ff");
  });

  it("computes WCAG relative luminance, contrast ratio, and sRGB color mixes", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBe(1);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrastRatio("#82ba9c", "#82ba9c")).toBeCloseTo(1, 5);

    expect(contrastRatio("#221e19", "#f9f7f2")).toBeGreaterThanOrEqual(10);
    expect(contrastRatio("#eceae4", "#090909")).toBeGreaterThanOrEqual(10);

    expect(mixHexColors("#000000", "#ffffff", 0)).toBe("#ffffff");
    expect(mixHexColors("#000000", "#ffffff", 1)).toBe("#000000");
    expect(mixHexColors("#000000", "#ffffff", 0.5)).toBe("#808080");
  });
});
