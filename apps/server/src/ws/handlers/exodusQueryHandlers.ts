import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT,
  PHYSICAL_RESOURCE_NOTICE_RETENTION_MS,
  PositiveInt,
  type HostResourcesSnapshot,
  type PhysicalResourceContainmentLevel,
  type PhysicalResourceOperationPhase,
  type PhysicalResourceOperationProjection,
  type PhysicalResourceOperationWaitReason,
  type PhysicalResourceOperationalNotice,
  type PhysicalResourceOperationalNoticeKind,
} from "@exodus/contracts";
import {
  EntityVersion,
  EXODUS_AUTOMATION_COMMAND_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  ObservationHistoryResponse,
  ObservationSummaryResponse,
  type CommandEnvelope,
  type ExodusQueryRpcGroup,
  type ExodusRpcGroup,
  type InternalFault,
  type LifecycleArchiveImpactError,
  type ObservationRule,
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
import { rpcAuthorizationError } from "../../auth/RpcAuthorization.ts";
import { CommandAdmission } from "../../exodus/admission/CommandAdmission.ts";
import { verifyHumanReadPrincipal } from "../../exodus/authorization/SourceAuthorization.ts";
import {
  dispatchHumanSourceDisclosureCommand,
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
} from "../../exodus/authorization/sourceDisclosureStore.ts";
import { LifecycleService } from "../../exodus/lifecycle/lifecycleService.ts";
import { MilestoneDeepLink } from "../../exodus/notifications/milestoneDeepLink.ts";
import {
  AutomationGrants,
  listAutomationGrantsInTx,
} from "../../exodus/observation/automationGrants.ts";
import { ObservationQuery } from "../../exodus/observation/observationQuery.ts";
import {
  appendObservationChangeInTx,
  listObservationRulesInTx,
  notifyObservationCommitted,
  readSubscriptionInTx,
} from "../../exodus/observation/observationStore.ts";
import { RichContentService } from "../../exodus/rich-content/richContentService.ts";
import {
  UsageAttribution,
  type AttributedUsageFilter,
} from "../../exodus/usage/UsageAttribution.ts";
import { PhysicalResourceAdmission } from "../../host/process/resourceAdmission.ts";
import { HostResources } from "../../resourceTelemetry/HostResources.ts";

export class VerifiedHostWsSession extends Context.Service<
  VerifiedHostWsSession,
  EnvironmentAuth.AuthenticatedSession
>()("@exodus/server/ws/handlers/exodusQueryHandlers/VerifiedHostWsSession") {}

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
const decodeObservationSummary = Schema.decodeUnknownEffect(ObservationSummaryResponse);
const decodeObservationHistory = Schema.decodeUnknownEffect(ObservationHistoryResponse);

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

function hasVerifiedHumanOperateSession(
  session: EnvironmentAuth.AuthenticatedSession | undefined,
): session is EnvironmentAuth.AuthenticatedSession {
  return (
    hasVerifiedHumanReadSession(session) && session.scopes.includes(AuthOrchestrationOperateScope)
  );
}

const resolveSession = (deps?: {
  readonly currentSession?: EnvironmentAuth.AuthenticatedSession;
}) =>
  Effect.map(
    Effect.serviceOption(VerifiedHostWsSession),
    (contextSession) => deps?.currentSession ?? Option.getOrUndefined(contextSession),
  );

function mapOperationPhase(
  phase:
    | "waiting"
    | "reserved"
    | "launching"
    | "running"
    | "draining"
    | "cleanup_unknown"
    | "terminal",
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
  readonly admission: Effect.Success<
    ReturnType<
      typeof SubscriptionRef.get<
        Effect.Success<
          (typeof PhysicalResourceAdmission)["Service"]["snapshot"] extends SubscriptionRef.SubscriptionRef<
            infer S
          >
            ? Effect.Effect<S>
            : never
        >
      >
    >
  >;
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

function filterObservationSnapshot<
  Snap extends {
    readonly events?: ReadonlyArray<{ readonly eventId: string }>;
    readonly deliveries?: ReadonlyArray<{ readonly deliveryId: string }>;
  },
>(snap: Snap, input: { readonly cursor?: string | null; readonly limit?: number }): Snap {
  if (input.limit === undefined && (input.cursor === undefined || input.cursor === null)) {
    return snap;
  }
  const cursor = input.cursor ?? null;
  const filterAfter = <A>(items: ReadonlyArray<A> | undefined, keyOf: (item: A) => string) => {
    if (items === undefined) return undefined;
    const filtered = cursor === null ? items : items.filter((item) => keyOf(item) > cursor);
    return input.limit === undefined ? filtered : filtered.slice(0, input.limit);
  };
  const events = filterAfter(snap.events, (item) => item.eventId);
  const deliveries = filterAfter(snap.deliveries, (item) => item.deliveryId);
  return {
    ...snap,
    ...(events === undefined ? {} : { events }),
    ...(deliveries === undefined ? {} : { deliveries }),
  };
}

export const makeExodusQueryHandlers = Effect.fn("ws.handlers.exodusQuery")(function* (deps?: {
  readonly currentSession?: EnvironmentAuth.AuthenticatedSession;
}) {
  const richContent = yield* RichContentService;
  const observationQuery = yield* ObservationQuery;
  const usageAttribution = yield* UsageAttribution;
  const lifecycle = yield* LifecycleService;
  const milestoneDeepLink = yield* MilestoneDeepLink;
  const physicalResourceHandlers = yield* makePhysicalResourceQueryHandlers();

  return {
    [EXODUS_RICH_CONTENT_QUERY_METHODS.list]: Effect.fn("ws.handlers.exodusQuery.richContentList")(
      function* (input) {
        const principal = verifyHumanReadPrincipal(yield* resolveSession(deps));
        if (input.caller === undefined && principal === undefined) {
          return { views: [] };
        }
        return yield* richContent.listViews({
          ...input,
          ...(input.caller === undefined && principal !== undefined ? { principal } : {}),
        });
      },
    ),
    [EXODUS_RICH_CONTENT_QUERY_METHODS.replay]: Effect.fn(
      "ws.handlers.exodusQuery.richContentReplay",
    )(function* (input) {
      const principal = verifyHumanReadPrincipal(yield* resolveSession(deps));
      if (input.caller === undefined && principal === undefined) {
        return {
          kind: "invalidated",
          viewId: input.viewId,
          reason: "binding_invalidated",
        } as const;
      }
      return yield* richContent.replayView({
        ...input,
        ...(input.caller === undefined && principal !== undefined ? { principal } : {}),
      });
    }),
    [EXODUS_OBSERVATION_QUERY_METHODS.snapshot]: (input) =>
      observationQuery
        .snapshot({
          ...(input.botId === undefined ? {} : { botId: input.botId }),
          ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
        })
        .pipe(Effect.map((snap) => filterObservationSnapshot(snap, input))),
    [EXODUS_OBSERVATION_QUERY_METHODS.subscribe]: (input) =>
      observationQuery.subscribeStream(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.summary]: (input) =>
      observationQuery
        .summary(input)
        .pipe(
          Effect.flatMap((res) =>
            decodeObservationSummary(res).pipe(Effect.mapError(() => internalFault)),
          ),
        ),
    [EXODUS_OBSERVATION_QUERY_METHODS.history]: (input) =>
      observationQuery
        .queryHistory({
          kind: input.kind,
          ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
          ...(input.botId === undefined ? {} : { botId: input.botId }),
          ...(input.after === undefined ? {} : { after: input.after }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        })
        .pipe(
          Effect.flatMap((page) =>
            decodeObservationHistory(page).pipe(Effect.mapError(() => internalFault)),
          ),
        ),
    [EXODUS_USAGE_QUERY_METHODS.query]: (input) => {
      const filter: AttributedUsageFilter = {
        ...(input.botId === undefined ? {} : { botId: input.botId }),
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
        ...(input.providerInstanceId === undefined
          ? {}
          : { providerInstanceId: input.providerInstanceId }),
      };
      return usageAttribution.queryAttributedUsage(filter).pipe(Effect.catch(asInternalFault));
    },
    [EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]: (input) =>
      lifecycle
        .inspectArchiveImpact(input.botId)
        .pipe(Effect.mapError(toLifecycleArchiveImpactError)),
    [EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]: (input) =>
      lifecycle.getDeletionJobProgress(input).pipe(
        Effect.map((progress) => ({ progress })),
        Effect.catch(asInternalFault),
      ),
    [EXODUS_MILESTONE_DEEP_LINK_METHODS.open]: Effect.fn(
      "ws.handlers.exodusQuery.milestoneDeepLinkOpen",
    )(function* (input) {
      const principal = verifyHumanReadPrincipal(yield* resolveSession(deps));
      if (principal === undefined) {
        return { status: "denied", reason: "source_scope_denied" } as const;
      }
      return yield* milestoneDeepLink.openForPrincipal(input.target, principal);
    }, Effect.catch(asInternalFault)),
    [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot]: physicalResourceHandlers.snapshot,
    [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe]: physicalResourceHandlers.subscribe,
  } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ExodusQueryRpcGroup>>;
});

export type ExodusHumanCommandTag =
  | (typeof EXODUS_AUTOMATION_COMMAND_METHODS)[keyof typeof EXODUS_AUTOMATION_COMMAND_METHODS]
  | (typeof EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS)[keyof typeof EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS];

type ExodusRpcHandlers = RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ExodusRpcGroup>>;
type RevokeGrantInput = Parameters<
  ExodusRpcHandlers[typeof EXODUS_AUTOMATION_COMMAND_METHODS.revokeGrant]
>[0];
type RejectProposalInput = Parameters<
  ExodusRpcHandlers[typeof EXODUS_AUTOMATION_COMMAND_METHODS.rejectProposal]
>[0];

const revokeAutomationGrantForHuman = Effect.fn("ws.handlers.exodusCommands.revokeGrant")(
  function* (
    sql: SqlClient.SqlClient,
    commandAdmission: CommandAdmission["Service"],
    automationGrants: AutomationGrants["Service"],
    input: RevokeGrantInput,
  ) {
    const baseEnvelope = {
      requestId: input.requestId,
      expectedVersion: input.expectedVersion,
      command: "automation.revokeGrant",
    } as const;
    if (input.ceiling !== undefined) {
      return yield* automationGrants.dispatchHuman({
        ...baseEnvelope,
        payload: {
          grantId: input.grantId,
          botId: input.botId,
          projectId: input.projectId,
          ceiling: input.ceiling,
        },
      });
    }
    const grants = yield* sql
      .withTransaction(listAutomationGrantsInTx(input.botId, input.projectId))
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        NodeSqliteClient.readOnly,
        Effect.mapError(() => internalFault),
      );
    const existing = grants.find((grant) => grant.grantId === input.grantId);
    if (existing === undefined) {
      return yield* commandAdmission.admit(
        {
          ...baseEnvelope,
          payload: { grantId: input.grantId, botId: input.botId, projectId: input.projectId },
        },
        Effect.fail({ _tag: "target_invalidated" } as const),
      );
    }
    return yield* automationGrants.dispatchHuman({
      ...baseEnvelope,
      payload: {
        grantId: input.grantId,
        botId: input.botId,
        projectId: input.projectId,
        ceiling: existing.ceiling,
      },
    });
  },
);

const rejectAutomationProposalForHuman = Effect.fn("ws.handlers.exodusCommands.rejectProposal")(
  function* (
    sql: SqlClient.SqlClient,
    commandAdmission: CommandAdmission["Service"],
    input: RejectProposalInput,
  ) {
    const envelope: CommandEnvelope = {
      requestId: input.requestId,
      expectedVersion: input.expectedVersion,
      command: EXODUS_AUTOMATION_COMMAND_METHODS.rejectProposal,
      payload: {
        subscriptionId: input.subscriptionId,
        ruleId: input.ruleId,
        proposalDigest: input.proposalDigest,
        proposalRequestId: input.proposalRequestId,
      },
    };
    const receipt = yield* commandAdmission.admit(
      envelope,
      Effect.gen(function* () {
        const txSql = yield* SqlClient.SqlClient;
        const now = DateTime.formatIso(yield* DateTime.now);
        const sub = yield* readSubscriptionInTx(input.subscriptionId).pipe(
          Effect.catchTags({
            SchemaError: () => Effect.fail({ _tag: "target_invalidated" } as const),
          }),
        );
        const rules = yield* listObservationRulesInTx(input.subscriptionId).pipe(
          Effect.catchTags({
            SchemaError: () => Effect.fail({ _tag: "target_invalidated" } as const),
          }),
        );
        const rule = rules.find((candidate) => candidate.ruleId === input.ruleId);
        const proposal = rule?.pendingProposal;
        if (
          sub?.status !== "active" ||
          rule === undefined ||
          rule.status === "revoked" ||
          rule.status === "unbound" ||
          proposal == null ||
          proposal.requestId !== input.proposalRequestId ||
          proposal.proposalDigest !== input.proposalDigest
        ) {
          return yield* Effect.fail({ _tag: "target_invalidated" } as const);
        }
        if (
          rule.version !== input.expectedVersion ||
          proposal.expectedRuleVersion !== rule.version
        ) {
          return yield* Effect.fail({
            _tag: "version_conflict",
            expectedVersion: PositiveInt.make(rule.version),
            actualVersion: input.expectedVersion,
          } as const);
        }
        const nextStatus: ObservationRule["status"] =
          rule.creatorKind === "bot" && rule.grantId === null
            ? "revoked"
            : rule.status === "awaiting_approval"
              ? "paused"
              : rule.status;
        const updated: ObservationRule = {
          ...rule,
          pendingProposal: null,
          status: nextStatus,
          version: EntityVersion.make(rule.version + 1),
          updatedAt: now,
        };
        const updatedRows = yield* txSql`
          UPDATE exodus_observation_rules
          SET pending_proposal_json = NULL,
              status = ${updated.status},
              version = ${updated.version},
              updated_at = ${now}
          WHERE rule_id = ${rule.ruleId} AND version = ${rule.version}
          RETURNING rule_id
        `;
        if (updatedRows.length !== 1) {
          return yield* Effect.fail({ _tag: "target_invalidated" } as const);
        }
        yield* appendObservationChangeInTx(
          { kind: "upsert", entity: { entity: "rule", value: updated } },
          now,
          envelope.requestId,
        ).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) }));
        return {
          value: { ruleId: rule.ruleId, version: updated.version, status: updated.status },
          changes: [],
          effects: [],
        };
      }),
    );
    if (receipt.outcome.kind === "success") {
      yield* notifyObservationCommitted.pipe(Effect.provideService(SqlClient.SqlClient, sql));
    }
    return receipt;
  },
);

export const makeExodusHumanCommandHandlers = Effect.fn("ws.handlers.exodusCommands")(
  function* (deps?: { readonly currentSession?: EnvironmentAuth.AuthenticatedSession }) {
    const sql = yield* SqlClient.SqlClient;
    const commandAdmission = yield* CommandAdmission;
    const automationGrants = yield* AutomationGrants;
    const provideCommandDeps = <A, E>(
      effect: Effect.Effect<A, E, CommandAdmission | SqlClient.SqlClient>,
    ) =>
      effect.pipe(
        Effect.provideService(CommandAdmission, commandAdmission),
        Effect.provideService(SqlClient.SqlClient, sql),
      );

    const requireHumanOperator = Effect.fn("requireHumanOperator")(function* () {
      const session = yield* resolveSession(deps);
      if (!hasVerifiedHumanOperateSession(session)) {
        return yield* rpcAuthorizationError(AuthOrchestrationOperateScope);
      }
      return session;
    });

    return {
      [EXODUS_AUTOMATION_COMMAND_METHODS.putGrant]: Effect.fn(
        "ws.handlers.exodusCommands.putGrant",
      )(function* (input) {
        yield* requireHumanOperator();
        return yield* automationGrants.dispatchHuman({
          requestId: input.requestId,
          expectedVersion: input.expectedVersion,
          command: "automation.putGrant",
          payload: {
            grantId: input.grantId,
            botId: input.botId,
            projectId: input.projectId,
            ceiling: input.ceiling,
          },
        });
      }),
      [EXODUS_AUTOMATION_COMMAND_METHODS.revokeGrant]: Effect.fn(
        "ws.handlers.exodusCommands.revokeGrantHandler",
      )(function* (input) {
        yield* requireHumanOperator();
        return yield* revokeAutomationGrantForHuman(sql, commandAdmission, automationGrants, input);
      }),
      [EXODUS_AUTOMATION_COMMAND_METHODS.confirmProposal]: Effect.fn(
        "ws.handlers.exodusCommands.confirmProposal",
      )(function* (input) {
        yield* requireHumanOperator();
        return yield* automationGrants.dispatchHuman({
          requestId: input.requestId,
          expectedVersion: input.expectedVersion,
          command: "automation.confirmProposal",
          payload: {
            subscriptionId: input.subscriptionId,
            ruleId: input.ruleId,
            proposalDigest: input.proposalDigest,
            proposalRequestId: input.proposalRequestId,
            grantId: input.grantId,
            expectedGrantRevision: input.expectedGrantRevision,
          },
        });
      }),
      [EXODUS_AUTOMATION_COMMAND_METHODS.rejectProposal]: Effect.fn(
        "ws.handlers.exodusCommands.rejectProposalHandler",
      )(function* (input) {
        yield* requireHumanOperator();
        return yield* rejectAutomationProposalForHuman(sql, commandAdmission, input);
      }),
      [EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS.grant]: Effect.fn(
        "ws.handlers.exodusCommands.disclosureGrant",
      )(function* (input) {
        yield* requireHumanOperator();
        return yield* provideCommandDeps(
          dispatchHumanSourceDisclosureCommand({
            requestId: input.requestId,
            expectedVersion: null,
            command: GrantSourceDisclosureCommand,
            payload: {
              ...(input.disclosureId === undefined ? {} : { disclosureId: input.disclosureId }),
              targetBotId: input.targetBotId,
              ...(input.ruleId === undefined ? {} : { ruleId: input.ruleId }),
              ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
              ...(input.sourceRevision === undefined
                ? {}
                : { sourceRevision: input.sourceRevision }),
              ...(input.subscriptionId === undefined
                ? {}
                : { subscriptionId: input.subscriptionId }),
              ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
            },
          }),
        );
      }),
      [EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS.revoke]: Effect.fn(
        "ws.handlers.exodusCommands.disclosureRevoke",
      )(function* (input) {
        yield* requireHumanOperator();
        return yield* provideCommandDeps(
          dispatchHumanSourceDisclosureCommand({
            requestId: input.requestId,
            expectedVersion:
              input.expectedRevision === undefined || input.expectedRevision === null
                ? null
                : EntityVersion.make(input.expectedRevision),
            command: RevokeSourceDisclosureCommand,
            payload: { disclosureId: input.disclosureId },
          }),
        );
      }),
    } satisfies Pick<ExodusRpcHandlers, ExodusHumanCommandTag>;
  },
);
