import { describe, expect, it } from "vite-plus/test";

import {
  type BranchRailLink,
  resolveBranchRailActivePath,
  resolveBranchRailEdgePath,
  resolveBranchRailLayout,
  resolveBranchRailProximity,
  resolveBranchRailScrollOffset,
} from "~/domains/conversation/branch-rail/branchRailGeometry";

const link = (id: string, parentId: string | null, branchId = "main"): BranchRailLink => ({
  id,
  parentId,
  branchId,
});

const TREE: readonly BranchRailLink[] = [
  link("m1", null),
  link("m2", "m1"),
  link("m3", "m2"),
  link("m4", "m3"),
  link("m5", "m4"),
  link("a1", "m2", "fork-a"),
  link("a2", "a1", "fork-a"),
  link("b1", "m2", "fork-b"),
  link("c1", "m4", "fork-c"),
  link("d1", "m5", "fork-d"),
];

const METRICS = { viewportHeight: 400, laneGap: 15, insetX: 12, insetY: 40 };

describe("branchRailGeometry", () => {
  it("walks the active path from the branch tip back through its fork anchor", () => {
    expect(resolveBranchRailActivePath(TREE, "main").map(({ id }) => id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
    ]);
    expect(resolveBranchRailActivePath(TREE, "fork-a").map(({ id }) => id)).toEqual([
      "m1",
      "m2",
      "a1",
      "a2",
    ]);
    // An unknown branch falls back to the newest turn.
    expect(resolveBranchRailActivePath(TREE, "missing").map(({ id }) => id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
      "d1",
    ]);
  });

  it("keeps the trunk on lane zero and gives overlapping forks their own lanes", () => {
    const layout = resolveBranchRailLayout({
      turns: TREE,
      activeBranchId: "main",
      metrics: METRICS,
    });
    const lane = (id: string) => layout.nodes.find((node) => node.turn.id === id)?.lane;
    expect(lane("m1")).toBe(0);
    expect(lane("m5")).toBe(0);
    expect(lane("a1")).toBe(1);
    expect(lane("b1")).toBe(2);
    // fork-c's anchor row still holds fork-a's last turn on lane one, so it takes lane two.
    expect(lane("c1")).toBe(2);
    // fork-d starts after fork-a ends plus its anchor row, so it reuses lane one.
    expect(lane("d1")).toBe(1);
    expect(layout.laneCount).toBe(3);
    expect(layout.width).toBe(METRICS.insetX * 2 + 2 * METRICS.laneGap);
  });

  it("lights only the active path and curves fork edges with a cubic S", () => {
    const layout = resolveBranchRailLayout({
      turns: TREE,
      activeBranchId: "fork-a",
      metrics: METRICS,
    });
    const lit = layout.nodes.filter((node) => node.lit).map((node) => node.turn.id);
    expect(lit).toEqual(["m1", "m2", "a1", "a2"]);
    const forkEdge = layout.edges.find((edge) => edge.id === "m2->a1");
    expect(forkEdge).toMatchObject({ fork: true, lit: true });
    expect(forkEdge?.d).toMatch(/^M [\d.]+ [\d.]+ C /u);
    const trunkEdge = layout.edges.find((edge) => edge.id === "m2->m3");
    expect(trunkEdge).toMatchObject({ fork: false, lit: false });
    expect(trunkEdge?.d).toMatch(/^M [\d.]+ [\d.]+ L /u);
    expect(layout.nodes.find((node) => node.turn.id === "a2")?.pathIndex).toBe(3);
    expect(layout.nodes.find((node) => node.turn.id === "m3")?.pathIndex).toBeNull();
  });

  it("fills a tall viewport, compresses long trees and roots orphans", () => {
    const short = resolveBranchRailLayout({
      turns: TREE,
      activeBranchId: "main",
      metrics: METRICS,
    });
    expect(short.spacing).toBe(22);
    const long = Array.from({ length: 80 }, (_, index) =>
      link(`t${index}`, index === 0 ? null : `t${index - 1}`),
    );
    const compressed = resolveBranchRailLayout({
      turns: long,
      activeBranchId: "main",
      metrics: METRICS,
    });
    expect(compressed.spacing).toBe(10);
    expect(compressed.height).toBe(METRICS.insetY * 2 + 79 * 10);
    const orphan = resolveBranchRailLayout({
      turns: [link("x", "gone"), link("y", "x")],
      activeBranchId: "main",
      metrics: METRICS,
    });
    expect(orphan.nodes.map((node) => node.depth)).toEqual([0, 1]);
  });

  it("eases proximity with a cosine bell that reaches zero at the radius", () => {
    expect(resolveBranchRailProximity(0)).toBe(1);
    expect(resolveBranchRailProximity(26)).toBeCloseTo(0.5, 5);
    expect(resolveBranchRailProximity(-26)).toBeCloseTo(0.5, 5);
    expect(resolveBranchRailProximity(52)).toBeCloseTo(0, 10);
    expect(resolveBranchRailProximity(400)).toBeCloseTo(0, 10);
    expect(resolveBranchRailProximity(10)).toBeGreaterThan(resolveBranchRailProximity(20));
  });

  it("centers short trees and follows the focused row when the tree overflows", () => {
    expect(
      resolveBranchRailScrollOffset({ contentHeight: 300, viewportHeight: 400, focusY: 280 }),
    ).toBe(-50);
    expect(
      resolveBranchRailScrollOffset({ contentHeight: 900, viewportHeight: 400, focusY: 500 }),
    ).toBe(300);
    expect(
      resolveBranchRailScrollOffset({ contentHeight: 900, viewportHeight: 400, focusY: 40 }),
    ).toBe(0);
    expect(
      resolveBranchRailScrollOffset({ contentHeight: 900, viewportHeight: 400, focusY: null }),
    ).toBe(500);
  });

  it("draws straight segments within a lane", () => {
    expect(resolveBranchRailEdgePath({ x: 12, y: 40 }, { x: 12, y: 62 })).toBe("M 12 40 L 12 62");
  });
});
