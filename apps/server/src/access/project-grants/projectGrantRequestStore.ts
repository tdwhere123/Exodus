import {
  ExecutionCallerContext,
  ProjectGrantRequest,
  type ProjectGrantRequestTargetKind,
} from "@exodus/contracts/access";
import type { CommandError } from "@exodus/contracts/protocol/command";
import { ToolId } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  BotProjectGrant,
  ConversationId,
  EntityVersion,
  ProjectGrantRequestId,
  ProjectId,
  Revision,
  RunId,
  TrimmedNonEmptyString,
  type IsoDateTime,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { StartWorkerPayload } from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

export const FrozenWorkerDispatchActor = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("bot"),
    caller: ExecutionCallerContext,
    runId: RunId,
  }),
  Schema.Struct({
    kind: Schema.Literal("workflow_step"),
    runId: TrimmedNonEmptyString,
    stepName: TrimmedNonEmptyString,
    ancestorBotIds: Schema.optionalKey(Schema.Array(BotId)),
  }),
]);
export type FrozenWorkerDispatchActor = typeof FrozenWorkerDispatchActor.Type;

export const PendingWorkerDispatchPayload = Schema.Struct({
  kind: Schema.Literal("worker_dispatch"),
  payload: StartWorkerPayload,
  senderAllowedToolIds: Schema.optionalKey(Schema.Array(ToolId)),
  actor: FrozenWorkerDispatchActor,
});
export type PendingWorkerDispatchPayload = typeof PendingWorkerDispatchPayload.Type;

export const PendingMainProjectSwitchPayload = Schema.Struct({
  kind: Schema.Literal("main_project_switch"),
  botId: BotId,
  conversationId: ConversationId,
  projectId: ProjectId,
  createNew: Schema.optionalKey(Schema.Boolean),
  // Older pending requests can still be rejected or superseded, never approved by path alone.
  target: Schema.optionalKey(
    Schema.Struct({
      realPath: Schema.NonEmptyString,
      device: Schema.String,
      inode: Schema.String,
      birthtime: Schema.NullOr(Schema.Number),
      grantRevision: Schema.NullOr(Revision),
    }),
  ),
  expectedBindingId: Schema.NullOr(BindingId),
  expectedVersion: Schema.NullOr(EntityVersion),
});
export type PendingMainProjectSwitchPayload = typeof PendingMainProjectSwitchPayload.Type;

export const PendingProjectAccessPayload = Schema.Struct({
  kind: Schema.Literal("project_access"),
  botId: BotId,
  conversationId: ConversationId,
  projectId: Schema.NullOr(ProjectId),
  requestedWorkspaceRoot: TrimmedNonEmptyString,
  requestedAccess: BotProjectGrant.fields.access,
  switchMainConversation: Schema.Boolean,
  operation: Schema.optionalKey(
    Schema.Struct({
      runId: RunId,
      bindingId: BindingId,
      id: Schema.String,
      tool: Schema.String,
      path: Schema.String,
      summary: Schema.optionalKey(Schema.String),
      projectOnly: Schema.optionalKey(Schema.Literal("project")),
      once: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  target: Schema.Struct({
    realPath: Schema.NonEmptyString,
    device: Schema.String,
    inode: Schema.String,
    birthtime: Schema.NullOr(Schema.Number),
    grantRevision: Schema.NullOr(Revision),
  }),
});
export type PendingProjectAccessPayload = typeof PendingProjectAccessPayload.Type;

export const PendingProjectGrantPayload = Schema.Union([
  PendingWorkerDispatchPayload,
  PendingMainProjectSwitchPayload,
  PendingProjectAccessPayload,
]);
export type PendingProjectGrantPayload = typeof PendingProjectGrantPayload.Type;

const PendingPayloadJson = Schema.fromJsonString(PendingProjectGrantPayload);
const encodePendingPayload = Schema.encodeEffect(PendingPayloadJson);
export const decodePendingProjectGrantPayload = Schema.decodeUnknownEffect(PendingPayloadJson);
const decodeProjectGrantRequest = Schema.decodeUnknownEffect(ProjectGrantRequest);

export type ProjectGrantRequestStoreError = Extract<
  CommandError,
  {
    readonly _tag:
      | "target_invalidated"
      | "version_conflict"
      | "configuration_unavailable"
      | "internal_fault";
  }
>;

interface ProjectGrantRequestRow {
  readonly requestId: string;
  readonly targetKind: string;
  readonly botId: string;
  readonly projectId: string | null;
  readonly requestedWorkspaceRoot: string | null;
  readonly requestedAccess: string | null;
  readonly conversationId: string | null;
  readonly workItemId: string | null;
  readonly status: string;
  readonly reason: string | null;
  readonly decidedAt: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface ProjectGrantRequestWithPayloadRow extends ProjectGrantRequestRow {
  readonly pendingPayloadJson: string | null;
}

const REQUEST_COLUMNS = `
  request_id AS requestId,
  target_kind AS targetKind,
  bot_id AS botId,
  project_id AS projectId,
  requested_workspace_root AS requestedWorkspaceRoot,
  json_extract(pending_payload_json, '$.operation.tool') AS operation,
             json_extract(pending_payload_json, '$.operation.projectOnly') AS approvalScope,
  requested_access AS requestedAccess,
  conversation_id AS conversationId,
  work_item_id AS workItemId,
  status,
  reason,
  decided_at AS decidedAt,
  version,
  created_at AS createdAt,
  updated_at AS updatedAt
`;

const REQUEST_WITH_PAYLOAD_COLUMNS = `
  ${REQUEST_COLUMNS},
  pending_payload_json AS pendingPayloadJson
`;

const projectGrantRequestChange = (value: ProjectGrantRequest): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "project_grant_request", value },
});

const resolveNow = (now?: string): Effect.Effect<string> =>
  now === undefined ? Effect.map(DateTime.now, DateTime.formatIso) : Effect.succeed(now);

const normalizeReason = (reason: string | null | undefined): string | null => {
  const trimmed = reason?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
};

const toProjectGrantRequest = (row: ProjectGrantRequestRow) =>
  decodeProjectGrantRequest(row).pipe(Effect.orDie);

const toProjectGrantRequestWithPayload = Effect.fn("ProjectGrantRequestStore.toRequestWithPayload")(
  function* (row: ProjectGrantRequestWithPayloadRow) {
    const { pendingPayloadJson, ...requestRow } = row;
    const request = yield* toProjectGrantRequest(requestRow);
    return { request, pendingPayloadJson };
  },
);

const readProjectGrantRequestInTx = Effect.fn("ProjectGrantRequestStore.read")(function* (
  requestId: ProjectGrantRequestId,
): Effect.fn.Return<ProjectGrantRequest | undefined, SqlError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<ProjectGrantRequestRow>`
    SELECT ${sql.unsafe(REQUEST_COLUMNS)}
    FROM exodus_project_grant_requests
    WHERE request_id = ${requestId}
    LIMIT 1
  `;
  return row === undefined ? undefined : yield* toProjectGrantRequest(row);
});

export const readProjectGrantRequestWithPayloadInTx = Effect.fn(
  "ProjectGrantRequestStore.readWithPayload",
)(function* (
  requestId: ProjectGrantRequestId,
): Effect.fn.Return<
  { readonly request: ProjectGrantRequest; readonly pendingPayloadJson: string | null } | undefined,
  SqlError,
  SqlClient.SqlClient
> {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<ProjectGrantRequestWithPayloadRow>`
    SELECT ${sql.unsafe(REQUEST_WITH_PAYLOAD_COLUMNS)}
    FROM exodus_project_grant_requests
    WHERE request_id = ${requestId}
    LIMIT 1
  `;
  return row === undefined ? undefined : yield* toProjectGrantRequestWithPayload(row);
});

const findExistingPendingRequestInTx = Effect.fn("ProjectGrantRequestStore.findExistingPending")(
  function* (input: {
    readonly operationId?: string | undefined;
    readonly targetKind: ProjectGrantRequestTargetKind;
    readonly botId: BotId;
    readonly projectId: ProjectId | null;
    readonly requestedWorkspaceRoot?: string | null;
    readonly conversationId: ConversationId | null;
    readonly workItemId: WorkItemId | null;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const [row] =
      input.targetKind === "worker_dispatch"
        ? yield* sql<ProjectGrantRequestWithPayloadRow>`
            SELECT ${sql.unsafe(REQUEST_WITH_PAYLOAD_COLUMNS)}
            FROM exodus_project_grant_requests
            WHERE status = 'pending' AND work_item_id = ${input.workItemId}
            LIMIT 1
          `
        : input.targetKind === "project_access"
          ? yield* sql<ProjectGrantRequestWithPayloadRow>`
              SELECT ${sql.unsafe(REQUEST_WITH_PAYLOAD_COLUMNS)}
              FROM exodus_project_grant_requests
              WHERE status = 'pending'
                AND target_kind = 'project_access'
                AND bot_id = ${input.botId}
                AND conversation_id IS ${input.conversationId}
                AND requested_workspace_root IS ${input.requestedWorkspaceRoot ?? null}
                AND json_extract(pending_payload_json, '$.operation.id') IS ${input.operationId ?? null}
              LIMIT 1
            `
          : yield* sql<ProjectGrantRequestWithPayloadRow>`
              SELECT ${sql.unsafe(REQUEST_WITH_PAYLOAD_COLUMNS)}
              FROM exodus_project_grant_requests
              WHERE status = 'pending'
                AND target_kind = 'main_project_switch'
                AND bot_id = ${input.botId}
                AND project_id IS ${input.projectId}
                AND conversation_id IS ${input.conversationId}
              LIMIT 1
            `;
    return row === undefined ? undefined : yield* toProjectGrantRequestWithPayload(row);
  },
);

export const createProjectGrantRequestInTx = Effect.fn("ProjectGrantRequestStore.create")(
  function* (input: {
    readonly requestId?: ProjectGrantRequestId;
    readonly targetKind: ProjectGrantRequestTargetKind;
    readonly botId: BotId;
    readonly projectId: ProjectId | null;
    readonly requestedWorkspaceRoot?: typeof TrimmedNonEmptyString.Type | null;
    readonly requestedAccess?: "read" | "work" | null;
    readonly reason?: string | null;
    readonly conversationId: ConversationId | null;
    readonly workItemId: WorkItemId | null;
    readonly pendingPayload: PendingProjectGrantPayload;
    readonly now?: IsoDateTime;
  }): Effect.fn.Return<
    {
      readonly request: ProjectGrantRequest;
      readonly rawPayloadJson: string;
      readonly changes: ReadonlyArray<DomainProjectionChange>;
    },
    ProjectGrantRequestStoreError | SqlError,
    SqlClient.SqlClient
  > {
    if (
      (input.targetKind === "worker_dispatch") !== (input.workItemId !== null) ||
      input.pendingPayload.kind !== input.targetKind ||
      (input.projectId === null &&
        (input.targetKind !== "project_access" || !input.requestedWorkspaceRoot))
    ) {
      return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
    }
    const rawPayloadJson = yield* encodePendingPayload(input.pendingPayload).pipe(
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
    const existing = yield* findExistingPendingRequestInTx({
      ...input,
      operationId:
        input.pendingPayload.kind === "project_access"
          ? input.pendingPayload.operation?.id
          : undefined,
    });
    const now = yield* resolveNow(input.now);
    const normalizedReason = normalizeReason(input.reason);
    const changes: DomainProjectionChange[] = [];
    if (existing !== undefined) {
      if (
        existing.request.botId !== input.botId ||
        existing.request.projectId !== input.projectId ||
        existing.request.targetKind !== input.targetKind ||
        existing.pendingPayloadJson === null
      ) {
        return yield* Effect.fail({ _tag: "target_invalidated" } as const);
      }
      if (
        existing.pendingPayloadJson === rawPayloadJson &&
        existing.request.reason === normalizedReason
      ) {
        return { request: existing.request, rawPayloadJson, changes };
      }
      if (input.targetKind === "worker_dispatch") {
        return yield* Effect.fail({ _tag: "target_invalidated" } as const);
      }
      const cancelled = yield* decidePendingRequestInTx({
        requestId: existing.request.requestId,
        expectedVersion: existing.request.version,
        status: "cancelled",
        reason:
          input.targetKind === "project_access"
            ? "Superseded by updated folder access request"
            : "Superseded by updated project switch request",
        now,
      });
      changes.push(...cancelled.changes);
    }

    const sql = yield* SqlClient.SqlClient;
    const requestId = input.requestId ?? ProjectGrantRequestId.make(uuidV4Unsafe());
    const [row] = yield* sql<ProjectGrantRequestRow>`
      INSERT INTO exodus_project_grant_requests (
        request_id, target_kind, bot_id, project_id, requested_workspace_root, requested_access,
        conversation_id, work_item_id, status, pending_payload_json, reason, decided_at,
        version, created_at, updated_at
      ) VALUES (
        ${requestId}, ${input.targetKind}, ${input.botId}, ${input.projectId},
        ${input.requestedWorkspaceRoot ?? null}, ${input.requestedAccess ?? null},
        ${input.conversationId}, ${input.workItemId}, 'pending', ${rawPayloadJson},
        ${normalizedReason}, NULL, 1, ${now}, ${now}
      )
      RETURNING ${sql.unsafe(REQUEST_COLUMNS)}
    `;
    if (row === undefined) return yield* Effect.fail({ _tag: "internal_fault" } as const);
    const request = yield* toProjectGrantRequest(row);
    return {
      request,
      rawPayloadJson,
      changes: [...changes, projectGrantRequestChange(request)],
    };
  },
);

const decidePendingRequestInTx = Effect.fnUntraced(function* (input: {
  readonly requestId: ProjectGrantRequestId;
  readonly expectedVersion: EntityVersion;
  readonly status: "approved" | "rejected" | "cancelled";
  readonly reason: string | null | undefined;
  readonly resolvedProjectId?: ProjectId;
  readonly once?: boolean;
  readonly now?: IsoDateTime;
}): Effect.fn.Return<
  {
    readonly request: ProjectGrantRequest;
    readonly changes: ReadonlyArray<DomainProjectionChange>;
  },
  ProjectGrantRequestStoreError | SqlError,
  SqlClient.SqlClient
> {
  // Callers supply their own traced store operation span around this shared decision transition.
  const existing = yield* readProjectGrantRequestInTx(input.requestId);
  if (existing === undefined || existing.status !== "pending") {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  if (existing.version !== input.expectedVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: input.expectedVersion,
      actualVersion: existing.version,
    } as const);
  }
  const sql = yield* SqlClient.SqlClient;
  const now = yield* resolveNow(input.now);
  const nextReason = input.reason === undefined ? existing.reason : normalizeReason(input.reason);
  const nextProjectId =
    existing.projectId === null &&
    input.status === "approved" &&
    input.resolvedProjectId !== undefined
      ? input.resolvedProjectId
      : existing.projectId;
  const [row] = yield* sql<ProjectGrantRequestRow>`
    UPDATE exodus_project_grant_requests
    SET status = ${input.status},
        project_id = ${nextProjectId},
        pending_payload_json = ${input.once ? sql`json_set(pending_payload_json, '$.operation.once', json('true'))` : sql`pending_payload_json`},
        reason = ${nextReason},
        decided_at = ${now},
        version = version + 1,
        updated_at = ${now}
    WHERE request_id = ${input.requestId}
      AND status = 'pending'
      AND version = ${input.expectedVersion}
    RETURNING ${sql.unsafe(REQUEST_COLUMNS)}
  `;
  if (row === undefined) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  const request = yield* toProjectGrantRequest(row);
  return {
    request,
    changes: [projectGrantRequestChange(request)] as const,
  };
});

export const markProjectGrantRequestApprovedInTx = Effect.fn(
  "ProjectGrantRequestStore.markApproved",
)(function* (
  requestId: ProjectGrantRequestId,
  expectedVersion: EntityVersion,
  options?:
    | IsoDateTime
    | {
        readonly once?: boolean;
        readonly resolvedProjectId?: ProjectId;
        readonly now?: IsoDateTime;
      },
) {
  const now = typeof options === "string" ? options : options?.now;
  const resolvedProjectId = typeof options === "string" ? undefined : options?.resolvedProjectId;
  return yield* decidePendingRequestInTx({
    requestId,
    expectedVersion,
    status: "approved",
    once: typeof options !== "string" && !!options?.once,
    reason: undefined,
    ...(resolvedProjectId === undefined ? {} : { resolvedProjectId }),
    ...(now === undefined ? {} : { now }),
  });
});

export const markProjectGrantRequestRejectedInTx = Effect.fn(
  "ProjectGrantRequestStore.markRejected",
)(function* (
  requestId: ProjectGrantRequestId,
  expectedVersion: EntityVersion,
  reason: string | null | undefined,
  now?: IsoDateTime,
) {
  return yield* decidePendingRequestInTx({
    requestId,
    expectedVersion,
    status: "rejected",
    reason: reason ?? null,
    ...(now === undefined ? {} : { now }),
  });
});

const cancelPendingRequestsInTx = Effect.fnUntraced(function* (
  input: (
    | { readonly scope: "ended_operations" }
    | { readonly scope: "work_item"; readonly workItemId: WorkItemId }
    | { readonly scope: "main_switch_conversation"; readonly conversationId: ConversationId }
    | { readonly scope: "bot"; readonly botId: BotId }
  ) & { readonly reason?: string | null; readonly now?: string },
): Effect.fn.Return<
  {
    readonly requests: ReadonlyArray<ProjectGrantRequest>;
    readonly changes: ReadonlyArray<DomainProjectionChange>;
  },
  SqlError,
  SqlClient.SqlClient
> {
  // Callers supply their own traced store operation span around this cancellation update.
  const sql = yield* SqlClient.SqlClient;
  const at = yield* resolveNow(input.now);
  const normalizedReason = normalizeReason(input.reason);
  const rows = yield* sql<ProjectGrantRequestRow>`
    UPDATE exodus_project_grant_requests
    SET status = 'cancelled',
        reason = ${normalizedReason},
        decided_at = ${at},
        version = version + 1,
        updated_at = ${at}
    WHERE status = 'pending'
      AND ${
        input.scope === "ended_operations"
          ? sql`target_kind='project_access' AND json_extract(pending_payload_json,'$.operation.runId') IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM exodus_runs r JOIN exodus_execution_snapshots e ON e.run_id=r.run_id
            JOIN exodus_execution_bindings b ON b.binding_id=e.binding_id
            WHERE r.run_id=json_extract(pending_payload_json,'$.operation.runId')
              AND b.binding_id=json_extract(pending_payload_json,'$.operation.bindingId')
              AND b.status='valid' AND r.status IN ('preparing','starting','running','waiting'))`
          : input.scope === "work_item"
            ? sql`work_item_id = ${input.workItemId}`
            : input.scope === "bot"
              ? sql`bot_id = ${input.botId}`
              : sql`target_kind = 'main_project_switch' AND conversation_id = ${input.conversationId}`
      }
    RETURNING ${sql.unsafe(REQUEST_COLUMNS)}
  `;
  const requests = yield* Effect.forEach(rows, toProjectGrantRequest);
  return {
    requests,
    changes: requests.map(projectGrantRequestChange),
  };
});

export const cancelPendingProjectGrantRequestsForBotInTx = Effect.fn(
  "ProjectGrantRequestStore.cancelForBot",
)(function* (botId: BotId, reason: string, now: string) {
  const { changes } = yield* cancelPendingRequestsInTx({ scope: "bot", botId, reason, now });
  return changes;
});

export const cancelPendingProjectGrantRequestsForWorkItemInTx = Effect.fn(
  "ProjectGrantRequestStore.cancelForWorkItem",
)(function* (workItemId: WorkItemId, reason?: string | null, now?: string) {
  return yield* cancelPendingRequestsInTx({
    scope: "work_item",
    workItemId,
    ...(reason === undefined ? {} : { reason }),
    ...(now === undefined ? {} : { now }),
  });
});

export const cancelPendingMainSwitchRequestsInTx = Effect.fn(
  "ProjectGrantRequestStore.cancelForMainSwitchConversation",
)(function* (conversationId: ConversationId, reason?: string | null, now?: string) {
  return yield* cancelPendingRequestsInTx({
    scope: "main_switch_conversation",
    conversationId,
    ...(reason === undefined ? {} : { reason }),
    ...(now === undefined ? {} : { now }),
  });
});

export const cancelEndedProjectOperationsInTx = () =>
  cancelPendingRequestsInTx({
    scope: "ended_operations",
    reason: "The original operation is no longer running.",
  });
