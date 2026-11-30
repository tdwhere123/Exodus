import { describe, expect, it } from "vite-plus/test";

import {
  computeCommitLanes,
  getGraphLaneColor,
  GRAPH_LANE_CSS_VARS,
  type CommitLaneInput,
} from "~/domains/git/graph/commitLanes";

describe("computeCommitLanes", () => {
  it("keeps a linear history on lane 0 with continuous vertical edges and stops at root", () => {
    const commits: CommitLaneInput[] = [
      { hash: "c3", parents: ["c2"], isHead: true },
      { hash: "c2", parents: ["c1"] },
      { hash: "c1", parents: [] },
    ];

    const rows = computeCommitLanes(commits);
    expect(rows).toHaveLength(3);

    expect(rows[0]).toEqual({
      hash: "c3",
      laneIndex: 0,
      colorIndex: 0,
      laneCount: 1,
      passThrough: [],
      incomingFromTop: [],
      outgoingToBottom: [{ lane: 0, colorIndex: 0 }],
      isMerge: false,
      isHead: true,
    });

    expect(rows[1]).toEqual({
      hash: "c2",
      laneIndex: 0,
      colorIndex: 0,
      laneCount: 1,
      passThrough: [],
      incomingFromTop: [{ lane: 0, colorIndex: 0 }],
      outgoingToBottom: [{ lane: 0, colorIndex: 0 }],
      isMerge: false,
      isHead: false,
    });

    expect(rows[2]).toEqual({
      hash: "c1",
      laneIndex: 0,
      colorIndex: 0,
      laneCount: 1,
      passThrough: [],
      incomingFromTop: [{ lane: 0, colorIndex: 0 }],
      outgoingToBottom: [],
      isMerge: false,
      isHead: false,
    });
  });

  it("allocates a secondary lane on merge and joins cleanly at the common ancestor", () => {
    const commits: CommitLaneInput[] = [
      { hash: "m1", parents: ["a1", "b1"], isHead: true },
      { hash: "a1", parents: ["base"] },
      { hash: "b1", parents: ["base"] },
      { hash: "base", parents: [] },
    ];

    const rows = computeCommitLanes(commits);
    expect(rows[0]!.isMerge).toBe(true);
    expect(rows[0]!.laneIndex).toBe(0);
    expect(rows[0]!.outgoingToBottom).toEqual([
      { lane: 0, colorIndex: 0 },
      { lane: 1, colorIndex: 1 },
    ]);

    expect(rows[1]!.laneIndex).toBe(0);
    expect(rows[1]!.passThrough).toEqual([{ fromLane: 1, toLane: 1, colorIndex: 1 }]);
    expect(rows[1]!.outgoingToBottom).toEqual([{ lane: 0, colorIndex: 0 }]);

    // b1 merges back into lane 0 where base is already expected, freeing lane 1 immediately.
    expect(rows[2]!.laneIndex).toBe(1);
    expect(rows[2]!.passThrough).toEqual([{ fromLane: 0, toLane: 0, colorIndex: 0 }]);
    expect(rows[2]!.outgoingToBottom).toEqual([{ lane: 0, colorIndex: 1 }]);

    expect(rows[3]!.laneIndex).toBe(0);
    expect(rows[3]!.laneCount).toBe(1);
    expect(rows[3]!.incomingFromTop).toEqual([{ lane: 0, colorIndex: 0 }]);
  });

  it("keeps main on lane 0 when the side branch commit appears before the main parent", () => {
    const commits: CommitLaneInput[] = [
      { hash: "m1", parents: ["a1", "b1"] },
      { hash: "b1", parents: ["base"] },
      { hash: "a1", parents: ["base"] },
      { hash: "base", parents: ["root"] },
      { hash: "root", parents: [] },
    ];

    const rows = computeCommitLanes(commits);
    expect(rows[1]!.laneIndex).toBe(1);
    expect(rows[2]!.laneIndex).toBe(0);
    expect(rows[3]!.laneIndex).toBe(0);
    expect(rows[3]!.incomingFromTop).toEqual([
      { lane: 0, colorIndex: 0 },
      { lane: 1, colorIndex: 1 },
    ]);
    expect(rows[4]!.laneIndex).toBe(0);
    expect(rows[4]!.laneCount).toBe(1);
  });

  it("reuses freed lanes after earlier branches terminate so graph width stays compact", () => {
    const commits: CommitLaneInput[] = [
      { hash: "m1", parents: ["a1", "b1"] },
      { hash: "b1", parents: ["a1"] },
      { hash: "a1", parents: ["m2"] },
      { hash: "m2", parents: ["a2", "c1"] },
      { hash: "c1", parents: ["a2"] },
      { hash: "a2", parents: [] },
    ];

    const rows = computeCommitLanes(commits);
    const maxWidth = Math.max(...rows.map((row) => row.laneCount));
    expect(maxWidth).toBe(2);
    // Second side branch c1 reuses lane 1 instead of expanding to lane 2.
    expect(rows[4]!.laneIndex).toBe(1);
    expect(rows[4]!.colorIndex).toBe(2);
  });

  it("handles multiple independent branch tips converging onto a shared base", () => {
    const commits: CommitLaneInput[] = [
      { hash: "feat-tip", parents: ["base"] },
      { hash: "main-tip", parents: ["base"], isHead: true },
      { hash: "base", parents: [] },
    ];

    const rows = computeCommitLanes(commits);
    expect(rows[0]!.laneIndex).toBe(0);
    expect(rows[0]!.incomingFromTop).toEqual([]);
    expect(rows[1]!.laneIndex).toBe(1);
    expect(rows[1]!.incomingFromTop).toEqual([]);
    expect(rows[1]!.outgoingToBottom).toEqual([{ lane: 0, colorIndex: 1 }]);
    expect(rows[2]!.laneIndex).toBe(0);
    expect(rows[2]!.laneCount).toBe(1);
  });

  it("draws one edge per distinct parent and reuses the released lane in an octopus merge", () => {
    const rows = computeCommitLanes([
      { hash: "tip", parents: ["main", "side", "extra"] },
      { hash: "side", parents: ["main", "main", "other", "extra"] },
      { hash: "other", parents: ["main", "main"] },
      { hash: "extra", parents: ["main"] },
      { hash: "main", parents: [] },
    ]);
    expect(rows[1]?.outgoingToBottom).toEqual([
      { lane: 0, colorIndex: 1 },
      { lane: 1, colorIndex: 3 },
      { lane: 2, colorIndex: 2 },
    ]);
    expect(rows[2]?.incomingFromTop).toEqual([{ lane: 1, colorIndex: 3 }]);
    expect(rows[2]?.isMerge).toBe(false);
    expect(rows[4]?.laneCount).toBe(1);
  });

  it("cycles lane colors across the six semantic graph CSS variables", () => {
    expect(getGraphLaneColor(0)).toBe(GRAPH_LANE_CSS_VARS[0]);
    expect(getGraphLaneColor(5)).toBe(GRAPH_LANE_CSS_VARS[5]);
    expect(getGraphLaneColor(6)).toBe(GRAPH_LANE_CSS_VARS[0]);
    expect(getGraphLaneColor(-1)).toBe(GRAPH_LANE_CSS_VARS[5]);
  });
});
