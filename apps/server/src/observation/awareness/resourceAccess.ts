import {
  ProjectId,
  BotId,
  ObservationSubscriptionId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionCallerContext } from "@exodus/contracts/access";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type {
  ResourceRefDenyReason,
  ResourceRefResolution,
  ResourceRefRoute,
} from "@exodus/contracts/protocol/resource-ref";
import type { SourceRef } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as HumanPrincipal from "../../access/session/HumanPrincipal.ts";
import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { decodeSnapshotDisclosurePins } from "../../access/disclosure/sourceDisclosureStore.ts";
import type { ViewScopeFailure } from "../../content/rich/richViewAccess.ts";

export type ResolverActor =
  | { readonly kind: "principal"; readonly principal: HumanPrincipal.VerifiedHumanPrincipal }
  | { readonly kind: "caller"; readonly caller: ExecutionCallerContext };

type BindingRow = {
  readonly bindingId: string;
  readonly conversationId: string | null;
  readonly botId: string;
  readonly kind: string;
  readonly generation: number;
  readonly projectId: string | null;
  readonly threadId: string;
  readonly status: string;
  readonly lifecycle: string;
};

export type LiveBindingCheck =
  | { readonly ok: true; readonly caller: ExecutionCallerContext }
  | { readonly ok: false; readonly resolution: ResourceRefResolution };

const decodeCaller = Schema.decodeUnknownEffect(ExecutionCallerContext);

export const denyResolution = (reason: ResourceRefDenyReason): ResourceRefResolution => ({
  status: "denied",
  reason,
});

export const allowResolution = (route: ResourceRefRoute): ResourceRefResolution => ({
  status: "allowed",
  route,
});

export const asInternalFault = (cause: unknown) =>
  Effect.logError("Exodus milestone deep-link lookup failed", cause).pipe(
    Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const satisfies InternalFault)),
  );

export const isDeletedBotLifecycle = (lifecycle: string | null, deletionBarrierAt: string | null) =>
  lifecycle === "deleting" || lifecycle === "deleted" || deletionBarrierAt !== null;

const normalizeBindingConversationId = (row: BindingRow): string | null =>
  row.kind === "ephemeral_worker" && row.conversationId === null
    ? `detached:${row.bindingId}`
    : row.conversationId;

const matchesCallerBinding = (row: BindingRow, expected: ExecutionCallerContext): boolean =>
  row.bindingId === expected.bindingId &&
  row.botId === expected.botId &&
  row.kind === expected.kind &&
  row.generation === expected.generation &&
  row.projectId === expected.projectId &&
  row.threadId === expected.threadId &&
  normalizeBindingConversationId(row) === expected.conversationId;

export const mapViewFailureToDenyReason = (failure: ViewScopeFailure): ResourceRefDenyReason => {
  if (failure.kind === "view_invalidated") {
    switch (failure.reason) {
      case "view_missing":
      case "view_deleted":
        return "not_found";
      case "author_bot_inactive":
      case "author_bot_deleted":
        return "bot_not_active";
      case "room_membership_denied":
        return "room_membership_denied";
      case "project_grant_revoked":
        return "project_grant_revoked";
      case "binding_invalidated":
        return "binding_invalidated";
      case "view_invalidated":
      case "conversation_unreachable":
        return "source_scope_denied";
    }
  }
  if (failure.reason === "conversation_unreachable" || failure.reason === "work_item_unavailable") {
    return "source_scope_denied";
  }
  return failure.reason;
};

export const buildSourceRouteMetadata = (
  source: SourceRef,
  actor: ResolverActor,
): Omit<ResourceRefRoute, "resource"> => {
  const { owner } = source;
  return {
    sourceId: source.sourceId,
    ...(owner.kind === "bot_private"
      ? { botId: owner.botId }
      : actor.kind === "caller" && owner.kind !== "user_private"
        ? { botId: actor.caller.botId }
        : {}),
    ...(owner.kind === "room" ? { roomId: owner.roomId } : {}),
    ...(owner.kind === "restricted_work" ? { workItemId: owner.workItemId } : {}),
    ...(owner.kind === "project"
      ? { projectId: owner.projectId }
      : actor.kind === "caller"
        ? { projectId: owner.kind === "user_private" ? null : actor.caller.projectId }
        : {}),
  };
};

export const verifyLiveCallerBinding = Effect.fn("MilestoneDeepLink.verifyLiveCallerBinding")(
  function* (expected: ExecutionCallerContext) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<BindingRow>`
      SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
             b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
             b.status, bot.lifecycle
      FROM exodus_execution_bindings AS b
      JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
      WHERE b.binding_id = ${expected.bindingId}
    `;
    if (row === undefined || !matchesCallerBinding(row, expected)) {
      return {
        ok: false,
        resolution: denyResolution("binding_invalidated"),
      } satisfies LiveBindingCheck;
    }
    if (row.lifecycle !== "active") {
      return {
        ok: false,
        resolution: denyResolution("bot_not_active"),
      } satisfies LiveBindingCheck;
    }
    if (row.status !== "valid") {
      return {
        ok: false,
        resolution: denyResolution("binding_invalidated"),
      } satisfies LiveBindingCheck;
    }
    const caller = yield* decodeCaller({
      bindingId: row.bindingId,
      conversationId: normalizeBindingConversationId(row),
      botId: row.botId,
      kind: row.kind,
      generation: row.generation,
      projectId: row.projectId,
      threadId: row.threadId,
    }).pipe(Effect.catch(asInternalFault));
    return { ok: true, caller } satisfies LiveBindingCheck;
  },
);

export const verifyBotProjectGrant = Effect.fn("MilestoneDeepLink.verifyBotProjectGrant")(
  function* (botId: BotId, projectId: ProjectId | null) {
    if (projectId === null) return undefined;
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readonly status: string }>`
      SELECT status FROM exodus_bot_project_grants
      WHERE bot_id = ${botId} AND project_id = ${projectId}
    `;
    if (row === undefined) return denyResolution("project_grant_missing");
    if (row.status !== "active") return denyResolution("project_grant_revoked");
    return undefined;
  },
);

export const verifyActiveRoomMember = Effect.fn("MilestoneDeepLink.verifyActiveRoomMember")(
  function* (botId: BotId, roomId: RoomId) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readonly status: string }>`
      SELECT status FROM exodus_room_members
      WHERE room_id = ${roomId} AND bot_id = ${botId}
    `;
    if (row === undefined || row.status !== "active") {
      return denyResolution("room_membership_denied");
    }
    return undefined;
  },
);

export const verifyCallerProjectAccess = Effect.fn("MilestoneDeepLink.verifyCallerProjectAccess")(
  function* (caller: ExecutionCallerContext, projectId: ProjectId) {
    if (caller.kind === "bot_fork" && caller.projectId !== projectId) {
      return denyResolution("fork_scope_denied");
    }
    if (caller.kind === "ephemeral_worker" && caller.projectId !== projectId) {
      return denyResolution("worker_scope_denied");
    }
    if (caller.kind === "room_member" && caller.projectId !== projectId) {
      return denyResolution("source_scope_denied");
    }
    return yield* verifyBotProjectGrant(caller.botId, projectId);
  },
);

export const verifyLiveProjectExists = Effect.fn("MilestoneDeepLink.verifyLiveProjectExists")(
  function* (projectId: ProjectId) {
    const sql = yield* SqlClient.SqlClient;
    const [project] = yield* sql`
      SELECT 1 FROM projection_projects
      WHERE project_id = ${projectId} AND deleted_at IS NULL
      LIMIT 1
    `;
    return project === undefined ? denyResolution("not_found") : undefined;
  },
);

export const verifyUserPrivateSubscriptionCaller = Effect.fn(
  "MilestoneDeepLink.verifyUserPrivateSubscriptionCaller",
)(function* (caller: ExecutionCallerContext, subscriptionId: ObservationSubscriptionId) {
  if (caller.kind === "room_member") {
    return denyResolution("source_scope_denied");
  }
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  if (caller.kind === "ephemeral_worker") {
    const [snapRow] = yield* sql<{ readonly snapshotJson: string | null }>`
      SELECT snap.snapshot_json AS snapshotJson
      FROM exodus_execution_snapshots AS snap
      WHERE snap.binding_id = ${caller.bindingId}
      ORDER BY snap.rowid DESC
      LIMIT 1
    `;
    if (snapRow?.snapshotJson == null) return denyResolution("source_scope_denied");
    const snapshot = yield* Effect.option(decodeSnapshotDisclosurePins(snapRow.snapshotJson));
    if (Option.isNone(snapshot)) return denyResolution("source_scope_denied");
    const pinned = (snapshot.value.disclosures ?? []).find(
      (entry) => entry.subscriptionId === subscriptionId,
    );
    if (pinned === undefined) return denyResolution("source_scope_denied");
    const [grant] = yield* sql`
      SELECT 1 FROM exodus_source_disclosure_grants AS g
      LEFT JOIN exodus_observation_rules AS r ON r.rule_id = g.rule_id
      WHERE g.disclosure_id = ${pinned.disclosureId}
        AND g.target_bot_id = ${caller.botId}
        AND g.subscription_id = ${subscriptionId}
        AND g.revision = ${pinned.revision}
        AND g.revoked_at IS NULL
        AND (g.expires_at IS NULL OR g.expires_at > ${now})
        AND (g.rule_id IS NULL OR (r.responsible_bot_id = ${caller.botId} AND r.status NOT IN ('revoked', 'unbound')))
      LIMIT 1
    `;
    return grant === undefined ? denyResolution("source_scope_denied") : undefined;
  }
  const [grant] = yield* sql`
    SELECT 1 FROM exodus_source_disclosure_grants
    WHERE subscription_id = ${subscriptionId}
      AND target_bot_id = ${caller.botId}
      AND rule_id IS NULL
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > ${now})
    LIMIT 1
  `;
  return grant === undefined ? denyResolution("source_scope_denied") : undefined;
});

export const authorizeFormalSourceForActor = Effect.fn("MilestoneDeepLink.authorizeFormalSource")(
  function* (
    authorization: SourceAuthorization.SourceAuthorization["Service"],
    source: SourceRef,
    actor: ResolverActor,
  ) {
    if (actor.kind === "principal") {
      if (authorization.authorizeHumanSourceRead === undefined) {
        return denyResolution("source_scope_denied");
      }
      const access = yield* authorization.authorizeHumanSourceRead(actor.principal, source);
      return access.decision === "deny" ? denyResolution(access.reason) : undefined;
    }
    const access = yield* authorization.authorizeSourceRead(actor.caller, source);
    return access.decision === "deny" ? denyResolution(access.reason) : undefined;
  },
);
