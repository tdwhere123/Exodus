import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { BotHistoryScope, ConversationKind } from "@exodus/contracts/conversation";
import {
  BotId,
  ConversationId,
  ProjectId,
  RoomId,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import {
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../source/reader/personaAccess.ts";

export type BotHistoryPrincipal =
  | {
      readonly kind: "credential";
      readonly credential: ToolExecutionCredential;
      readonly toolName: string;
    }
  | {
      readonly kind: "caller";
      readonly caller: ExecutionCallerContext;
    };

export type BotHistoryError =
  | { readonly _tag: "capability_denied"; readonly reason: string }
  | { readonly _tag: "invalid_request"; readonly reason: string }
  | { readonly _tag: "not_found"; readonly reason: string }
  | { readonly _tag: "internal_fault" };

export interface AuthorizedHistoryConversation {
  readonly conversationId: ConversationId;
  readonly kind: ConversationKind;
  readonly title: typeof TrimmedNonEmptyString.Type;
  readonly botId: BotId | null;
  readonly roomId: RoomId | null;
  readonly projectId: ProjectId | null;
}

interface ActiveBotAndBindingRow {
  readonly bot_name: string;
  readonly lifecycle: string;
  readonly deletion_barrier_at: string | null;
  readonly binding_status: string;
}

interface MainOrForkRow {
  readonly conversation_id: string;
  readonly kind: "main" | "fork";
  readonly title: string;
  readonly project_id: string | null;
}

interface ActiveRoomRow {
  readonly conversation_id: string;
  readonly room_id: string;
  readonly name: string;
  readonly project_id: string | null;
}

export const capabilityDenied = (reason: string): BotHistoryError => ({
  _tag: "capability_denied",
  reason,
});

export const invalidRequest = (reason: string): BotHistoryError => ({
  _tag: "invalid_request",
  reason,
});

export const historyNotFound = (reason: string): BotHistoryError => ({
  _tag: "not_found",
  reason,
});

export const isBotHistoryError = (error: unknown): error is BotHistoryError =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  (error._tag === "capability_denied" ||
    error._tag === "invalid_request" ||
    error._tag === "not_found" ||
    error._tag === "internal_fault");

export const resolveAuthorizedHistoryCaller = Effect.fn("BotHistoryScope.resolveCaller")(function* (
  authorization: SourceAuthorization.SourceAuthorization["Service"],
  principal: BotHistoryPrincipal,
): Effect.fn.Return<ExecutionCallerContext, BotHistoryError> {
  if (principal.kind === "credential") {
    const caller = yield* readToolExecutionCaller(
      authorization,
      principal.credential,
      principal.toolName,
    ).pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const));
    if (caller === undefined) {
      return yield* Effect.fail(
        capabilityDenied("History inspection requires an authorized live Bot Run."),
      );
    }
    if (caller.kind === "ephemeral_worker") {
      return yield* Effect.fail(
        capabilityDenied("Ephemeral Workers cannot inspect Bot conversation history."),
      );
    }
    return caller;
  }

  const { caller } = principal;
  if (caller.kind === "ephemeral_worker") {
    return yield* Effect.fail(
      capabilityDenied("Ephemeral Workers cannot inspect Bot conversation history."),
    );
  }
  const live = yield* authorization
    .readLiveCallerByThread(caller.threadId)
    .pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const));
  if (
    live === undefined ||
    live.bindingId !== caller.bindingId ||
    live.generation !== caller.generation ||
    live.botId !== caller.botId ||
    live.kind !== caller.kind ||
    live.conversationId !== caller.conversationId
  ) {
    return yield* Effect.fail(
      capabilityDenied("History inspection requires a valid live Bot execution binding."),
    );
  }
  return live;
});

export const loadAuthorizedConversationsInTx = Effect.fn(
  "BotHistoryScope.loadAuthorizedConversations",
)(function* (
  sql: SqlClient.SqlClient,
  caller: ExecutionCallerContext,
): Effect.fn.Return<ReadonlyArray<AuthorizedHistoryConversation>, BotHistoryError | SqlError> {
  const [liveState] = yield* sql<ActiveBotAndBindingRow>`
    SELECT
      bot.name AS bot_name,
      bot.lifecycle,
      bot.deletion_barrier_at,
      binding.status AS binding_status
    FROM exodus_execution_bindings AS binding
    JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id
    WHERE binding.binding_id = ${caller.bindingId}
      AND binding.bot_id = ${caller.botId}
      AND binding.generation = ${caller.generation}
    LIMIT 1
  `;
  if (
    liveState === undefined ||
    liveState.binding_status !== "valid" ||
    liveState.lifecycle !== "active" ||
    liveState.deletion_barrier_at !== null
  ) {
    return yield* Effect.fail(
      capabilityDenied("Bot or execution binding is no longer active for history inspection."),
    );
  }

  // Room members strictly inspect only their active Room; never leak bot_private Main/Fork history.
  if (caller.kind === "room_member") {
    const rooms = yield* sql<ActiveRoomRow>`
      SELECT c.conversation_id, r.room_id, r.name, r.project_id
      FROM exodus_conversations AS c
      JOIN exodus_rooms AS r ON r.conversation_id = c.conversation_id
      JOIN exodus_room_members AS rm
        ON rm.room_id = r.room_id
       AND rm.bot_id = ${caller.botId}
       AND rm.status = 'active'
      WHERE c.conversation_id = ${caller.conversationId}
        AND c.kind = 'room'
      LIMIT 1
    `;
    return rooms.map((row) => ({
      conversationId: ConversationId.make(row.conversation_id),
      kind: "room" as const,
      title: TrimmedNonEmptyString.make(row.name.trim() || "Room"),
      botId: null,
      roomId: RoomId.make(row.room_id),
      projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
    }));
  }

  const mainAndForks = yield* sql<MainOrForkRow>`
    SELECT
      c.conversation_id,
      c.kind,
      CASE
        WHEN c.kind = 'fork' THEN COALESCE(f.title, 'Fork')
        ELSE ${liveState.bot_name}
      END AS title,
      CASE
        WHEN c.kind = 'fork' THEN f.project_id
        ELSE NULL
      END AS project_id
    FROM exodus_conversations AS c
    LEFT JOIN exodus_forks AS f ON f.fork_conversation_id = c.conversation_id
    WHERE c.bot_id = ${caller.botId}
      AND c.kind IN ('main', 'fork')
    ORDER BY c.created_at ASC, c.conversation_id ASC
  `;

  const activeRooms = yield* sql<ActiveRoomRow>`
    SELECT c.conversation_id, r.room_id, r.name, r.project_id
    FROM exodus_room_members AS rm
    JOIN exodus_rooms AS r ON r.room_id = rm.room_id
    JOIN exodus_conversations AS c ON c.conversation_id = r.conversation_id
    WHERE rm.bot_id = ${caller.botId}
      AND rm.status = 'active'
      AND c.kind = 'room'
    ORDER BY r.created_at ASC, c.conversation_id ASC
  `;

  return [
    ...mainAndForks.map((row) => ({
      conversationId: ConversationId.make(row.conversation_id),
      kind: row.kind,
      title: TrimmedNonEmptyString.make(
        row.title.trim() || (row.kind === "main" ? "Main" : "Fork"),
      ),
      botId: caller.botId,
      roomId: null,
      projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
    })),
    ...activeRooms.map((row) => ({
      conversationId: ConversationId.make(row.conversation_id),
      kind: "room" as const,
      title: TrimmedNonEmptyString.make(row.name.trim() || "Room"),
      botId: null,
      roomId: RoomId.make(row.room_id),
      projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
    })),
  ];
});

export function selectScopedConversations(input: {
  readonly authorized: ReadonlyArray<AuthorizedHistoryConversation>;
  readonly caller: ExecutionCallerContext;
  readonly scope: BotHistoryScope | undefined;
  readonly conversationId: ConversationId | undefined;
}): Effect.Effect<ReadonlyArray<AuthorizedHistoryConversation>, BotHistoryError> {
  const scope = input.scope ?? "all";
  const matchesScope = (conversation: AuthorizedHistoryConversation): boolean => {
    switch (scope) {
      case "all":
        return true;
      case "current":
        return conversation.conversationId === input.caller.conversationId;
      case "main":
        return conversation.kind === "main";
      case "rooms":
        return conversation.kind === "room";
      case "forks":
        return conversation.kind === "fork";
    }
  };

  if (input.conversationId !== undefined) {
    const target = input.authorized.find(
      (candidate) => candidate.conversationId === input.conversationId,
    );
    if (target === undefined) {
      return Effect.fail(
        capabilityDenied("Requested conversation is outside this Bot's authorized history scope."),
      );
    }
    return Effect.succeed(matchesScope(target) ? [target] : []);
  }

  return Effect.succeed(input.authorized.filter(matchesScope));
}
