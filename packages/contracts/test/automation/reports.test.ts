import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  AutomationReportCardL1,
  AutomationReportProjection,
} from "../../src/automation/index.ts";
import { SourceLocator } from "../../src/source/index.ts";

const now = "2026-11-28T00:00:00.000Z";
const decodeReport = Schema.decodeUnknownSync(AutomationReportCardL1);
const encodeReport = Schema.encodeSync(AutomationReportCardL1);
const isAutomationReportProjection = Schema.is(AutomationReportProjection);
const decodeSourceLocator = Schema.decodeSync(SourceLocator);

it("round-trips automation report cards and enforces matching author ruleId and withheld reason", () => {
  const delivered = decodeReport({
    kind: "automation_report",
    reportId: "report-1",
    ruleId: "rule-1",
    deliveryId: "delivery-1",
    workItemId: "work-1",
    targetConversationId: "conv-1",
    responsibleBotId: "bot-1",
    author: {
      kind: "automation",
      ruleId: "rule-1",
      label: "CI Failure Watcher",
    },
    source: { sourceId: "source-1", revision: 1 },
    deliveryStatus: "delivered",
    title: "Build failed on main",
    summary: "Two unit tests regressed in packages/contracts.",
    evidenceRefs: [{ sourceId: "source-2", revision: 3 }],
    withheldReason: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  assert.deepStrictEqual(encodeReport(delivered), delivered);
  assert.isTrue(isAutomationReportProjection(delivered));

  const withheld = decodeReport({
    ...delivered,
    reportId: "report-2",
    deliveryStatus: "withheld_disclosure",
    withheldReason: "Evidence source is outside target conversation disclosure scope",
  });
  assert.equal(withheld.deliveryStatus, "withheld_disclosure");

  assert.throws(() =>
    decodeReport({
      ...delivered,
      author: { ...delivered.author, ruleId: "rule-other" },
    }),
  );
  assert.throws(() =>
    decodeReport({
      ...delivered,
      withheldReason: "Must not set withheldReason on delivered reports",
    }),
  );
});

it("accepts automation_report in SourceLocator", () => {
  const locator = decodeSourceLocator({
    kind: "automation_report",
    ruleId: "rule-1",
    reportId: "report-1",
  });
  assert.equal(locator.kind, "automation_report");
});
