import { describe, expect, it } from "vite-plus/test";

import {
  isTimelineMinimapTurnVisible,
  resolveTimelineIsAtEnd,
  resolveTimelineMinimapCurrentIndex,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHitStripWidth,
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapVisibleRange,
  resolveWorkGroupScrollIndex,
  shouldFollowWorkGroupAppend,
} from "~/domains/conversation/rail-core/timelineScrollGeometry";

describe("timelineScrollGeometry", () => {
  it("resolves minimap turn visibility against visible viewport bounds", () => {
    expect(isTimelineMinimapTurnVisible(10, 500, 200, 210)).toBe(true);
    expect(isTimelineMinimapTurnVisible(500, undefined, 600, 610)).toBe(true);
    expect(isTimelineMinimapTurnVisible(500, undefined, 200, 210)).toBe(false);
    expect(isTimelineMinimapTurnVisible(10, 500, 500, 510)).toBe(false);
    expect(isTimelineMinimapTurnVisible(10, 500, null, null)).toBe(false);
  });

  it("resolves current minimap turn index from positions and end state", () => {
    const items = [{ rowIndex: 0 }, { rowIndex: 2 }, { rowIndex: 5 }];
    expect(
      resolveTimelineMinimapCurrentIndex({
        items,
        visibleRange: { start: 1, end: 4 },
        atEnd: true,
        viewportTop: 100,
        positions: new Map(),
        sizes: new Map(),
      }),
    ).toBe(2);

    expect(
      resolveTimelineMinimapCurrentIndex({
        items,
        visibleRange: { start: 1, end: 4 },
        atEnd: false,
        viewportTop: 220,
        positions: new Map([
          [0, 0],
          [2, 200],
          [5, 500],
        ]),
        sizes: new Map(),
      }),
    ).toBe(1);
  });

  it("computes visible row range, pointer index, and gutter metrics", () => {
    expect(
      resolveTimelineMinimapVisibleRange({
        startBuffered: 0,
        endBuffered: 2,
        scroll: 120,
        scrollLength: 200,
        positions: new Map([
          [0, 0],
          [1, 100],
          [2, 330],
        ]),
        sizes: new Map([
          [0, 90],
          [1, 120],
          [2, 80],
        ]),
      }),
    ).toEqual({ start: 1, end: 1 });

    expect(
      resolveTimelineMinimapIndexFromPointer({
        itemCount: 5,
        railTop: 100,
        railHeight: 100,
        pointerY: 150,
      }),
    ).toBe(2);

    expect(resolveTimelineMinimapHasPersistentGutter(1000, 800)).toBe(true);
    expect(resolveTimelineMinimapHitStripWidth(1000, 960)).toBe(8);
  });

  it("detects end state and work-group scroll anchors cleanly", () => {
    expect(
      resolveTimelineIsAtEnd({
        isAtEnd: false,
        contentLength: 500,
        scroll: 270,
        scrollLength: 200,
      }),
    ).toBe(true);
    expect(
      resolveTimelineIsAtEnd({ isAtEnd: true, contentLength: 500, scroll: 100, scrollLength: 200 }),
    ).toBe(false);

    const entries = [{ id: "a" }, { id: "b" }];
    expect(resolveWorkGroupScrollIndex(entries, { entryId: "b", offset: 12 })).toEqual({
      index: 1,
      viewOffset: -12,
    });
    expect(shouldFollowWorkGroupAppend(entries, [...entries, { id: "c" }], 24)).toBe(true);
    expect(shouldFollowWorkGroupAppend(entries, [...entries, { id: "c" }], 120)).toBe(false);
  });
});
