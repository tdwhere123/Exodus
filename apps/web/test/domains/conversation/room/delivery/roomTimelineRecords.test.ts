import { sameRoomTimelineRecords } from "@exodus/client-runtime/conversation";
import {
  grantKey,
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  BindingId,
  BotId,
  ConversationId,
  NonNegativeInt,
  ProjectId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { selectRoomMessageDeliveries } from "~/domains/conversation/room/delivery/roomDeliverySource";
import {
  adaId,
  makeDelivery,
  makeInvitationState,
  makeRoomMember,
  makeRoomMessage,
  makeRoomState,
  message,
  roomId,
} from "./roomDeliveryFixtures";

const elsewhere = RoomId.make("another-room");

it("retains the Room snapshot across unrelated rows but publishes changes to this Room", () => {
  const state = makeRoomState();
  const otherBot = BotId.make("elsewhere");
  const otherConversation = ConversationId.make("another-conversation");
  const otherMessage = makeRoomMessage(9, { roomId: elsewhere });
  const otherBinding = BindingId.make("another-binding");
  const delivery = {
    ...makeDelivery(otherBot, "accepted"),
    roomId: elsewhere,
    messageId: otherMessage.messageId,
    bindingId: otherBinding,
  };
  const otherState: DomainProjectionState = {
    ...state,
    rooms: {
      ...state.rooms,
      [elsewhere]: {
        ...state.rooms[roomId]!,
        roomId: elsewhere,
        conversationId: otherConversation,
        coordinatorBotId: otherBot,
      },
    },
    bots: { ...state.bots, [otherBot]: { ...state.bots[adaId]!, botId: otherBot } },
    bindings: {
      ...state.bindings,
      [otherBinding]: {
        ...Object.values(state.bindings)[0]!,
        bindingId: otherBinding,
        conversationId: otherConversation,
        botId: otherBot,
      },
    },
    roomMembers: {
      ...state.roomMembers,
      [roomMemberKey(elsewhere, otherBot)]: { ...makeRoomMember(otherBot), roomId: elsewhere },
    },
    roomMessages: { ...state.roomMessages, [otherMessage.messageId]: otherMessage },
    recipientDeliveries: { [delivery.deliveryId]: delivery },
  };
  const registry = AtomRegistry.make();
  const source = Atom.make(state);
  const selected = Atom.make((get) => get(source)).pipe(
    Atom.withEquality<DomainProjectionState>((a, b) => sameRoomTimelineRecords(a, b, roomId)),
  );
  const unmount = registry.mount(selected);
  try {
    expect(registry.get(selected)).toBe(state);
    registry.set(source, otherState);
    expect(registry.get(selected)).toBe(state);
    expect(sameRoomTimelineRecords(otherState, state, roomId)).toBe(true);
    const edited = {
      ...otherState,
      roomMessages: {
        ...otherState.roomMessages,
        [message.messageId]: { ...message, bodyText: "updated" },
      },
    };
    registry.set(source, edited);
    expect(registry.get(selected)).toBe(edited);
    registry.set(source, { ...edited, roomMessages: {} });
    expect(registry.get(selected).roomMessages).toEqual({});
  } finally {
    unmount();
    registry.dispose();
  }
});

it("invalidates on membership, binding, receipt, displayed Bot and readiness changes", () => {
  const { state, receipt } = makeInvitationState();
  const changes: Partial<DomainProjectionState>[] = [
    { rooms: {} },
    {
      roomMembers: {
        ...state.roomMembers,
        [roomMemberKey(roomId, adaId)]: makeRoomMember(adaId, "removed"),
      },
    },
    { bots: { ...state.bots, [adaId]: { ...state.bots[adaId]!, name: "Renamed" } } },
    { bindings: {} },
    { currentBindings: {} },
    {
      recipientDeliveries: {
        [receipt.deliveryId]: { ...receipt, retryCount: NonNegativeInt.make(1) },
      },
    },
    { recipientDeliveries: {} },
    { replaying: true },
    { resync: { reason: "gap" } },
  ];
  for (const change of changes) {
    const next = { ...state, ...change };
    expect(sameRoomTimelineRecords(state, next, roomId)).toBe(false);
    expect(sameRoomTimelineRecords(next, state, roomId)).toBe(false);
  }
});

it("tracks a referenced parent across rooms without accepting a foreign invitation source", () => {
  const { state, invitation } = makeInvitationState();
  const foreign = {
    ...state,
    roomMessages: { ...state.roomMessages, [message.messageId]: { ...message, roomId: elsewhere } },
  };
  const missing = { ...foreign, roomMessages: { [invitation.messageId]: invitation } };
  expect(selectRoomMessageDeliveries(state, roomId, invitation.messageId)).toHaveLength(1);
  expect(selectRoomMessageDeliveries(foreign, roomId, invitation.messageId)).toEqual([]);
  expect(sameRoomTimelineRecords(state, foreign, roomId)).toBe(false);
  expect(sameRoomTimelineRecords(foreign, missing, roomId)).toBe(false);
  expect(sameRoomTimelineRecords(missing, foreign, roomId)).toBe(false);
});

it("observes revocation only for grants that govern this Room", () => {
  const state = makeRoomState();
  const projectId = ProjectId.make("room-project");
  const room = state.rooms[roomId]!;
  const grant = {
    botId: adaId,
    projectId,
    status: "active" as const,
    revision: room.revision,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  };
  const key = grantKey(adaId, projectId);
  const granted = {
    ...state,
    rooms: { [roomId]: { ...room, projectId } },
    grants: { [key]: grant },
  };
  expect(
    sameRoomTimelineRecords(
      granted,
      {
        ...granted,
        grants: {
          [key]: { ...grant, status: "revoked" },
        },
      },
      roomId,
    ),
  ).toBe(false);
  expect(sameRoomTimelineRecords(state, { ...state, grants: granted.grants }, roomId)).toBe(true);
});

it("keeps historical author names live after a Bot leaves the Room", () => {
  const state = makeRoomState();
  const reply = makeRoomMessage(2, { author: { kind: "bot", botId: adaId } });
  const history = {
    ...state,
    roomMembers: {},
    bindings: {},
    currentBindings: {},
    roomMessages: { [reply.messageId]: reply },
  };
  const renamed = { ...state.bots, [adaId]: { ...state.bots[adaId]!, name: "Ada II" } };
  expect(sameRoomTimelineRecords(history, { ...history, bots: renamed }, roomId)).toBe(false);
  const empty = { ...history, roomMessages: {} };
  expect(sameRoomTimelineRecords(empty, { ...empty, bots: renamed }, roomId)).toBe(true);
});
