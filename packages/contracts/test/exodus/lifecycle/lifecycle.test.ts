import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  BotArchiveBlocker,
  BotArchiveCommand,
  BotArchiveImpact,
  BotArchivePayload,
  BotArchiveResult,
  BotDeletionJob,
  BotDeletionStep,
  BotDeletionStepKind,
  BotDeletionStepKinds,
  BotPermanentDeleteCommand,
  BotPermanentDeletePayload,
  BotRestoreCommand,
  BotRestorePayload,
  BotRestoreResult,
  BotResumeDeletionCleanupCommand,
  BotResumeDeletionCleanupPayload,
  LifecycleCommand,
  LifecycleUserCommands,
} from "@exodus/contracts/exodus";

const timestamp = "2026-11-26T00:00:00.000Z";

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

describe("Exodus lifecycle contracts", () => {
  it("publishes stable lifecycle user command names", () => {
    expect(LifecycleUserCommands).toEqual([
      BotArchiveCommand,
      BotRestoreCommand,
      BotPermanentDeleteCommand,
      BotResumeDeletionCleanupCommand,
    ]);
  });

  it("round-trips archive blockers, impact, payloads, and results", () => {
    const blockers = [
      { kind: "main_bot_successor_required", candidateBotIds: ["bot-2", "bot-3"] },
      { kind: "room_coordinator_assigned", roomId: "room-1" },
      { kind: "active_work_item", workItemId: "work-1" },
      { kind: "pending_room_delivery", deliveryId: "deliv-1", roomId: "room-1" },
    ] as const;

    for (const blocker of blockers) {
      expectRoundTrip(BotArchiveBlocker, blocker);
    }

    expectRoundTrip(BotArchiveImpact, {
      botId: "bot-1",
      isMain: true,
      isSoleActiveBot: false,
      returnsToOnboarding: false,
      blockers: [...blockers],
      activeObservationRuleIds: ["rule-1"],
      exclusiveSubscriptionIds: ["sub-1"],
      canArchive: false,
    });

    expectRoundTrip(BotArchivePayload, {
      botId: "bot-1",
      successorMainBotId: "bot-2",
      expectedVersion: 2,
    });
    expectRoundTrip(BotArchivePayload, { botId: "bot-1" });

    const archivedBot = {
      botId: "bot-1",
      name: "Mint",
      avatar: null,
      identityColor: "sage",
      defaultModel: null,
      lifecycle: "archived",
      deletionBarrierAt: null,
      isMain: false,
      version: 2,
      createdAt: timestamp,
      updatedAt: timestamp,
    } as const;

    expectRoundTrip(BotArchiveResult, {
      bot: archivedBot,
      promotedMainBotId: "bot-2",
      returnedToOnboarding: false,
      pausedRuleIds: ["rule-1"],
      pausedExclusiveSubscriptionIds: ["sub-1"],
    });

    expectRoundTrip(BotRestorePayload, { botId: "bot-1", expectedVersion: 2 });
    const restoredBot = {
      ...archivedBot,
      lifecycle: "active",
      version: 3,
    } as const;

    expectRoundTrip(BotRestoreResult, {
      bot: restoredBot,
      reclaimedMain: false,
      reclaimedCoordinatorRooms: [],
      reopenedRuleIds: [],
    });

    const decodeRestoreResult = Schema.decodeUnknownSync(BotRestoreResult);
    expect(() =>
      decodeRestoreResult({
        bot: restoredBot,
        reclaimedMain: true,
        reclaimedCoordinatorRooms: [],
        reopenedRuleIds: [],
      }),
    ).toThrow();
    expect(() =>
      decodeRestoreResult({
        bot: restoredBot,
        reclaimedMain: false,
        reclaimedCoordinatorRooms: ["room-1"],
        reopenedRuleIds: [],
      }),
    ).toThrow();
  });

  it("round-trips permanent deletion jobs, steps, and command envelopes", () => {
    expectRoundTrip(BotPermanentDeletePayload, { botId: "bot-1", expectedVersion: 1 });
    expectRoundTrip(BotResumeDeletionCleanupPayload, { botId: "bot-1", jobId: "job-1" });

    for (const kind of BotDeletionStepKinds) {
      expectRoundTrip(BotDeletionStepKind, kind);
    }

    expectRoundTrip(BotDeletionJob, {
      jobId: "job-1",
      botId: "bot-1",
      barrierAt: timestamp,
      status: "cleaning",
      lastError: null,
      startedAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      version: 1,
    });
    expectRoundTrip(BotDeletionJob, {
      jobId: "job-2",
      botId: "bot-2",
      barrierAt: timestamp,
      status: "completed",
      lastError: null,
      startedAt: timestamp,
      updatedAt: timestamp,
      completedAt: timestamp,
      version: 3,
    });

    const decodeJob = Schema.decodeUnknownSync(BotDeletionJob);
    expect(() =>
      decodeJob({
        jobId: "job-bad",
        botId: "bot-1",
        barrierAt: timestamp,
        status: "completed",
        lastError: null,
        startedAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        version: 1,
      }),
    ).toThrow();

    expectRoundTrip(BotDeletionStep, {
      jobId: "job-1",
      stepKind: "cleanup_observation_rules",
      status: "completed",
      attempts: 1,
      detail: { unboundRuleCount: 2 },
      lastError: null,
      updatedAt: timestamp,
      completedAt: timestamp,
    });

    const decodeStep = Schema.decodeUnknownSync(BotDeletionStep);
    expect(() =>
      decodeStep({
        jobId: "job-1",
        stepKind: "cleanup_persona",
        status: "pending",
        attempts: 0,
        detail: null,
        lastError: null,
        updatedAt: timestamp,
        completedAt: timestamp,
      }),
    ).toThrow();

    expectRoundTrip(LifecycleCommand, {
      requestId: "req-life-archive",
      command: BotArchiveCommand,
      payload: { botId: "bot-1", successorMainBotId: null, expectedVersion: 1 },
    });
    expectRoundTrip(LifecycleCommand, {
      requestId: "req-life-restore",
      command: BotRestoreCommand,
      payload: { botId: "bot-1", expectedVersion: null },
    });
    expectRoundTrip(LifecycleCommand, {
      requestId: "req-life-delete",
      command: BotPermanentDeleteCommand,
      payload: { botId: "bot-1", expectedVersion: 2 },
    });
    expectRoundTrip(LifecycleCommand, {
      requestId: "req-life-resume",
      command: BotResumeDeletionCleanupCommand,
      payload: { botId: "bot-1", jobId: "job-1" },
    });
  });
});
