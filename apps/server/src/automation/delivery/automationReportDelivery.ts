import {
  AutomationReportCardL1,
  type AutomationReportProjection,
} from "@exodus/contracts/automation";
import type { ExecutionDisclosureRef } from "@exodus/contracts/execution";
import type { ObservationRule } from "@exodus/contracts/observation";
import {
  AutomationReportId,
  ConversationId,
  EntityVersion,
  NonNegativeInt,
  Revision,
  SourceId,
  WorkItemId,
  type BotId,
  type ObservationDeliveryId,
  type ObservationRuleId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { SourceResourceMetadata, SourceRevisionRef } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import {
  readObservationDeliveryInTx,
  readObservationRuleInTx,
} from "../../observation/truth/observationStore.ts";
import { mainMessageDigest } from "../../source/reader/mainMessageSources.ts";
import { createFormalSource } from "../../source/reader/sourceStore.ts";
import { type WorkResultAutomationReportInput } from "../../work/result/workResultPublication.ts";
import {
  dedupeSourceRevisionRefs,
  evaluateReportWithheldReasonInTx,
  resolveTargetAudienceInTx,
} from "./automationReportDisclosure.ts";

const encodeEvidenceRefsJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(SourceRevisionRef)),
);
const decodeReport = Schema.decodeUnknownEffect(AutomationReportCardL1);
const decodeConversationIdOption = Schema.decodeUnknownOption(ConversationId);
const UnknownJson = Schema.fromJsonString(Schema.Unknown);
const decodeUnknownJsonOption = Schema.decodeUnknownOption(UnknownJson);
const encodeUnknownJsonOption = Schema.encodeUnknownOption(UnknownJson);
const decodeStructuredWorkflowOutput = Schema.decodeUnknownOption(
  Schema.Struct({
    title: Schema.optionalKey(Schema.String),
    summary: Schema.optionalKey(Schema.String),
    bodyMarkdown: Schema.optionalKey(Schema.String),
    body: Schema.optionalKey(Schema.String),
    evidenceRefs: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
  }),
);

export interface DeliverAutomationReportInput {
  readonly deliveryId: ObservationDeliveryId;
  readonly ruleId: ObservationRuleId;
  readonly workItemId: WorkItemId | null;
  readonly responsibleBotId: BotId | null;
  readonly title: string;
  readonly summary: string;
  readonly bodyMarkdown: string;
  readonly evidenceRefs: ReadonlyArray<SourceRevisionRef>;
  readonly executionSnapshotId?: string | null;
  readonly sourceDependencies?: ReadonlyArray<SourceRevisionRef>;
  readonly disclosures?: ReadonlyArray<ExecutionDisclosureRef>;
  readonly now: string;
}

function automationReportProjectionChange(
  report: AutomationReportProjection,
): DomainProjectionChange {
  return { kind: "upsert", entity: { entity: "automation_report", value: report } };
}

function normalizeRequiredText(primary: string, fallback: string): string {
  const trimmed = primary.trim();
  if (trimmed.length > 0) return trimmed;
  const alt = fallback.trim();
  return alt.length > 0 ? alt : "Automation report";
}

function summarizeBodyText(bodyText: string, fallback: string): string {
  const collapsed = bodyText
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s+/, "").trim())
    .filter((line) => line.length > 0)
    .join(" ");
  if (collapsed.length === 0) return normalizeRequiredText(fallback, "Automation report");
  return collapsed.length <= 240 ? collapsed : `${collapsed.slice(0, 237).trimEnd()}...`;
}

const persistAutomationReportInTx = Effect.fn("AutomationReportDelivery.persistReport")(
  function* (input: {
    readonly deliveryId: ObservationDeliveryId;
    readonly rule: ObservationRule;
    readonly subject: string;
    readonly workItemId: WorkItemId | null;
    readonly responsibleBotId: BotId | null;
    readonly targetConversationId: ConversationId;
    readonly targetResult: Extract<
      Effect.Success<ReturnType<typeof resolveTargetAudienceInTx>>,
      { readonly kind: "resolved" | "invalid_target" }
    >;
    readonly withheldReason: string | null;
    readonly title: string;
    readonly summary: string;
    readonly bodyMarkdown: string;
    readonly evidenceRefs: ReadonlyArray<SourceRevisionRef>;
    readonly now: string;
  }) {
    const { rule, targetResult, withheldReason } = input;
    const reportId = AutomationReportId.make(uuidV4Unsafe());
    const sourceId = SourceId.make(`automation-report:${reportId}`);
    const sourceRevision = Revision.make(1);
    const title = normalizeRequiredText(input.title, input.subject);
    const summary = normalizeRequiredText(input.summary, title);
    const bodyMarkdown = normalizeRequiredText(input.bodyMarkdown, summary);
    const delivered = withheldReason === null && targetResult.kind === "resolved";
    const owner = delivered
      ? targetResult.audience.kind === "room"
        ? ({ kind: "room", roomId: targetResult.audience.roomId } as const)
        : ({ kind: "bot_private", botId: targetResult.audience.botId } as const)
      : ({ kind: "restricted_work", workItemId: WorkItemId.make(input.deliveryId) } as const);
    const metadata: SourceResourceMetadata = {
      resourceKind: "document",
      mimeType: "text/markdown",
      byteSize: NonNegativeInt.make(Buffer.byteLength(bodyMarkdown, "utf8")),
      location: { kind: "inline_data" },
    };
    yield* createFormalSource({
      sourceId,
      revision: sourceRevision,
      digest: mainMessageDigest(bodyMarkdown),
      owner,
      locator: { kind: "automation_report", ruleId: rule.ruleId, reportId },
      author: { kind: "system" },
      publicationStatus: "committed",
      createdAt: input.now,
      metadata,
    });

    const evidenceRefsJson = yield* encodeEvidenceRefsJson(input.evidenceRefs);
    const report = yield* decodeReport({
      kind: "automation_report",
      reportId,
      ruleId: rule.ruleId,
      deliveryId: input.deliveryId,
      workItemId: input.workItemId,
      targetConversationId: input.targetConversationId,
      responsibleBotId: input.responsibleBotId ?? rule.responsibleBotId,
      author: {
        kind: "automation",
        ruleId: rule.ruleId,
        label: normalizeRequiredText(input.subject, "Automation"),
      },
      source: { sourceId, revision: sourceRevision },
      deliveryStatus: delivered ? "delivered" : "withheld_disclosure",
      title,
      summary,
      evidenceRefs: input.evidenceRefs,
      withheldReason: delivered
        ? null
        : normalizeRequiredText(withheldReason ?? "", "Disclosure requirements are not met"),
      version: EntityVersion.make(1),
      createdAt: input.now,
      updatedAt: input.now,
    });

    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    INSERT INTO exodus_automation_reports (
      report_id, rule_id, delivery_id, work_item_id, target_conversation_id,
      responsible_bot_id, author_label, source_id, source_revision, delivery_status,
      title, summary, body_markdown, evidence_refs_json, withheld_reason,
      version, created_at, updated_at
    ) VALUES (
      ${report.reportId}, ${report.ruleId}, ${report.deliveryId}, ${report.workItemId},
      ${report.targetConversationId}, ${report.responsibleBotId}, ${report.author.label},
      ${report.source.sourceId}, ${report.source.revision}, ${report.deliveryStatus},
      ${report.title}, ${report.summary}, ${bodyMarkdown}, ${evidenceRefsJson},
      ${report.withheldReason}, ${report.version}, ${report.createdAt}, ${report.updatedAt}
    )
  `;
    return report;
  },
);

export const deliverAutomationReportInTx = Effect.fn("AutomationReportDelivery.deliverInTx")(
  function* (input: DeliverAutomationReportInput) {
    const sql = yield* SqlClient.SqlClient;
    const [existing] = yield* sql`
      SELECT 1 FROM exodus_automation_reports
      WHERE delivery_id = ${input.deliveryId}
      LIMIT 1
    `;
    if (existing !== undefined) return [];

    const rule = yield* readObservationRuleInTx(input.ruleId);
    if (rule === undefined) return [];

    const [deliveryRow] = yield* sql<{
      readonly hasFrozenTarget: 0 | 1;
      readonly frozenTarget: string | null;
      readonly frozenSubject: string | null;
    }>`
      SELECT
        CASE
          WHEN sealed_action_json IS NOT NULL
            AND json_type(sealed_action_json, '$.reportTargetConversationId') IS NOT NULL
          THEN 1 ELSE 0
        END AS hasFrozenTarget,
        json_extract(sealed_action_json, '$.reportTargetConversationId') AS frozenTarget,
        json_extract(sealed_action_json, '$.action.subject') AS frozenSubject
      FROM exodus_observation_deliveries
      WHERE delivery_id = ${input.deliveryId}
      LIMIT 1
    `;
    let targetConversationId: ConversationId | null;
    if (deliveryRow !== undefined && deliveryRow.hasFrozenTarget === 1) {
      if (deliveryRow.frozenTarget === null) return [];
      const decodedTarget = decodeConversationIdOption(deliveryRow.frozenTarget);
      if (Option.isNone(decodedTarget)) return [];
      targetConversationId = decodedTarget.value;
    } else {
      targetConversationId =
        rule.reportTargetConversationId ?? rule.action.reportTargetConversationId ?? null;
      if (targetConversationId === null) return [];
    }

    const targetResult = yield* resolveTargetAudienceInTx(targetConversationId);
    if (targetResult.kind === "missing_conversation") return [];

    const evidenceRefs = dedupeSourceRevisionRefs(input.evidenceRefs);
    const withheldReason = yield* evaluateReportWithheldReasonInTx({
      targetResult,
      rule,
      deliveryId: input.deliveryId,
      targetConversationId,
      sourcesToVerify: [...(input.sourceDependencies ?? []), ...evidenceRefs],
      explicitDisclosures: input.disclosures ?? [],
      executionSnapshotId: input.executionSnapshotId,
      workItemId: input.workItemId,
      now: input.now,
    });
    const report = yield* persistAutomationReportInTx({
      deliveryId: input.deliveryId,
      rule,
      subject: deliveryRow?.frozenSubject ?? rule.action.subject,
      workItemId: input.workItemId,
      responsibleBotId: input.responsibleBotId,
      targetConversationId,
      targetResult,
      withheldReason,
      title: input.title,
      summary: input.summary,
      bodyMarkdown: input.bodyMarkdown,
      evidenceRefs,
      now: input.now,
    });
    return [automationReportProjectionChange(report)];
  },
);

export const deliverAutomationReportForCompletedWorkInTx = Effect.fn(
  "AutomationReportDelivery.deliverForCompletedWork",
)(function* (input: WorkResultAutomationReportInput) {
  const { workItem, attempt, result, bodyText, now } = input;
  if (workItem.origin.initiator.kind !== "automation") return [];
  if (
    attempt === undefined ||
    attempt.workItemId !== workItem.workItemId ||
    workItem.status === "cancelled" ||
    workItem.status === "rejected" ||
    workItem.status === "completed" ||
    workItem.currentAttemptId !== attempt.attemptId
  ) {
    return [];
  }
  const delivery = yield* readObservationDeliveryInTx(workItem.origin.initiator.deliveryId);
  if (delivery === undefined || delivery.ruleId === null) return [];
  const title = workItem.goal;
  const summary = summarizeBodyText(bodyText, title);
  return yield* deliverAutomationReportInTx({
    deliveryId: delivery.deliveryId,
    ruleId: delivery.ruleId,
    workItemId: workItem.workItemId,
    responsibleBotId: workItem.responsibleBotId,
    title,
    summary,
    bodyMarkdown: normalizeRequiredText(bodyText, summary),
    evidenceRefs: dedupeSourceRevisionRefs([result, ...workItem.artifacts]),
    executionSnapshotId: attempt.executionSnapshotId ?? null,
    now,
  });
});

function formatWorkflowOutputText(
  resultJson: string | null,
  runDetail: string | null,
  stepRows: ReadonlyArray<{
    readonly said: string | null;
    readonly resultJson: string | null;
    readonly detail: string | null;
  }>,
  fallbackTitle: string,
) {
  const stepText = stepRows
    .map((step) => step.said ?? step.resultJson ?? step.detail ?? "")
    .find((text) => text.trim().length > 0);
  const parsed = resultJson === null ? Option.none() : decodeUnknownJsonOption(resultJson);
  if (Option.isSome(parsed) && parsed.value !== null) {
    const structured = decodeStructuredWorkflowOutput(parsed.value);
    if (Option.isSome(structured)) {
      const value = structured.value;
      const bodyRaw = value.bodyMarkdown ?? value.body ?? value.summary ?? value.title;
      const serialized =
        bodyRaw !== undefined && bodyRaw.trim().length > 0
          ? bodyRaw
          : normalizeRequiredText(stepText ?? runDetail ?? "", fallbackTitle);
      return {
        title: normalizeRequiredText(value.title ?? "", fallbackTitle),
        summary: normalizeRequiredText(
          value.summary ?? "",
          summarizeBodyText(serialized, fallbackTitle),
        ),
        bodyMarkdown: normalizeRequiredText(serialized, fallbackTitle),
        evidenceRefs: value.evidenceRefs ?? ([] as ReadonlyArray<SourceRevisionRef>),
      };
    }
    const text =
      typeof parsed.value === "string"
        ? normalizeRequiredText(parsed.value, stepText ?? runDetail ?? fallbackTitle)
        : Option.getOrElse(encodeUnknownJsonOption(parsed.value), () => fallbackTitle);
    return {
      title: fallbackTitle,
      summary: summarizeBodyText(text, fallbackTitle),
      bodyMarkdown: text,
      evidenceRefs: [] as ReadonlyArray<SourceRevisionRef>,
    };
  }
  const bodyMarkdown = normalizeRequiredText(stepText ?? runDetail ?? "", fallbackTitle);
  return {
    title: fallbackTitle,
    summary: summarizeBodyText(bodyMarkdown, fallbackTitle),
    bodyMarkdown,
    evidenceRefs: [] as ReadonlyArray<SourceRevisionRef>,
  };
}

const WORKFLOW_REPORT_BATCH_SIZE = 64;

export const reconcileDeterministicWorkflowReportsInTx = Effect.fn(
  "AutomationReportDelivery.reconcileWorkflowReports",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly deliveryId: ObservationDeliveryId;
    readonly ruleId: ObservationRuleId;
    readonly runId: string;
    readonly runTitle: string;
    readonly subject: string | null;
    readonly resultJson: string | null;
    readonly runDetail: string | null;
    readonly responsibleBotId: BotId | null;
  }>`
    SELECT d.delivery_id AS deliveryId, d.rule_id AS ruleId, r.run_id AS runId,
           r.title AS runTitle, r.result_json AS resultJson, r.detail AS runDetail,
           json_extract(d.sealed_action_json, '$.action.subject') AS subject,
           COALESCE(json_extract(d.sealed_action_json, '$.target.botId'), rule.responsible_bot_id) AS responsibleBotId
    FROM exodus_observation_deliveries d
    INNER JOIN workflow_runs r ON r.run_id = d.execution_ref
    INNER JOIN exodus_observation_rules rule ON rule.rule_id = d.rule_id
    INNER JOIN exodus_conversations target ON target.conversation_id = CASE
      WHEN d.sealed_action_json IS NOT NULL
        AND json_type(d.sealed_action_json, '$.reportTargetConversationId') IS NOT NULL
      THEN json_extract(d.sealed_action_json, '$.reportTargetConversationId')
      ELSE COALESCE(
        rule.report_target_conversation_id,
        json_extract(rule.action_json, '$.reportTargetConversationId')
      )
    END
    LEFT JOIN exodus_bots target_bot ON target_bot.bot_id = target.bot_id
    WHERE d.channel = 'deterministic_execution' AND d.status = 'admitted' AND d.rule_id IS NOT NULL
      AND r.status = 'completed' AND r.ended_at IS NOT NULL
      AND target_bot.deletion_barrier_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM exodus_automation_reports ar
        WHERE ar.delivery_id = d.delivery_id
      )
    ORDER BY r.ended_at, d.delivery_id LIMIT ${WORKFLOW_REPORT_BATCH_SIZE}
  `;
  if (rows.length === 0) return { changes: [], needsFollowUp: false };
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const emitted: Array<DomainProjectionChange> = [];
  for (const row of rows) {
    const stepRows = yield* sql<{
      readonly said: string | null;
      readonly resultJson: string | null;
      readonly detail: string | null;
    }>`
      SELECT said, result_json AS resultJson, detail
      FROM workflow_steps WHERE run_id = ${row.runId} ORDER BY started_at DESC
    `;
    const fallbackTitle = normalizeRequiredText(row.subject ?? row.runTitle, row.runTitle);
    const formatted = formatWorkflowOutputText(
      row.resultJson,
      row.runDetail,
      stepRows,
      fallbackTitle,
    );
    const changes = yield* deliverAutomationReportInTx({
      deliveryId: row.deliveryId,
      ruleId: row.ruleId,
      workItemId: null,
      responsibleBotId: row.responsibleBotId,
      title: formatted.title,
      summary: formatted.summary,
      bodyMarkdown: formatted.bodyMarkdown,
      evidenceRefs: formatted.evidenceRefs,
      now: nowIso,
    });
    emitted.push(...changes);
  }
  return {
    changes: emitted,
    needsFollowUp: rows.length === WORKFLOW_REPORT_BATCH_SIZE && emitted.length > 0,
  };
});
