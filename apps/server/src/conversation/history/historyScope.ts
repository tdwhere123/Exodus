import { readActiveProjectIdsInTx } from "../../access/project-grants/ProjectGrants.ts";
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
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { findMainContextByTopicInTx } from "../main/mainContext.ts";
import {
  readCurrentMainBindingInTx,
  readMainSegmentInTx,
  readOriginalMainRequestInTx,
} from "../main/mainStore.ts";
import {
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../source/reader/personaAccess.ts";

export interface BotHistoryPrincipal {
  readonly kind: "credential";
  readonly credential: ToolExecutionCredential;
}

export type BotHistoryError =
  | { readonly _tag: "capability_denied"; readonly reason: string }
  | { readonly _tag: "invalid_request"; readonly reason: string }
  | { readonly _tag: "internal_fault" };

export interface AuthorizedHistoryConversation {
  readonly conversationId: ConversationId;
  readonly kind: ConversationKind;
  readonly title: typeof TrimmedNonEmptyString.Type;
  readonly botId: BotId | null;
  readonly roomId: RoomId | null;
  readonly projectId: ProjectId | null;
  // Only the caller's own Main is restricted; undefined retains cross-conversation history.
  readonly matterId?: string | null;
  readonly topicLocation?: { readonly projectId: ProjectId | null; readonly cwd: string };
  readonly safeTopicHistory?: true;
  readonly personalReadCaller?: ExecutionCallerContext;
}

export interface AuthorizedHistoryScope {
  readonly conversations: ReadonlyArray<AuthorizedHistoryConversation>;
  readonly activeProjectIds: ReadonlySet<ProjectId>;
  readonly mainScope: string | undefined;
}

interface ActiveBotAndBindingRow {
  readonly bot_name: string;
  readonly lifecycle: string;
  readonly deletion_barrier_at: string | null;
  readonly binding_status: string;
  readonly matter_id: string | null;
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

export const HISTORY_RECORD_INACCESSIBLE_REASON = "Referenced history record is not accessible.";

const capabilityDenied = (reason: string): BotHistoryError => ({
  _tag: "capability_denied",
  reason,
});

export const historyRecordInaccessible = (): BotHistoryError =>
  capabilityDenied(HISTORY_RECORD_INACCESSIBLE_REASON);

export const invalidRequest = (reason: string): BotHistoryError => ({
  _tag: "invalid_request",
  reason,
});

export const isBotHistoryError = (error: unknown): error is BotHistoryError =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  (error._tag === "capability_denied" ||
    error._tag === "invalid_request" ||
    error._tag === "internal_fault");

export const resolveAuthorizedHistoryCaller = Effect.fn("BotHistoryScope.resolveCaller")(function* (
  authorization: SourceAuthorization.SourceAuthorization["Service"],
  principal: BotHistoryPrincipal,
  toolName: string,
): Effect.fn.Return<ExecutionCallerContext, BotHistoryError> {
  const caller = yield* readToolExecutionCaller(authorization, principal.credential, toolName).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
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
});

const toRoomConversation = (row: ActiveRoomRow): AuthorizedHistoryConversation => ({
  conversationId: ConversationId.make(row.conversation_id),
  kind: "room",
  title: TrimmedNonEmptyString.make(row.name.trim() || "Room"),
  botId: null,
  roomId: RoomId.make(row.room_id),
  projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
});

const loadRoomMemberConversationsInTx = Effect.fn("BotHistoryScope.loadRoomMemberConversations")(
  function* (sql: SqlClient.SqlClient, caller: ExecutionCallerContext) {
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
    return rooms.map(toRoomConversation);
  },
);

const loadBotOwnedConversationsInTx = Effect.fn("BotHistoryScope.loadBotOwnedConversations")(
  function* (
    sql: SqlClient.SqlClient,
    caller: ExecutionCallerContext,
    botName: string,
    activeProjectIds: ReadonlySet<ProjectId>,
  ) {
    const mainAndForks = yield* sql<MainOrForkRow>`
      SELECT
        c.conversation_id,
        c.kind,
        CASE
          WHEN c.kind = 'fork' THEN COALESCE(f.title, 'Fork')
          ELSE ${botName}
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
    const allowedMainAndForks = mainAndForks.filter(
      (row) =>
        row.kind !== "fork" ||
        row.project_id === null ||
        activeProjectIds.has(ProjectId.make(row.project_id)),
    );
    return [
      ...allowedMainAndForks.map((row) => ({
        conversationId: ConversationId.make(row.conversation_id),
        kind: row.kind,
        title: TrimmedNonEmptyString.make(
          row.title.trim() || (row.kind === "main" ? "Main" : "Fork"),
        ),
        botId: caller.botId,
        roomId: null,
        projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
      })),
      ...activeRooms.map(toRoomConversation),
    ];
  },
);

const encodeMainScope = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(Schema.NullOr(Schema.String))),
);

export const loadAuthorizedConversationsInTx = Effect.fn(
  "BotHistoryScope.loadAuthorizedConversations",
)(function* (
  sql: SqlClient.SqlClient,
  caller: ExecutionCallerContext,
): Effect.fn.Return<AuthorizedHistoryScope, BotHistoryError | SqlError> {
  const [liveState] = yield* sql<ActiveBotAndBindingRow>`
    SELECT
      bot.name AS bot_name,
      bot.lifecycle,
      bot.deletion_barrier_at,
      binding.status AS binding_status,
      binding.matter_id
    FROM exodus_execution_bindings AS binding
    JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id
    WHERE binding.binding_id = ${caller.bindingId}
      AND binding.bot_id = ${caller.botId}
      AND binding.generation = ${caller.generation}
      AND binding.conversation_id = ${caller.conversationId}
      AND binding.thread_id = ${caller.threadId}
      AND binding.kind = ${caller.kind}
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

  const grantRows = yield* readActiveProjectIdsInTx(sql, caller.botId);
  const activeProjectIds = new Set(grantRows.map((row) => row.projectId));

  // Room members strictly inspect only their active Room; never leak bot_private Main/Fork history.
  const conversations =
    caller.kind === "room_member"
      ? yield* loadRoomMemberConversationsInTx(sql, caller)
      : yield* loadBotOwnedConversationsInTx(sql, caller, liveState.bot_name, activeProjectIds);

  const mainScope =
    caller.kind === "bot_main"
      ? encodeMainScope([caller.conversationId, liveState.matter_id])
      : undefined;
  return {
    activeProjectIds,
    mainScope,
    conversations: conversations.map((conversation) =>
      caller.kind === "bot_main" &&
      conversation.kind === "main" &&
      conversation.conversationId === caller.conversationId
        ? {
            ...conversation,
            matterId: liveState.matter_id,
            ...(caller.projectId === null ? { personalReadCaller: caller } : {}),
          }
        : conversation,
    ),
  };
});

// Topic access lasts for one original Main request. Resolve it afresh for
// every page and context window, including after a pointer or grant change.
export const loadRequestedHistoryInTx = Effect.fn("BotHistoryScope.requestedHistory")(function* (
  sql: SqlClient.SqlClient,
  caller: ExecutionCallerContext,
  principal: BotHistoryPrincipal,
  topic: string | undefined,
) {
  const scope = yield* loadAuthorizedConversationsInTx(sql, caller);
  if (topic === undefined) return { ...scope, topicBindingId: undefined };
  const main = scope.conversations.find(
    (item) => item.kind === "main" && item.conversationId === caller.conversationId,
  );
  if (caller.kind !== "bot_main" || !main) return yield* Effect.fail(historyRecordInaccessible());
  const current = yield* readCurrentMainBindingInTx(caller.conversationId);
  const runId = principal.credential.execution.runId;
  const source = yield* readOriginalMainRequestInTx(runId);
  if (!current || current.bindingId !== caller.bindingId || source?.bindingId !== current.bindingId)
    return yield* Effect.fail(historyRecordInaccessible());
  const bindingId = yield* findMainContextByTopicInTx(current, source.text, topic, "lookup");
  if (!bindingId) return yield* Effect.fail(historyRecordInaccessible());
  const target = yield* readMainSegmentInTx(caller.conversationId, caller.botId, { bindingId });
  if (
    !target ||
    target.status !== "valid" ||
    (target.projectId !== null && !scope.activeProjectIds.has(target.projectId))
  )
    return yield* Effect.fail(historyRecordInaccessible());
  const [closedOwn] = yield* sql`SELECT 1 FROM exodus_matters
    WHERE matter_id=${target.matterId} AND manager_bot_id=${caller.botId}
      AND status IN ('paused','completed')`;
  return {
    conversations: [
      {
        ...main,
        matterId: target.matterId,
        topicLocation: { projectId: target.projectId, cwd: target.cwd },
        ...(closedOwn ? { safeTopicHistory: true as const } : {}),
      },
    ],
    activeProjectIds: scope.activeProjectIds,
    mainScope: encodeMainScope([caller.bindingId, runId, bindingId, topic]),
    topicBindingId: target.matterId === null ? bindingId : undefined,
  };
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
      return Effect.fail(historyRecordInaccessible());
    }
    return Effect.succeed(matchesScope(target) ? [target] : []);
  }

  return Effect.succeed(input.authorized.filter(matchesScope));
}
