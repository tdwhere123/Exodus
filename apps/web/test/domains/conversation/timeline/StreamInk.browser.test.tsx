import { RoomMessage } from "@exodus/contracts/conversation";
import {
  BotId,
  PositiveInt,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { MotionConfig } from "motion/react";
import { expect, it, vi } from "vite-plus/test";

import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import { act, fakeTimers, render } from "../../../render";
import { createdAt, firstBinding, timelineItem } from "./timeline.test-fixtures";

function replies(text: string, { terminal = false, visible = true, reduced = false } = {}) {
  const item = timelineItem("assistant", 1, firstBinding, {
    text,
    streaming: !terminal,
    status: terminal ? "completed" : "running",
  });
  const message: RoomMessage = {
    messageId: RoomMessage.fields.messageId.make("room-message"),
    roomId: RoomId.make("room"),
    seq: PositiveInt.make(1),
    author: { kind: "bot", botId: BotId.make("writer") },
    sourceId: SourceId.make("room-source"),
    revision: Revision.make(1),
    publicationStatus: terminal ? "interrupted" : "publishing",
    replyToMessageId: null,
    mentions: [],
    bodyText: text,
    nativeSource: null,
    createdAt,
    updatedAt: createdAt,
  };
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <MotionConfig reducedMotion={reduced ? "always" : "never"}>
        <TimelineRow
          row={{ kind: "item", key: "assistant", item }}
          visible={visible}
          environmentId={null}
          onOpenAnchor={vi.fn()}
        />
        <TimelineRow
          row={{ kind: "room", key: "room", message }}
          visible={visible}
          environmentId={null}
          onOpenAnchor={vi.fn()}
        />
      </MotionConfig>
    </GTProvider>
  );
}

function ink() {
  return [...CSS.highlights].flatMap(([name, highlight]) =>
    name.startsWith("ink-") ? [...highlight] : [],
  );
}

async function advance(ms: number) {
  await act(() => {
    vi.advanceTimersByTime(ms);
  });
}

it("tints only appended prose in both timelines and dries during a pause without changing markup", async () => {
  using _timers = fakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
  const prefix = "已经读过的文字";
  await using screen = await render(replies(prefix), { router: false });
  expect(ink()).toHaveLength(0);
  const text = prefix + "落墨";
  await screen.rerender(replies(text));
  await advance(16);
  const paragraphs = [...screen.container.querySelectorAll(".chat-markdown p")];
  expect(paragraphs).toHaveLength(2);
  for (const paragraph of paragraphs) {
    expect(paragraph.textContent).toBe(text);
    expect(paragraph.childNodes).toHaveLength(1);
    const ranges = ink().filter((range) => range.startContainer === paragraph.firstChild);
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.every((range) => range.startOffset >= prefix.length)).toBe(true);
  }
  await advance(500);
  expect(ink()).toHaveLength(0);
  await screen.rerender(replies(text + "再来长段输出".repeat(40)));
  await advance(16);
  expect(ink().length).toBeGreaterThan(0);
  expect(CSS.highlights.has("ink-6")).toBe(true);
  await screen.rerender(replies(text + "停止", { terminal: true }));
  expect(ink()).toHaveLength(0);
  for (const paragraph of paragraphs) expect(paragraph.textContent).toBe(text + "停止");
});

it("does not replay parked updates or tint code, reduced motion and detached messages", async () => {
  using _timers = fakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
  await using screen = await render(replies("正文"), { router: false });
  await screen.rerender(replies("正文正在输出", { visible: false }));
  await screen.rerender(replies("正文正在输出。"));
  await advance(16);
  expect(ink()).toHaveLength(0);
  await screen.rerender(replies("正文正在输出。继续"));
  await advance(16);
  expect(ink().length).toBeGreaterThan(0);
  await screen.rerender(replies("完整文本", { reduced: true }));
  expect(ink()).toHaveLength(0);
  expect(screen.container.querySelector(".chat-markdown")?.textContent).toBe("完整文本");
  await screen.rerender(replies("    code"));
  await screen.rerender(replies("    code++"));
  await advance(16);
  expect(screen.container.querySelector("pre")).not.toBeNull();
  expect(ink()).toHaveLength(0);
  await screen.rerender(replies("新段"));
  await screen.rerender(replies("新段落"));
  await advance(16);
  expect(ink().length).toBeGreaterThan(0);
  await screen.unmount();
  expect(ink()).toHaveLength(0);
});
