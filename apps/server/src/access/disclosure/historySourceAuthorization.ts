import { mayReplayPersonalReadThreadInTx } from "../personal-read/personalReadHistory.ts";
import { readGrantFactsInTx } from "../project-grants/ProjectGrants.ts";
import { PolicyEngine } from "../policy/PolicyEngine.ts";
import type {
  AuthorizationDecision,
  AuthorizationDenyReason,
  ExecutionCallerContext,
} from "@exodus/contracts/access";
import { ProjectId, type BotId, type RoomId } from "@exodus/contracts/protocol/identity";
import type { SourceRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

const deny = (reason: AuthorizationDenyReason): AuthorizationDecision => ({
  decision: "deny",
  reason,
});

const allowExodus: AuthorizationDecision = { decision: "allow", subject: "exodus" };

export const authorizeGrantInTx = Effect.fn("ExodusSourceAuthorization.authorizeGrant")(function* (
  botId: BotId,
  projectId: ProjectId,
) {
  return PolicyEngine.projectGrants.authorize(yield* readGrantFactsInTx(botId, projectId));
});

const ceilingAllowsRead = (raw: string) => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.includes("read");
  } catch {
    return false;
  }
};

const authorizeHostGrantInTx = Effect.fn("ExodusSourceAuthorization.authorizeHostGrant")(function* (
  botId: BotId,
  environmentId: string,
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly status: string;
    readonly capability_ceiling_json: string;
  }>`
      SELECT status, capability_ceiling_json
      FROM exodus_bot_host_grants
      WHERE bot_id = ${botId}
        AND environment_id = ${environmentId}
        AND (project_id IS NULL OR project_id = ${projectId})
    `;
  if (
    rows.some((row) => row.status === "active" && ceilingAllowsRead(row.capability_ceiling_json))
  ) {
    return allowExodus;
  }
  if (rows.some((row) => row.status === "revoked")) return deny("host_grant_revoked");
  return deny("host_grant_missing");
});

const authorizeCallerProjectInTx = Effect.fn("ExodusSourceAuthorization.authorizeCallerProject")(
  function* (caller: ExecutionCallerContext, projectId: ProjectId) {
    const sql = yield* SqlClient.SqlClient;
    const [binding] = yield* sql<{ readonly environment_id: string }>`
      SELECT environment_id FROM exodus_execution_bindings WHERE binding_id = ${caller.bindingId}
    `;
    const environmentId = binding?.environment_id ?? "local";
    if (environmentId === "local") return yield* authorizeGrantInTx(caller.botId, projectId);
    return yield* authorizeHostGrantInTx(caller.botId, environmentId, projectId);
  },
);

export const authorizeProjectScopeReadOnlyInTx = Effect.fn(
  "ExodusSourceAuthorization.authorizeProjectScopeReadOnly",
)(function* (caller: ExecutionCallerContext, targetProjectId: ProjectId) {
  if (caller.kind === "bot_fork" && caller.projectId !== targetProjectId) {
    return deny("fork_scope_denied");
  }
  if (caller.kind === "ephemeral_worker" && caller.projectId !== targetProjectId) {
    return deny("worker_scope_denied");
  }
  if (caller.kind === "room_member" && caller.projectId !== targetProjectId) {
    return deny("source_scope_denied");
  }
  return yield* authorizeCallerProjectInTx(caller, targetProjectId);
});

const authorizeHistoryRoomSource = Effect.fn("HistorySourceAuthorization.authorizeRoom")(function* (
  caller: ExecutionCallerContext,
  roomId: RoomId,
  hasConversation: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  if (caller.kind === "room_member") {
    if (!hasConversation) return deny("room_membership_denied");
    const [row] = yield* sql`
      SELECT 1 FROM exodus_conversations AS conversation
      WHERE conversation.conversation_id = ${caller.conversationId}
        AND conversation.room_id = ${roomId}
        AND EXISTS (
          SELECT 1 FROM exodus_room_members AS member
          WHERE member.room_id = conversation.room_id
            AND member.bot_id = ${caller.botId}
            AND member.status = 'active'
        )
    `;
    return row === undefined ? deny("room_membership_denied") : allowExodus;
  }
  const [row] = yield* sql`
    SELECT 1
    FROM exodus_room_members AS member
    JOIN exodus_rooms AS room ON room.room_id = member.room_id
    JOIN exodus_conversations AS conversation ON conversation.conversation_id = room.conversation_id
    WHERE member.room_id = ${roomId}
      AND member.bot_id = ${caller.botId}
      AND member.status = 'active'
      AND conversation.kind = 'room'
    LIMIT 1
  `;
  return row === undefined ? deny("room_membership_denied") : allowExodus;
});

const authorizeHistoryThreadMessage = Effect.fn(
  "HistorySourceAuthorization.authorizeThreadMessage",
)(function* (
  caller: ExecutionCallerContext,
  source: SourceRef & {
    readonly locator: { readonly kind: "thread_message" };
    readonly owner:
      | { readonly kind: "bot_private"; readonly botId: BotId }
      | { readonly kind: "project"; readonly projectId: ProjectId };
  },
) {
  if (caller.kind !== "bot_main" && caller.kind !== "bot_fork") {
    return deny("source_scope_denied");
  }
  const sql = yield* SqlClient.SqlClient;
  if (source.owner.kind === "bot_private") {
    if (caller.botId !== source.owner.botId) return deny("source_scope_denied");
    const [binding] = yield* sql<{ readonly project_id: string | null }>`
        SELECT project_id
        FROM exodus_execution_bindings
        WHERE thread_id = ${source.locator.threadId}
          AND bot_id = ${caller.botId}
          AND kind IN ('bot_main', 'bot_fork')
          AND conversation_id IS NOT NULL
        LIMIT 1
      `;
    if (binding === undefined) return deny("source_scope_denied");
    if (binding.project_id !== null) {
      const grant = yield* authorizeCallerProjectInTx(caller, ProjectId.make(binding.project_id));
      if (grant.decision === "deny") return grant;
    }
    return allowExodus;
  }

  const grant = yield* authorizeCallerProjectInTx(caller, source.owner.projectId);
  if (grant.decision === "deny") return grant;
  const [binding] = yield* sql<{ readonly ok: number }>`
      SELECT 1 AS ok
      FROM exodus_execution_bindings
      WHERE thread_id = ${source.locator.threadId}
        AND bot_id = ${caller.botId}
        AND kind IN ('bot_main', 'bot_fork')
        AND conversation_id IS NOT NULL
        AND project_id = ${source.owner.projectId}
      LIMIT 1
    `;
  return binding === undefined ? deny("source_scope_denied") : allowExodus;
});

export const authorizeHistorySourceInTx = Effect.fn(
  "HistorySourceAuthorization.authorizeHistorySourceInTx",
)(function* (
  caller: ExecutionCallerContext,
  hasConversation: boolean,
  source: SourceRef,
): Effect.fn.Return<AuthorizationDecision, SqlError, SqlClient.SqlClient> {
  if (caller.kind === "ephemeral_worker") return deny("worker_scope_denied");
  if (
    source.locator.kind === "thread_message" &&
    !(yield* mayReplayPersonalReadThreadInTx(caller, source.locator.threadId))
  ) {
    return deny("source_scope_denied");
  }
  if (source.publicationStatus !== "committed" || source.deletedAt !== null) {
    return deny("source_scope_denied");
  }
  const location = source.metadata?.location;
  if (location?.kind === "project_relative") {
    const locationGrant = yield* authorizeCallerProjectInTx(caller, location.projectId);
    if (locationGrant.decision === "deny") return locationGrant;
  }
  if (source.owner.kind === "room") {
    if (source.locator.kind !== "room_message" || source.locator.roomId !== source.owner.roomId) {
      return deny("source_scope_denied");
    }
    return yield* authorizeHistoryRoomSource(caller, source.owner.roomId, hasConversation);
  }
  if (source.owner.kind === "bot_private" || source.owner.kind === "project") {
    if (source.locator.kind !== "thread_message") return deny("source_scope_denied");
    return yield* authorizeHistoryThreadMessage(caller, {
      ...source,
      owner: source.owner,
      locator: source.locator,
    });
  }
  return deny("source_scope_denied");
});
