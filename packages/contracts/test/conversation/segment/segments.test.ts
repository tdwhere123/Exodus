import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  CompactionId,
  CompactionRecord,
  CompactionRecordSummary,
  HandoffEvidence,
  HandoffEvidenceSummary,
  HandoffId,
  ProjectGrantRequiredError,
  RestartSummaryConfirmationCardL1,
  SegmentCommand,
  SegmentConfirmRestartSummaryCommand,
  SegmentOpenNewCommand,
  SegmentProjectGrantRequired,
  SegmentRestartCommand,
  SegmentRestoreCommand,
  SegmentSwitchProjectCommand,
  SegmentSwitchResult,
  SegmentUserCommands,
} from "@exodus/contracts/conversation";

const timestamp = "2026-11-26T00:00:00.000Z";

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

describe("Exodus segment contracts", () => {
  it("validates segment command payloads and structured project-grant-required errors", () => {
    expect(SegmentUserCommands).toEqual([
      SegmentSwitchProjectCommand,
      SegmentOpenNewCommand,
      SegmentRestoreCommand,
      SegmentRestartCommand,
      SegmentConfirmRestartSummaryCommand,
    ]);

    expectRoundTrip(SegmentCommand, {
      requestId: "req-seg-switch",
      command: SegmentSwitchProjectCommand,
      expectedVersion: 1,
      payload: { botId: "bot-1", projectId: "proj-1", createNew: false },
    });
    expectRoundTrip(SegmentCommand, {
      requestId: "req-seg-open",
      command: SegmentOpenNewCommand,
      expectedVersion: null,
      payload: { botId: "bot-1", projectId: null },
    });
    expectRoundTrip(SegmentCommand, {
      requestId: "req-seg-restore",
      command: SegmentRestoreCommand,
      expectedVersion: 2,
      payload: { botId: "bot-1", bindingId: "bind-2" },
    });
    expectRoundTrip(SegmentCommand, {
      requestId: "req-seg-restart",
      command: SegmentRestartCommand,
      expectedVersion: 2,
      payload: { botId: "bot-1", mode: "clean" },
    });
    expectRoundTrip(SegmentCommand, {
      requestId: "req-seg-confirm",
      command: SegmentConfirmRestartSummaryCommand,
      expectedVersion: 2,
      payload: {
        botId: "bot-1",
        sourceBindingId: "bind-1",
        compactionId: CompactionId.make("comp-1"),
        includeRecentHistory: true,
        explicitSources: [{ sourceId: "src-1", revision: 1 }],
      },
    });

    expectRoundTrip(SegmentProjectGrantRequired, {
      kind: "project_grant_required",
      botId: "bot-1",
      projectId: "proj-restricted",
      currentBindingId: "bind-1",
    });
    expectRoundTrip(ProjectGrantRequiredError, {
      _tag: "project_grant_required",
      botId: "bot-1",
      projectId: "proj-restricted",
    });
    expectRoundTrip(SegmentSwitchResult, {
      kind: "switched",
      botId: "bot-1",
      conversationId: "conv-main",
      binding: {
        botId: "bot-1",
        conversationId: "conv-main",
        bindingId: "bind-2",
        generation: 2,
        threadId: "thread-2",
        projectId: "proj-1",
        status: "valid",
        invalidationReason: null,
        version: 1,
      },
      previousBindingId: "bind-1",
      action: "resumed",
      handoffPrepared: true,
      handoffId: HandoffId.make("handoff-1"),
    });
  });

  it("validates L1 restart-with-summary confirmation card, compaction records, and handoff evidence", () => {
    const decodeCompaction = Schema.decodeUnknownSync(CompactionRecord);

    expectRoundTrip(RestartSummaryConfirmationCardL1, {
      kind: "restart_summary_confirmation",
      conversationId: "conv-main",
      botId: "bot-1",
      sourceBindingId: "bind-1",
      sourceThreadId: "thread-1",
      projectId: "proj-1",
      compactionId: "comp-1",
      compactionSummaryPreview: "Settled authentication refactor and passing unit tests.",
      constituentSources: [{ sourceId: "src-1", revision: 1 }],
      recentTurnCount: 4,
      explicitSources: [],
      hasBlockedSources: false,
      blockedReason: null,
      defaultMode: "clean",
    });

    const compaction = {
      compactionId: "comp-1",
      conversationId: "conv-main",
      bindingId: "bind-1",
      threadId: "thread-1",
      settledRunId: "run-4",
      providerThreadId: "pi-thread-1",
      sessionFile: "/state/sessions/1.jsonl",
      piEntryId: "entry-9",
      firstKeptEntryId: "entry-10",
      summaryText: "Summary of runs 1 through 4.",
      coveredRunOrdinalFrom: 1,
      coveredRunOrdinalTo: 4,
      constituentSources: [
        { sourceId: "src-1", revision: 1 },
        { sourceId: "src-2", revision: 2 },
      ],
      beforeTokenCount: 185_000,
      afterTokenCount: 24_000,
      createdAt: timestamp,
    } as const;
    expectRoundTrip(CompactionRecord, compaction);
    expect(() =>
      decodeCompaction({ ...compaction, coveredRunOrdinalFrom: 5, coveredRunOrdinalTo: 2 }),
    ).toThrow();

    expectRoundTrip(CompactionRecordSummary, {
      compactionId: "comp-1",
      conversationId: "conv-main",
      bindingId: "bind-1",
      threadId: "thread-1",
      piEntryId: "entry-9",
      firstKeptEntryId: "entry-10",
      summaryPreview: "Summary of runs 1 through 4.",
      coveredRunOrdinalFrom: 1,
      coveredRunOrdinalTo: 4,
      constituentSourceCount: 2,
      beforeTokenCount: 185_000,
      afterTokenCount: 24_000,
      createdAt: timestamp,
    });

    expectRoundTrip(HandoffEvidence, {
      handoffId: "handoff-1",
      conversationId: "conv-main",
      sourceBindingId: "bind-1",
      targetBindingId: "bind-2",
      targetRunId: "run-target-1",
      reason: "restart_with_summary",
      compactionId: null,
      includedSources: [{ sourceId: "src-1", revision: 1 }],
      excludedSources: [
        { source: { sourceId: "src-2", revision: 2 }, reason: "project_grant_revoked" },
      ],
      droppedMixedSummary: true,
      summaryDroppedReason: "mixed_constituent_source_unauthorized",
      createdAt: timestamp,
      deliveredAt: null,
    });

    expectRoundTrip(HandoffEvidenceSummary, {
      handoffId: "handoff-1",
      conversationId: "conv-main",
      sourceBindingId: "bind-1",
      targetBindingId: "bind-2",
      targetRunId: null,
      reason: "project_switch_resume",
      compactionId: "comp-1",
      includedSourceCount: 1,
      excludedSourceCount: 0,
      includedSources: [{ sourceId: "src-1", revision: 1 }],
      excludedSources: [],
      droppedMixedSummary: false,
      summaryDroppedReason: null,
      createdAt: timestamp,
      deliveredAt: timestamp,
    });
  });
});
