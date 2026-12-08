import { expect, it } from "vite-plus/test";

import { visibleTimelineRows } from "~/domains/conversation/timeline/viewport/visibleTimelineRows";
import { timelineItem } from "./timeline.test-fixtures";

it("uses visible grouped boundaries, regardless of token order", () => {
  expect(
    visibleTimelineRows([
      { item: { kind: "item", key: "last", item: timelineItem("last", 23) } },
      {
        item: {
          kind: "trace",
          key: "trace",
          items: [timelineItem("trace-start", 12), timelineItem("trace-end", 19)],
        },
      },
      { item: { kind: "unread", key: "unread" } },
    ]),
  ).toEqual({ start: 12, end: 23 });
});

it("does not invent a visible display order for markers or empty groups", () => {
  expect(visibleTimelineRows([])).toBe(null);
  expect(
    visibleTimelineRows([
      { item: { kind: "unread", key: "unread" } },
      { item: { kind: "trace", key: "trace", items: [] } },
    ]),
  ).toBe(null);
});
