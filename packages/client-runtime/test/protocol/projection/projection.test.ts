import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  IsoDateTime,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  Revision,
  RoomId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { BotModelReadiness } from "@exodus/contracts/bot";
import {
  selectBotReadiness,
  selectBotReadinessMap,
} from "@exodus/client-runtime/protocol/projection";
import {
  selectBotReadiness as selectBotReadinessFromModule,
  selectBotReadinessMap as selectBotReadinessMapFromModule,
  selectRoomQueuePointer,
} from "../../../src/protocol/projection/projection.ts";
import {
  currentBindingKey,
  grantKey,
  roomMemberKey,
  roomQueueVisibilityChanged,
} from "../../../src/protocol/projection/projectionBindings.ts";
import { emptyDomainProjectionState } from "../../../src/protocol/projection/projectionReducer.ts";

const decodeReadiness = Schema.decodeUnknownSync(BotModelReadiness);
const mina = BotId.make("bot-mina");
const nora = BotId.make("bot-nora");
const readyMina = decodeReadiness({
  botId: mina,
  status: "ready",
  model: {
    instanceId: ProviderInstanceId.make("pi-1"),
    model: "local/a",
    effort: "medium",
  },
  reason: null,
});
const unreadyNora = decodeReadiness({
  botId: nora,
  status: "unready",
  model: null,
  reason: "unconfigured",
});

describe("bot readiness selectors", () => {
  it("exposes the same bindings from the projection entrypoint and module", () => {
    expect(selectBotReadinessMap).toBe(selectBotReadinessMapFromModule);
    expect(selectBotReadiness).toBe(selectBotReadinessFromModule);
  });

  it("returns an empty map and missing readiness from an empty snapshot", () => {
    expect(selectBotReadinessMap(emptyDomainProjectionState)).toEqual({});
    expect(selectBotReadiness(emptyDomainProjectionState, mina)).toBeUndefined();
  });

  it("selects ready, unready, and missing bots from a populated map", () => {
    const state = {
      ...emptyDomainProjectionState,
      botReadiness: {
        [mina]: readyMina,
        [nora]: unreadyNora,
      },
    };

    expect(selectBotReadinessMap(state)).toEqual(state.botReadiness);
    expect(selectBotReadiness(state, mina)).toEqual(readyMina);
    expect(selectBotReadiness(state, nora)).toEqual(unreadyNora);
    expect(selectBotReadiness(state, BotId.make("bot-absent"))).toBeUndefined();
  });
});

describe("selectRoomQueuePointer", () => {
  it("ignores an invalidated room_member binding after work -> read grant downgrade so the room can re-bind", () => {
    const roomId = RoomId.make("room-1");
    const conversationId = ConversationId.make("conv-room-1");
    const projectId = ProjectId.make("proj-1");
    const bindingId = BindingId.make("room-member:1");
    const now = IsoDateTime.make("2026-12-23T05:00:00.000Z");
    const scope = {
      kind: "room_member" as const,
      roomId,
      botId: mina,
      scopeProjectId: projectId,
    };
    const base = {
      ...emptyDomainProjectionState,
      bots: {
        [mina]: {
          botId: mina,
          name: "Mina",
          avatar: null,
          identityColor: "#000000",
          defaultModel: null,
          deletionBarrierAt: null,
          isMain: false,
          lifecycle: "active" as const,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      rooms: {
        [roomId]: {
          roomId,
          conversationId,
          name: "Project Room",
          coordinatorBotId: mina,
          projectId,
          nextSeq: PositiveInt.make(1),
          revision: Revision.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      roomMembers: {
        [roomMemberKey(roomId, mina)]: {
          roomId,
          botId: mina,
          status: "active" as const,
          revision: Revision.make(1),
          joinedAt: now,
          removedAt: null,
          updatedAt: now,
        },
      },
      grants: {
        [grantKey(mina, projectId)]: {
          botId: mina,
          projectId,
          status: "active" as const,
          access: "read" as const,
          revision: Revision.make(3),
          createdAt: now,
          updatedAt: now,
        },
      },
      currentBindings: {
        [currentBindingKey(scope)]: {
          scope,
          bindingId,
          version: EntityVersion.make(1),
          updatedAt: now,
        },
      },
    };
    const validBinding = {
      bindingId,
      conversationId,
      botId: mina,
      kind: "room_member" as const,
      generation: PositiveInt.make(1),
      projectId,
      threadId: ThreadId.make("room-member:1"),
      status: "valid" as const,
      invalidationReason: null,
      version: EntityVersion.make(1),
      createdAt: now,
      updatedAt: now,
    };
    const validState = {
      ...base,
      bindings: {
        [bindingId]: validBinding,
      },
    };
    const downgradedState = {
      ...base,
      bindings: {
        [bindingId]: {
          ...validBinding,
          status: "invalidated" as const,
          invalidationReason: "grant_revoked",
          version: EntityVersion.make(2),
        },
      },
    };

    expect(selectRoomQueuePointer(validState, roomId, mina)?.bindingId).toBe(bindingId);
    expect(selectRoomQueuePointer(downgradedState, roomId, mina)).toBeUndefined();
    expect(roomQueueVisibilityChanged(validState, downgradedState)).toBe(true);
  });
});
