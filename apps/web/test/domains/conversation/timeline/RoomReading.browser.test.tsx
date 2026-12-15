import type { RoomMessage } from "@exodus/contracts/conversation";
import { expect, it, vi } from "vite-plus/test";
import { useRoomReading } from "~/domains/conversation/timeline/live/useRoomReading";
import { act, fakeTimers, render } from "../../../render";
import {
  adaId,
  linId,
  makeRoomMessage,
  makeRun,
  message,
} from "../room/delivery/roomDeliveryFixtures";

function reply(seq: number, botId: typeof adaId, bodyText: string) {
  const run = makeRun(botId);
  return makeRoomMessage(seq, {
    author: { kind: "bot", botId },
    nativeSource: { threadId: run.threadId, runId: run.id, messageId: null },
    replyToMessageId: message.messageId,
    bodyText,
  });
}

const first = reply(2, adaId, "第一段");
const next = reply(3, linId, "一。二。三。四。五六");

function scene(messages: readonly RoomMessage[], enabled = true, atEnd = true) {
  return <Reading messages={messages} enabled={enabled} atEnd={atEnd} />;
}

function Reading({
  messages,
  enabled,
  atEnd,
}: {
  messages: readonly RoomMessage[];
  enabled: boolean;
  atEnd: boolean;
}) {
  const reading = useRoomReading(messages, enabled, atEnd);
  return reading.pending.map(({ messageId: id }) => (
    <button key={id} onClick={() => reading.showNow(id)}>
      {reading.ink?.messageId === id ? "revealing" : "waiting"}
    </button>
  ));
}

async function tick(ms: number) {
  await act(() => {
    vi.advanceTimersByTime(ms);
  });
}

it("hands off after the empty first packet gains text, even with identical wait and reveal durations", async () => {
  using _timers = fakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const rows = [message, { ...first, publicationStatus: "publishing" as const }];
  await using screen = await render(scene(rows), { router: false });
  await screen.rerender(
    scene([...rows, { ...next, publicationStatus: "publishing", bodyText: "" }]),
  );
  expect(screen.container.textContent).toBe("");
  await screen.rerender(scene([...rows, next]));
  await screen.rerender(scene([...rows, next], true, false));
  expect(screen.container.textContent).toBe("waiting");
  await tick(1800);
  expect(screen.container.textContent).toBe("revealing");
  await tick(1800);
  expect(screen.container.textContent).toBe("");
});

it("does not replay history, a skipped reply, a different turn or a motion opt-out", async () => {
  const rows = [message, first, next];
  await using screen = await render(scene(rows), { router: false });
  expect(screen.container.textContent).toBe("");
  await screen.rerender(scene([message, first]));
  await screen.rerender(scene(rows));
  await act(() => screen.container.querySelector("button")!.click());
  await screen.rerender(scene(rows));
  expect(screen.container.textContent).toBe("");
  await screen.rerender(scene([...rows, makeRoomMessage(4), reply(5, linId, "迟到")]));
  expect(screen.container.textContent).toBe("");
  await screen.rerender(scene([message, first]));
  await screen.rerender(scene(rows, false));
  await screen.rerender(scene(rows));
  expect(screen.container.textContent).toBe("");
});

it("ends the read hold with the short fade for long prose and cancels on interruption", async () => {
  using _timers = fakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const rows = [message, first];
  await using screen = await render(scene(rows), { router: false });
  await screen.rerender(scene([...rows, { ...next, bodyText: "茶".repeat(300) }]));
  await tick(520);
  expect(screen.container.textContent).toBe("revealing");
  await tick(540);
  expect(screen.container.textContent).toBe("");
  await screen.rerender(scene(rows));
  await screen.rerender(scene([...rows, next]));
  await screen.rerender(scene([...rows, { ...next, publicationStatus: "interrupted" }]));
  expect(screen.container.textContent).toBe("");
});
