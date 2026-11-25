import type { ProjectId, ProviderInstanceId, ThreadId } from "@exodus/contracts";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import {
  CreateBotsToolName,
  ExecutionCallerContext,
  type AuthorizationDecision,
  type AuthorizationDenyReason,
  type BindingId,
  type BotId,
  type InternalFault,
  type RoomId,
  type SourceRef,
  type ThreadOrProjectTarget,
  type ToolId,
  type WorkItemId,
} from "@exodus/contracts/exodus";
import { canonicalizeToolId } from "@exodus/provider-pi/server/toolCeiling";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { readExecutionSnapshot } from "../runtime/executionSnapshots.ts";
import { readWorkAttemptByChildThreadInTx, readWorkItemInTx } from "../work/workStore.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";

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
  readonly status: string;
  readonly lifecycle: string;
  readonly isMain: number;
  readonly deletionBarrierAt: string | null;
};

type CallerRow = {
  readonly bindingId: string;
  readonly conversationId: string;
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

const loadLiveCaller = Effect.fn("ExodusSourceAuthorization.loadLiveCaller")(function* (
  rows: ReadonlyArray<CallerRow>,
) {
  const row = rows[0];
  if (row === undefined) return undefined;
  const { status, lifecycle, isMain, deletionBarrierAt, ...identity } = row;
  return {
    caller: yield* decodeCaller(identity).pipe(Effect.orDie),
    status,
    lifecycle,
    isMain,
    deletionBarrierAt,
  } satisfies LiveCaller;
});

const loadLiveCallerByBinding = Effect.fn("ExodusSourceAuthorization.loadLiveCallerByBinding")(
  function* (bindingId: BindingId) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<CallerRow>`
      SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
             b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
             b.status, bot.lifecycle, bot.is_main AS isMain, bot.deletion_barrier_at AS deletionBarrierAt
      FROM exodus_execution_bindings AS b
      JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
      WHERE b.binding_id = ${bindingId}
    `;
    return yield* loadLiveCaller(rows);
  },
);

const loadLiveCallerByThread = Effect.fn("ExodusSourceAuthorization.loadLiveCallerByThread")(
  function* (threadId: ThreadId) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<CallerRow>`
      SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
             b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
             b.status, bot.lifecycle, bot.is_main AS isMain, bot.deletion_barrier_at AS deletionBarrierAt
      FROM exodus_execution_bindings AS b
      JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
      WHERE b.thread_id = ${threadId}
    `;
    return yield* loadLiveCaller(rows);
  },
);

type CallerCheck =
  | { readonly ok: true; readonly caller: ExecutionCallerContext }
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
  return { ok: true, caller: live.caller };
};

const authorizeGrant = Effect.fn("ExodusSourceAuthorization.authorizeGrant")(function* (
  botId: BotId,
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly status: string }>`
    SELECT status FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectId}
  `;
  if (row === undefined) return deny("project_grant_missing");
  if (row.status !== "active") return deny("project_grant_revoked");
  return allowExodus;
});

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
    if (caller.kind === "bot_fork" && caller.projectId !== targetProjectId) {
      return deny("fork_scope_denied");
    }
    if (caller.kind === "ephemeral_worker" && caller.projectId !== targetProjectId) {
      return deny("worker_scope_denied");
    }
    if (caller.kind === "room_member" && caller.projectId !== targetProjectId) {
      return deny("source_scope_denied");
    }
    const decision = yield* authorizeGrant(caller.botId, targetProjectId);
    if (decision.decision === "deny") return decision;
    yield* recordBindingProjectDependency(caller.bindingId, targetProjectId);
    return decision;
  },
);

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
  if (live.caller.kind !== "room_member") return deny("room_membership_denied");
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT 1 FROM exodus_conversations AS conversation
    WHERE conversation.conversation_id = ${live.caller.conversationId}
      AND conversation.room_id = ${roomId}
      AND (${requireMembership ? 1 : 0} = 0 OR EXISTS (
        SELECT 1 FROM exodus_room_members AS member
        WHERE member.room_id = conversation.room_id
          AND member.bot_id = ${live.caller.botId} AND member.status = 'active'
      ))
  `;
  if (row === undefined) return deny("room_membership_denied");
  return allowExodus;
});

// New resources can outlive the Room delivery binding that originally made them visible.
const requiresRoomMembership = (source: SourceRef) =>
  source.locator.kind === "environment_event" || source.metadata !== undefined;

const authorizeRestrictedWorkSource = Effect.fn(
  "ExodusSourceAuthorization.authorizeRestrictedWorkSource",
)(function* (identity: ExecutionCallerContext, workItemId: WorkItemId, source: SourceRef) {
  const denied = deny("source_scope_denied");
  const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId), identity);
  if (!live.ok) return denied;

  const work = yield* readWorkItemInTx(workItemId);
  if (work === undefined) return denied;
  const { caller } = live;
  if (caller.kind === "ephemeral_worker") {
    const attempt = yield* readWorkAttemptByChildThreadInTx(caller.threadId);
    if (attempt?.workItemId !== workItemId || attempt.bindingId !== caller.bindingId) return denied;
  } else {
    const { audience, conversationId } = work.origin;
    if (caller.conversationId !== conversationId) return denied;
    switch (audience.kind) {
      case "bot_private":
        if (
          caller.botId !== audience.botId ||
          (caller.kind !== "bot_main" && caller.kind !== "bot_fork")
        )
          return denied;
        break;
      case "room":
        if (
          (yield* authorizeRoomSource(caller, audience.roomId, requiresRoomMembership(source)))
            .decision === "deny" ||
          (work.projectId !== null && caller.projectId !== work.projectId)
        )
          return denied;
        break;
      default:
        return denied;
    }
  }

  if (
    caller.projectId !== null &&
    (yield* authorizeGrant(caller.botId, caller.projectId)).decision === "deny"
  ) {
    return denied;
  }
  const { locator } = source;
  switch (locator.kind) {
    case "work_artifact":
      if (locator.workItemId !== workItemId) return denied;
      break;
    case "thread_message": {
      const resultAttempt = yield* readWorkAttemptByChildThreadInTx(locator.threadId);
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
  }
  if (work.projectId !== null) {
    if (
      caller.projectId !== work.projectId &&
      (yield* authorizeGrant(caller.botId, work.projectId)).decision === "deny"
    ) {
      return denied;
    }
    yield* recordBindingProjectDependency(caller.bindingId, work.projectId);
  }
  return allowExodus;
});

const authorizeSourceOwner = Effect.fn("ExodusSourceAuthorization.authorizeSourceOwner")(function* (
  identity: ExecutionCallerContext,
  source: SourceRef,
) {
  switch (source.owner.kind) {
    case "user_private":
      return deny("source_scope_denied");
    case "bot_private":
      return yield* authorizeBotPrivateSource(identity, source.owner.botId);
    case "project":
      return yield* authorizeProjectAccess(identity, source.owner.projectId);
    case "room":
      return yield* authorizeRoomSource(
        identity,
        source.owner.roomId,
        requiresRoomMembership(source),
      );
    case "restricted_work":
      return yield* authorizeRestrictedWorkSource(identity, source.owner.workItemId, source);
  }
});

const authorizeSourceRead = Effect.fn("ExodusSourceAuthorization.authorizeSourceRead")(function* (
  identity: ExecutionCallerContext,
  source: SourceRef,
) {
  const audience = yield* authorizeSourceOwner(identity, source);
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

type ScratchProjectCheck =
  ManagedProjectFolders.ManagedProjectFolders["Service"]["isScratchProject"];

const authorizeScratchBinding = Effect.fn("ExodusSourceAuthorization.authorizeScratchBinding")(
  function* (
    threadId: ThreadId,
    isScratchProject: ScratchProjectCheck,
    targetProjectId?: ProjectId,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const [thread] = yield* sql<{ projectId: ProjectId }>`
      SELECT project_id AS projectId FROM orchestration_v2_projection_threads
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

type ExecutionCredential = {
  readonly threadId: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly execution?: ExecutionRunIdentity;
};

type MaintenanceCredential = ExecutionCredential & {
  readonly execution: ExecutionRunIdentity;
  readonly maintenanceOperationId: string;
};

const authorizeExecution = Effect.fn("ExodusSourceAuthorization.authorizeExecution")(function* (
  { threadId, providerInstanceId, execution }: ExecutionCredential,
  isScratchProject: ScratchProjectCheck,
) {
  const live = yield* loadLiveCallerByThread(threadId);
  if (execution === undefined) {
    return live === undefined ? allowNative : deny("binding_invalidated");
  }
  if (providerInstanceId === undefined) return deny("binding_invalidated");
  const active = requireLiveCaller(live);
  if (!active.ok) return active.decision;
  const { caller } = active;
  if (
    caller.bindingId !== execution.bindingId ||
    caller.generation !== execution.bindingGeneration
  ) {
    return deny("binding_invalidated");
  }
  const sql = yield* SqlClient.SqlClient;
  const [run] = yield* sql<{ readonly run_id: string }>`
      SELECT run.run_id
      FROM orchestration_v2_projection_runs AS run
      JOIN exodus_execution_snapshots AS snapshot ON snapshot.run_id = run.run_id
      JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
      WHERE run.run_id = (
        SELECT run_id FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND status IN ('starting', 'running', 'waiting')
        ORDER BY ordinal DESC LIMIT 1
      )
        AND run.status IN ('starting', 'running', 'waiting')
        AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
        AND snapshot.binding_id = ${execution.bindingId}
        AND snapshot.binding_generation = ${execution.bindingGeneration}
        AND snapshot.thread_id = ${threadId}
        AND json_extract(snapshot.snapshot_json, '$.projectId') IS ${caller.projectId}
        AND run.provider_instance_id = ${providerInstanceId}
        AND json_extract(snapshot.snapshot_json, '$.modelSelection.instanceId') = ${providerInstanceId}
    `;
  if (run?.run_id !== execution.runId) return deny("binding_invalidated");
  return caller.projectId === null
    ? yield* authorizeScratchBinding(threadId, isScratchProject)
    : yield* authorizeGrant(caller.botId, caller.projectId);
});

const authorizeMaintenance = Effect.fn("ExodusSourceAuthorization.authorizeMaintenance")(function* (
  { threadId, providerInstanceId, execution, maintenanceOperationId }: MaintenanceCredential,
  isScratchProject: ScratchProjectCheck,
) {
  if (providerInstanceId === undefined || maintenanceOperationId.length === 0) {
    return deny("binding_invalidated");
  }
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
  const [run] = yield* sql<{ readonly run_id: string }>`
    SELECT run.run_id
    FROM orchestration_v2_projection_runs AS run
    JOIN exodus_execution_snapshots AS snapshot ON snapshot.run_id = run.run_id
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
    WHERE run.run_id = ${execution.runId}
      AND run.thread_id = ${threadId}
      AND run.status = 'completed' AND run.completed_at IS NOT NULL
      AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
      AND snapshot.binding_id = ${execution.bindingId}
      AND snapshot.binding_generation = ${execution.bindingGeneration}
      AND snapshot.thread_id = ${threadId}
      AND json_extract(snapshot.snapshot_json, '$.projectId') IS ${caller.projectId}
      AND run.provider_instance_id = ${providerInstanceId}
      AND json_extract(snapshot.snapshot_json, '$.modelSelection.instanceId') = ${providerInstanceId}
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs AS contender
        WHERE contender.thread_id = run.thread_id
          AND (contender.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
            OR (contender.ordinal > run.ordinal
              AND (contender.status <> 'cancelled'
                OR json_extract(contender.payload_json, '$.startedAt') IS NOT NULL)))
      )
  `;
  if (run === undefined) return deny("binding_invalidated");
  return caller.projectId === null
    ? yield* authorizeScratchBinding(threadId, isScratchProject)
    : yield* authorizeGrant(caller.botId, caller.projectId);
});

export class SourceAuthorization extends Context.Service<
  SourceAuthorization,
  {
    readonly authorizeProjectAccess: (
      caller: ExecutionCallerContext,
      targetProjectId: ProjectId,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeSourceRead: (
      caller: ExecutionCallerContext,
      source: SourceRef,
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
>()("@exodus/server/exodus/authorization/SourceAuthorization") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { isScratchProject } = yield* ManagedProjectFolders.ManagedProjectFolders;
  const run = <A>(effect: Effect.Effect<A, SqlError | InternalFault, SqlClient.SqlClient>) =>
    sql
      .withTransaction(effect)
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.catchTags({ SqlError: asFault }),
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
    authorizeSourceRead: Effect.fn("SourceAuthorization.authorizeSourceRead")((caller, source) =>
      run(authorizeSourceRead(caller, source)),
    ),
    authorizeThreadOrProjectTool: Effect.fn("SourceAuthorization.authorizeThreadOrProjectTool")(
      (threadId, target, credential) =>
        run(
          Effect.gen(function* () {
            if (credential !== undefined) {
              if (credential.threadId !== threadId) return deny("binding_invalidated");
              const caller = yield* authorizeExecution(credential, isScratchProject);
              if (caller.decision === "deny") return caller;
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
          const snapshot = yield* readExecutionSnapshot({ runId: credential.execution.runId }).pipe(
            Effect.catchTags({ SchemaError: asFault }),
          );
          const tools = snapshot?.allowedToolIds;
          const createBotsId = canonicalizeToolId(CreateBotsToolName);
          if (tools === undefined || !tools.some((id) => canonicalizeToolId(id) === createBotsId)) {
            return tools;
          }
          const live = yield* loadLiveCallerByBinding(credential.execution.bindingId);
          return live?.isMain === 1 &&
            live.deletionBarrierAt === null &&
            live.caller.kind !== "ephemeral_worker"
            ? tools
            : tools.filter((id) => canonicalizeToolId(id) !== createBotsId);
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
