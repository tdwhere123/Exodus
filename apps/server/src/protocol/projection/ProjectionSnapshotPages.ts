import type { DomainProjectionSnapshot } from "@exodus/contracts/protocol/projection";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { queueBindingVisible, queueRunPayload } from "../../platform/sqlite/DomainEvents.ts";

export type SnapshotRows = Partial<
  Record<Exclude<keyof DomainProjectionSnapshot, "cursor">, ReadonlyArray<unknown>>
>;
type ExecutionRunRow = { readonly runId: string; readonly payloadJson: string };
const decodeRunPayload = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

export const readExecutionRunSnapshotPages = Effect.fn("ExodusProjection.readExecutionRunPages")(
  function* (
    sql: SqlClient.SqlClient,
    pageSize: number,
    version: number,
    stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
  ) {
    yield* readPages<ExecutionRunRow>(
      (after) => sql<ExecutionRunRow>`
        SELECT run_id AS runId, ${queueRunPayload(sql)} AS payloadJson FROM exodus_runs AS run
        WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          AND EXISTS (SELECT 1 FROM exodus_execution_bindings AS binding
                      JOIN exodus_current_bindings AS current ON current.binding_id = binding.binding_id
                      WHERE binding.thread_id = run.thread_id
                        AND ${queueBindingVisible(sql)})
          ${after === undefined ? sql`` : sql`AND run_id > ${after.runId}`}
        ORDER BY run_id LIMIT ${pageSize}
      `,
      pageSize,
      Effect.fn("ExodusProjection.stageExecutionRuns")(function* (rows) {
        const executionRuns = yield* Effect.forEach(rows, ({ payloadJson }) =>
          decodeRunPayload(payloadJson).pipe(Effect.map((run) => ({ run, version }))),
        );
        yield* stage({ executionRuns });
      }),
    );
  },
);

type ProjectGrantRequestRow = {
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
export const readPages = Effect.fn("ExodusProjection.readSnapshotTable")(function* <Row>(
  read: (
    after: Row | undefined,
  ) => Effect.Effect<ReadonlyArray<Row>, SqlError | Schema.SchemaError>,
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
             project_id AS projectId, requested_workspace_root AS requestedWorkspaceRoot,
             requested_access AS requestedAccess, conversation_id AS conversationId,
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

export const readVisibleAutomationReportIdsInTx = Effect.fn(
  "ExodusProjection.readVisibleAutomationReportIds",
)(function* (sql: SqlClient.SqlClient, reportIds: readonly AutomationReportRow["reportId"][]) {
  const rows = yield* sql<Pick<AutomationReportRow, "reportId">>`
    SELECT r.report_id AS reportId ${visibleAutomationReports(sql)}
    AND r.report_id IN ${sql.in([...new Set(reportIds)])}
  `;
  return new Set(rows.map(({ reportId }) => reportId));
});
