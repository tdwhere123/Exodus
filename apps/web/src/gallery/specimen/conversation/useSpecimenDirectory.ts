import { getNeighborAvatarById, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { pick } from "../i18n/localizedCopy";
import { useRef, useState } from "react";
import type {
  BotContact,
  ContactOpticalCenter,
  RoomContact,
} from "~/domains/relations/contacts/contactsTypes";
import type {
  BotConfigModalProps,
  CreateBotModalProps,
  CreateRoomModalProps,
  PersonaDocumentKind,
} from "~/domains/relations/bot-config/botConfigTypes";

import { INITIAL_SPECIMEN_MODELS } from "../composer/modelCatalog";
import type { SpecimenLocale } from "../i18n/localizedCopy";

const originalBots = ["mira", "ren", "xi", "ellis"] as const;
const idle = {
  blockingReason: null,
  unreadCount: null,
  latestMessagePreview: null,
  running: false,
};
type Revision = { id: string; body: { zh: string; en: string } };
interface BotProfile {
  name: string;
  avatarId: NeighborAvatarId | null;
  portraitSrc: string;
  opticalCenter: ContactOpticalCenter | null;
  modelId: string | null;
  effortId: string | null;
  archived: boolean;
  grants: Record<string, boolean>;
  skills: Record<string, boolean>;
  documents: Record<PersonaDocumentKind, Revision[]>;
}
interface RoomDefinition {
  id: string;
  name: string;
  memberIds: string[];
  coordinatorId: string | null;
  projectId: string | null;
}
function profile(
  name: string,
  avatarId: NeighborAvatarId | null,
  portraitSrc: string,
  opticalCenter: ContactOpticalCenter | null = null,
  fresh = false,
): BotProfile {
  return {
    name,
    avatarId,
    portraitSrc,
    opticalCenter,
    modelId: avatarId === "mira" ? "openai/gpt-6.2-astra" : INITIAL_SPECIMEN_MODELS[0]!.slug,
    effortId: "medium",
    archived: false,
    grants: {},
    skills: { reading: true, review: true },
    documents: {
      self_agreement: fresh
        ? []
        : [
            { id: "1", body: { zh: "先弄清问题。", en: "Clarify the question first." } },
            {
              id: "2",
              body: {
                zh: "先弄清问题，再给出依据。",
                en: "Clarify the question, then show the evidence.",
              },
            },
          ],
      self_habits: [
        {
          id: "1",
          body: { zh: "一扇窗向两边敞开。", en: "A window opens both ways." },
        },
      ],
    },
  };
}
export function useSpecimenDirectory(locale: SpecimenLocale) {
  const sequence = useRef(0);
  const [activeId, select] = useState("mira");
  const [profiles, setProfiles] = useState<Record<string, BotProfile>>(() =>
    Object.fromEntries(
      originalBots.map((id) => {
        const avatar = getNeighborAvatarById(id)!;
        return [
          id,
          {
            ...profile(avatar.displayName, id, avatar.headshot.src, avatar.headshot.opticalCenter),
            grants: { exodus: id === "mira" },
          },
        ];
      }),
    ),
  );
  const [roomDefinitions, setRooms] = useState<RoomDefinition[]>([
    {
      id: "review",
      name: "",
      memberIds: ["mira", "ren", "xi"],
      coordinatorId: "mira",
      projectId: "exodus",
    },
  ]);
  const [modal, setModal] = useState<
    | { kind: "bot" | "room" }
    | { kind: "room-config"; id: string }
    | { kind: "config"; id: string; section: BotConfigModalProps["initialSection"] }
    | null
  >(null);
  const [read, setRead] = useState<string[]>([]);
  const bots: BotContact[] = Object.entries(profiles).map(([id, p]) => ({
    ...idle,
    id,
    displayName: p.name,
    portraitSrc: p.portraitSrc,
    ...(p.opticalCenter ? { opticalCenter: p.opticalCenter } : {}),
    bio: "",
    chatting: id === "mira",
    lifecycle: p.archived ? "archived" : p.modelId ? "ready" : "unready",
    blockingReason:
      id === "ren" && !p.grants.exodus
        ? pick({ zh: "需确认项目准入", en: "Project access needs confirmation" }, locale)
        : null,
    unreadCount: id === "xi" && !read.includes(id) ? 2 : null,
    latestMessagePreview:
      id === "xi"
        ? pick(
            { zh: "雨停以后，再读一遍这封信。", en: "Read the letter again after the rain." },
            locale,
          )
        : null,
    running: id === "ellis",
    runningPreview: pick({ zh: "正在核对书目", en: "Checking the bibliography" }, locale),
  }));
  const rooms: (RoomContact & { projectId: string | null })[] = roomDefinitions.map((room) => ({
    ...idle,
    ...room,
    displayName: room.name || pick({ zh: "架构评审室", en: "Architecture Review" }, locale),
    members: room.memberIds.flatMap((id) => bots.filter((bot) => bot.id === id)),
    coordinatorId: room.coordinatorId,
  }));
  function patch(id: string, changes: Partial<BotProfile>) {
    setProfiles((current) => ({ ...current, [id]: { ...current[id]!, ...changes } }));
  }
  function selectContact(id: string) {
    select(id);
    setRead((current) => (current.includes(id) ? current : [...current, id]));
  }
  function configure(id: string, section: BotConfigModalProps["initialSection"] = "general") {
    setModal({ kind: "config", id, section });
  }
  function createBot(draft: Parameters<CreateBotModalProps["onCreate"]>[0], portraitSrc: string) {
    const id = String(++sequence.current);
    const avatar =
      draft.portrait.kind === "neighbor" ? getNeighborAvatarById(draft.portrait.id) : undefined;
    setProfiles((current) => ({
      ...current,
      [id]: {
        ...profile(
          draft.name,
          draft.portrait.kind === "neighbor" ? draft.portrait.id : null,
          portraitSrc,
          avatar?.headshot.opticalCenter ?? null,
          true,
        ),
        modelId: draft.modelId,
      },
    }));
    setModal(null);
    return id;
  }
  function createRoom(draft: Parameters<CreateRoomModalProps["onCreate"]>[0]) {
    const id = String(++sequence.current);
    setRooms((current) => [...current, { ...draft, id }]);
    setModal(null);
    return id;
  }
  function deleteBot(id: string) {
    setProfiles((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)),
    );
    setRooms((current) =>
      current.map((room) => {
        const nextMembers = room.memberIds.filter((key) => key !== id);
        return {
          ...room,
          memberIds: nextMembers,
          coordinatorId: room.coordinatorId === id ? (nextMembers[0] ?? null) : room.coordinatorId,
        };
      }),
    );
    if (activeId === id) select(rooms[0]!.id);
    setModal(null);
  }
  function updateRoom(
    id: string,
    changes: { coordinatorId?: string | null; projectId?: string | null },
  ) {
    setRooms((current) => current.map((room) => (room.id === id ? { ...room, ...changes } : room)));
  }
  function addRoomMember(roomId: string, botId: string) {
    setRooms((current) =>
      current.map((room) =>
        room.id !== roomId || room.memberIds.includes(botId)
          ? room
          : { ...room, memberIds: [...room.memberIds, botId] },
      ),
    );
  }
  function removeRoomMember(roomId: string, botId: string) {
    setRooms((current) =>
      current.map((room) => {
        if (room.id !== roomId || room.memberIds.length <= 1) return room;
        const nextMemberIds = room.memberIds.filter((key) => key !== botId);
        if (nextMemberIds.length === room.memberIds.length) return room;
        return {
          ...room,
          memberIds: nextMemberIds,
          coordinatorId:
            room.coordinatorId === botId ? (nextMemberIds[0] ?? null) : room.coordinatorId,
        };
      }),
    );
  }
  function setRoomCoordinator(roomId: string, botId: string | null) {
    setRooms((current) =>
      current.map((room) =>
        room.id === roomId
          ? {
              ...room,
              coordinatorId: botId && room.memberIds.includes(botId) ? botId : null,
            }
          : room,
      ),
    );
  }
  function revise(id: string, kind: PersonaDocumentKind, expected: string, reset: boolean) {
    setProfiles((current) => {
      const bot = current[id]!,
        history = bot.documents[kind];
      if (history.at(-1)?.id !== expected) return current;
      const source = reset ? { zh: "", en: "" } : history.at(-2)?.body;
      if (!source) return current;
      return {
        ...current,
        [id]: {
          ...bot,
          documents: {
            ...bot.documents,
            [kind]: [...history, { id: String(Number(expected) + 1), body: source }],
          },
        },
      };
    });
  }
  return {
    activeId,
    bots,
    rooms,
    bot: bots.find((b) => b.id === activeId),
    room: rooms.find((r) => r.id === activeId),
    profiles,
    patch,
    selectContact,
    modal,
    setModal,
    configure,
    createBot,
    createRoom,
    updateRoom,
    addRoomMember,
    removeRoomMember,
    setRoomCoordinator,
    deleteBot,
    revise,
  };
}
