import type { BotId, RoomId } from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  RoomClearMemberQueueCommand,
  RoomClearMemberQueueResult,
  RoomResumeMemberQueueCommand,
  RoomResumeMemberQueuePayload,
  RoomResumeMemberQueueResult,
} from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { BindingExecution } from "../../../execution/kernel/BindingExecution.ts";
import { CommandAdmission } from "../../../execution/binding/CommandAdmission.ts";
import { admitNativeBindingControl } from "../../../execution/binding/nativeBindingControl.ts";
import {
  invalidRoomTarget,
  readActiveRoomBotIds,
  readCurrentRoomMemberBinding,
  resolveRoomMemberProjectScope,
} from "../admission/roomMemberBindings.ts";
import { readRoomByIdInTx } from "../crud/roomStore.ts";

export type RoomMemberQueueCommandTag =
  | typeof RoomResumeMemberQueueCommand
  | typeof RoomClearMemberQueueCommand;

const decodeResumeResult = Schema.decodeUnknownEffect(RoomResumeMemberQueueResult);
const decodeClearResult = Schema.decodeUnknownEffect(RoomClearMemberQueueResult);
const decodeQueuePayload = Schema.decodeUnknownEffect(RoomResumeMemberQueuePayload);

const resolveRoomMemberQueueTarget = Effect.fn("RoomMemberQueueControl.resolveTarget")(function* (
  roomId: RoomId,
  botId: BotId,
) {
  const room = yield* readRoomByIdInTx(roomId).pipe(
    Effect.mapError((error) => (error._tag === "SqlError" ? error : invalidRoomTarget)),
  );
  if (room === undefined || !(yield* readActiveRoomBotIds(room)).has(botId)) {
    return yield* Effect.fail(invalidRoomTarget);
  }
  const scopeProjectId = yield* resolveRoomMemberProjectScope(botId, room.projectId);
  const target = yield* readCurrentRoomMemberBinding(room.conversationId, botId, scopeProjectId);
  if (target === undefined) {
    if (room.projectId !== null && scopeProjectId === null) {
      const revokedBinding = yield* readCurrentRoomMemberBinding(
        room.conversationId,
        botId,
        room.projectId,
      );
      if (
        revokedBinding?.status === "invalidated" &&
        revokedBinding.invalidationReason === "grant_revoked"
      ) {
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      }
    }
    return yield* Effect.fail(invalidRoomTarget);
  }
  if (target.status !== "valid") {
    return yield* Effect.fail(invalidRoomTarget);
  }
  return { botId, bindingId: target.bindingId, threadId: target.threadId };
});

export const dispatchRoomMemberQueueControl = Effect.fn("RoomMemberQueueControl.dispatch")(
  function* (envelope: CommandEnvelope<RoomMemberQueueCommandTag>) {
    const threads = Option.getOrUndefined(yield* Effect.serviceOption(BindingExecution));
    if (threads === undefined) {
      return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
    }
    const deps = {
      sql: yield* SqlClient.SqlClient,
      threads,
      admission: yield* CommandAdmission,
    };
    const { roomId, botId, expectedPauseVersion } = yield* decodeQueuePayload(
      envelope.payload,
    ).pipe(Effect.mapError(() => invalidRoomTarget));
    const scope = { roomId };
    const readTarget = resolveRoomMemberQueueTarget(roomId, botId);
    if (envelope.command === RoomResumeMemberQueueCommand) {
      return yield* admitNativeBindingControl(
        deps,
        envelope,
        readTarget,
        (threadId, commandId) => ({
          type: "queue.resume",
          threadId,
          commandId,
          expectedPauseVersion,
        }),
        decodeResumeResult,
        scope,
      );
    }
    return yield* admitNativeBindingControl(
      deps,
      envelope,
      readTarget,
      (threadId, commandId) => ({
        type: "queue.clear",
        threadId,
        commandId,
        expectedPauseVersion,
      }),
      decodeClearResult,
      scope,
    );
  },
);
