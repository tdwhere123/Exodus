import type { MessageId, RoomMessage } from "@exodus/contracts/conversation";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { InlineButton } from "~/ui/primitives/button";
import { useEffect, useEffectEvent, useState } from "react";

interface Reading {
  readonly tail: number;
  readonly empty: readonly MessageId[];
  readonly held: readonly MessageId[];
  readonly revealing: MessageId | null;
  readonly duration?: number;
}

function readable(message: RoomMessage) {
  return (
    message.author.kind === "bot" &&
    message.nativeSource?.runId != null &&
    message.replyToMessageId !== null &&
    message.bodyText.trim() !== "" &&
    (message.publicationStatus === "publishing" || message.publicationStatus === "committed")
  );
}

// Only buffer siblings of the latest user turn. Mounted history and edits
// enter fully visible. Keep identities here, never copies of prose.
function advanceReading(
  previous: Reading,
  messages: readonly RoomMessage[],
  enabled: boolean,
  atEnd: boolean,
) {
  const tail = messages.at(-1)?.seq ?? 0;
  if (
    !enabled ||
    (!atEnd && !previous.held.length && !previous.empty.length) ||
    tail < previous.tail ||
    !previous.tail
  ) {
    return previous.tail === tail && !previous.held.length && !previous.empty.length
      ? previous
      : { tail, empty: [], held: [], revealing: null };
  }
  if (tail === previous.tail && !previous.held.length && !previous.empty.length) return previous;
  const parent = messages.findLast((m) => m.author.kind === "user")?.messageId;
  const empty: MessageId[] = [];
  const held = previous.held.filter((id) =>
    messages.some((m) => m.messageId === id && m.replyToMessageId === parent && readable(m)),
  );
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.messageId === parent) break;
    if (message.seq <= previous.tail && !previous.empty.includes(message.messageId)) continue;
    if (message.replyToMessageId !== parent) continue;
    if (
      message.author.kind === "bot" &&
      message.nativeSource?.runId != null &&
      message.publicationStatus === "publishing" &&
      !message.bodyText.trim()
    ) {
      empty.push(message.messageId);
      continue;
    }
    if (!readable(message) || message.author.kind !== "bot") continue;
    const author = message.author.botId;
    if (
      messages.some(
        (other) =>
          other.seq < message.seq &&
          other.replyToMessageId === message.replyToMessageId &&
          other.author.kind === "bot" &&
          other.author.botId !== author &&
          readable(other),
      )
    )
      held.push(message.messageId);
  }
  if (
    tail === previous.tail &&
    held.length === previous.held.length &&
    empty.length === previous.empty.length
  )
    return previous;
  held.sort(
    (a, b) =>
      messages.find((m) => m.messageId === a)!.seq - messages.find((m) => m.messageId === b)!.seq,
  );
  return {
    ...previous,
    tail,
    empty,
    held,
    revealing: previous.revealing === held[0] ? previous.revealing : null,
  };
}

export function useRoomReading(messages: readonly RoomMessage[], enabled: boolean, atEnd: boolean) {
  const [reading, setReading] = useState<Reading>(() => ({
    tail: messages.at(-1)?.seq ?? 0,
    empty: [],
    held: [],
    revealing: null,
  }));
  const current = advanceReading(reading, messages, enabled, atEnd);
  if (current !== reading) setReading(current);
  const { held, revealing } = current;
  const head = held.length ? messages.find((m) => m.messageId === held[0]) : undefined;
  const previous =
    head &&
    messages.findLast(
      (m) => m.seq < head.seq && m.replyToMessageId === head.replyToMessageId && readable(m),
    );
  const waiting =
    previous?.publicationStatus === "publishing" && !/\n\s*\n/.test(previous.bodyText);
  const id = head?.messageId;
  const duration = revealing ? (current.duration ?? 0) : 0;
  const handoff = useEffectEvent(() => {
    if (!head) return;
    const duration = head.publicationStatus === "committed" ? roomInkDuration(head.bodyText) : 0;
    setReading((state) => {
      if (state.held[0] !== head.messageId) return state;
      if (!state.revealing && duration) return { ...state, revealing: head.messageId, duration };
      return { ...state, held: state.held.slice(1), revealing: null };
    });
  });
  const waitMs = !revealing && waiting ? 1800 : 520;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the handoff deadline belongs to the mounted timeline, independent of stream chunk frequency
  useEffect(() => {
    if (!id) return;
    const timer = setTimeout(handoff, revealing ? duration : waitMs);
    return () => clearTimeout(timer);
  }, [id, revealing, duration, waitMs]);
  function showNow(messageId?: MessageId) {
    setReading((state) =>
      !state.held.length && !state.empty.length
        ? state
        : {
            ...state,
            empty: messageId ? state.empty : [],
            held: messageId ? state.held.filter((id) => id !== messageId) : [],
            revealing: messageId && state.revealing !== messageId ? state.revealing : null,
          },
    );
  }
  const displayed =
    current.empty.length || held.length
      ? messages.filter(
          (m) =>
            !current.empty.includes(m.messageId) &&
            (m.messageId === revealing || !held.includes(m.messageId)),
        )
      : messages;
  const ink = revealing ? { messageId: revealing, duration } : undefined;
  const pending = held.length ? messages.filter((m) => held.includes(m.messageId)) : [];
  return { ink, showNow, displayed, pending };
}

export function RoomReadNow({
  reading,
  resolveName,
}: {
  readonly reading: ReturnType<typeof useRoomReading>;
  readonly resolveName: ((botId: BotId) => string | undefined) | undefined;
}) {
  const gt = useGT();
  if (!reading.pending.length) return null;
  return (
    <div data-slot="room-read-now">
      {reading.pending.map(
        ({ author, messageId }) =>
          author.kind === "bot" && (
            <InlineButton key={messageId} onClick={() => reading.showNow(messageId)}>
              {gt("Read {name}’s reply now", { name: resolveName?.(author.botId) ?? author.botId })}
            </InlineButton>
          ),
      )}
    </div>
  );
}

export const roomFadeMs = 540;

function roomInkDuration(text: string) {
  // Leave formatted content and interactive Markdown immediately usable.
  if (/[`*_~<>[\]#]|^[-+]|^\d+\.|https?:|^ {4}/m.test(text)) return 0;
  if (text.length > 240) return roomFadeMs;
  return Math.min(
    4800,
    900 +
      text.length * 38 +
      (text.match(/[。！？.!?]/g)?.length ?? 0) * 130 +
      (text.match(/\n\n/g)?.length ?? 0) * 260,
  );
}
