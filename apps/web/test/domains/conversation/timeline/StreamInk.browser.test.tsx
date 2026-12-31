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

import { useStreamInk, type StreamFrame } from "~/domains/conversation/timeline/live/useStreamInk";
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
  await advance(620);
  expect(ink()).toHaveLength(0);
  await screen.rerender(replies(text + "再来长段输出".repeat(40)));
  await advance(16);
  expect(
    ink().reduce((count, range) => count + range.endOffset - range.startOffset, 0),
  ).toBeGreaterThan(24);
  expect(ink().length).toBeLessThan(32);
  expect(CSS.highlights.has("ink-1")).toBe(true);
  await advance(240);
  expect(ink().length).toBeGreaterThan(0);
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

it("commits real conversation text once while optical ink progresses without rebuilding the completed paragraph or delaying settlement", async () => {
  using _timers = fakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
  const prefix = "已经稳定的第一段。\n\n";
  const target =
    prefix + "这是一段连续输出的真实文本，我们希望词语自然地出现，而不是整行突然跳出来。";
  await using screen = await render(replies(prefix), { router: false });
  const roots = [...screen.container.querySelectorAll(".chat-markdown")];
  const closed = roots.map((root) => root.querySelector("p"));
  const lengths: number[] = [];
  await screen.rerender(replies(target));
  for (const interval of [16, 32, 32, 32, 48]) {
    await advance(interval);
    lengths.push(roots[0]!.textContent!.length);
    expect(roots.every((root, index) => root.querySelector("p") === closed[index])).toBe(true);
  }
  expect(new Set(lengths).size).toBe(1);
  expect(ink().length).toBeGreaterThan(0);
  expect(roots.every((root) => root.textContent!.includes("而不是整行突然跳出来。"))).toBe(true);
  const final = target + " 结束。";
  await screen.rerender(replies(final, { terminal: true }));
  expect(roots.every((root) => root.textContent!.endsWith("结束。"))).toBe(true);
});

it("carries fresh ink across separate prose leaves and line breaks, without repainting the read paragraph", async () => {
  using _timers = fakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
  const read = "第一段已经读完。\n\n";
  await using screen = await render(replies(read), { router: false });
  const first = screen.container.querySelector(".chat-markdown p")!;
  const text = read + "像纸上的**落墨**，先浅后深。\n\n下一行也自然接续，不会闪一下。";
  await screen.rerender(replies(text));
  await advance(170);
  expect(
    ink().reduce((count, range) => count + range.endOffset - range.startOffset, 0),
  ).toBeGreaterThan(16);
  expect(ink().every((range) => !first.contains(range.startContainer))).toBe(true);
  const parents = new Set(ink().map((range) => range.startContainer.parentElement));
  expect(parents.size).toBeGreaterThan(3);
  expect(ink().some((range) => range.startContainer.parentElement?.matches("strong"))).toBe(true);
  const before = new Set([...CSS.highlights.keys()].filter((key) => key.startsWith("ink-")));
  await advance(180);
  const after = new Set([...CSS.highlights.keys()].filter((key) => key.startsWith("ink-")));
  expect([...after].some((key) => !before.has(key))).toBe(true);
  await advance(500);
  expect(ink()).toHaveLength(0);
});

function InkProbe({
  frame,
  first,
  second,
}: {
  frame: StreamFrame | null;
  first: string;
  second: string;
}) {
  const inkRef = useStreamInk(frame);
  return (
    <article ref={inkRef}>
      <p>{first}</p>
      {second && <p>{second}</p>}
    </article>
  );
}

it("preserves still-wet DOM ranges across packets and releases them when text is replaced", async () => {
  using _timers = fakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
  await using screen = await render(
    <InkProbe frame={{ text: "a", appended: 0 }} first="a" second="" />,
    { router: false },
  );
  await screen.rerender(<InkProbe frame={{ text: "a墨", appended: 1 }} first="a墨" second="" />);
  const band = ink()[0]!;
  expect(band).toBeDefined();
  expect(band.startContainer.textContent).toBe("a墨");
  await screen.rerender(
    <InkProbe frame={{ text: "a墨新", appended: 1 }} first="a墨" second="新" />,
  );
  expect(ink()).toContain(band);
  expect(ink().some((range) => range.startContainer.textContent === "新")).toBe(true);
  await screen.rerender(<InkProbe frame={{ text: "修订", appended: 0 }} first="修订" second="" />);
  expect(ink()).toHaveLength(0);
});
