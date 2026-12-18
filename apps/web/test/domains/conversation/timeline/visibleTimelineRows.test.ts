import { expect, it } from "vite-plus/test";

import {
  timelineRowType,
  visibleTimelineRows,
} from "~/domains/conversation/timeline/viewport/visibleTimelineRows";
import { timelineItem } from "./timeline.test-fixtures";

it("keeps learned heights separate for user messages, assistant messages, traces and unread markers", () => {
  const user = timelineItem("user", 1, undefined, { type: "user_message" });
  const assistant = timelineItem("assistant", 2);
  expect([
    timelineRowType({ kind: "item", key: "user", item: user }),
    timelineRowType({ kind: "item", key: "assistant", item: assistant }),
    timelineRowType({ kind: "trace", key: "trace", items: [user, assistant] }),
    timelineRowType({ kind: "unread", key: "unread" }),
  ]).toEqual(["user_message", "assistant_message", "trace", "unread"]);
  expect(timelineRowType({ kind: "item", key: "other", item: timelineItem("other", 3) })).toBe(
    "assistant_message",
  );
});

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
