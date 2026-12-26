import {
  PositiveInt,
  ProjectId,
  BotId,
  Conversation,
  ConversationId,
  ExecutionBindingProjection,
  MessageId,
  Revision,
  RoomId,
  SourceId,
  type IsoDateTime,
} from "@exodus/contracts/protocol/identity";
import {
  Room,
  RoomMember,
  type AddRoomMemberResult,
  type CreateRoomResult,
  type RemoveRoomMemberResult,
} from "@exodus/contracts/conversation";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlError, classifySqliteError } from "effect/sql/SqlError";
import { projectRoomInvitations } from "../../../protocol/projection/RoomInvitationProjection.ts";

import {
  tombstoneFormalSource,
  tombstoneLiveFormalSources,
} from "../../../source/reader/sourceStore.ts";

type PositiveIntValue = typeof PositiveInt.Type;

export class RoomNotFoundError extends Schema.TaggedError<
  RoomNotFoundError,
  { readonly brand: unique symbol }
>()("room_not_found", {
  roomId: RoomId,
}) {
  override get message(): string {
    return `Room '${this.roomId}' was not found.`;
  }
}

export class RoomVersionConflictError extends Schema.TaggedError<
  RoomVersionConflictError,
  { readonly brand: unique symbol }
>()("version_conflict", {
  expectedVersion: PositiveInt,
  actualVersion: PositiveInt,
}) {
  override get message(): string {
    return `Expected Room revision ${this.expectedVersion}, actual revision is ${this.actualVersion}.`;
  }
}

export class RoomCoordinatorUnavailableError extends Schema.TaggedError<
  RoomCoordinatorUnavailableError,
  { readonly brand: unique symbol }
>()("coordinator_unavailable", {
  botId: Schema.NullOr(BotId),
  reason: Schema.Literals(["no_active_main_bot", "bot_not_active"]),
}) {
  override get message(): string {
    return this.reason === "no_active_main_bot"
      ? "No active Main Bot is available to coordinate the Room."
      : `Coordinator Bot '${this.botId}' is unavailable or inactive.`;
  }
}

export class RoomCoordinatorSuccessorRequiredError extends Schema.TaggedError<
  RoomCoordinatorSuccessorRequiredError,
  { readonly brand: unique symbol }
>()("coordinator_successor_required", {
  roomId: RoomId,
  botId: BotId,
  successorCoordinatorBotId: Schema.NullOr(BotId),
  reason: Schema.Literals([
    "missing_successor",
    "self_successor",
    "successor_not_active_member",
    "successor_bot_inactive",
  ]),
}) {
  override get message(): string {
    return `Removing Room coordinator '${this.botId}' requires a valid active successor (${this.reason}).`;
  }
}

export class RoomBotNotActiveError extends Schema.TaggedError<
  RoomBotNotActiveError,
  { readonly brand: unique symbol }
>()("bot_not_active", {
  botId: BotId,
}) {
  override get message(): string {
    return `Bot '${this.botId}' does not exist or is not active.`;
  }
}

export class RoomMemberNotActiveError extends Schema.TaggedError<
  RoomMemberNotActiveError,
  { readonly brand: unique symbol }
>()("member_not_active", {
  roomId: RoomId,
  botId: BotId,
}) {
  override get message(): string {
    return `Bot '${this.botId}' is not an active member of Room '${this.roomId}'.`;
  }
}

export class RoomProjectUnavailableError extends Schema.TaggedError<
  RoomProjectUnavailableError,
  { readonly brand: unique symbol }
>()("project_unavailable", {
  projectId: ProjectId,
}) {
  override get message(): string {
    return `Project '${this.projectId}' does not exist or has been deleted.`;
  }
}

export class RoomInvalidInputError extends Schema.TaggedError<
  RoomInvalidInputError,
  { readonly brand: unique symbol }
>()("invalid_input", {
  field: Schema.String,
}) {
  override get message(): string {
    return `Invalid Room input for '${this.field}'.`;
  }
}

export type RoomStoreError =
  | RoomNotFoundError
  | RoomVersionConflictError
  | RoomCoordinatorUnavailableError
  | RoomCoordinatorSuccessorRequiredError
  | RoomBotNotActiveError
  | RoomMemberNotActiveError
  | RoomProjectUnavailableError
  | RoomInvalidInputError;

interface RoomRow {
  readonly roomId: string;
  readonly conversationId: string;
  readonly name: string;
  readonly coordinatorBotId: string;
  readonly projectId: string | null;
  readonly nextSeq: number;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface RoomMemberRow {
  readonly roomId: string;
  readonly botId: string;
  readonly status: string;
  readonly revision: number;
  readonly joinedAt: string;
  readonly removedAt: string | null;
  readonly updatedAt: string;
}

const ROOM_COLUMNS = `
  room_id AS roomId, conversation_id AS conversationId, name,
  coordinator_bot_id AS coordinatorBotId, project_id AS projectId,
  next_seq AS nextSeq, revision, created_at AS createdAt, updated_at AS updatedAt
`;

const ROOM_MEMBER_COLUMNS = `
  room_id AS roomId, bot_id AS botId, status, revision,
  joined_at AS joinedAt, removed_at AS removedAt, updated_at AS updatedAt
`;

const decodeRoom = Schema.decodeUnknownEffect(Room);
const decodeRoomMember = Schema.decodeUnknownEffect(RoomMember);
const decodeConversation = Schema.decodeUnknownEffect(Conversation);
const decodeBinding = Schema.decodeUnknownEffect(ExecutionBindingProjection);

const roomChange = (value: Room): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "room", value },
});

const roomMemberChange = (value: RoomMember): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "room_member", value },
});

const conversationChange = (value: Conversation): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "conversation", value },
});

const bindingChange = (value: ExecutionBindingProjection): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "binding", value },
});

const resolveNow = (now?: IsoDateTime): Effect.Effect<IsoDateTime> =>
  now === undefined ? Effect.map(DateTime.now, DateTime.formatIso) : Effect.succeed(now);

export class RoomRowIntegrityError extends Schema.TaggedError<RoomRowIntegrityError>()(
  "RoomRowIntegrityError",
  { rowKind: Schema.String, cause: Schema.Defect() },
) {}

const invalidRow = (rowKind: string) => (cause: Schema.SchemaError) =>
  new SqlError({ reason: classifySqliteError(new RoomRowIntegrityError({ rowKind, cause })) });

const toRoom = Effect.fn("ExodusRoomStore.decodeRoom")(function* (row: RoomRow) {
  const [projected] = yield* projectRoomInvitations(yield* SqlClient.SqlClient, [row]);
  return yield* decodeRoom(projected).pipe(Effect.mapError(invalidRow("room")));
});
const toRoomMember = (row: RoomMemberRow) =>
  decodeRoomMember(row).pipe(Effect.mapError(invalidRow("member")));

const requireTrimmedName = (name: string) => {
  const trimmed = name.trim();
  return trimmed.length === 0
    ? Effect.fail(new RoomInvalidInputError({ field: "name" }))
    : Effect.succeed(trimmed);
};

const isActiveBotRowInTx = Effect.fn("ExodusRoomStore.isActiveBot")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly botId: string }>`
    SELECT bot_id AS botId FROM exodus_bots
    WHERE bot_id = ${botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
    LIMIT 1
  `;
  return row !== undefined;
});

const resolveCoordinatorBotIdInTx = Effect.fn("ExodusRoomStore.resolveCoordinator")(function* (
  explicitBotId: BotId | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  if (explicitBotId !== undefined) {
    const active = yield* isActiveBotRowInTx(explicitBotId);
    if (!active) {
      return yield* new RoomCoordinatorUnavailableError({
        botId: explicitBotId,
        reason: "bot_not_active",
      });
    }
    return explicitBotId;
  }
  const [main] = yield* sql<{ readonly botId: string }>`
    SELECT bot_id AS botId FROM exodus_bots
    WHERE is_main = 1 AND lifecycle = 'active' AND deletion_barrier_at IS NULL
    LIMIT 1
  `;
  if (main === undefined) {
    return yield* new RoomCoordinatorUnavailableError({
      botId: null,
      reason: "no_active_main_bot",
    });
  }
  return BotId.make(main.botId);
});

const requireProjectExistsInTx = Effect.fn("ExodusRoomStore.requireProject")(function* (
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [project] = yield* sql<{ readonly projectId: string }>`
    SELECT project_id AS projectId FROM exodus_projects
    WHERE project_id = ${projectId} AND deleted_at IS NULL
    LIMIT 1
  `;
  if (project === undefined) {
    return yield* new RoomProjectUnavailableError({ projectId });
  }
});

const requireRoomAtRevisionInTx = Effect.fn("ExodusRoomStore.requireRoomAtRevision")(function* (
  roomId: RoomId,
  expectedRevision: Revision,
) {
  const existing = yield* readRoomByIdInTx(roomId);
  if (existing === undefined) {
    return yield* new RoomNotFoundError({ roomId });
  }
  if (existing.revision !== expectedRevision) {
    return yield* new RoomVersionConflictError({
      expectedVersion: expectedRevision as PositiveIntValue,
      actualVersion: existing.revision as PositiveIntValue,
    });
  }
  return existing;
});

const resolveRevisionUpdateFailureInTx = Effect.fn("ExodusRoomStore.resolveUpdateFailure")(
  function* (
    roomId: RoomId,
    expectedRevision: Revision,
  ): Effect.fn.Return<never, RoomStoreError | SqlError, SqlClient.SqlClient> {
    const latest = yield* readRoomByIdInTx(roomId);
    if (latest === undefined) {
      return yield* new RoomNotFoundError({ roomId });
    }
    return yield* new RoomVersionConflictError({
      expectedVersion: expectedRevision as PositiveIntValue,
      actualVersion: latest.revision as PositiveIntValue,
    });
  },
);

const invalidateMemberRoomBindingsInTx = Effect.fn("ExodusRoomStore.invalidateMemberBindings")(
  function* (conversationId: ConversationId, botId: BotId, now: IsoDateTime) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`
      UPDATE exodus_execution_bindings
      SET status = 'invalidated',
          invalidation_reason = 'room_member_removed',
          version = version + 1,
          updated_at = ${now}
      WHERE conversation_id = ${conversationId}
        AND bot_id = ${botId}
        AND kind = 'room_member'
        AND status = 'valid'
      RETURNING binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId,
                kind, generation, project_id AS projectId, thread_id AS threadId, status, version,
                invalidation_reason AS invalidationReason,
                created_at AS createdAt, updated_at AS updatedAt
    `;
    return yield* Effect.forEach(rows, (row) =>
      decodeBinding(row).pipe(Effect.mapError(invalidRow("binding"))),
    );
  },
);

export const readRoomByIdInTx = Effect.fn("ExodusRoomStore.readRoomById")(function* (
  roomId: RoomId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<RoomRow>`
    SELECT ${sql.unsafe(ROOM_COLUMNS)} FROM exodus_rooms WHERE room_id = ${roomId}
  `;
  return row === undefined ? undefined : yield* toRoom(row);
});

export const readRoomByConversationIdInTx = Effect.fn("ExodusRoomStore.readRoomByConversation")(
  function* (conversationId: ConversationId) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<RoomRow>`
      SELECT ${sql.unsafe(ROOM_COLUMNS)} FROM exodus_rooms WHERE conversation_id = ${conversationId}
    `;
    return row === undefined ? undefined : yield* toRoom(row);
  },
);

export const listRoomsInTx = Effect.fn("ExodusRoomStore.listRooms")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RoomRow>`
    SELECT ${sql.unsafe(ROOM_COLUMNS)} FROM exodus_rooms ORDER BY created_at ASC, room_id ASC
  `;
  return yield* Effect.forEach(yield* projectRoomInvitations(sql, rows), (row) =>
    decodeRoom(row).pipe(Effect.mapError(invalidRow("room"))),
  );
});

const readRoomMemberInTx = Effect.fn("ExodusRoomStore.readRoomMember")(function* (
  roomId: RoomId,
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<RoomMemberRow>`
    SELECT ${sql.unsafe(ROOM_MEMBER_COLUMNS)}
    FROM exodus_room_members
    WHERE room_id = ${roomId} AND bot_id = ${botId}
  `;
  return row === undefined ? undefined : yield* toRoomMember(row);
});

export const listRoomMembersInTx = Effect.fn("ExodusRoomStore.listRoomMembers")(function* (
  roomId: RoomId,
  options: { readonly includeRemoved?: boolean } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RoomMemberRow>`
    SELECT ${sql.unsafe(ROOM_MEMBER_COLUMNS)}
    FROM exodus_room_members
    WHERE room_id = ${roomId}
      ${options.includeRemoved ? sql`` : sql`AND status = 'active'`}
    ORDER BY joined_at ASC, bot_id ASC
  `;
  return yield* Effect.forEach(rows, toRoomMember);
});

export const createRoomInTx = Effect.fn("ExodusRoomStore.createRoom")(function* (input: {
  readonly roomId?: RoomId;
  readonly conversationId?: ConversationId;
  readonly name: string;
  readonly coordinatorBotId?: BotId;
  readonly memberBotIds?: ReadonlyArray<BotId>;
  readonly projectId?: ProjectId | null;
  readonly now?: IsoDateTime;
}) {
  const sql = yield* SqlClient.SqlClient;
  const name = yield* requireTrimmedName(input.name);
  const coordinatorBotId = yield* resolveCoordinatorBotIdInTx(input.coordinatorBotId);
  const projectId = input.projectId ?? null;
  if (projectId !== null) {
    yield* requireProjectExistsInTx(projectId);
  }

  const uniqueMemberIds: Array<BotId> = [coordinatorBotId];
  const seenMembers = new Set<BotId>([coordinatorBotId]);
  for (const botId of input.memberBotIds ?? []) {
    if (!seenMembers.has(botId)) {
      seenMembers.add(botId);
      if (!(yield* isActiveBotRowInTx(botId))) {
        return yield* new RoomBotNotActiveError({ botId });
      }
      uniqueMemberIds.push(botId);
    }
  }

  const now = yield* resolveNow(input.now);
  const roomId = input.roomId ?? RoomId.make(uuidV4Unsafe());
  const conversationId = input.conversationId ?? ConversationId.make(uuidV4Unsafe());

  const [conversationRow] = yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES (${conversationId}, 'room', NULL, ${roomId}, 1, ${now}, ${now})
    RETURNING conversation_id AS conversationId, kind, room_id AS roomId,
              version, created_at AS createdAt, updated_at AS updatedAt
  `;
  const [roomRow] = yield* sql<RoomRow>`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, project_id,
      next_seq, revision, created_at, updated_at
    ) VALUES (
      ${roomId}, ${conversationId}, ${name}, ${coordinatorBotId}, ${projectId},
      1, 1, ${now}, ${now}
    )
    RETURNING ${sql.unsafe(ROOM_COLUMNS)}
  `;

  const members: Array<RoomMember> = [];
  for (const botId of uniqueMemberIds) {
    const [memberRow] = yield* sql<RoomMemberRow>`
      INSERT INTO exodus_room_members (
        room_id, bot_id, status, revision, joined_at, removed_at, updated_at
      ) VALUES (${roomId}, ${botId}, 'active', 1, ${now}, NULL, ${now})
      RETURNING ${sql.unsafe(ROOM_MEMBER_COLUMNS)}
    `;
    members.push(yield* toRoomMember(memberRow!));
  }

  const conversation = yield* decodeConversation(conversationRow).pipe(
    Effect.mapError(invalidRow("conversation")),
  );
  const room = yield* toRoom(roomRow!);
  const result: CreateRoomResult = { room, conversation, members };
  const changes: ReadonlyArray<DomainProjectionChange> = [
    conversationChange(conversation),
    roomChange(room),
    ...members.map(roomMemberChange),
  ];
  return { result, changes };
});

export const renameRoomInTx = Effect.fn("ExodusRoomStore.renameRoom")(function* (input: {
  readonly roomId: RoomId;
  readonly name: string;
  readonly expectedRevision: Revision;
  readonly now?: IsoDateTime;
}) {
  const sql = yield* SqlClient.SqlClient;
  const name = yield* requireTrimmedName(input.name);
  yield* requireRoomAtRevisionInTx(input.roomId, input.expectedRevision);
  const now = yield* resolveNow(input.now);
  const [row] = yield* sql<RoomRow>`
    UPDATE exodus_rooms
    SET name = ${name}, revision = revision + 1, updated_at = ${now}
    WHERE room_id = ${input.roomId} AND revision = ${input.expectedRevision}
    RETURNING ${sql.unsafe(ROOM_COLUMNS)}
  `;
  if (row === undefined) {
    return yield* resolveRevisionUpdateFailureInTx(input.roomId, input.expectedRevision);
  }
  const room = yield* toRoom(row);
  return {
    room,
    changes: [roomChange(room)] as ReadonlyArray<DomainProjectionChange>,
  };
});

export const addRoomMemberInTx = Effect.fn("ExodusRoomStore.addRoomMember")(function* (input: {
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly expectedRevision: Revision;
  readonly now?: IsoDateTime;
}) {
  const sql = yield* SqlClient.SqlClient;
  const existingRoom = yield* requireRoomAtRevisionInTx(input.roomId, input.expectedRevision);
  if (!(yield* isActiveBotRowInTx(input.botId))) {
    return yield* new RoomBotNotActiveError({ botId: input.botId });
  }
  const existingMember = yield* readRoomMemberInTx(input.roomId, input.botId);
  if (existingMember?.status === "active") {
    const result: AddRoomMemberResult = {
      room: existingRoom,
      member: existingMember,
      added: false,
    };
    return { result, changes: [] as ReadonlyArray<DomainProjectionChange> };
  }

  const now = yield* resolveNow(input.now);
  const [roomRow] = yield* sql<RoomRow>`
    UPDATE exodus_rooms
    SET revision = revision + 1, updated_at = ${now}
    WHERE room_id = ${input.roomId} AND revision = ${input.expectedRevision}
    RETURNING ${sql.unsafe(ROOM_COLUMNS)}
  `;
  if (roomRow === undefined) {
    return yield* resolveRevisionUpdateFailureInTx(input.roomId, input.expectedRevision);
  }

  // Re-adding a previously removed member never reactivates invalidated execution bindings.
  const [memberRow] =
    existingMember === undefined
      ? yield* sql<RoomMemberRow>`
          INSERT INTO exodus_room_members (
            room_id, bot_id, status, revision, joined_at, removed_at, updated_at
          ) VALUES (${input.roomId}, ${input.botId}, 'active', 1, ${now}, NULL, ${now})
          RETURNING ${sql.unsafe(ROOM_MEMBER_COLUMNS)}
        `
      : yield* sql<RoomMemberRow>`
          UPDATE exodus_room_members
          SET status = 'active', removed_at = NULL, revision = revision + 1, updated_at = ${now}
          WHERE room_id = ${input.roomId} AND bot_id = ${input.botId} AND status = 'removed'
          RETURNING ${sql.unsafe(ROOM_MEMBER_COLUMNS)}
        `;

  const room = yield* toRoom(roomRow);
  const member = yield* toRoomMember(memberRow!);
  const result: AddRoomMemberResult = { room, member, added: true };
  return {
    result,
    changes: [roomChange(room), roomMemberChange(member)] as ReadonlyArray<DomainProjectionChange>,
  };
});

export const removeRoomMemberInTx = Effect.fn("ExodusRoomStore.removeRoomMember")(
  function* (input: {
    readonly roomId: RoomId;
    readonly botId: BotId;
    readonly expectedRevision: Revision;
    readonly successorCoordinatorBotId?: BotId;
    readonly now?: IsoDateTime;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const existingRoom = yield* requireRoomAtRevisionInTx(input.roomId, input.expectedRevision);
    const existingMember = yield* readRoomMemberInTx(input.roomId, input.botId);
    if (existingMember === undefined || existingMember.status !== "active") {
      return yield* new RoomMemberNotActiveError({ roomId: input.roomId, botId: input.botId });
    }

    let nextCoordinatorBotId = existingRoom.coordinatorBotId;
    let coordinatorChanged = false;
    if (input.botId === existingRoom.coordinatorBotId) {
      const successor = input.successorCoordinatorBotId;
      if (successor === undefined) {
        return yield* new RoomCoordinatorSuccessorRequiredError({
          roomId: input.roomId,
          botId: input.botId,
          successorCoordinatorBotId: null,
          reason: "missing_successor",
        });
      }
      if (successor === input.botId) {
        return yield* new RoomCoordinatorSuccessorRequiredError({
          roomId: input.roomId,
          botId: input.botId,
          successorCoordinatorBotId: successor,
          reason: "self_successor",
        });
      }
      const successorMember = yield* readRoomMemberInTx(input.roomId, successor);
      if (successorMember === undefined || successorMember.status !== "active") {
        return yield* new RoomCoordinatorSuccessorRequiredError({
          roomId: input.roomId,
          botId: input.botId,
          successorCoordinatorBotId: successor,
          reason: "successor_not_active_member",
        });
      }
      if (!(yield* isActiveBotRowInTx(successor))) {
        return yield* new RoomCoordinatorSuccessorRequiredError({
          roomId: input.roomId,
          botId: input.botId,
          successorCoordinatorBotId: successor,
          reason: "successor_bot_inactive",
        });
      }
      nextCoordinatorBotId = successor;
      coordinatorChanged = true;
    }

    const now = yield* resolveNow(input.now);
    const [roomRow] = yield* sql<RoomRow>`
    UPDATE exodus_rooms
    SET coordinator_bot_id = ${nextCoordinatorBotId},
        revision = revision + 1,
        updated_at = ${now}
    WHERE room_id = ${input.roomId} AND revision = ${input.expectedRevision}
    RETURNING ${sql.unsafe(ROOM_COLUMNS)}
  `;
    if (roomRow === undefined) {
      return yield* resolveRevisionUpdateFailureInTx(input.roomId, input.expectedRevision);
    }

    const [memberRow] = yield* sql<RoomMemberRow>`
    UPDATE exodus_room_members
    SET status = 'removed',
        removed_at = ${now},
        revision = revision + 1,
        updated_at = ${now}
    WHERE room_id = ${input.roomId} AND bot_id = ${input.botId} AND status = 'active'
    RETURNING ${sql.unsafe(ROOM_MEMBER_COLUMNS)}
  `;
    const invalidatedBindings = yield* invalidateMemberRoomBindingsInTx(
      existingRoom.conversationId,
      input.botId,
      now,
    );

    yield* sql`DELETE FROM exodus_room_invitation_grants WHERE room_id = ${input.roomId}
      AND (${coordinatorChanged ? 1 : 0} = 1 OR bot_id = ${input.botId})`;
    const room = yield* toRoom(roomRow);
    const member = yield* toRoomMember(memberRow!);
    const result: RemoveRoomMemberResult = {
      room,
      member,
      coordinatorChanged,
      invalidatedBindingIds: invalidatedBindings.map(({ bindingId }) => bindingId),
    };
    const changes: ReadonlyArray<DomainProjectionChange> = [
      roomChange(room),
      roomMemberChange(member),
      ...invalidatedBindings.map(bindingChange),
    ];
    return { result, changes };
  },
);

export const changeRoomCoordinatorInTx = Effect.fn("ExodusRoomStore.changeCoordinator")(
  function* (input: {
    readonly roomId: RoomId;
    readonly coordinatorBotId: BotId;
    readonly expectedRevision: Revision;
    readonly now?: IsoDateTime;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const existingRoom = yield* requireRoomAtRevisionInTx(input.roomId, input.expectedRevision);
    const member = yield* readRoomMemberInTx(input.roomId, input.coordinatorBotId);
    if (member === undefined || member.status !== "active") {
      return yield* new RoomMemberNotActiveError({
        roomId: input.roomId,
        botId: input.coordinatorBotId,
      });
    }
    if (!(yield* isActiveBotRowInTx(input.coordinatorBotId))) {
      return yield* new RoomBotNotActiveError({ botId: input.coordinatorBotId });
    }
    if (existingRoom.coordinatorBotId === input.coordinatorBotId) {
      return {
        room: existingRoom,
        changed: false,
        changes: [] as ReadonlyArray<DomainProjectionChange>,
      };
    }

    const now = yield* resolveNow(input.now);
    const [row] = yield* sql<RoomRow>`
      UPDATE exodus_rooms
      SET coordinator_bot_id = ${input.coordinatorBotId},
          revision = revision + 1,
          updated_at = ${now}
      WHERE room_id = ${input.roomId} AND revision = ${input.expectedRevision}
      RETURNING ${sql.unsafe(ROOM_COLUMNS)}
    `;
    if (row === undefined) {
      return yield* resolveRevisionUpdateFailureInTx(input.roomId, input.expectedRevision);
    }
    yield* sql`DELETE FROM exodus_room_invitation_grants WHERE room_id = ${input.roomId}`;
    const room = yield* toRoom(row);
    return {
      room,
      changed: true,
      changes: [roomChange(room)] as ReadonlyArray<DomainProjectionChange>,
    };
  },
);

export const setRoomProjectInTx = Effect.fn("ExodusRoomStore.setProject")(function* (input: {
  readonly roomId: RoomId;
  readonly projectId: ProjectId | null;
  readonly expectedRevision: Revision;
  readonly now?: IsoDateTime;
}) {
  const sql = yield* SqlClient.SqlClient;
  const existingRoom = yield* requireRoomAtRevisionInTx(input.roomId, input.expectedRevision);
  if (input.projectId !== null) {
    yield* requireProjectExistsInTx(input.projectId);
  }
  if (existingRoom.projectId === input.projectId) {
    return {
      room: existingRoom,
      changed: false,
      changes: [] as ReadonlyArray<DomainProjectionChange>,
    };
  }

  const now = yield* resolveNow(input.now);
  const [row] = yield* sql<RoomRow>`
    UPDATE exodus_rooms
    SET project_id = ${input.projectId},
        revision = revision + 1,
        updated_at = ${now}
    WHERE room_id = ${input.roomId} AND revision = ${input.expectedRevision}
    RETURNING ${sql.unsafe(ROOM_COLUMNS)}
  `;
  if (row === undefined) {
    return yield* resolveRevisionUpdateFailureInTx(input.roomId, input.expectedRevision);
  }
  yield* sql`DELETE FROM exodus_room_invitation_grants WHERE room_id = ${input.roomId}`;
  const room = yield* toRoom(row);
  return {
    room,
    changed: true,
    changes: [roomChange(room)] as ReadonlyArray<DomainProjectionChange>,
  };
});

/** Mark room messages deleted and tombstone their formal sources in the same transaction. */
export const deleteRoomMessagesInTx = Effect.fn("ExodusRoomStore.deleteMessages")(
  function* (input: {
    readonly roomId: RoomId;
    readonly deletedAt: IsoDateTime;
    readonly messageId?: MessageId;
  }) {
    const sql = yield* SqlClient.SqlClient;
    if (input.messageId === undefined) {
      const tombstoned = yield* tombstoneLiveFormalSources({
        deletedAt: input.deletedAt,
        ownerKind: "room",
        ownerId: input.roomId,
      });
      yield* sql`
      UPDATE exodus_room_messages
      SET publication_status = 'deleted', revision = revision + 1, updated_at = ${input.deletedAt}
      WHERE room_id = ${input.roomId} AND publication_status <> 'deleted'
    `;
      return tombstoned;
    }
    const rows = yield* sql<{ readonly sourceId: string; readonly revision: number }>`
    SELECT source.source_id AS sourceId, source.revision
    FROM exodus_room_messages AS message
    JOIN exodus_source_refs AS source ON source.source_id = message.source_id
    WHERE message.room_id = ${input.roomId} AND message.message_id = ${input.messageId}
      AND message.publication_status <> 'deleted' AND source.deleted_at IS NULL
  `;
    for (const row of rows) {
      yield* tombstoneFormalSource({
        sourceId: SourceId.make(row.sourceId),
        revision: Revision.make(row.revision),
        deletedAt: input.deletedAt,
      });
    }
    yield* sql`
    UPDATE exodus_room_messages
    SET publication_status = 'deleted', revision = revision + 1, updated_at = ${input.deletedAt}
    WHERE room_id = ${input.roomId} AND message_id = ${input.messageId}
      AND publication_status <> 'deleted'
  `;
    return rows.length;
  },
);
