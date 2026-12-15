import { describe, expect, it } from "vite-plus/test";

import {
  type BranchRailLink,
  resolveBranchRailActivePath,
  resolveBranchRailEdgePath,
  resolveBranchRailLayout,
  resolveBranchRailProximity,
  resolveBranchRailWindow,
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

const METRICS = { laneGap: 15, insetX: 12, insetY: 12 };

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

  it("lights only the active path and curves fork edges with a single rounded corner", () => {
    const layout = resolveBranchRailLayout({
      turns: TREE,
      activeBranchId: "fork-a",
      metrics: METRICS,
    });
    const lit = layout.nodes.filter((node) => node.lit).map((node) => node.turn.id);
    expect(lit).toEqual(["m1", "m2", "a1", "a2"]);
    const forkEdge = layout.edges.find((edge) => edge.id === "m2->a1");
    expect(forkEdge).toMatchObject({ fork: true, lit: true });
    expect(forkEdge?.d).toMatch(/^M [\d.]+ [\d.]+ H /u);
    const trunkEdge = layout.edges.find((edge) => edge.id === "m2->m3");
    expect(trunkEdge).toMatchObject({ fork: false, lit: false });
    expect(trunkEdge?.d).toMatch(/^M [\d.]+ [\d.]+ L /u);
    expect(layout.nodes.find((node) => node.turn.id === "a2")?.pathIndex).toBe(3);
    expect(layout.nodes.find((node) => node.turn.id === "m3")?.pathIndex).toBeNull();
  });

  it("uses horizontal exits and vertical arrivals for sibling and adjacent forks", () => {
    const layout = resolveBranchRailLayout({
      turns: TREE,
      activeBranchId: "main",
      metrics: METRICS,
    });
    const point = (id: string) => layout.nodes.find((node) => node.turn.id === id)!;
    expect(point("a1").y).toBe(point("m3").y);
    expect(point("b1").y).toBe(point("m3").y);
    expect(point("a2").y - point("a1").y).toBe(20);
    expect(point("c1").y).toBe(point("m5").y);
    expect(point("d1").y - point("c1").y).toBeGreaterThan(30);
    expect(point("m4").y - point("a2").y).toBeGreaterThanOrEqual(10);
    for (const [fromId, toId] of [
      ["m2", "a1"],
      ["m2", "b1"],
      ["m4", "c1"],
      ["m5", "d1"],
    ] as const) {
      const from = point(fromId);
      const to = point(toId);
      const edge = layout.edges.find((item) => item.id === `${fromId}->${toId}`)!;
      const radius = METRICS.laneGap * 0.6;
      expect(edge.d).toBe(
        `M ${from.x} ${from.y} H ${to.x - radius} A ${radius} ${radius} 0 0 1 ${to.x} ${from.y + radius} V ${to.y}`,
      );
      expect(to.y - from.y).toBeGreaterThan(to.x - from.x);
    }
  });

  it("keeps ordinary hit spacing independent of tree length and roots orphans", () => {
    const short = resolveBranchRailLayout({
      turns: TREE,
      activeBranchId: "main",
      metrics: METRICS,
    });
    expect(short.rowOffsets[1]).toBe(20);
    const long = Array.from({ length: 80 }, (_, index) =>
      link(`t${index}`, index === 0 ? null : `t${index - 1}`),
    );
    const longLayout = resolveBranchRailLayout({
      turns: long,
      activeBranchId: "main",
      metrics: METRICS,
    });
    expect(longLayout.rowOffsets[1]).toBe(short.rowOffsets[1]);
    expect(longLayout.height).toBe(METRICS.insetY * 2 + 79 * 20);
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

  it("limits the reading window by height and clips only beyond the real ends", () => {
    const turns = Array.from({ length: 80 }, (_, i) => link(String(i), i ? String(i - 1) : null));
    const layout = resolveBranchRailLayout({ turns, activeBranchId: "main", metrics: METRICS });
    expect(resolveBranchRailWindow(layout, 500, 0)).toMatchObject({
      start: 0,
      end: 10,
      height: 224,
    });
    expect(resolveBranchRailWindow(layout, 500, 79)).toMatchObject({ start: 69, end: 79 });
    const middle = resolveBranchRailWindow(layout, 125, 40);
    expect(middle.height).toBeLessThanOrEqual(125);
    expect(middle.nodes.map((n) => n.depth)).toEqual([38, 39, 40, 41, 42, 43]);
    expect(middle.edges.map((e) => e.depth)).toEqual([38, 39, 40, 41, 42, 43, 44]);
    const short = resolveBranchRailLayout({
      turns: turns.slice(0, 3),
      activeBranchId: "main",
      metrics: METRICS,
    });
    expect(resolveBranchRailWindow(short, 500, 1).height).toBe(64);
  });

  it("fits uneven fork rows into short windows without clipping the focused hit area", () => {
    const layout = resolveBranchRailLayout({
      turns: TREE,
      activeBranchId: "main",
      metrics: METRICS,
    });
    for (const focus of layout.nodes) {
      const slice = resolveBranchRailWindow(layout, 90, focus.depth);
      expect(slice.nodes).toContain(focus);
      expect(slice.height).toBeLessThanOrEqual(90);
      for (const node of slice.nodes) {
        expect(node.y - slice.offset).toBeGreaterThanOrEqual(METRICS.insetY);
        expect(node.y - slice.offset).toBeLessThanOrEqual(slice.height - METRICS.insetY);
      }
    }
  });

  it("draws straight segments within a lane", () => {
    expect(resolveBranchRailEdgePath({ x: 12, y: 40 }, { x: 12, y: 62 }, METRICS.laneGap)).toBe(
      "M 12 40 L 12 62",
    );
  });
});
