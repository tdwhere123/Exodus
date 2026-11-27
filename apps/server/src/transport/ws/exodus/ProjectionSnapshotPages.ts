import type { DomainProjectionSnapshot } from "@exodus/contracts/protocol/projection";
import { SourceOwner, SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

export type SnapshotRows = Partial<
  Record<Exclude<keyof DomainProjectionSnapshot, "cursor">, ReadonlyArray<unknown>>
>;

type WorkItemRow = {
  readonly workItemId: string;
  readonly title: string | null;
  readonly goal: string;
  readonly completionCondition: string;
  readonly originConversationId: string | null;
  readonly originBindingId: string | null;
  readonly originMessageId: string | null;
  readonly originInitiatorKind: string;
  readonly originInitiatorBotId: string | null;
  readonly originDeliveryId: string | null;
  readonly workflowRunId: string | null;
  readonly workflowStepName: string | null;
  readonly originAudienceJson: string;
  readonly responsibleBotId: string;
  readonly projectId: string | null;
  readonly status: string;
  readonly waitingReason: string | null;
  readonly rejectionReason: string | null;
  readonly causalRootId: string | null;
  readonly causalDepth: number;
  readonly currentAttemptId: string | null;
  readonly resultSourceId: string | null;
  readonly resultSourceRevision: number | null;
  readonly artifactsJson: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};

type ProjectGrantRequestRow = {
  readonly requestId: string;
  readonly targetKind: string;
  readonly botId: string;
  readonly projectId: string;
  readonly conversationId: string | null;
  readonly workItemId: string | null;
  readonly status: string;
  readonly reason: string | null;
  readonly decidedAt: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};

type AutomationReportRow = {
  readonly reportId: string;
  readonly ruleId: string;
  readonly deliveryId: string;
  readonly workItemId: string | null;
  readonly targetConversationId: string;
  readonly responsibleBotId: string | null;
  readonly authorLabel: string;
  readonly sourceId: string;
  readonly sourceRevision: number;
  readonly deliveryStatus: string;
  readonly title: string;
  readonly summary: string;
  readonly evidenceRefsJson: string;
  readonly withheldReason: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};

const decodeArtifactsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(SourceRevisionRef)),
);
const decodeAudienceJson = Schema.decodeUnknownEffect(Schema.fromJsonString(SourceOwner));

const toWorkItemSnapshot = (
  row: WorkItemRow,
  audience: SourceOwner,
  artifacts: ReadonlyArray<SourceRevisionRef>,
) => ({
  workItemId: row.workItemId,
  title: row.title,
  goal: row.goal,
  completionCondition: row.completionCondition,
  origin: {
    conversationId: row.originConversationId,
    bindingId: row.originBindingId,
    messageId: row.originMessageId,
    initiator:
      row.originInitiatorKind === "bot"
        ? { kind: "bot" as const, botId: row.originInitiatorBotId }
        : row.originInitiatorKind === "automation"
          ? { kind: "automation" as const, deliveryId: row.originDeliveryId }
          : {
              kind: "workflow_step" as const,
              runId: row.workflowRunId,
              stepName: row.workflowStepName,
            },
    audience,
  },
  responsibleBotId: row.responsibleBotId,
  projectId: row.projectId,
  currentAttemptId: row.currentAttemptId,
  result:
    row.resultSourceId === null
      ? null
      : { sourceId: row.resultSourceId, revision: row.resultSourceRevision },
  artifacts,
  ...(row.causalRootId === null ? {} : { causalRootId: row.causalRootId }),
  ...(row.causalRootId !== null || row.causalDepth > 0
    ? { causalDepth: row.causalDepth }
    : {}),
  status: row.status,
  ...(row.status === "waiting" ? { waitingReason: row.waitingReason } : {}),
  ...(row.status === "rejected" && row.rejectionReason !== null
    ? { rejectionReason: row.rejectionReason }
    : {}),
  version: row.version,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export const readPages = Effect.fn("ExodusProjection.readSnapshotTable")(function* <Row>(
  read: (after: Row | undefined) => Effect.Effect<ReadonlyArray<Row>, SqlError>,
  pageSize: number,
  emit: (rows: ReadonlyArray<Row>) => Effect.Effect<unknown, Schema.SchemaError>,
) {
  let after: Row | undefined;
  while (true) {
    const rows = yield* read(after);
    if (rows.length === 0) return;
    yield* emit(rows);
    if (rows.length < pageSize) return;
    after = rows.at(-1);
  }
});

export const readWorkItemSnapshotPages = Effect.fn("ExodusProjection.readWorkItemPages")(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<WorkItemRow>(
    (after) => sql<WorkItemRow>`
      SELECT work_item_id AS workItemId, title, goal, completion_condition AS completionCondition,
             origin_conversation_id AS originConversationId, origin_binding_id AS originBindingId,
             origin_message_id AS originMessageId, origin_initiator_kind AS originInitiatorKind,
             origin_initiator_bot_id AS originInitiatorBotId, origin_delivery_id AS originDeliveryId,
             workflow_run_id AS workflowRunId, workflow_step_name AS workflowStepName,
             origin_audience_json AS originAudienceJson,
             responsible_bot_id AS responsibleBotId, project_id AS projectId, status,
             waiting_reason AS waitingReason, rejection_reason AS rejectionReason,
             causal_root_id AS causalRootId, causal_depth AS causalDepth,
             current_attempt_id AS currentAttemptId,
             result_source_id AS resultSourceId, result_source_revision AS resultSourceRevision,
             artifacts_json AS artifactsJson, version, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_work_items
      ${after === undefined ? sql`` : sql`WHERE work_item_id > ${after.workItemId}`}
      ORDER BY work_item_id LIMIT ${pageSize}
    `,
    pageSize,
    Effect.fn("ExodusProjection.stageWorkItems")(function* (rows) {
      const workItems = yield* Effect.forEach(rows, (row) =>
        Effect.all({
          audience: decodeAudienceJson(row.originAudienceJson),
          artifacts: decodeArtifactsJson(row.artifactsJson),
        }).pipe(Effect.map(({ audience, artifacts }) => toWorkItemSnapshot(row, audience, artifacts))),
      );
      return yield* stage({ workItems });
    }),
  );
});

export const readProjectGrantRequestSnapshotPages = Effect.fn(
  "ExodusProjection.readProjectGrantRequestPages",
)(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<ProjectGrantRequestRow>(
    (after) => sql<ProjectGrantRequestRow>`
      SELECT request_id AS requestId, target_kind AS targetKind, bot_id AS botId,
             project_id AS projectId, conversation_id AS conversationId,
             work_item_id AS workItemId, status, reason, decided_at AS decidedAt,
             version, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_project_grant_requests
      ${after === undefined ? sql`` : sql`WHERE request_id > ${after.requestId}`}
      ORDER BY request_id LIMIT ${pageSize}
    `,
    pageSize,
    (projectGrantRequests) => stage({ projectGrantRequests }),
  );
});

export const readAutomationReportSnapshotPages = Effect.fn(
  "ExodusProjection.readAutomationReportPages",
)(function* (
  sql: SqlClient.SqlClient,
  pageSize: number,
  stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
) {
  yield* readPages<AutomationReportRow>(
    (after) => sql<AutomationReportRow>`
      SELECT r.report_id AS reportId, r.rule_id AS ruleId, r.delivery_id AS deliveryId,
             r.work_item_id AS workItemId, r.target_conversation_id AS targetConversationId,
             r.responsible_bot_id AS responsibleBotId, r.author_label AS authorLabel,
             r.source_id AS sourceId, r.source_revision AS sourceRevision,
             r.delivery_status AS deliveryStatus, r.title, r.summary,
             r.evidence_refs_json AS evidenceRefsJson, r.withheld_reason AS withheldReason,
             r.version, r.created_at AS createdAt, r.updated_at AS updatedAt
      ${visibleAutomationReports(sql)}
      ${after === undefined ? sql`` : sql`AND r.report_id > ${after.reportId}`}
      ORDER BY r.report_id LIMIT ${pageSize}
    `,
    pageSize,
    Effect.fn("ExodusProjection.stageAutomationReports")(function* (rows) {
      const automationReports = yield* Effect.forEach(rows, (row) =>
        decodeArtifactsJson(row.evidenceRefsJson).pipe(
          Effect.map((evidenceRefs) => ({
            kind: "automation_report" as const,
            reportId: row.reportId,
            ruleId: row.ruleId,
            deliveryId: row.deliveryId,
            workItemId: row.workItemId,
            targetConversationId: row.targetConversationId,
            responsibleBotId: row.responsibleBotId,
            author: {
              kind: "automation" as const,
              ruleId: row.ruleId,
              label: row.authorLabel,
            },
            source: { sourceId: row.sourceId, revision: row.sourceRevision },
            deliveryStatus: row.deliveryStatus,
            title: row.title,
            summary: row.summary,
            evidenceRefs,
            withheldReason: row.withheldReason,
            version: row.version,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          })),
        ),
      );
      return yield* stage({ automationReports });
    }),
  );
});

const visibleAutomationReports = (sql: SqlClient.SqlClient) => sql`
  FROM exodus_automation_reports AS r
  JOIN exodus_source_refs AS sr ON sr.source_id = r.source_id
  LEFT JOIN exodus_bots AS b ON sr.owner_kind = 'bot_private' AND b.bot_id = sr.owner_id
  WHERE sr.deleted_at IS NULL AND b.deletion_barrier_at IS NULL
`;

export const isAutomationReportVisibleInTx = Effect.fn("ExodusProjection.isAutomationReportVisible")(
  function* (sql: SqlClient.SqlClient, reportId: AutomationReportRow["reportId"]) {
    const [row] = yield* sql`SELECT 1 ${visibleAutomationReports(sql)} AND r.report_id = ${reportId}`;
    return row !== undefined;
  },
);
