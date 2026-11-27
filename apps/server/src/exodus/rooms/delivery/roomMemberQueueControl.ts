import {
  type BotId,
  type CommandEnvelope,
  type ExecutionBindingProjection,
  RoomClearMemberQueueCommand,
  RoomClearMemberQueueResult,
  type RoomId,
  RoomResumeMemberQueueCommand,
  RoomResumeMemberQueuePayload,
  RoomResumeMemberQueueResult,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../../../orchestration-v2/threads/ThreadManagementService.ts";
import { CommandAdmission } from "../../admission/CommandAdmission.ts";
import { admitNativeBindingControl } from "../../admission/nativeBindingControl.ts";
import { hasActiveProjectGrantInTx } from "../../main/mainStore.ts";
import { invalidRoomTarget, readActiveRoomBotIds } from "../admission/roomMemberBindings.ts";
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
    Effect.mapError((error) => error._tag === "SqlError" ? error : invalidRoomTarget),
  );
  if (room === undefined || !(yield* readActiveRoomBotIds(room)).has(botId)) {
    return yield* Effect.fail(invalidRoomTarget);
  }
  if (room.projectId !== null && !(yield* hasActiveProjectGrantInTx(botId, room.projectId))) {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  const sql = yield* SqlClient.SqlClient;
  const bindings = yield* sql<
    Pick<ExecutionBindingProjection, "bindingId" | "threadId" | "projectId" | "status">
  >`
    SELECT b.binding_id AS bindingId, b.thread_id AS threadId, b.project_id AS projectId, b.status
    FROM exodus_current_bindings AS pointer
    JOIN exodus_execution_bindings AS b ON b.binding_id = pointer.binding_id
    WHERE pointer.conversation_id = ${room.conversationId} AND pointer.bot_id = ${botId}
      AND pointer.binding_kind = 'room_member'
  `;
  const target =
    bindings.find((binding) => binding.projectId === room.projectId) ??
    (bindings.length === 1 ? bindings[0] : undefined);
  if (target === undefined) return yield* Effect.fail(invalidRoomTarget);
  if (
    target.projectId !== null &&
    target.projectId !== room.projectId &&
    !(yield* hasActiveProjectGrantInTx(botId, target.projectId))
  ) {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  if (target.status !== "valid") {
    return yield* Effect.fail(invalidRoomTarget);
  }
  return { botId, bindingId: target.bindingId, threadId: target.threadId };
});

export const dispatchRoomMemberQueueControl = Effect.fn("RoomMemberQueueControl.dispatch")(
  function* (envelope: CommandEnvelope<RoomMemberQueueCommandTag>) {
    const deps = {
      sql: yield* SqlClient.SqlClient,
      threads: yield* ThreadManagementService,
      admission: yield* CommandAdmission,
    };
    const { roomId, botId, expectedPauseVersion } = yield* decodeQueuePayload(envelope.payload).pipe(
      Effect.mapError(() => invalidRoomTarget),
    );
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
