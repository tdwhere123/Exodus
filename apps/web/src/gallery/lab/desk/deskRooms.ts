import { ConversationId } from "@exodus/contracts/protocol/identity";
import { useRef, useState } from "react";
import type { RoomMember } from "~/domains/conversation/room/roomTypes";
import { createViewRef } from "~/space/spaceLayout";
import type { useSpecimenDirectory } from "../../specimen/conversation/useSpecimenDirectory";
import { pick, type SpecimenLocale } from "../../specimen/i18n/localizedCopy";
import { LabClock } from "../labClock";
import { buildStreamSchedule } from "../streaming/streamingScript";

type Directory = ReturnType<typeof useSpecimenDirectory>;
function roomView(id: string) {
  const resource = {
    kind: "conversation",
    conversationId: ConversationId.make("lab:room:" + id),
    presentation: "timeline",
  } as const;
  return { resource, ref: createViewRef(resource) };
}

const sampleReplies = [
  {
    zh: "我想先留一段安静的时间读书。二十分钟就好，读完各自选一句话。",
    en: "I’d start with twenty quiet minutes of reading, then pick one sentence each.",
  },
  {
    zh: "我会带上相机。散步时找一个和书里相似的场景，回来把照片夹在那一页。",
    en: "I’ll bring a camera. We could photograph a scene from the book on our walk and tuck the photo into that page.",
  },
  {
    zh: "那就周六上午十点在湖边见。先读二十分钟，再带着选好的句子去散步，回来时用一张照片交换一句话。",
    en: "Let’s meet by the lake at ten on Saturday. We’ll read for twenty minutes, take our favorite lines for a walk, then trade a photo for a sentence.",
  },
];

// A local replay captures only the recipients picked for this send, in publication order.
function roomTurn(
  requestId: string,
  text: string,
  recipients: RoomMember[],
  locale: SpecimenLocale,
  replyOffset: number,
) {
  // Stagger only the local replay. Let the next voice enter near the previous final phrase.
  let firstTokenMs = 740;
  const replies = recipients.map((member, index) => {
    const body = pick(sampleReplies[(replyOffset + index) % sampleReplies.length]!, locale);
    const { times, ends } = buildStreamSchedule(body, index + 1, 0);
    const arrivals = times.map((time) => firstTokenMs + time * 2.5);
    const durationMs = arrivals.at(-1)!;
    firstTokenMs = Math.max(firstTokenMs + 850, durationMs - 150);
    return { member, body, schedule: { times: arrivals, ends, durationMs } };
  });
  const durationMs = Math.max(...replies.map((r) => r.schedule.durationMs));
  return { requestId, text, replies, clock: new LabClock({ durationMs, playing: true }) };
}

export function useDeskRooms(directory: Directory, locale: SpecimenLocale) {
  const [history, setHistory] = useState<Record<string, ReturnType<typeof roomTurn>[]>>({});
  // The workspace asks its original manifest for a title before the next render.
  const titles = useRef(
    new Map(
      directory.rooms.map((room) => [roomView(room.id).resource.conversationId, room.displayName]),
    ),
  );
  const views = directory.rooms.map((room) => {
    const turns = history[room.id] ?? [];
    return {
      ...room,
      ...roomView(room.id),
      turns,
      latestMessagePreview: turns.at(-1)?.text ?? null,
    };
  });
  return {
    views,
    title: (id: ConversationId) => titles.current.get(id),
    create(draft: Parameters<Directory["createRoom"]>[0]) {
      const view = roomView(directory.createRoom(draft));
      titles.current.set(view.resource.conversationId, draft.name);
      return view;
    },
    send(id: string, requestId: string, text: string, recipients: RoomMember[]) {
      const replyOffset = history[id]?.reduce((count, turn) => count + turn.replies.length, 0) ?? 0;
      const turn = roomTurn(requestId, text, recipients, locale, replyOffset);
      setHistory((current) => ({ ...current, [id]: [...(current[id] ?? []), turn] }));
    },
  };
}
export type DeskRooms = ReturnType<typeof useDeskRooms>;
export type DeskRoom = DeskRooms["views"][number];
