import {
  CommandId,
  EventId,
  NonNegativeInt,
  type ProjectId,
  type BotId,
  type ConversationId,
  type RequestId,
  type Revision,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import type {
  AddRoomMemberResult,
  CreateRoomResult,
  RemoveRoomMemberResult,
  Room,
  RoomMember,
} from "@exodus/contracts/conversation";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { ThreadManagementService } from "../../../execution/engine/threads/ThreadManagementService.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import {
  type RemovedMemberRunTarget,
  interruptRemovedMemberRepliesInTx,
  stopRemovedMemberActiveRuns,
} from "../timeline/roomMemberInterrupt.ts";
import {
  type RoomStoreError,
  addRoomMemberInTx,
  changeRoomCoordinatorInTx,
  createRoomInTx,
  listRoomMembersInTx,
  listRoomsInTx,
  readRoomByConversationIdInTx,
  readRoomByIdInTx,
  renameRoomInTx,
  removeRoomMemberInTx,
  setRoomProjectInTx,
} from "./roomStore.ts";

export class RoomInternalFaultError extends Schema.TaggedError<
  RoomInternalFaultError,
  { readonly brand: unique symbol }
>()("internal_fault", {}) {
  override get message(): string {
    return "Room persistence encountered an internal fault.";
  }
}

export type RoomCrudError = RoomStoreError | RoomInternalFaultError;

export class RoomCrudService extends Context.Service<
  RoomCrudService,
  {
    readonly createRoom: (input: {
      readonly name: string;
      readonly coordinatorBotId?: BotId;
      readonly memberBotIds?: ReadonlyArray<BotId>;
      readonly projectId?: ProjectId | null;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<CreateRoomResult, RoomCrudError>;
    readonly renameRoom: (input: {
      readonly roomId: RoomId;
      readonly name: string;
      readonly expectedRevision: Revision;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<Room, RoomCrudError>;
    readonly addMember: (input: {
      readonly roomId: RoomId;
      readonly botId: BotId;
      readonly expectedRevision: Revision;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<AddRoomMemberResult, RoomCrudError>;
    readonly removeMember: (input: {
      readonly roomId: RoomId;
      readonly botId: BotId;
      readonly expectedRevision: Revision;
      readonly successorCoordinatorBotId?: BotId;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<RemoveRoomMemberResult, RoomCrudError>;
    readonly changeCoordinator: (input: {
      readonly roomId: RoomId;
      readonly coordinatorBotId: BotId;
      readonly expectedRevision: Revision;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<Room, RoomCrudError>;
    readonly setProject: (input: {
      readonly roomId: RoomId;
      readonly projectId: ProjectId | null;
      readonly expectedRevision: Revision;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<Room, RoomCrudError>;
    readonly getRoom: (roomId: RoomId) => Effect.Effect<Room | undefined, RoomInternalFaultError>;
    readonly getRoomByConversationId: (
      conversationId: ConversationId,
    ) => Effect.Effect<Room | undefined, RoomInternalFaultError>;
    readonly listRooms: () => Effect.Effect<ReadonlyArray<Room>, RoomInternalFaultError>;
    readonly listMembers: (
      roomId: RoomId,
      options?: { readonly includeRemoved?: boolean },
    ) => Effect.Effect<ReadonlyArray<RoomMember>, RoomInternalFaultError>;
  }
>()("@exodus/server/conversation/room/crud/roomCrudService") {}

function mapSqlError(error: RoomCrudError | SqlError): RoomCrudError {
  return typeof error === "object" && error !== null && "_tag" in error && error._tag === "SqlError"
    ? new RoomInternalFaultError({})
    : (error as RoomCrudError);
}

function makeCommitWrite(sql: SqlClient.SqlClient, events: OrchestrationEventStore["Service"]) {
  return <A, E extends RoomCrudError>(
    requestId: RequestId | null,
    runWrite: Effect.Effect<
      { readonly value: A; readonly changes: ReadonlyArray<DomainProjectionChange> },
      E | SqlError,
      SqlClient.SqlClient
    >,
  ): Effect.Effect<A, RoomCrudError> =>
    Effect.uninterruptibleMask((restore) =>
      sql
        .withTransaction(
          restore(
            Effect.gen(function* () {
              const committed = yield* runWrite;
              if (committed.changes.length > 0) {
                const occurredAt = DateTime.formatIso(yield* DateTime.now);
                yield* events
                  .appendExodusEvents(
                    committed.changes.map((change) => ({
                      eventId: EventId.make(uuidV4Unsafe()),
                      requestId,
                      occurredAt,
                      change,
                    })),
                  )
                  .pipe(Effect.mapError(() => new RoomInternalFaultError({})));
              }
              return committed;
            }),
          ),
        )
        .pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.tap(({ changes }) =>
            changes.length > 0 ? events.notifyExodusCommitted : Effect.void,
          ),
          Effect.map(({ value }) => value),
          Effect.mapError(mapSqlError),
        ),
    );
}

export const dispatchStopForRemovedMember = Effect.fn("RoomCrudService.dispatchStop")(function* (
  threads: ThreadManagementService["Service"],
  sql: SqlClient.SqlClient,
  target: RemovedMemberRunTarget,
) {
  const [live] = yield* sql<{
    status: string;
    revision: number;
    attemptId: typeof target.activeAttemptId;
  }>`
      SELECT status, COALESCE(json_extract(payload_json, '$.queueRevision'), 0) AS revision,
             json_extract(payload_json, '$.activeAttemptId') AS attemptId
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ${target.threadId} AND run_id = ${target.runId}
        AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
      LIMIT 1
  `;
  if (live === undefined) return;
  if (live.status === "queued") {
    yield* threads.dispatch({
      type: "queued-run.cancel",
      commandId: CommandId.make(
        `room-member-remove:cancel:${target.threadId}:${target.runId}:${live.revision}`,
      ),
      threadId: target.threadId,
      runId: target.runId,
      expectedRevision: NonNegativeInt.make(live.revision),
    });
    return;
  }
  if (live.attemptId !== null) {
    yield* threads.dispatch({
      type: "run.interrupt",
      commandId: CommandId.make(
        `room-member-remove:interrupt:${target.threadId}:${target.runId}:${live.attemptId}`,
      ),
      threadId: target.threadId,
      runId: target.runId,
      expectedVersion: live.attemptId,
      reason: target.reason,
    });
    return;
  }
  yield* threads.dispatch({
    type: "thread.stop",
    commandId: CommandId.make(`room-member-remove:stop:${target.threadId}:${target.runId}`),
    threadId: target.threadId,
    reason: target.reason,
  });
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const threads = Option.getOrUndefined(yield* Effect.serviceOption(ThreadManagementService));
  const commitWrite = makeCommitWrite(sql, events);

  const runRead = <A>(effect: Effect.Effect<A, SqlError, SqlClient.SqlClient>) =>
    sql.withTransaction(effect).pipe(
      NodeSqliteClient.readOnly,
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(() => new RoomInternalFaultError({})),
    );

  return RoomCrudService.of({
    createRoom: Effect.fn("RoomCrudService.createRoom")((input) =>
      commitWrite(
        input.requestId ?? null,
        createRoomInTx(input).pipe(
          Effect.map(({ result, changes }) => ({ value: result, changes })),
        ),
      ),
    ),
    renameRoom: Effect.fn("RoomCrudService.renameRoom")((input) =>
      commitWrite(
        input.requestId ?? null,
        renameRoomInTx(input).pipe(Effect.map(({ room, changes }) => ({ value: room, changes }))),
      ),
    ),
    addMember: Effect.fn("RoomCrudService.addMember")((input) =>
      commitWrite(
        input.requestId ?? null,
        addRoomMemberInTx(input).pipe(
          Effect.map(({ result, changes }) => ({ value: result, changes })),
        ),
      ),
    ),
    removeMember: Effect.fn("RoomCrudService.removeMember")((input) =>
      commitWrite(
        input.requestId ?? null,
        Effect.gen(function* () {
          const removed = yield* removeRoomMemberInTx(input);
          const interrupted = yield* interruptRemovedMemberRepliesInTx({
            roomId: input.roomId,
            botId: input.botId,
            bindingIds: removed.result.invalidatedBindingIds,
          });
          return {
            value: { result: removed.result, stopTargets: interrupted.stopTargets },
            changes: [...removed.changes, ...interrupted.changes],
          };
        }),
      ).pipe(
        Effect.tap(({ stopTargets }) =>
          threads === undefined || stopTargets.length === 0
            ? Effect.void
            : stopRemovedMemberActiveRuns(stopTargets, (target) =>
                dispatchStopForRemovedMember(threads, sql, target),
              ).pipe(Effect.mapError(() => new RoomInternalFaultError({}))),
        ),
        Effect.map(({ result }) => result),
      ),
    ),
    changeCoordinator: Effect.fn("RoomCrudService.changeCoordinator")((input) =>
      commitWrite(
        input.requestId ?? null,
        changeRoomCoordinatorInTx(input).pipe(
          Effect.map(({ room, changes }) => ({ value: room, changes })),
        ),
      ),
    ),
    setProject: Effect.fn("RoomCrudService.setProject")((input) =>
      commitWrite(
        input.requestId ?? null,
        setRoomProjectInTx(input).pipe(
          Effect.map(({ room, changes }) => ({ value: room, changes })),
        ),
      ),
    ),
    getRoom: Effect.fn("RoomCrudService.getRoom")((roomId) => runRead(readRoomByIdInTx(roomId))),
    getRoomByConversationId: Effect.fn("RoomCrudService.getRoomByConversationId")(
      (conversationId) => runRead(readRoomByConversationIdInTx(conversationId)),
    ),
    listRooms: Effect.fn("RoomCrudService.listRooms")(() => runRead(listRoomsInTx())),
    listMembers: Effect.fn("RoomCrudService.listMembers")((roomId, options) =>
      runRead(listRoomMembersInTx(roomId, options)),
    ),
  });
});

export const layer = Layer.effect(RoomCrudService, make);
