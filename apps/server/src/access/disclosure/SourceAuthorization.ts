import {
  ConversationId,
  type ProjectId,
  type ThreadId,
  type BindingId,
  type BotId,
  type ObservationRuleId,
  type RoomId,
  type SourceDisclosureId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import {
  ExecutionCallerContext,
  type AuthorizationDecision,
  type AuthorizationDenyReason,
  type ThreadOrProjectTarget,
} from "@exodus/contracts/access";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { SourceRef } from "@exodus/contracts/source";
import type { ToolId } from "@exodus/contracts/execution";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { restrictLiveTools } from "../tool-policy/liveToolAccess.ts";
import {
  readInboundPeerWorkerPermitInTx,
  readInboundPeerWorkerToolIdsInTx,
  isInboundPeerWorkerThreadInTx,
  type ExecutionCredential,
} from "../InboundPeerWorkerAuthorization.ts";
import { isRoomInvitationRunLiveInTx } from "./roomInvitationAuthority.ts";
import { SourceAccessLookupPort, defaultSourceAccessLookupPort } from "./sourceAccessPorts.ts";
import {
  hasLiveRoomWorkMembershipInTx,
  hasRoomConversationSourceReadInTx,
  hasRoomAutomationSourceReadInTx,
  requiresRoomMembership,
  type RoomAutomationWorkerAdmission,
} from "./roomSourceAuthorization.ts";
import {
  authorizeGrantInTx,
  authorizeHistorySourceInTx,
  authorizeProjectScopeReadOnlyInTx,
} from "./historySourceAuthorization.ts";
import {
  verifyCallerUserPrivateDisclosureInTx,
  verifyWorkItemDisclosuresLiveInTx,
} from "./sourceDisclosureStore.ts";
import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../session/HumanPrincipal.ts";

export type SourceReadPrincipal = ExecutionCallerContext | VerifiedHumanPrincipal;
export interface SourceReadAuthorizationOptions {
  readonly ruleId?: ObservationRuleId;
  readonly disclosureId?: SourceDisclosureId;
  // Supplied only by Worker admission after claiming the delivery in its transaction.
  readonly automationAdmission?: RoomAutomationWorkerAdmission;
}

const decodeCaller = Schema.decodeUnknownEffect(ExecutionCallerContext);

const deny = (reason: AuthorizationDenyReason): AuthorizationDecision => ({
  decision: "deny",
  reason,
});

const allowExodus: AuthorizationDecision = { decision: "allow", subject: "exodus" };
const allowNative: AuthorizationDecision = { decision: "allow", subject: "native" };

const asFault = (cause: unknown) =>
  Effect.logError("Exodus authorization lookup failed", cause).pipe(
    Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const)),
  );

type LiveCaller = {
  readonly caller: ExecutionCallerContext;
  readonly hasConversation: boolean;
  readonly status: string;
  readonly lifecycle: string;
  readonly isMain: number;
  readonly deletionBarrierAt: string | null;
};

type CallerRow = {
  readonly bindingId: string;
  readonly conversationId: string | null;
  readonly botId: string;
  readonly kind: string;
  readonly generation: number;
  readonly projectId: string | null;
  readonly threadId: string;
  readonly status: string;
  readonly lifecycle: string;
  readonly isMain: number;
  readonly deletionBarrierAt: string | null;
};

export function executionCallerConversationId(bindingId: string, conversationId: string | null) {
  return ConversationId.make(conversationId ?? `detached:${bindingId}`);
}

const loadLiveCaller = Effect.fn("ExodusSourceAuthorization.loadLiveCaller")(function* (
  rows: ReadonlyArray<CallerRow>,
) {
  const row = rows[0];
  if (row === undefined) return undefined;
  const { status, lifecycle, isMain, deletionBarrierAt, conversationId, ...rest } = row;
  if (conversationId === null && row.kind !== "ephemeral_worker") {
    return undefined;
  }
  const normalizedConversationId = executionCallerConversationId(row.bindingId, conversationId);
  return {
    caller: yield* decodeCaller({ ...rest, conversationId: normalizedConversationId }).pipe(
      Effect.orDie,
    ),
    hasConversation: conversationId !== null,
    status,
    lifecycle,
    isMain,
    deletionBarrierAt,
  } satisfies LiveCaller;
});

const loadLiveCallerWhere = Effect.fn("ExodusSourceAuthorization.loadLiveCallerWhere")(function* (
  target: { readonly bindingId: BindingId } | { readonly threadId: ThreadId },
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<CallerRow>`
    SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
           b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
           b.status, bot.lifecycle, bot.is_main AS isMain, bot.deletion_barrier_at AS deletionBarrierAt
    FROM exodus_execution_bindings AS b
    JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
    WHERE ${"bindingId" in target ? sql`b.binding_id = ${target.bindingId}` : sql`b.thread_id = ${target.threadId}`}
  `;
  return yield* loadLiveCaller(rows);
});

const loadLiveCallerByBinding = (bindingId: BindingId) => loadLiveCallerWhere({ bindingId });
const loadLiveCallerByThread = (threadId: ThreadId) => loadLiveCallerWhere({ threadId });

type CallerCheck =
  | ({ readonly ok: true } & Pick<LiveCaller, "caller" | "hasConversation">)
  | { readonly ok: false; readonly decision: AuthorizationDecision };

const requireLiveCaller = (
  live: LiveCaller | undefined,
  expected?: ExecutionCallerContext,
): CallerCheck => {
  if (
    live === undefined ||
    live.status !== "valid" ||
    (expected !== undefined &&
      (live.caller.generation !== expected.generation ||
        live.caller.botId !== expected.botId ||
        live.caller.conversationId !== expected.conversationId ||
        live.caller.kind !== expected.kind ||
        live.caller.projectId !== expected.projectId ||
        live.caller.threadId !== expected.threadId))
  ) {
    return { ok: false, decision: deny("binding_invalidated") };
  }
  if (live.lifecycle !== "active") return { ok: false, decision: deny("bot_not_active") };
  return { ok: true, caller: live.caller, hasConversation: live.hasConversation };
};

const authorizeGrant = authorizeGrantInTx;

const recordBindingProjectDependency = Effect.fn(
  "ExodusSourceAuthorization.recordBindingProjectDependency",
)(function* (bindingId: BindingId, projectId: ProjectId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_binding_source_dependencies (binding_id, project_id, recorded_at)
    VALUES (${bindingId}, ${projectId}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT (project_id, binding_id) DO NOTHING
  `;
});

const authorizeProjectScope = Effect.fn("ExodusSourceAuthorization.authorizeProjectScope")(
  function* (caller: ExecutionCallerContext, targetProjectId: ProjectId) {
    const decision = yield* authorizeProjectScopeReadOnlyInTx(caller, targetProjectId);
    if (decision.decision === "deny") return decision;
    yield* recordBindingProjectDependency(caller.bindingId, targetProjectId);
    return decision;
  },
);

const checkProjectAccessReadOnly = Effect.fn(
  "ExodusSourceAuthorization.checkProjectAccessReadOnly",
)(function* (identity: ExecutionCallerContext, targetProjectId: ProjectId) {
  const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId), identity);
  if (!live.ok) return live.decision;
  return yield* authorizeProjectScopeReadOnlyInTx(live.caller, targetProjectId);
});

const authorizeHistorySourceReadOnly = Effect.fn(
  "ExodusSourceAuthorization.authorizeHistorySourceReadOnly",
)(function* (identity: ExecutionCallerContext, source: SourceRef) {
  const liveRow = yield* loadLiveCallerByBinding(identity.bindingId);
  const live = requireLiveCaller(liveRow, identity);
  if (!live.ok) return live.decision;
  if (liveRow?.deletionBarrierAt !== null) return deny("bot_not_active");
  return yield* authorizeHistorySourceInTx(live.caller, live.hasConversation, source);
});

const authorizeProjectAccess = Effect.fn("ExodusSourceAuthorization.authorizeProjectAccess")(
  function* (identity: ExecutionCallerContext, targetProjectId: ProjectId) {
    const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId), identity);
    if (!live.ok) return live.decision;
    return yield* authorizeProjectScope(live.caller, targetProjectId);
  },
);

const authorizeBotPrivateSource = Effect.fn("ExodusSourceAuthorization.authorizeBotPrivateSource")(
  function* (identity: ExecutionCallerContext, ownerBotId: BotId) {
    const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId), identity);
    if (!live.ok) return live.decision;
    if (live.caller.kind === "room_member" || live.caller.botId !== ownerBotId) {
      return deny("source_scope_denied");
    }
    return allowExodus;
  },
);

const authorizeRoomSource = Effect.fn("ExodusSourceAuthorization.authorizeRoomSource")(function* (
  identity: ExecutionCallerContext,
  roomId: RoomId,
  requireMembership: boolean,
) {
  const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId), identity);
  if (!live.ok) return live.decision;
  return live.hasConversation &&
    live.caller.kind === "room_member" &&
    (yield* hasRoomConversationSourceReadInTx(live.caller, roomId, requireMembership))
    ? allowExodus
    : deny("room_membership_denied");
});

const authorizeWorkerRoomSource = Effect.fn("SourceAuthorization.authorizeWorkerRoomSource")(
  function* (
    identity: ExecutionCallerContext,
    source: SourceRef,
    options?: SourceReadAuthorizationOptions,
  ) {
    const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId), identity);
    if (!live.ok) return live.decision;
    if (
      live.hasConversation ||
      !(yield* hasRoomAutomationSourceReadInTx(live.caller, source, options?.automationAdmission))
    ) {
      return deny("room_membership_denied");
    }
    return live.caller.projectId === null
      ? allowExodus
      : yield* authorizeProjectScope(live.caller, live.caller.projectId);
  },
);

const authorizeUserPrivateSource = Effect.fn(
  "ExodusSourceAuthorization.authorizeUserPrivateSource",
)(function* (
  identity: ExecutionCallerContext,
  source: SourceRef,
  options?: SourceReadAuthorizationOptions,
) {
  const denied = deny("source_scope_denied");
  const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId), identity);
  if (!live.ok) return denied;
  const allowed = yield* verifyCallerUserPrivateDisclosureInTx({
    caller: live.caller,
    source,
    ...(options?.ruleId === undefined ? {} : { ruleId: options.ruleId }),
    ...(options?.disclosureId === undefined ? {} : { disclosureId: options.disclosureId }),
  });
  return allowed ? allowExodus : denied;
});

const authorizeRestrictedWorkSource = Effect.fn(
  "ExodusSourceAuthorization.authorizeRestrictedWorkSource",
)(function* (identity: ExecutionCallerContext, workItemId: WorkItemId, source: SourceRef) {
  const denied = deny("source_scope_denied");
  const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId), identity);
  if (!live.ok) return denied;

  const lookup = yield* SourceAccessLookupPort;
  const work = yield* lookup.readWorkItem(workItemId);
  if (work === undefined) return denied;
  const { caller } = live;
  if (caller.kind === "ephemeral_worker") {
    const attempt = yield* lookup.readWorkAttemptByChildThread(caller.threadId);
    if (attempt?.workItemId !== workItemId || attempt.bindingId !== caller.bindingId) return denied;
  } else {
    if (!live.hasConversation) return denied;
    const { audience, conversationId } = work.origin;
    const isBotPrivateOwner =
      audience.kind === "bot_private" &&
      caller.botId === audience.botId &&
      (caller.kind === "bot_main" || caller.kind === "bot_fork");
    if (conversationId === null) {
      if (!isBotPrivateOwner) return denied;
    } else {
      if (caller.conversationId !== conversationId) return denied;
      if (audience.kind === "bot_private") {
        if (!isBotPrivateOwner) return denied;
      } else if (audience.kind === "room") {
        const roomDecision = yield* authorizeRoomSource(caller, audience.roomId, true);
        if (
          roomDecision.decision === "deny" ||
          (work.projectId !== null && caller.projectId !== work.projectId) ||
          !(yield* hasLiveRoomWorkMembershipInTx(
            audience.roomId,
            work.responsibleBotId,
            work.projectId,
          )) ||
          (work.projectId !== null &&
            (yield* authorizeGrant(work.responsibleBotId, work.projectId)).decision === "deny")
        ) {
          return denied;
        }
      } else {
        return denied;
      }
    }
    if (!(yield* verifyWorkItemDisclosuresLiveInTx(workItemId, caller.botId))) {
      return denied;
    }
  }

  const grantDenied =
    caller.projectId !== null &&
    (yield* authorizeGrant(caller.botId, caller.projectId)).decision === "deny";
  if (grantDenied) return denied;
  const { locator } = source;
  switch (locator.kind) {
    case "work_artifact":
      if (locator.workItemId !== workItemId) return denied;
      break;
    case "thread_message": {
      const resultAttempt = yield* lookup.readWorkAttemptByChildThread(locator.threadId);
      if (resultAttempt?.workItemId !== workItemId) return denied;
      break;
    }
    case "project_file":
      return locator.projectId === work.projectId &&
        (yield* authorizeProjectScope(caller, locator.projectId)).decision === "allow"
        ? allowExodus
        : denied;
    case "room_message":
      return denied;
    case "environment_event":
      break;
    case "automation_report":
      return denied;
  }
  if (work.projectId !== null) {
    const workProjectDenied =
      caller.projectId !== work.projectId &&
      (yield* authorizeGrant(caller.botId, work.projectId)).decision === "deny";
    if (workProjectDenied) return denied;
    yield* recordBindingProjectDependency(caller.bindingId, work.projectId);
  }
  return allowExodus;
});

const authorizeSourceOwner = Effect.fn("ExodusSourceAuthorization.authorizeSourceOwner")(function* (
  identity: ExecutionCallerContext,
  source: SourceRef,
  options?: SourceReadAuthorizationOptions,
) {
  switch (source.owner.kind) {
    case "user_private":
      return yield* authorizeUserPrivateSource(identity, source, options);
    case "bot_private":
      return yield* authorizeBotPrivateSource(identity, source.owner.botId);
    case "project":
      return yield* authorizeProjectAccess(identity, source.owner.projectId);
    case "room":
      return identity.kind === "ephemeral_worker"
        ? yield* authorizeWorkerRoomSource(identity, source, options)
        : yield* authorizeRoomSource(identity, source.owner.roomId, requiresRoomMembership(source));
    case "restricted_work":
      return yield* authorizeRestrictedWorkSource(identity, source.owner.workItemId, source);
  }
});

const authorizeSourceRead = Effect.fn("ExodusSourceAuthorization.authorizeSourceRead")(function* (
  identity: ExecutionCallerContext,
  source: SourceRef,
  options?: SourceReadAuthorizationOptions,
) {
  const audience = yield* authorizeSourceOwner(identity, source, options);
  const location = source.metadata?.location;
  if (
    audience.decision === "deny" ||
    location?.kind !== "project_relative" ||
    (source.owner.kind === "project" && source.owner.projectId === location.projectId)
  ) {
    return audience;
  }
  return yield* authorizeProjectAccess(identity, location.projectId);
});

export const authorizeHumanSourceRead = Effect.fn(
  "ExodusSourceAuthorization.authorizeHumanSourceRead",
)(function* (principal: VerifiedHumanPrincipal, source: SourceRef) {
  if (!isVerifiedHumanPrincipal(principal)) {
    return deny("source_scope_denied");
  }
  if (source.owner.kind === "bot_private") {
    const sql = yield* SqlClient.SqlClient;
    const [bot] = yield* sql<{ readonly lifecycle: string; readonly barrier: string | null }>`
        SELECT lifecycle, deletion_barrier_at AS barrier
        FROM exodus_bots WHERE bot_id = ${source.owner.botId} LIMIT 1
      `;
    if (bot !== undefined && (bot.lifecycle === "deleted" || bot.barrier !== null)) {
      return deny("bot_not_active");
    }
  }
  return allowExodus;
});

const authorizePrincipalSourceRead = Effect.fn(
  "ExodusSourceAuthorization.authorizePrincipalSourceRead",
)(function* (
  principal: SourceReadPrincipal,
  source: SourceRef,
  options?: SourceReadAuthorizationOptions,
) {
  if (isVerifiedHumanPrincipal(principal)) {
    return yield* authorizeHumanSourceRead(principal, source);
  }
  if ((principal as { readonly kind?: string }).kind === "verified_human") {
    return deny("source_scope_denied");
  }
  return yield* authorizeSourceRead(principal, source, options);
});

type ScratchProjectCheck = (projectId: ProjectId) => Effect.Effect<boolean>;

const authorizeScratchBinding = Effect.fn("ExodusSourceAuthorization.authorizeScratchBinding")(
  function* (
    threadId: ThreadId,
    isScratchProject: ScratchProjectCheck,
    targetProjectId?: ProjectId,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const [thread] = yield* sql<{ projectId: ProjectId }>`
      SELECT project_id AS projectId FROM exodus_threads
      WHERE thread_id = ${threadId} AND deleted_at IS NULL
    `;
    return thread !== undefined &&
      (targetProjectId === undefined || targetProjectId === thread.projectId) &&
      (yield* isScratchProject(thread.projectId))
      ? allowExodus
      : deny("binding_invalidated");
  },
);
const authorizeThreadOrProjectTool = Effect.fn(
  "ExodusSourceAuthorization.authorizeThreadOrProjectTool",
)(function* (
  callerThreadId: ThreadId,
  target: ThreadOrProjectTarget,
  isScratchProject: ScratchProjectCheck,
) {
  if (yield* isInboundPeerWorkerThreadInTx(callerThreadId)) return deny("worker_scope_denied");
  const live = yield* loadLiveCallerByThread(callerThreadId);
  if (live === undefined) {
    return "threadId" in target && (yield* loadLiveCallerByThread(target.threadId)) !== undefined
      ? deny("cross_conversation_denied")
      : allowNative;
  }
  const current = requireLiveCaller(live);
  if (!current.ok) return current.decision;
  if ("threadId" in target && target.threadId === callerThreadId) {
    const { projectId } = current.caller;
    if (projectId === null) {
      return yield* authorizeScratchBinding(callerThreadId, isScratchProject, target.projectId);
    }
    if (target.projectId !== undefined && target.projectId !== projectId) {
      return deny("source_scope_denied");
    }
    return yield* authorizeProjectScope(current.caller, projectId);
  }
  if ("threadId" in target) {
    const peer = yield* loadLiveCallerByThread(target.threadId);
    if (peer !== undefined && !requireLiveCaller(peer).ok) return deny("binding_invalidated");
    if (
      peer !== undefined &&
      (peer.caller.botId !== current.caller.botId ||
        peer.caller.conversationId !== current.caller.conversationId)
    ) {
      return deny("cross_conversation_denied");
    }
    if (
      peer?.caller.projectId != null &&
      target.projectId !== undefined &&
      peer.caller.projectId !== target.projectId
    ) {
      return deny("source_scope_denied");
    }
    const projectId = target.projectId ?? peer?.caller.projectId;
    return projectId == null
      ? deny("source_scope_denied")
      : yield* authorizeProjectScope(current.caller, projectId);
  }
  return yield* authorizeProjectScope(current.caller, target.projectId);
});
type MaintenanceCredential = ExecutionCredential & {
  readonly execution: ExecutionRunIdentity;
  readonly maintenanceOperationId: string;
};
const authorizeProjectlessWorkerBinding = Effect.fn(
  "ExodusSourceAuthorization.authorizeProjectlessWorkerBinding",
)(function* (threadId: ThreadId, bindingId: BindingId, isScratchProject: ScratchProjectCheck) {
  const scratch = yield* authorizeScratchBinding(threadId, isScratchProject);
  if (scratch.decision === "allow") return scratch;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly cwd: string | null; readonly worktreePath: string | null }>`
    SELECT json_extract(snapshot.snapshot_json, '$.workspaceIdentity.cwd') AS cwd,
           json_extract(thread.payload_json, '$.worktreePath') AS worktreePath
    FROM exodus_execution_snapshots AS snapshot
    JOIN exodus_threads AS thread ON thread.thread_id = snapshot.thread_id
    WHERE snapshot.binding_id = ${bindingId}
      AND snapshot.thread_id = ${threadId}
      AND thread.deleted_at IS NULL
      AND json_extract(snapshot.snapshot_json, '$.projectId') IS NULL
      AND json_extract(snapshot.snapshot_json, '$.workspaceIdentity.cwdSource') = 'override'
      AND json_array_length(COALESCE(json_extract(snapshot.snapshot_json, '$.workspaceIdentity.trackedRoots'), '[]')) = 0
    ORDER BY snapshot.rowid DESC
    LIMIT 1
  `;
  return row !== undefined && row.cwd !== null && row.worktreePath === row.cwd
    ? allowExodus
    : deny("binding_invalidated");
});
const authorizeCallerScope = (
  threadId: ThreadId,
  caller: ExecutionCallerContext,
  isScratchProject: ScratchProjectCheck,
) =>
  caller.projectId === null
    ? caller.kind === "ephemeral_worker"
      ? authorizeProjectlessWorkerBinding(threadId, caller.bindingId, isScratchProject)
      : authorizeScratchBinding(threadId, isScratchProject)
    : authorizeGrant(caller.botId, caller.projectId);
const authorizeBoundRun = Effect.fn("ExodusSourceAuthorization.authorizeBoundRun")(function* (
  { threadId, providerInstanceId, execution }: ExecutionCredential,
  mode: "execution" | "maintenance",
  isScratchProject: ScratchProjectCheck,
) {
  if (providerInstanceId === undefined || execution === undefined) {
    return deny("binding_invalidated");
  }
  const inbound = yield* readInboundPeerWorkerPermitInTx({
    threadId,
    providerInstanceId,
    execution,
  });
  if (inbound !== undefined)
    return inbound !== null && mode === "execution" ? allowExodus : deny("binding_invalidated");
  const active = requireLiveCaller(yield* loadLiveCallerByThread(threadId));
  if (!active.ok) return active.decision;
  const { caller } = active;
  if (
    caller.bindingId !== execution.bindingId ||
    caller.generation !== execution.bindingGeneration
  ) {
    return deny("binding_invalidated");
  }
  const sql = yield* SqlClient.SqlClient;
  const [run] = yield* sql<{ readonly run_id: string; readonly userMessageId: string | null }>`
    SELECT run.run_id, json_extract(run.payload_json, '$.userMessageId') AS userMessageId
    FROM exodus_runs AS run
    JOIN exodus_execution_snapshots AS snapshot ON snapshot.run_id = run.run_id
    JOIN exodus_threads AS thread ON thread.thread_id = run.thread_id
    WHERE thread.deleted_at IS NULL AND thread.archived_at IS NULL
      AND snapshot.binding_id = ${execution.bindingId}
      AND snapshot.binding_generation = ${execution.bindingGeneration}
      AND snapshot.thread_id = ${threadId}
      AND json_extract(snapshot.snapshot_json, '$.projectId') IS ${caller.projectId}
      AND run.provider_instance_id = ${providerInstanceId}
      AND json_extract(snapshot.snapshot_json, '$.modelSelection.instanceId') = ${providerInstanceId}
      AND ${
        mode === "execution"
          ? sql`run.run_id = (
              SELECT run_id FROM exodus_runs
              WHERE thread_id = ${threadId} AND status IN ('starting', 'running', 'waiting')
              ORDER BY ordinal DESC LIMIT 1
            )
            AND run.status IN ('starting', 'running', 'waiting')
            AND run.run_id = ${execution.runId}`
          : sql`run.run_id = ${execution.runId}
            AND run.thread_id = ${threadId}
            AND run.status = 'completed' AND run.completed_at IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM exodus_runs AS contender
              WHERE contender.thread_id = run.thread_id
                AND (contender.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  OR (contender.ordinal > run.ordinal
                    AND (contender.status <> 'cancelled'
                      OR json_extract(contender.payload_json, '$.startedAt') IS NOT NULL)))
            )`
      }
  `;
  if (run === undefined) return deny("binding_invalidated");
  if (!(yield* isRoomInvitationRunLiveInTx(caller.kind, run.userMessageId)))
    return deny("binding_invalidated");
  return yield* authorizeCallerScope(threadId, caller, isScratchProject);
});
const authorizeExecution = Effect.fn("ExodusSourceAuthorization.authorizeExecution")(function* (
  credential: ExecutionCredential,
  isScratchProject: ScratchProjectCheck,
) {
  if (credential.execution === undefined) {
    if (yield* isInboundPeerWorkerThreadInTx(credential.threadId))
      return deny("worker_scope_denied");
    return (yield* loadLiveCallerByThread(credential.threadId)) === undefined
      ? allowNative
      : deny("binding_invalidated");
  }
  return yield* authorizeBoundRun(credential, "execution", isScratchProject);
});
const authorizeMaintenance = Effect.fn("ExodusSourceAuthorization.authorizeMaintenance")(function* (
  credential: MaintenanceCredential,
  isScratchProject: ScratchProjectCheck,
) {
  if (credential.maintenanceOperationId.length === 0) {
    return deny("binding_invalidated");
  }
  return yield* authorizeBoundRun(credential, "maintenance", isScratchProject);
});
export class SourceAuthorization extends Context.Service<
  SourceAuthorization,
  {
    readonly authorizeProjectAccess: (
      caller: ExecutionCallerContext,
      targetProjectId: ProjectId,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly checkProjectAccessReadOnly: (
      caller: ExecutionCallerContext,
      targetProjectId: ProjectId,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeHistorySourceReadOnly: (
      caller: ExecutionCallerContext,
      source: SourceRef,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeSourceRead: (
      caller: ExecutionCallerContext,
      source: SourceRef,
      options?: SourceReadAuthorizationOptions,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeHumanSourceRead?: (
      principal: VerifiedHumanPrincipal,
      source: SourceRef,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizePrincipalSourceRead?: (
      principal: SourceReadPrincipal,
      source: SourceRef,
      options?: SourceReadAuthorizationOptions,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeThreadOrProjectTool: (
      callerThreadId: ThreadId,
      target: ThreadOrProjectTarget,
      credential?: ExecutionCredential,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeExecution: (
      credential: ExecutionCredential,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeMaintenance?: (
      credential: MaintenanceCredential,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly readAuthorizedToolIds: (
      credential: ExecutionCredential & { readonly execution: ExecutionRunIdentity },
    ) => Effect.Effect<ReadonlyArray<ToolId> | undefined, InternalFault>;
    readonly readLiveCallerByThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ExecutionCallerContext | undefined, InternalFault>;
    readonly isWorkerThread?: (threadId: ThreadId) => Effect.Effect<boolean, InternalFault>;
  }
>()("@exodus/server/access/disclosure/SourceAuthorization") {}
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const buildLookup = yield* SourceAccessLookupPort;
  const resolveLookup = Effect.gen(function* () {
    const callLookup = yield* SourceAccessLookupPort;
    return callLookup !== defaultSourceAccessLookupPort ? callLookup : buildLookup;
  });
  const isScratchProject: ScratchProjectCheck = Effect.fn("SourceAuthorization.isScratchProject")(
    function* (projectId) {
      const lookup = yield* SourceAccessLookupPort;
      return yield* lookup.isScratchProject(projectId);
    },
  );
  const run = <A>(
    effect: Effect.Effect<A, SqlError | Schema.SchemaError | InternalFault, SqlClient.SqlClient>,
  ) =>
    resolveLookup.pipe(
      Effect.flatMap((lookup) =>
        sql
          .withTransaction(effect)
          .pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(SourceAccessLookupPort, lookup),
            Effect.catchTags({ SqlError: asFault, SchemaError: asFault }),
          ),
      ),
    );
  return SourceAuthorization.of({
    isWorkerThread: Effect.fn("SourceAuthorization.isWorkerThread")((threadId) =>
      run(
        Effect.map(
          loadLiveCallerByThread(threadId),
          (live) => live?.caller.kind === "ephemeral_worker",
        ),
      ).pipe(NodeSqliteClient.readOnly),
    ),
    authorizeProjectAccess: Effect.fn("SourceAuthorization.authorizeProjectAccess")(
      (caller, projectId) => run(authorizeProjectAccess(caller, projectId)),
    ),
    checkProjectAccessReadOnly: Effect.fn("SourceAuthorization.checkProjectAccessReadOnly")(
      (caller, projectId) =>
        run(checkProjectAccessReadOnly(caller, projectId)).pipe(NodeSqliteClient.readOnly),
    ),
    authorizeHistorySourceReadOnly: Effect.fn("SourceAuthorization.authorizeHistorySourceReadOnly")(
      (caller, source) =>
        run(authorizeHistorySourceReadOnly(caller, source)).pipe(NodeSqliteClient.readOnly),
    ),
    authorizeSourceRead: Effect.fn("SourceAuthorization.authorizeSourceRead")(
      (caller, source, options) => run(authorizeSourceRead(caller, source, options)),
    ),
    authorizeHumanSourceRead: Effect.fn("SourceAuthorization.authorizeHumanSourceRead")(
      (principal, source) => run(authorizeHumanSourceRead(principal, source)),
    ),
    authorizePrincipalSourceRead: Effect.fn("SourceAuthorization.authorizePrincipalSourceRead")(
      (principal, source, options) => run(authorizePrincipalSourceRead(principal, source, options)),
    ),
    authorizeThreadOrProjectTool: Effect.fn("SourceAuthorization.authorizeThreadOrProjectTool")(
      (threadId, target, credential) =>
        run(
          Effect.gen(function* () {
            if (credential !== undefined) {
              if (credential.threadId !== threadId) return deny("binding_invalidated");
              const caller = yield* authorizeExecution(credential, isScratchProject);
              if (caller.decision === "deny") return caller;
              const inbound = yield* readInboundPeerWorkerPermitInTx(credential);
              if (inbound !== undefined)
                return inbound && !("threadId" in target) && target.projectId === inbound.projectId
                  ? allowExodus
                  : deny("worker_scope_denied");
            }
            return yield* authorizeThreadOrProjectTool(threadId, target, isScratchProject);
          }),
        ),
    ),
    authorizeExecution: Effect.fn("SourceAuthorization.authorizeExecution")((credential) =>
      run(authorizeExecution(credential, isScratchProject)).pipe(NodeSqliteClient.readOnly),
    ),
    authorizeMaintenance: Effect.fn("SourceAuthorization.authorizeMaintenance")((credential) =>
      run(authorizeMaintenance(credential, isScratchProject)).pipe(NodeSqliteClient.readOnly),
    ),
    readAuthorizedToolIds: Effect.fn("SourceAuthorization.readAuthorizedToolIds")((credential) =>
      run(
        Effect.gen(function* () {
          const decision = yield* authorizeExecution(credential, isScratchProject);
          if (decision.decision === "deny") return undefined;
          const inbound = yield* readInboundPeerWorkerPermitInTx(credential);
          if (inbound !== undefined)
            return inbound === null ? undefined : yield* readInboundPeerWorkerToolIdsInTx(inbound);
          const lookup = yield* SourceAccessLookupPort;
          const frozen = yield* lookup
            .readSnapshotToolCeiling(credential.execution.runId)
            .pipe(Effect.catchTags({ SchemaError: asFault }));
          if (!frozen) return undefined;
          const live = yield* loadLiveCallerByBinding(credential.execution.bindingId);
          if (!live) return undefined;
          return yield* restrictLiveTools(frozen, live);
        }),
      ).pipe(NodeSqliteClient.readOnly),
    ),
    readLiveCallerByThread: Effect.fn("SourceAuthorization.readLiveCallerByThread")((threadId) =>
      run(
        Effect.gen(function* () {
          const current = requireLiveCaller(yield* loadLiveCallerByThread(threadId));
          return current.ok ? current.caller : undefined;
        }),
      ).pipe(NodeSqliteClient.readOnly),
    ),
  });
});
export const layer = Layer.effect(SourceAuthorization, make);
