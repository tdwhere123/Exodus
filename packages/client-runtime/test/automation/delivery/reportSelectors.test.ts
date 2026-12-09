import type { AutomationReportProjection } from "@exodus/contracts/automation";
import { AutomationReportId, ConversationId } from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  selectAutomationReport,
  selectDeliveredAutomationReportsForConversation,
  selectWithheldAutomationReports,
} from "../../../src/automation/index.ts";
import {
  emptyDomainProjectionState,
  foldDomainProjectionStream,
} from "../../../src/protocol/projection/projectionReducer.ts";

const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);

function reportFixture(overrides: {
  readonly reportId: string;
  readonly targetConversationId: string;
  readonly deliveryStatus: "delivered" | "withheld_disclosure";
  readonly withheldReason?: string | null;
  readonly createdAt: string;
  readonly version?: number;
}): AutomationReportProjection {
  const { reportId, targetConversationId, deliveryStatus, createdAt } = overrides;
  return {
    kind: "automation_report",
    reportId: AutomationReportId.make(reportId),
    ruleId: "rule-1" as never,
    deliveryId: `delivery-${reportId}` as never,
    workItemId: null,
    targetConversationId: ConversationId.make(targetConversationId),
    responsibleBotId: "bot-1" as never,
    author: { kind: "automation", ruleId: "rule-1" as never, label: "Repo Watcher" },
    source: { sourceId: `automation-report:${reportId}` as never, revision: 1 as never },
    deliveryStatus,
    title: `Report ${reportId}`,
    summary: `Summary for ${reportId}`,
    evidenceRefs: [],
    withheldReason:
      overrides.withheldReason !== undefined
        ? overrides.withheldReason
        : deliveryStatus === "withheld_disclosure"
          ? "Live disclosure check denied delivery"
          : null,
    version: (overrides.version ?? 1) as never,
    createdAt: createdAt as never,
    updatedAt: createdAt as never,
  };
}

describe("automation report selectors", () => {
  it("selects delivered reports per conversation, isolates withheld reports, and looks up by id", () => {
    const convMain = ConversationId.make("conv-main");
    const convRoom = ConversationId.make("conv-room");

    const r1 = reportFixture({
      reportId: "report-b",
      targetConversationId: convMain,
      deliveryStatus: "delivered",
      createdAt: "2026-11-28T00:02:00.000Z",
    });
    const r2 = reportFixture({
      reportId: "report-a",
      targetConversationId: convMain,
      deliveryStatus: "delivered",
      createdAt: "2026-11-28T00:01:00.000Z",
    });
    const rWithheldMain = reportFixture({
      reportId: "report-w1",
      targetConversationId: convMain,
      deliveryStatus: "withheld_disclosure",
      createdAt: "2026-11-28T00:03:00.000Z",
    });
    const rRoom = reportFixture({
      reportId: "report-r1",
      targetConversationId: convRoom,
      deliveryStatus: "delivered",
      createdAt: "2026-11-28T00:01:30.000Z",
    });
    const rWithheldRoom = reportFixture({
      reportId: "report-w2",
      targetConversationId: convRoom,
      deliveryStatus: "withheld_disclosure",
      createdAt: "2026-11-28T00:02:30.000Z",
    });

    const cursor = (sequence: number) => decodeCursor({ streamId: "stream-1", sequence });
    const state = foldDomainProjectionStream([
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: cursor(1),
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          projectGrantRequests: [],
          automationReports: [r1, rWithheldMain, rRoom],
        },
      }),
      decodeItem({
        kind: "delta",
        delta: {
          cursor: cursor(2),
          event: {
            eventId: "event-2",
            requestId: null,
            occurredAt: "2026-11-28T00:02:30.000Z",
            change: {
              kind: "upsert",
              entity: { entity: "automation_report", value: r2 },
            },
          },
        },
      }),
      decodeItem({
        kind: "delta",
        delta: {
          cursor: cursor(3),
          event: {
            eventId: "event-3",
            requestId: null,
            occurredAt: "2026-11-28T00:03:00.000Z",
            change: {
              kind: "upsert",
              entity: { entity: "automation_report", value: rWithheldRoom },
            },
          },
        },
      }),
    ]);

    expect(
      selectDeliveredAutomationReportsForConversation(state, convMain).map((r) => r.reportId),
    ).toEqual(["report-a", "report-b"]);
    expect(
      selectDeliveredAutomationReportsForConversation(state, convRoom).map((r) => r.reportId),
    ).toEqual(["report-r1"]);

    expect(selectWithheldAutomationReports(state).map((r) => r.reportId)).toEqual([
      "report-w2",
      "report-w1",
    ]);
    expect(
      selectWithheldAutomationReports(state, { conversationId: convMain }).map((r) => r.reportId),
    ).toEqual(["report-w1"]);
    expect(
      selectWithheldAutomationReports(state, { conversationId: convRoom }).map((r) => r.reportId),
    ).toEqual(["report-w2"]);

    expect(selectAutomationReport(state, r2.reportId)).toEqual(r2);
    expect(
      selectAutomationReport(state, AutomationReportId.make("missing-report")),
    ).toBeUndefined();
  });

  it("handles tie-break ordering by reportId and removes tombstoned reports", () => {
    const sameTime = "2026-11-28T00:00:00.000Z";
    const convMain = ConversationId.make("conv-main");
    const reportZ = reportFixture({
      reportId: "report-z",
      targetConversationId: convMain,
      deliveryStatus: "delivered",
      createdAt: sameTime,
    });
    const reportA = reportFixture({
      reportId: "report-a",
      targetConversationId: convMain,
      deliveryStatus: "delivered",
      createdAt: sameTime,
    });
    const cursor = (sequence: number) => decodeCursor({ streamId: "stream-2", sequence });

    const populated = foldDomainProjectionStream([
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: cursor(1),
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          projectGrantRequests: [],
          automationReports: [reportZ, reportA],
        },
      }),
    ]);

    expect(
      selectDeliveredAutomationReportsForConversation(populated, convMain).map((r) => r.reportId),
    ).toEqual(["report-a", "report-z"]);

    const removed = foldDomainProjectionStream(
      [
        decodeItem({
          kind: "delta",
          delta: {
            cursor: cursor(2),
            event: {
              eventId: "event-rm",
              requestId: null,
              occurredAt: "2026-11-28T00:01:00.000Z",
              change: {
                kind: "remove",
                key: { entity: "automation_report", reportId: reportA.reportId },
                version: 2,
              },
            },
          },
        }),
      ],
      populated,
    );

    expect(selectAutomationReport(removed, reportA.reportId)).toBeUndefined();
    expect(
      selectDeliveredAutomationReportsForConversation(removed, convMain).map((r) => r.reportId),
    ).toEqual(["report-z"]);
    expect(
      selectDeliveredAutomationReportsForConversation(emptyDomainProjectionState, convMain),
    ).toEqual([]);
  });
});
