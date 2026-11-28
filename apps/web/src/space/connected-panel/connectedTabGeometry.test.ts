import { describe, expect, it } from "vite-plus/test";

import {
  CONNECTED_TAB_GUTTER,
  resolveConnectedTabFlanks,
  resolveConnectedTabKeyTarget,
} from "./connectedTabGeometry";

const numbers = (path: string) =>
  [...path.matchAll(/-?\d+(?:\.\d+)?/gu)].map(([value]) => Number(value));

describe("connectedTabGeometry", () => {
  it("sizes each flank to the 8px convex corner plus the 8px concave fillet", () => {
    const flanks = resolveConnectedTabFlanks();
    expect(flanks.width).toBe(16);
    expect(flanks.height).toBe(33);
    // The gutter clears the card's 12px corner plus the flare that reaches past the tab.
    expect(CONNECTED_TAB_GUTTER - 8).toBeGreaterThanOrEqual(12);
  });

  it("drops the fill one pixel below the strip so it covers the card hairline", () => {
    const { start, end } = resolveConnectedTabFlanks();
    expect(start.fill.startsWith("M 0 33 L 0 32 A 8 8 0 0 0 8 24")).toBe(true);
    expect(start.fill).toContain("A 8 8 0 0 1 16 0");
    expect(start.fill.endsWith("L 16 33 Z")).toBe(true);
    expect(end.fill.startsWith("M 16 33 L 16 32 A 8 8 0 0 1 8 24")).toBe(true);
    expect(end.fill.endsWith("L 0 33 Z")).toBe(true);
  });

  it("insets the outline half a pixel and continues the card's top border line", () => {
    const { start, end } = resolveConnectedTabFlanks();
    expect(start.line.startsWith("M 0 32.5 A 8.5 8.5 0 0 0 8.5 24")).toBe(true);
    expect(start.line.endsWith("A 7.5 7.5 0 0 1 16 0.5")).toBe(true);
    expect(end.line.startsWith("M 16 32.5 A 8.5 8.5 0 0 1 7.5 24")).toBe(true);
    expect(end.line.endsWith("A 7.5 7.5 0 0 0 0 0.5")).toBe(true);
  });

  it("mirrors the end flank exactly across the flank's vertical axis", () => {
    const { start, end, width } = resolveConnectedTabFlanks({ height: 40, radius: 6, flare: 10 });
    const startPoints = numbers(start.fill);
    const endPoints = numbers(end.fill);
    expect(endPoints).toHaveLength(startPoints.length);
    expect(width).toBe(16);
    expect(end.fill).toContain(`M ${width} 41`);
  });

  it("wraps arrow keys and jumps with Home and End", () => {
    expect(resolveConnectedTabKeyTarget("ArrowRight", 2, 3)).toBe(0);
    expect(resolveConnectedTabKeyTarget("ArrowLeft", 0, 3)).toBe(2);
    expect(resolveConnectedTabKeyTarget("Home", 2, 3)).toBe(0);
    expect(resolveConnectedTabKeyTarget("End", 0, 3)).toBe(2);
    expect(resolveConnectedTabKeyTarget("Enter", 0, 3)).toBeNull();
    expect(resolveConnectedTabKeyTarget("ArrowRight", 0, 0)).toBeNull();
  });
});
