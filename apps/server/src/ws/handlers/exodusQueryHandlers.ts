import {
  AuthOrchestrationReadScope,
  PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT,
  PHYSICAL_RESOURCE_NOTICE_RETENTION_MS,
  type HostResourcesSnapshot,
  type PhysicalResourceContainmentLevel,
  type PhysicalResourceOperationPhase,
  type PhysicalResourceOperationProjection,
  type PhysicalResourceOperationWaitReason,
  type PhysicalResourceOperationalNotice,
  type PhysicalResourceOperationalNoticeKind,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts";
import {
  BindingId,
  BotId,
  ConversationId,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  type DeepLinkResolution,
  type DeepLinkRoute,
  type DeepLinkTarget,
  type ExodusQueryRpcGroup,
  type InternalFault,
  type LifecycleArchiveImpactError,
  RoomId,
  SourceId,
  SourceOwner,
  WorkItemId,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { RpcGroup } from "effect/rpc";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { LifecycleService } from "../../exodus/lifecycle/lifecycleService.ts";
import { MilestoneDeepLink } from "../../exodus/notifications/milestoneDeepLink.ts";
import { ObservationQuery } from "../../exodus/observation/observationQuery.ts";
import { RichContentService } from "../../exodus/rich-content/richContentService.ts";
import { lookupFormalSource } from "../../exodus/sources/SourceReader.ts";
import {
  UsageAttribution,
  type AttributedUsageFilter,
} from "../../exodus/usage/UsageAttribution.ts";
import { PhysicalResourceAdmission } from "../../process/resourceAdmission.ts";
import { HostResources } from "../../resourceTelemetry/HostResources.ts";

export class VerifiedHostWsSession extends Context.Service<
  VerifiedHostWsSession,
  EnvironmentAuth.AuthenticatedSession
>()("@exodus/server/ws/VerifiedHostWsSession") {}

export interface PhysicalResourceAdmissionProjectionSnapshot {
  readonly hostResources: HostResourcesSnapshot;
  readonly epoch: string;
  readonly revision: number;
  readonly reservedBytes: number;
  readonly availableBytes: number | null;
  readonly operations: ReadonlyArray<PhysicalResourceOperationProjection>;
  readonly notices: ReadonlyArray<PhysicalResourceOperationalNotice>;
}

const internalFault: InternalFault = { _tag: "internal_fault" };
const asInternalFault = () => Effect.fail(internalFault);
const decodeSourceOwner = Schema.decodeUnknownOption(Schema.fromJsonString(SourceOwner));

const toLifecycleArchiveImpactError = (error: unknown): LifecycleArchiveImpactError => {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "target_invalidated" &&
    "botId" in error &&
    "reason" in error
  ) {
    return {
      _tag: "target_invalidated",
      botId: error.botId as Extract<
        LifecycleArchiveImpactError,
        { _tag: "target_invalidated" }
      >["botId"],
      reason: error.reason as Extract<
        LifecycleArchiveImpactError,
        { _tag: "target_invalidated" }
      >["reason"],
    };
  }
  return internalFault;
};

const denyDeepLink = (
  reason: Extract<DeepLinkResolution, { readonly status: "denied" }>["reason"],
): DeepLinkResolution => ({
  status: "denied",
  reason,
});

const allowDeepLink = (route: DeepLinkRoute): DeepLinkResolution => ({
  status: "allowed",
  route,
});

function hasVerifiedHumanReadSession(
  session: EnvironmentAuth.AuthenticatedSession | undefined,
): session is EnvironmentAuth.AuthenticatedSession {
  return (
    session !== undefined &&
    session.sessionId.trim().length > 0 &&
    session.subject.trim().length > 0 &&
    session.scopes.includes(AuthOrchestrationReadScope)
  );
}

const resolveHumanDeepLinkInTx = Effect.fn("ws.handlers.exodusQuery.resolveHumanDeepLink")(
  function* (sql: SqlClient.SqlClient, target: DeepLinkTarget) {
    switch (target.kind) {
      case "thread": {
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
        if (row === undefined) return denyDeepLink("not_found");
        if (row.lifecycle !== "active") return denyDeepLink("bot_not_active");
        if (row.status !== "valid") return denyDeepLink("binding_invalidated");
        return allowDeepLink({
          ...(row.conversationId === null
            ? {}
            : { conversationId: ConversationId.make(row.conversationId) }),
          threadId: target.threadId as ThreadId,
          botId: BotId.make(row.botId),
          bindingId: BindingId.make(row.bindingId),
          projectId: row.projectId as ProjectId | null,
        });
      }
      case "room": {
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
        if (room === undefined) return denyDeepLink("not_found");
        if (room.lifecycle === "deleted") return denyDeepLink("bot_not_active");
        return allowDeepLink({
          roomId: RoomId.make(target.roomId),
          conversationId: ConversationId.make(room.conversationId),
          botId: BotId.make(room.coordinatorBotId),
          projectId: room.projectId as ProjectId | null,
        });
      }
      case "conversation": {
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
        if (conv === undefined) return denyDeepLink("not_found");
        if (conv.kind === "room") {
          if (conv.roomId === null) return denyDeepLink("not_found");
          return allowDeepLink({
            roomId: RoomId.make(conv.roomId),
            conversationId: target.conversationId,
            projectId: conv.projectId as ProjectId | null,
          });
        }
        if (conv.lifecycle !== "active") return denyDeepLink("bot_not_active");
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
        return allowDeepLink({
          conversationId: target.conversationId,
          ...(binding === undefined
            ? { projectId: conv.projectId as ProjectId | null }
            : {
                threadId: binding.threadId as ThreadId,
                bindingId: BindingId.make(binding.bindingId),
                projectId: binding.projectId as ProjectId | null,
              }),
          ...(conv.botId === null ? {} : { botId: BotId.make(conv.botId) }),
        });
      }
      case "workItem": {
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
        if (item === undefined) return denyDeepLink("not_found");
        if (item.lifecycle !== "active") return denyDeepLink("bot_not_active");
        const audience = decodeSourceOwner(item.originAudienceJson);
        return allowDeepLink({
          workItemId: WorkItemId.make(target.workItemId),
          ...(item.originConversationId === null
            ? {}
            : { conversationId: ConversationId.make(item.originConversationId) }),
          ...(Option.isSome(audience) && audience.value.kind === "room"
            ? { roomId: audience.value.roomId }
            : {}),
          botId: BotId.make(item.responsibleBotId),
          projectId: item.projectId as ProjectId | null,
        });
      }
      case "source": {
        const source = yield* lookupFormalSource(target.sourceId);
        if (source === undefined || source.deletedAt !== null) return denyDeepLink("not_found");
        const { owner } = source;
        if (owner.kind === "bot_private") {
          const [bot] = yield* sql<{ readonly lifecycle: string }>`
            SELECT lifecycle FROM exodus_bots WHERE bot_id = ${owner.botId}
          `;
          if (bot === undefined || bot.lifecycle !== "active") {
            return denyDeepLink("bot_not_active");
          }
        }
        return allowDeepLink({
          sourceId: SourceId.make(target.sourceId),
          ...(owner.kind === "bot_private" ? { botId: owner.botId } : {}),
          ...(owner.kind === "room" ? { roomId: owner.roomId } : {}),
          ...(owner.kind === "restricted_work" ? { workItemId: owner.workItemId } : {}),
          ...(owner.kind === "project" ? { projectId: owner.projectId } : {}),
        });
      }
      default:
        return denyDeepLink("not_found");
    }
  },
);

function mapOperationPhase(
  phase: "waiting" | "reserved" | "launching" | "running" | "draining" | "cleanup_unknown" | "terminal",
): PhysicalResourceOperationPhase {
  return phase === "terminal" ? "completed" : phase;
}

function mapWaitReason(
  phase: PhysicalResourceOperationPhase,
  waitReason: string | null,
): PhysicalResourceOperationWaitReason | null {
  if (phase !== "waiting") return null;
  switch (waitReason) {
    case "slot":
      return "slot_busy";
    case "pressure":
      return "memory_headroom";
    case "stale":
      return "fresh_sample_pending";
    case "workspace_conflict":
      return "workspace_conflict";
    case "containment":
    default:
      return "cgroup_unverified";
  }
}

function mapContainmentLevel(
  opContainment: "verified" | "unknown",
  hostContainment: HostResourcesSnapshot["measurementScope"]["containment"],
): PhysicalResourceContainmentLevel {
  if (opContainment === "verified") return "cgroup";
  if (hostContainment === "host_only") return "host_cooperative";
  return "unknown";
}

function mapNoticeKind(
  reason: string,
  phase: string,
): PhysicalResourceOperationalNoticeKind | null {
  if (phase === "cleanup_unknown") return "cleanup_unknown_quarantined";
  switch (reason) {
    case "pressure":
    case "pressure_threshold":
      return "pressure_threshold";
    case "confirmed_oom":
    case "oom_confirmed":
      return "oom_confirmed";
    case "wait_entry":
    case "wait_entered":
      return "wait_entered";
    case "wait_recovered":
      return "wait_recovered";
    case "workspace_conflict":
      return "workspace_conflict";
    default:
      return null;
  }
}

function projectAdmissionSnapshot(input: {
  readonly admission: Effect.Success<ReturnType<typeof SubscriptionRef.get<Effect.Success<typeof PhysicalResourceAdmission["Service"]["snapshot"] extends SubscriptionRef.SubscriptionRef<infer S> ? Effect.Effect<S> : never>>>>;
  readonly hostResources: HostResourcesSnapshot;
  readonly updatedAtMs: number;
  readonly persistedNotices: ReadonlyArray<PhysicalResourceOperationalNotice>;
}): PhysicalResourceAdmissionProjectionSnapshot {
  const operations: Array<PhysicalResourceOperationProjection> = input.admission.operations.map(
    (op) => {
      const phase = mapOperationPhase(op.phase);
      return {
        operationId: op.operationId,
        phase,
        waitReason: mapWaitReason(phase, op.waitReason),
        requestedBytes: Math.max(0, Math.floor(op.requestedBytes)),
        availableBytes:
          input.admission.availableBytes === null
            ? null
            : Math.max(0, Math.floor(input.admission.availableBytes)),
        reservedBytes: Math.max(0, Math.floor(input.admission.reservedBytes)),
        queuePosition: phase === "waiting" ? op.queuePosition : null,
        epoch: input.admission.epoch,
        revision: Math.max(0, Math.floor(input.admission.revision)),
        containmentLevel: mapContainmentLevel(
          op.containment,
          input.hostResources.measurementScope.containment,
        ),
        executionRef: op.runId.trim().length > 0 ? { runId: op.runId } : null,
        updatedAt: Math.max(0, Math.floor(input.updatedAtMs)),
      };
    },
  );

  const liveNotices: Array<PhysicalResourceOperationalNotice> = [];
  const occurredAt = DateTime.makeUnsafe(Math.max(0, Math.floor(input.updatedAtMs)));
  for (const notice of input.admission.notices) {
    const kind = mapNoticeKind(notice.reason, notice.phase);
    if (kind === null) continue;
    liveNotices.push({
      noticeId: `${input.admission.epoch}:${notice.sequence}`,
      kind,
      epoch: input.admission.epoch,
      revision: Math.max(0, Math.floor(notice.sequence)),
      operationId: notice.operationId,
      summary: `${notice.phase}: ${notice.reason}`.slice(0, 256),
      occurredAt,
    });
  }

  const byId = new Map<string, PhysicalResourceOperationalNotice>();
  for (const notice of [...input.persistedNotices, ...liveNotices]) {
    byId.set(notice.noticeId, notice);
  }
  const cutoffMs = input.updatedAtMs - PHYSICAL_RESOURCE_NOTICE_RETENTION_MS;
  const boundedNotices = [...byId.values()]
    .filter((notice) => DateTime.toEpochMillis(notice.occurredAt) >= cutoffMs)
    .sort(
      (left, right) =>
        DateTime.toEpochMillis(right.occurredAt) - DateTime.toEpochMillis(left.occurredAt) ||
        right.revision - left.revision,
    )
    .slice(0, PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT);

  return {
    hostResources: input.hostResources,
    epoch: input.admission.epoch,
    revision: Math.max(0, Math.floor(input.admission.revision)),
    reservedBytes: Math.max(0, Math.floor(input.admission.reservedBytes)),
    availableBytes:
      input.admission.availableBytes === null
        ? null
        : Math.max(0, Math.floor(input.admission.availableBytes)),
    operations,
    notices: boundedNotices,
  };
}

const PersistedNoticePayload = Schema.fromJsonString(
  Schema.Struct({
    sequence: Schema.Number,
    operationId: Schema.String,
    phase: Schema.String,
    reason: Schema.String,
  }),
);
const decodePersistedNotice = Schema.decodeUnknownOption(PersistedNoticePayload);

const readPersistedNoticesInTx = Effect.fn("ws.handlers.physicalResourceQuery.notices")(function* (
  sql: SqlClient.SqlClient,
  nowMs: number,
) {
  const cutoffIso = DateTime.formatIso(
    DateTime.makeUnsafe(Math.max(0, nowMs - PHYSICAL_RESOURCE_NOTICE_RETENTION_MS)),
  );
  const rows = yield* sql<{
    readonly eventId: string;
    readonly streamId: string;
    readonly occurredAt: string;
    readonly payloadJson: string;
  }>`
    SELECT event_id AS eventId, stream_id AS streamId, occurred_at AS occurredAt, payload_json AS payloadJson
    FROM orchestration_events INDEXED BY idx_orch_events_stream_sequence
    WHERE aggregate_kind = 'host_resource'
      AND occurred_at >= ${cutoffIso}
    ORDER BY sequence DESC
    LIMIT ${PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT}
  `;
  const notices: Array<PhysicalResourceOperationalNotice> = [];
  for (const row of rows) {
    const parsed = decodePersistedNotice(row.payloadJson);
    const parsedAt = DateTime.make(row.occurredAt);
    if (Option.isNone(parsed) || Option.isNone(parsedAt)) continue;
    const kind = mapNoticeKind(parsed.value.reason, parsed.value.phase);
    if (kind === null) continue;
    notices.push({
      noticeId: row.eventId,
      kind,
      epoch: row.streamId,
      revision: Math.max(0, Math.floor(parsed.value.sequence)),
      operationId: parsed.value.operationId,
      summary: `${parsed.value.phase}: ${parsed.value.reason}`.slice(0, 256),
      occurredAt: parsedAt.value,
    });
  }
  return notices;
});

export const makePhysicalResourceQueryHandlers = Effect.fn("ws.handlers.physicalResourceQuery")(
  function* () {
    const admission = yield* PhysicalResourceAdmission;
    const hostResources = yield* HostResources;
    const sql = yield* SqlClient.SqlClient;

    const readCurrent = Effect.fn("ws.handlers.physicalResourceQuery.snapshot")(function* () {
      const [admissionSnap, hostSnap, nowDate] = yield* Effect.all([
        SubscriptionRef.get(admission.snapshot),
        hostResources.read,
        DateTime.now,
      ]);
      const nowMs = DateTime.toEpochMillis(nowDate);
      const persistedNotices = yield* sql
        .withTransaction(readPersistedNoticesInTx(sql, nowMs))
        .pipe(Effect.provideService(SqlClient.SqlClient, sql), NodeSqliteClient.readOnly);
      return projectAdmissionSnapshot({
        admission: admissionSnap,
        hostResources: hostSnap,
        updatedAtMs: nowMs,
        persistedNotices,
      });
    });

    const snapshot = () => readCurrent().pipe(Effect.catch(asInternalFault));

    const subscribe = () =>
      Stream.fromEffect(readCurrent()).pipe(
        Stream.concat(
          SubscriptionRef.changes(admission.snapshot).pipe(
            Stream.drop(1),
            Stream.mapEffect(() => readCurrent()),
          ),
        ),
        Stream.catch(() => Stream.fail(internalFault)),
      );

    return { snapshot, subscribe } as const;
  },
);

export const makeExodusQueryHandlers = Effect.fn("ws.handlers.exodusQuery")(function* (deps?: {
  readonly currentSession?: EnvironmentAuth.AuthenticatedSession;
}) {
  const sql = yield* SqlClient.SqlClient;
  const richContent = yield* RichContentService;
  const observationQuery = yield* ObservationQuery;
  const usageAttribution = yield* UsageAttribution;
  const lifecycle = yield* LifecycleService;
  yield* MilestoneDeepLink;

  return {
    [EXODUS_RICH_CONTENT_QUERY_METHODS.list]: (input) => richContent.listViews(input),
    [EXODUS_RICH_CONTENT_QUERY_METHODS.replay]: (input) => richContent.replayView(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.snapshot]: (input) => observationQuery.snapshot(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.subscribe]: (input) => observationQuery.subscribe(input),
    [EXODUS_USAGE_QUERY_METHODS.query]: (input) => {
      const filter: AttributedUsageFilter = {
        ...(input.botId === undefined ? {} : { botId: input.botId }),
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
        ...(input.providerInstanceId === undefined
          ? {}
          : { providerInstanceId: input.providerInstanceId }),
      };
      return usageAttribution.query(filter).pipe(Effect.catch(asInternalFault));
    },
    [EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]: (input) =>
      lifecycle
        .archiveImpact(input.botId)
        .pipe(Effect.mapError(toLifecycleArchiveImpactError)),
    [EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]: (input) =>
      lifecycle
        .getDeletionJob(input.botId)
        .pipe(Effect.map((progress) => ({ progress })), Effect.catch(asInternalFault)),
    [EXODUS_MILESTONE_DEEP_LINK_METHODS.open]: (input) =>
      Effect.gen(function* () {
        const contextSession = Option.getOrUndefined(
          yield* Effect.serviceOption(VerifiedHostWsSession),
        );
        const session = deps?.currentSession ?? contextSession;
        if (!hasVerifiedHumanReadSession(session)) {
          return denyDeepLink("source_scope_denied");
        }
        return yield* sql
          .withTransaction(resolveHumanDeepLinkInTx(sql, input.target))
          .pipe(Effect.provideService(SqlClient.SqlClient, sql), NodeSqliteClient.readOnly);
      }).pipe(Effect.catch(asInternalFault)),
  } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ExodusQueryRpcGroup>>;
});
