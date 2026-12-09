import type { AutomationReportProjection } from "@exodus/contracts/automation";
import type { AutomationReportId, ConversationId } from "@exodus/contracts/protocol/identity";

export interface AutomationReportProjectionStateSlice {
  readonly automationReports: Readonly<Record<string, AutomationReportProjection>>;
}

function compareReportsChronologically(
  left: AutomationReportProjection,
  right: AutomationReportProjection,
): number {
  return (
    left.createdAt.localeCompare(right.createdAt) || left.reportId.localeCompare(right.reportId)
  );
}

export function selectDeliveredAutomationReportsForConversation(
  state: AutomationReportProjectionStateSlice,
  conversationId: ConversationId,
): ReadonlyArray<AutomationReportProjection> {
  return Object.values(state.automationReports)
    .filter(
      (report) =>
        report.targetConversationId === conversationId && report.deliveryStatus === "delivered",
    )
    .sort(compareReportsChronologically);
}

export function selectWithheldAutomationReports(
  state: AutomationReportProjectionStateSlice,
  filter?: { readonly conversationId?: ConversationId },
): ReadonlyArray<AutomationReportProjection> {
  return Object.values(state.automationReports)
    .filter(
      (report) =>
        report.deliveryStatus === "withheld_disclosure" &&
        (filter?.conversationId === undefined ||
          report.targetConversationId === filter.conversationId),
    )
    .sort(compareReportsChronologically);
}

export function selectAutomationReport(
  state: AutomationReportProjectionStateSlice,
  reportId: AutomationReportId,
): AutomationReportProjection | undefined {
  return state.automationReports[reportId];
}
