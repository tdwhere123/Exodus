import { ProjectId, type ThreadId } from "@exodus/contracts";
import {
  type AuthorizationDenyReason,
  BindingId,
  BotId,
  ConversationId,
  ExecutionCallerContext,
  type InternalFault,
  RoomId,
  SourceId,
  SourceOwner,
  WorkItemId,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";

export type DeepLinkTarget =
  | { readonly kind: "thread"; readonly threadId: ThreadId }
  | { readonly kind: "conversation"; readonly conversationId: ConversationId }
  | { readonly kind: "room"; readonly roomId: RoomId }
  | { readonly kind: "workItem"; readonly workItemId: WorkItemId }
  | { readonly kind: "source"; readonly sourceId: SourceId };

export interface DeepLinkRoute {
  readonly conversationId?: ConversationId;
  readonly threadId?: ThreadId;
  readonly roomId?: RoomId;
  readonly workItemId?: WorkItemId;
  readonly sourceId?: SourceId;
  readonly botId?: BotId;
  readonly bindingId?: BindingId;
  readonly projectId?: ProjectId | null;
}

export type DeepLinkResolution =
  | { readonly status: "allowed"; readonly route: DeepLinkRoute }
  | { readonly status: "denied"; readonly reason: AuthorizationDenyReason | "not_found" };

const decodeCaller = Schema.decodeUnknownEffect(ExecutionCallerContext);
const decodeAudience = Schema.decodeUnknownOption(Schema.fromJsonString(SourceOwner));

const deny = (
  reason: Extract<DeepLinkResolution, { readonly status: "denied" }>["reason"],
): DeepLinkResolution => ({
  status: "denied",
  reason,
});

const allow = (route: DeepLinkRoute): DeepLinkResolution => ({ status: "allowed", route });

const asFault = (cause: unknown) =>
  Effect.logError("Exodus milestone deep-link lookup failed", cause).pipe(
    Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const satisfies InternalFault)),
  );

type LiveCheck =
  | { readonly ok: true; readonly caller: ExecutionCallerContext }
  | { readonly ok: false; readonly resolution: DeepLinkResolution };

type BindingRow = {
  readonly bindingId: string;
  readonly conversationId: string;
  readonly botId: string;
  readonly kind: string;
  readonly generation: number;
  readonly projectId: string | null;
  readonly threadId: string;
  readonly status: string;
  readonly lifecycle: string;
};

const matchesCaller = (row: BindingRow, expected: ExecutionCallerContext): boolean =>
  row.bindingId === expected.bindingId &&
  row.conversationId === expected.conversationId &&
  row.botId === expected.botId &&
  row.kind === expected.kind &&
  row.generation === expected.generation &&
  row.projectId === expected.projectId &&
  row.threadId === expected.threadId;

const requireLive = Effect.fn("MilestoneDeepLink.requireLive")(function* (
  expected: ExecutionCallerContext,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<BindingRow>`
    SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
           b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
           b.status, bot.lifecycle
    FROM exodus_execution_bindings AS b
    JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
    WHERE b.binding_id = ${expected.bindingId}
  `;
  if (row === undefined || !matchesCaller(row, expected)) {
    return { ok: false, resolution: deny("binding_invalidated") } satisfies LiveCheck;
  }
  if (row.lifecycle !== "active") {
    return { ok: false, resolution: deny("bot_not_active") } satisfies LiveCheck;
  }
  if (row.status !== "valid") {
    return { ok: false, resolution: deny("binding_invalidated") } satisfies LiveCheck;
  }
  const caller = yield* decodeCaller({
    bindingId: row.bindingId,
    conversationId: row.conversationId,
    botId: row.botId,
    kind: row.kind,
    generation: row.generation,
    projectId: row.projectId,
    threadId: row.threadId,
  }).pipe(Effect.catch(asFault));
  return { ok: true, caller } satisfies LiveCheck;
});

const authorizeGrant = Effect.fn("MilestoneDeepLink.authorizeGrant")(function* (
  botId: BotId,
  projectId: ProjectId | null,
) {
  if (projectId === null) return undefined;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly status: string }>`
    SELECT status FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectId}
  `;
  if (row === undefined) return deny("project_grant_missing");
  if (row.status !== "active") return deny("project_grant_revoked");
  return undefined;
});

const authorizeRoomMember = Effect.fn("MilestoneDeepLink.authorizeRoomMember")(function* (
  botId: BotId,
  roomId: RoomId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly status: string }>`
    SELECT status FROM exodus_room_members
    WHERE room_id = ${roomId} AND bot_id = ${botId}
  `;
  if (row === undefined || row.status !== "active") return deny("room_membership_denied");
  return undefined;
});

export class MilestoneDeepLink extends Context.Service<
  MilestoneDeepLink,
  {
    readonly open: (
      target: DeepLinkTarget,
      caller: ExecutionCallerContext,
    ) => Effect.Effect<DeepLinkResolution, InternalFault>;
  }
>()("@exodus/server/exodus/notifications/milestoneDeepLink") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const authorization = yield* SourceAuthorization.SourceAuthorization;

  const openThread = Effect.fn("MilestoneDeepLink.openThread")(function* (
    caller: ExecutionCallerContext,
    threadId: ThreadId,
  ) {
    const [row] = yield* sql<BindingRow>`
      SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
             b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
             b.status, bot.lifecycle
      FROM exodus_execution_bindings AS b
      JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
      WHERE b.thread_id = ${threadId}
    `;
    if (row === undefined) return deny("not_found");
    if (row.conversationId !== caller.conversationId) return deny("cross_conversation_denied");
    const grant = yield* authorizeGrant(
      caller.botId,
      row.projectId === null ? null : ProjectId.make(row.projectId),
    );
    if (grant !== undefined) return grant;
    return allow({
      conversationId: ConversationId.make(row.conversationId),
      threadId,
      botId: BotId.make(row.botId),
      bindingId: BindingId.make(row.bindingId),
      projectId: row.projectId === null ? null : ProjectId.make(row.projectId),
    });
  });

  const openRoom = Effect.fn("MilestoneDeepLink.openRoom")(function* (
    caller: ExecutionCallerContext,
    roomId: RoomId,
  ) {
    const [room] = yield* sql<{
      readonly conversationId: string;
      readonly projectId: string | null;
    }>`
      SELECT conversation_id AS conversationId, project_id AS projectId
      FROM exodus_rooms WHERE room_id = ${roomId}
    `;
    if (room === undefined) return deny("not_found");
    const membership = yield* authorizeRoomMember(caller.botId, roomId);
    if (membership !== undefined) return membership;
    const grant = yield* authorizeGrant(
      caller.botId,
      room.projectId === null ? null : ProjectId.make(room.projectId),
    );
    if (grant !== undefined) return grant;
    return allow({
      roomId,
      conversationId: ConversationId.make(room.conversationId),
      botId: caller.botId,
      projectId: room.projectId === null ? null : ProjectId.make(room.projectId),
    });
  });

  const openConversation = Effect.fn("MilestoneDeepLink.openConversation")(function* (
    caller: ExecutionCallerContext,
    conversationId: ConversationId,
  ) {
    const [row] = yield* sql<{
      readonly kind: string;
      readonly botId: string | null;
      readonly roomId: string | null;
    }>`
      SELECT kind, bot_id AS botId, room_id AS roomId
      FROM exodus_conversations WHERE conversation_id = ${conversationId}
    `;
    if (row === undefined) return deny("not_found");
    if (row.kind === "room") {
      if (row.roomId === null) return deny("not_found");
      return yield* openRoom(caller, RoomId.make(row.roomId));
    }
    if (caller.conversationId !== conversationId) return deny("cross_conversation_denied");
    if (row.botId !== caller.botId) return deny("source_scope_denied");
    const grant = yield* authorizeGrant(caller.botId, caller.projectId);
    if (grant !== undefined) return grant;
    return allow({
      conversationId,
      threadId: caller.threadId,
      botId: caller.botId,
      bindingId: caller.bindingId,
      projectId: caller.projectId,
    });
  });

  const openWorkItem = Effect.fn("MilestoneDeepLink.openWorkItem")(function* (
    caller: ExecutionCallerContext,
    workItemId: WorkItemId,
  ) {
    const [item] = yield* sql<{
      readonly originConversationId: string;
      readonly originAudienceJson: string;
      readonly projectId: string | null;
    }>`
      SELECT origin_conversation_id AS originConversationId,
             origin_audience_json AS originAudienceJson, project_id AS projectId
      FROM exodus_work_items WHERE work_item_id = ${workItemId}
    `;
    if (item === undefined) return deny("not_found");
    if (item.originConversationId !== caller.conversationId) {
      const [attempt] = yield* sql<{ readonly attemptId: string }>`
        SELECT attempt_id AS attemptId FROM exodus_work_attempts
        WHERE work_item_id = ${workItemId} AND child_thread_id = ${caller.threadId}
      `;
      if (attempt === undefined) {
        const audience = decodeAudience(item.originAudienceJson);
        if (Option.isNone(audience) || audience.value.kind !== "room") {
          return deny("source_scope_denied");
        }
        const membership = yield* authorizeRoomMember(caller.botId, audience.value.roomId);
        if (membership !== undefined) return membership;
      }
    }
    const grant = yield* authorizeGrant(
      caller.botId,
      item.projectId === null ? null : ProjectId.make(item.projectId),
    );
    if (grant !== undefined) return grant;
    return allow({
      workItemId,
      conversationId: ConversationId.make(item.originConversationId),
      botId: caller.botId,
      projectId: item.projectId === null ? null : ProjectId.make(item.projectId),
    });
  });

  const openSource = Effect.fn("MilestoneDeepLink.openSource")(function* (
    caller: ExecutionCallerContext,
    sourceId: SourceId,
  ) {
    const source = yield* lookupFormalSource(sourceId).pipe(Effect.catch(asFault));
    if (source === undefined) return deny("not_found");
    const access = yield* authorization.authorizeSourceRead(caller, source);
    if (access.decision === "deny") return deny(access.reason);
    const owner = source.owner;
    return allow({
      sourceId,
      botId: owner.kind === "bot_private" ? owner.botId : caller.botId,
      ...(owner.kind === "room" ? { roomId: owner.roomId } : {}),
      ...(owner.kind === "restricted_work" ? { workItemId: owner.workItemId } : {}),
      projectId: owner.kind === "project" ? owner.projectId : caller.projectId,
    });
  });

  // Route carries identity pointers only; this path never dispatches a model or orchestration command.
  const open = Effect.fn("MilestoneDeepLink.open")(function* (
    target: DeepLinkTarget,
    caller: ExecutionCallerContext,
  ) {
    const live = yield* requireLive(caller);
    if (live.ok === false) return live.resolution;
    switch (target.kind) {
      case "thread":
        return yield* openThread(live.caller, target.threadId);
      case "conversation":
        return yield* openConversation(live.caller, target.conversationId);
      case "room":
        return yield* openRoom(live.caller, target.roomId);
      case "workItem":
        return yield* openWorkItem(live.caller, target.workItemId);
      case "source":
        return yield* openSource(live.caller, target.sourceId);
      default:
        return deny("not_found");
    }
  });

  const run = (
    effect: Effect.Effect<DeepLinkResolution, SqlError | InternalFault, SqlClient.SqlClient>,
    readOnly: boolean,
  ) => {
    const executed = sql
      .withTransaction(effect)
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.catchTags({ SqlError: asFault }),
      );
    return readOnly ? executed.pipe(NodeSqliteClient.readOnly) : executed;
  };

  return MilestoneDeepLink.of({
    open: Effect.fn("MilestoneDeepLink.open")((target, caller) =>
      run(open(target, caller), target.kind !== "source"),
    ),
  });
});

export const layer = Layer.effect(MilestoneDeepLink, make);
