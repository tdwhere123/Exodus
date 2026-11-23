import { ProjectId, ThreadId, type ProviderInstanceId } from "@t3tools/contracts";
import type { ExecutionRunIdentity } from "@t3tools/provider-core/server/mcpSession";
import {
  type BindingId,
  type BotId,
  type InternalFault,
  type RoomId,
  type SourceRef,
} from "@t3tools/contracts/exodus";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ExecutionCallerContext,
  type AuthorizationDecision,
  type AuthorizationDenyReason,
  type ThreadOrProjectTarget,
} from "@t3tools/contracts/exodus";

export type {
  ExecutionCallerContext,
  AuthorizationDecision,
  ThreadOrProjectTarget,
} from "@t3tools/contracts/exodus";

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
};

const loadLiveCaller = Effect.fn("ExodusSourceAuthorization.loadLiveCaller")(function* (
  rows: ReadonlyArray<CallerRow>,
) {
  const row = rows[0];
  if (row === undefined) return undefined;
  const { status, lifecycle, ...identity } = row;
  return {
    caller: yield* decodeCaller(identity).pipe(Effect.orDie),
    status,
    lifecycle,
  } satisfies LiveCaller;
});

const loadLiveCallerByBinding = Effect.fn("ExodusSourceAuthorization.loadLiveCallerByBinding")(
  function* (bindingId: BindingId) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<CallerRow>`
      SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
             b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
             b.status, bot.lifecycle
      FROM exodus_execution_bindings AS b
      JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
      WHERE b.binding_id = ${bindingId}
    `.pipe(NodeSqliteClient.readOnly, Effect.catchTags({ SqlError: asFault }));
    return yield* loadLiveCaller(rows);
  },
);

const loadLiveCallerByThread = Effect.fn("ExodusSourceAuthorization.loadLiveCallerByThread")(
  function* (threadId: ThreadId) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<CallerRow>`
      SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
             b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
             b.status, bot.lifecycle
      FROM exodus_execution_bindings AS b
      JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
      WHERE b.thread_id = ${threadId}
    `.pipe(NodeSqliteClient.readOnly, Effect.catchTags({ SqlError: asFault }));
    return yield* loadLiveCaller(rows);
  },
);

type CallerCheck =
  | { readonly ok: true; readonly caller: ExecutionCallerContext }
  | { readonly ok: false; readonly decision: AuthorizationDecision };

const requireLiveCaller = (live: LiveCaller | undefined): CallerCheck => {
  if (live === undefined) return { ok: false, decision: deny("binding_invalidated") };
  if (live.lifecycle !== "active") return { ok: false, decision: deny("bot_not_active") };
  if (live.status !== "valid") return { ok: false, decision: deny("binding_invalidated") };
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
  `.pipe(NodeSqliteClient.readOnly, Effect.catchTags({ SqlError: asFault }));
  if (row === undefined) return deny("project_grant_missing");
  if (row.status !== "active") return deny("project_grant_revoked");
  return allowExodus;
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
    return yield* authorizeGrant(caller.botId, targetProjectId);
  },
);

const authorizeProjectAccess = Effect.fn("ExodusSourceAuthorization.authorizeProjectAccess")(
  function* (identity: ExecutionCallerContext, targetProjectId: ProjectId) {
    const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId));
    if (!live.ok) return live.decision;
    return yield* authorizeProjectScope(live.caller, targetProjectId);
  },
);

const authorizeBotPrivateSource = Effect.fn("ExodusSourceAuthorization.authorizeBotPrivateSource")(
  function* (identity: ExecutionCallerContext, ownerBotId: BotId) {
    const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId));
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
) {
  const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId));
  if (!live.ok) return live.decision;
  if (live.caller.kind !== "room_member") return deny("room_membership_denied");
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly roomId: string | null }>`
    SELECT room_id AS roomId FROM exodus_conversations
    WHERE conversation_id = ${live.caller.conversationId}
  `.pipe(NodeSqliteClient.readOnly, Effect.catchTags({ SqlError: asFault }));
  if (row?.roomId !== roomId) return deny("room_membership_denied");
  return allowExodus;
});

const authorizeRestrictedWorkSource = Effect.fn(
  "ExodusSourceAuthorization.authorizeRestrictedWorkSource",
)(function* (identity: ExecutionCallerContext) {
  const live = requireLiveCaller(yield* loadLiveCallerByBinding(identity.bindingId));
  if (!live.ok) return live.decision;
  if (live.caller.kind === "room_member") return deny("source_scope_denied");
  return allowExodus;
});

const authorizeSourceRead = Effect.fn("ExodusSourceAuthorization.authorizeSourceRead")(function* (
  identity: ExecutionCallerContext,
  source: SourceRef,
) {
  switch (source.owner.kind) {
    case "bot_private":
      return yield* authorizeBotPrivateSource(identity, source.owner.botId);
    case "project":
      return yield* authorizeProjectAccess(identity, source.owner.projectId);
    case "room":
      return yield* authorizeRoomSource(identity, source.owner.roomId);
    case "restricted_work":
      return yield* authorizeRestrictedWorkSource(identity);
  }
});

const authorizeThreadOrProjectTool = Effect.fn(
  "ExodusSourceAuthorization.authorizeThreadOrProjectTool",
)(function* (callerThreadId: ThreadId, target: ThreadOrProjectTarget) {
  const live = yield* loadLiveCallerByThread(callerThreadId);
  if (live === undefined) {
    return "threadId" in target && (yield* loadLiveCallerByThread(target.threadId)) !== undefined
      ? deny("cross_conversation_denied")
      : allowNative;
  }
  const current = requireLiveCaller(live);
  if (!current.ok) return current.decision;
  if ("threadId" in target && target.threadId === callerThreadId) return allowExodus;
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
  }
  return yield* authorizeProjectScope(current.caller, target.projectId);
});

type ExecutionCredential = {
  readonly threadId: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly execution?: ExecutionRunIdentity;
};

const authorizeExecution = Effect.fn("ExodusSourceAuthorization.authorizeExecution")(function* ({
  threadId,
  providerInstanceId,
  execution,
}: ExecutionCredential) {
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
    `.pipe(Effect.catchTags({ SqlError: asFault }));
  if (run?.run_id !== execution.runId) return deny("binding_invalidated");
  return caller.projectId === null
    ? allowExodus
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
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeExecution: (
      credential: ExecutionCredential,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
  }
>()("t3/exodus/authorization/SourceAuthorization") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.provideService(effect, SqlClient.SqlClient, sql);
  return SourceAuthorization.of({
    authorizeProjectAccess: Effect.fn("SourceAuthorization.authorizeProjectAccess")(
      (caller, projectId) => run(authorizeProjectAccess(caller, projectId)),
    ),
    authorizeSourceRead: Effect.fn("SourceAuthorization.authorizeSourceRead")((caller, source) =>
      run(authorizeSourceRead(caller, source)),
    ),
    authorizeThreadOrProjectTool: Effect.fn("SourceAuthorization.authorizeThreadOrProjectTool")(
      (threadId, target) => run(authorizeThreadOrProjectTool(threadId, target)),
    ),
    authorizeExecution: Effect.fn("SourceAuthorization.authorizeExecution")((credential) =>
      run(
        sql
          .withTransaction(authorizeExecution(credential))
          .pipe(Effect.catchTags({ SqlError: asFault })),
      ),
    ),
  });
});

export const layer = Layer.effect(SourceAuthorization, make);
