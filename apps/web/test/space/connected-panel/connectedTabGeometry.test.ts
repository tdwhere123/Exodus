import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import { createViewRef } from "~/space/spaceLayout";
import { createViewRegistry } from "~/space/viewRegistry";
import {
  CONNECTED_TAB_GUTTER,
  resolveConnectedTabFlanks,
  resolveConnectedTabKeyTarget,
} from "~/space/connected-panel/connectedTabGeometry";
import {
  FILE_GROUP_TAB_ID,
  groupResourceTabs,
  resolveActiveGroupedTabId,
} from "~/space/connected-panel/groupResourceTabs";

const numbers = (path: string) =>
  [...path.matchAll(/-?\d+(?:\.\d+)?/gu)].map(([value]) => Number(value));

describe("connectedTabGeometry", () => {
  it("sizes each flank to the 8px convex corner plus the 8px concave fillet, and aligns the first tab flush", () => {
    const flanks = resolveConnectedTabFlanks();
    expect(flanks.width).toBe(16);
    expect(flanks.flushStartWidth).toBe(8);
    expect(flanks.height).toBe(33);
    expect(CONNECTED_TAB_GUTTER).toBe(0);
    expect(flanks.flushStart.fill).toContain("M 0 33 L 0 8 A 8 8 0 0 1 8 0");
    expect(flanks.flushStart.line).toContain("M 0.5 33 L 0.5 8 A 7.5 7.5 0 0 1 8 0.5");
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

describe("groupResourceTabs", () => {
  const proj = "proj-group" as ProjectId;
  const registry = createViewRegistry();
  const git = createViewRef({ kind: "git", projectId: proj });
  const fileA = createViewRef({ kind: "file", projectId: proj, path: "src/a.ts" });
  const fileB = createViewRef({ kind: "file", projectId: proj, path: "src/b.ts" });
  const term = createViewRef({ kind: "terminal", terminalId: "term-1" });

  it("keeps a single file ref ungrouped", () => {
    const items = groupResourceTabs([git, fileA], fileA.identityKey, registry);
    expect(items.map((item) => item.id)).toEqual([git.identityKey, fileA.identityKey]);
    expect(items[1]?.kind).toBe("single");
    expect(resolveActiveGroupedTabId(items, fileA.identityKey)).toBe(fileA.identityKey);
  });

  it("folds multiple file refs into one grouped tab at the first file's position", () => {
    const items = groupResourceTabs([git, fileA, term, fileB], fileB.identityKey, registry);
    expect(items.map((item) => item.id)).toEqual([
      git.identityKey,
      FILE_GROUP_TAB_ID,
      term.identityKey,
    ]);
    const fileGroup = items[1]!;
    expect(fileGroup.kind).toBe("file-group");
    expect(fileGroup.title).toBe("Files · 2");
    expect(fileGroup.viewRefs).toEqual([fileA, fileB]);
    expect(fileGroup.activeViewKey).toBe(fileB.identityKey);
    expect(resolveActiveGroupedTabId(items, fileB.identityKey)).toBe(FILE_GROUP_TAB_ID);
  });
});
