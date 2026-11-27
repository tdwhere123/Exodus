import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";
import {
  AutomationReportId,
  BotId,
  ConversationId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationRuleId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";
import { SourceRevisionRef } from "../../source/catalog/sources.ts";

export const AutomationReportDeliveryStatus = Schema.Literals(["delivered", "withheld_disclosure"]);
export type AutomationReportDeliveryStatus = typeof AutomationReportDeliveryStatus.Type;

export const AutomationReportAuthor = Schema.Struct({
  kind: Schema.Literal("automation"),
  ruleId: ObservationRuleId,
  label: TrimmedNonEmptyString,
});
export type AutomationReportAuthor = typeof AutomationReportAuthor.Type;

export const AutomationReportCardL1 = Schema.Struct({
  kind: Schema.Literal("automation_report"),
  reportId: AutomationReportId,
  ruleId: ObservationRuleId,
  deliveryId: ObservationDeliveryId,
  workItemId: Schema.NullOr(WorkItemId),
  targetConversationId: ConversationId,
  responsibleBotId: Schema.NullOr(BotId),
  author: AutomationReportAuthor,
  source: SourceRevisionRef,
  deliveryStatus: AutomationReportDeliveryStatus,
  title: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  evidenceRefs: Schema.Array(SourceRevisionRef),
  withheldReason: Schema.NullOr(TrimmedNonEmptyString),
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).check(
  Schema.makeFilter(
    (report) =>
      report.author.ruleId === report.ruleId &&
      (report.deliveryStatus === "withheld_disclosure" || report.withheldReason === null),
    { expected: "matching automation author ruleId and withheldReason only when withheld" },
  ),
);
export type AutomationReportCardL1 = typeof AutomationReportCardL1.Type;

export const AutomationReportProjection = AutomationReportCardL1;
export type AutomationReportProjection = AutomationReportCardL1;
