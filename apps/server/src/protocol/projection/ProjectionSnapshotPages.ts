import {
  ExecutionRunProjection,
  MAIN_QUEUE_DELTA_MAX_RUNS,
  isActiveExecutionQueueStatus,
  type DomainProjectionSnapshot,
} from "@exodus/contracts/protocol/projection";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import {
  decodeProjectGrantRequestRow,
  projectGrantRequestColumns,
  type ProjectGrantRequestRow,
} from "./projectGrantRequestRows.ts";
import { queueThreadVisible, queueRunPayload } from "./ExecutionQueueProjection.ts";

export type SnapshotRows = Partial<
  Record<Exclude<keyof DomainProjectionSnapshot, "cursor">, ReadonlyArray<unknown>>
>;
type ExecutionRunRow = { readonly runId: string; readonly payloadJson: string };
const decodeRunPayload = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeRunProjection = Schema.decodeUnknownEffect(ExecutionRunProjection);

const readActiveExecutionRunRows = (
  sql: SqlClient.SqlClient,
  after: ExecutionRunRow | undefined,
  pageSize: number,
  threadId?: ThreadId,
) => sql<ExecutionRunRow>`
  SELECT run_id AS runId, ${queueRunPayload(sql)} AS payloadJson FROM exodus_runs AS run
  WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
    AND ${queueThreadVisible(sql, sql`run.thread_id`)}
    ${threadId === undefined ? sql`` : sql`AND run.thread_id = ${threadId}`}
    ${after === undefined ? sql`` : sql`AND run_id > ${after.runId}`}
  ORDER BY run_id LIMIT ${pageSize}
`;

const decodeQueueRun = (row: ExecutionRunRow, version: number) =>
  decodeRunPayload(row.payloadJson).pipe(
    Effect.flatMap((run) => decodeRunProjection({ run, version })),
  );

export const readExecutionRunSnapshotPages = Effect.fn("ExodusProjection.readExecutionRunPages")(
  function* (
    sql: SqlClient.SqlClient,
    pageSize: number,
    version: number,
    stage: (rows: SnapshotRows) => Effect.Effect<void, Schema.SchemaError>,
  ) {
    yield* readPages<ExecutionRunRow>(
      (after) => readActiveExecutionRunRows(sql, after, pageSize),
      pageSize,
      Effect.fn("ExodusProjection.stageExecutionRuns")(function* (rows) {
        // The snapshot page decoder owns the wire-to-domain transformation.
        const executionRuns = yield* Effect.forEach(rows, ({ payloadJson }) =>
          decodeRunPayload(payloadJson).pipe(Effect.map((run) => ({ run, version }))),
        );
        yield* stage({ executionRuns });
      }),
    );
  },
);

export const readMainQueueRunsInTx = Effect.fn("ExodusProjection.readMainQueueRuns")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  sequence: number,
) {
  const rows = yield* readActiveExecutionRunRows(
    sql,
    undefined,
    MAIN_QUEUE_DELTA_MAX_RUNS + 1,
    threadId,
  );
  // Never emit a partial replacement. Large queues retain the existing paged snapshot.
  if (rows.length > MAIN_QUEUE_DELTA_MAX_RUNS) return undefined;
  const runs = yield* Effect.forEach(rows, (row) => decodeQueueRun(row, sequence));
  if (
    runs.some(
      ({ run }, index) =>
        run.id !== rows[index]?.runId ||
        run.threadId !== threadId ||
        !isActiveExecutionQueueStatus(run.status),
    )
  )
    return undefined;
  return runs;
});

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
      SELECT ${sql.unsafe(projectGrantRequestColumns)}
      FROM exodus_project_grant_requests
      ${after === undefined ? sql`` : sql`WHERE request_id > ${after.requestId}`}
      ORDER BY request_id LIMIT ${pageSize}
    `,
    pageSize,
    (rows) =>
      Effect.flatMap(Effect.forEach(rows, decodeProjectGrantRequestRow), (projectGrantRequests) =>
        stage({ projectGrantRequests }),
      ),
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
