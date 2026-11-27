import { ProjectId, type ThreadId } from "@exodus/contracts";
import {
  BindingId,
  BotId,
  ConversationId,
  type DeepLinkResolution,
  type DeepLinkRoute,
  type DeepLinkTarget,
  ExecutionCallerContext,
  type InternalFault,
  RoomId,
  SourceId,
  SourceOwner,
  WorkItemId,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as HumanPrincipal from "../authorization/HumanPrincipal.ts";
import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import { decodeSnapshotDisclosurePins } from "../authorization/sourceDisclosureStore.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";

export type { DeepLinkResolution, DeepLinkRoute, DeepLinkTarget };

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
    readonly openForPrincipal: (
      target: DeepLinkTarget,
      principal: HumanPrincipal.VerifiedHumanPrincipal,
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
    if (row.botId !== caller.botId || row.lifecycle !== "active") {
      return deny("source_scope_denied");
    }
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

  const verifyWorkItemDisclosuresLiveInTx = Effect.fn("MilestoneDeepLink.verifyWorkDisclosures")(
    function* (workItemId: WorkItemId, targetBotId: BotId, audienceKind: SourceOwner["kind"]) {
      const [attempt] = yield* sql<{ readonly snapshotJson: string | null }>`
      SELECT snap.snapshot_json AS snapshotJson
      FROM exodus_work_items AS wi
      JOIN exodus_work_attempts AS att ON att.attempt_id = wi.current_attempt_id
      JOIN exodus_execution_snapshots AS snap ON snap.snapshot_id = att.execution_snapshot_id
      WHERE wi.work_item_id = ${workItemId}
      LIMIT 1
    `;
      if (attempt?.snapshotJson == null) return true;
      const snapshot = yield* Effect.option(decodeSnapshotDisclosurePins(attempt.snapshotJson));
      if (Option.isNone(snapshot)) return false;
      const disclosures = snapshot.value.disclosures ?? [];
      if (disclosures.length === 0) return true;
      if (audienceKind === "room" || audienceKind === "project") return false;
      const now = DateTime.formatIso(yield* DateTime.now);
      for (const pinned of disclosures) {
        const [row] = yield* sql`
        SELECT 1 FROM exodus_source_disclosure_grants
        WHERE disclosure_id = ${pinned.disclosureId}
          AND target_bot_id = ${targetBotId}
          AND revision = ${pinned.revision}
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > ${now})
        LIMIT 1
      `;
        if (row === undefined) return false;
      }
      return true;
    },
  );

  const openWorkItem = Effect.fn("MilestoneDeepLink.openWorkItem")(function* (
    caller: ExecutionCallerContext,
    workItemId: WorkItemId,
  ) {
    const [item] = yield* sql<{
      readonly originConversationId: string | null;
      readonly originAudienceJson: string;
      readonly responsibleBotId: string;
      readonly projectId: string | null;
    }>`
      SELECT origin_conversation_id AS originConversationId,
             origin_audience_json AS originAudienceJson,
             responsible_bot_id AS responsibleBotId,
             project_id AS projectId
      FROM exodus_work_items WHERE work_item_id = ${workItemId}
    `;
    if (item === undefined) return deny("not_found");
    const audience = decodeAudience(item.originAudienceJson);
    if (Option.isNone(audience)) return deny("source_scope_denied");
    const [attempt] = yield* sql<{ readonly attemptId: string }>`
      SELECT attempt_id AS attemptId FROM exodus_work_attempts
      WHERE work_item_id = ${workItemId} AND child_thread_id = ${caller.threadId}
    `;
    if (attempt === undefined) {
      if (item.originConversationId === null) {
        if (audience.value.kind === "bot_private") {
          if (
            caller.botId !== audience.value.botId ||
            (caller.kind !== "bot_main" && caller.kind !== "bot_fork")
          ) {
            return deny("source_scope_denied");
          }
        } else if (audience.value.kind === "room") {
          const membership = yield* authorizeRoomMember(caller.botId, audience.value.roomId);
          if (membership !== undefined) return membership;
        } else {
          return deny("source_scope_denied");
        }
      } else if (item.originConversationId !== caller.conversationId) {
        if (audience.value.kind !== "room") {
          return deny("source_scope_denied");
        }
        const membership = yield* authorizeRoomMember(caller.botId, audience.value.roomId);
        if (membership !== undefined) return membership;
      } else if (audience.value.kind === "bot_private" && caller.botId !== audience.value.botId) {
        return deny("source_scope_denied");
      }
      if (caller.botId !== item.responsibleBotId && audience.value.kind !== "room") {
        return deny("source_scope_denied");
      }
    }
    if (
      !(yield* verifyWorkItemDisclosuresLiveInTx(
        workItemId,
        BotId.make(item.responsibleBotId),
        audience.value.kind,
      ))
    ) {
      return deny("source_scope_denied");
    }
    const grant = yield* authorizeGrant(
      caller.botId,
      item.projectId === null ? null : ProjectId.make(item.projectId),
    );
    if (grant !== undefined) return grant;
    return allow({
      workItemId,
      ...(item.originConversationId === null
        ? {}
        : { conversationId: ConversationId.make(item.originConversationId) }),
      ...(audience.value.kind === "room" ? { roomId: audience.value.roomId } : {}),
      botId: caller.botId,
      projectId: item.projectId === null ? null : ProjectId.make(item.projectId),
    });
  });

  const openSource = Effect.fn("MilestoneDeepLink.openSource")(function* (
    caller: ExecutionCallerContext,
    sourceId: SourceId,
  ) {
    const source = yield* lookupFormalSource(sourceId).pipe(Effect.catch(asFault));
    if (source === undefined || source.deletedAt !== null) return deny("not_found");
    const access = yield* authorization.authorizeSourceRead(caller, source);
    if (access.decision === "deny") return deny(access.reason);
    const owner = source.owner;
    return allow({
      sourceId,
      ...(owner.kind === "user_private"
        ? {}
        : { botId: owner.kind === "bot_private" ? owner.botId : caller.botId }),
      ...(owner.kind === "room" ? { roomId: owner.roomId } : {}),
      ...(owner.kind === "restricted_work" ? { workItemId: owner.workItemId } : {}),
      projectId:
        owner.kind === "project"
          ? owner.projectId
          : owner.kind === "user_private"
            ? null
            : caller.projectId,
    });
  });

  const openThreadForPrincipalInTx = Effect.fn("MilestoneDeepLink.openPrincipalThread")(function* (
    target: Extract<DeepLinkTarget, { kind: "thread" }>,
  ) {
    const [row] = yield* sql<{
      readonly bindingId: string;
      readonly conversationId: string | null;
      readonly botId: string;
      readonly projectId: string | null;
      readonly status: string;
      readonly lifecycle: string;
    }>`
        SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
               b.project_id AS projectId, b.status, bot.lifecycle
        FROM exodus_execution_bindings AS b
        JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
        WHERE b.thread_id = ${target.threadId}
        ORDER BY b.generation DESC, b.rowid DESC
        LIMIT 1
      `;
    if (row === undefined) return deny("not_found");
    if (row.lifecycle !== "active") return deny("bot_not_active");
    if (row.status !== "valid") return deny("binding_invalidated");
    return allow({
      ...(row.conversationId === null
        ? {}
        : { conversationId: ConversationId.make(row.conversationId) }),
      threadId: target.threadId,
      botId: BotId.make(row.botId),
      bindingId: BindingId.make(row.bindingId),
      projectId: row.projectId === null ? null : ProjectId.make(row.projectId),
    });
  });

  const openRoomForPrincipalInTx = Effect.fn("MilestoneDeepLink.openPrincipalRoom")(function* (
    target: Extract<DeepLinkTarget, { kind: "room" }>,
  ) {
    const [room] = yield* sql<{
      readonly conversationId: string;
      readonly coordinatorBotId: string;
      readonly projectId: string | null;
      readonly lifecycle: string;
    }>`
      SELECT r.conversation_id AS conversationId, r.coordinator_bot_id AS coordinatorBotId,
             r.project_id AS projectId, bot.lifecycle
      FROM exodus_rooms AS r
      JOIN exodus_bots AS bot ON bot.bot_id = r.coordinator_bot_id
      WHERE r.room_id = ${target.roomId}
    `;
    if (room === undefined) return deny("not_found");
    if (room.lifecycle === "deleted") return deny("bot_not_active");
    return allow({
      roomId: target.roomId,
      conversationId: ConversationId.make(room.conversationId),
      botId: BotId.make(room.coordinatorBotId),
      projectId: room.projectId === null ? null : ProjectId.make(room.projectId),
    });
  });

  const openConversationForPrincipalInTx = Effect.fn("MilestoneDeepLink.openPrincipalConversation")(
    function* (target: Extract<DeepLinkTarget, { kind: "conversation" }>) {
      const [conv] = yield* sql<{
        readonly kind: string;
        readonly botId: string | null;
        readonly roomId: string | null;
        readonly projectId: string | null;
        readonly lifecycle: string | null;
      }>`
      SELECT c.kind, c.bot_id AS botId, c.room_id AS roomId, c.project_id AS projectId,
             b.lifecycle
      FROM exodus_conversations AS c
      LEFT JOIN exodus_bots AS b ON b.bot_id = c.bot_id
      WHERE c.conversation_id = ${target.conversationId}
    `;
      if (conv === undefined) return deny("not_found");
      if (conv.kind === "room") {
        return conv.roomId === null
          ? deny("not_found")
          : allow({
              roomId: RoomId.make(conv.roomId),
              conversationId: target.conversationId,
              projectId: conv.projectId === null ? null : ProjectId.make(conv.projectId),
            });
      }
      if (conv.lifecycle !== "active") return deny("bot_not_active");
      const [binding] = yield* sql<{
        readonly bindingId: string;
        readonly threadId: string;
        readonly projectId: string | null;
      }>`
      SELECT binding_id AS bindingId, thread_id AS threadId, project_id AS projectId
      FROM exodus_execution_bindings
      WHERE conversation_id = ${target.conversationId} AND status = 'valid'
      ORDER BY generation DESC, rowid DESC
      LIMIT 1
    `;
      return allow({
        conversationId: target.conversationId,
        ...(binding === undefined
          ? { projectId: conv.projectId === null ? null : ProjectId.make(conv.projectId) }
          : {
              threadId: binding.threadId as ThreadId,
              bindingId: BindingId.make(binding.bindingId),
              projectId: binding.projectId === null ? null : ProjectId.make(binding.projectId),
            }),
        ...(conv.botId === null ? {} : { botId: BotId.make(conv.botId) }),
      });
    },
  );

  const openWorkItemForPrincipalInTx = Effect.fn("MilestoneDeepLink.openPrincipalWorkItem")(
    function* (target: Extract<DeepLinkTarget, { kind: "workItem" }>) {
      const [item] = yield* sql<{
        readonly originConversationId: string | null;
        readonly originAudienceJson: string;
        readonly responsibleBotId: string;
        readonly projectId: string | null;
        readonly lifecycle: string;
      }>`
        SELECT wi.origin_conversation_id AS originConversationId,
               wi.origin_audience_json AS originAudienceJson,
               wi.responsible_bot_id AS responsibleBotId,
               wi.project_id AS projectId,
               bot.lifecycle
        FROM exodus_work_items AS wi
        JOIN exodus_bots AS bot ON bot.bot_id = wi.responsible_bot_id
        WHERE wi.work_item_id = ${target.workItemId}
      `;
      if (item === undefined) return deny("not_found");
      if (item.lifecycle !== "active") return deny("bot_not_active");
      const audience = decodeAudience(item.originAudienceJson);
      return allow({
        workItemId: target.workItemId,
        ...(item.originConversationId === null
          ? {}
          : { conversationId: ConversationId.make(item.originConversationId) }),
        ...(Option.isSome(audience) && audience.value.kind === "room"
          ? { roomId: audience.value.roomId }
          : {}),
        botId: BotId.make(item.responsibleBotId),
        projectId: item.projectId === null ? null : ProjectId.make(item.projectId),
      });
    },
  );

  const openSourceForPrincipalInTx = Effect.fn("MilestoneDeepLink.openPrincipalSource")(function* (
    target: Extract<DeepLinkTarget, { kind: "source" }>,
    principal: HumanPrincipal.VerifiedHumanPrincipal,
  ) {
    const source = yield* lookupFormalSource(target.sourceId).pipe(Effect.catch(asFault));
    if (source === undefined || source.deletedAt !== null) return deny("not_found");
    if (authorization.authorizeHumanSourceRead === undefined) return deny("source_scope_denied");
    const access = yield* authorization.authorizeHumanSourceRead(principal, source);
    if (access.decision === "deny") return deny(access.reason);
    const { owner } = source;
    return allow({
      sourceId: target.sourceId,
      ...(owner.kind === "bot_private" ? { botId: owner.botId } : {}),
      ...(owner.kind === "room" ? { roomId: owner.roomId } : {}),
      ...(owner.kind === "restricted_work" ? { workItemId: owner.workItemId } : {}),
      ...(owner.kind === "project" ? { projectId: owner.projectId } : {}),
    });
  });

  const openForPrincipalInTx = Effect.fn("MilestoneDeepLink.openForPrincipalInTx")(function* (
    target: DeepLinkTarget,
    principal: HumanPrincipal.VerifiedHumanPrincipal,
  ) {
    if (!HumanPrincipal.isVerifiedHumanPrincipal(principal)) {
      return deny("source_scope_denied");
    }
    switch (target.kind) {
      case "thread":
        return yield* openThreadForPrincipalInTx(target);
      case "room":
        return yield* openRoomForPrincipalInTx(target);
      case "conversation":
        return yield* openConversationForPrincipalInTx(target);
      case "workItem":
        return yield* openWorkItemForPrincipalInTx(target);
      case "source":
        return yield* openSourceForPrincipalInTx(target, principal);
      default:
        return deny("not_found");
    }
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
    openForPrincipal: Effect.fn("MilestoneDeepLink.openForPrincipal")((target, principal) =>
      run(openForPrincipalInTx(target, principal), true),
    ),
  });
});

export const layer = Layer.effect(MilestoneDeepLink, make);
