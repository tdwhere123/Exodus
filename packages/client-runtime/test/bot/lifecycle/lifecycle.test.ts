import { describe, expect, it } from "@effect/vitest";
import {
  Bot, BotId, DeliveryId, EntityVersion, ObservationRuleId, ObservationSubscriptionId, RoomId, WorkItemId, } from "@exodus/contracts/protocol/identity";
import {
  BotArchiveCommand, BotArchiveImpact, BotDeletionJob, BotDeletionJobId, BotDeletionStep, BotDeletionStepKinds, BotPermanentDeleteCommand, BotRestoreCommand, BotResumeDeletionCleanupCommand, } from "@exodus/contracts/bot";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  DomainProjectionStreamItem, ProjectionCursor, } from "@exodus/contracts/protocol/projection";
import * as Schema from "effect/Schema";

import { applyBotArchiveImpact, applyBotDeletionProgress, buildBotLifecycleProjectionState, emptyBotLifecycleProjectionState, isBotRestorable, isOnboardingRequired, selectArchivedBots, selectBotArchiveImpact, selectBotArchiveImpactView, selectDeletedBots, selectDeletingBots, selectDeletionJobProgress, selectDeletionJobProgressFromState, selectIncompleteDeletionJobs, selectIsOnboardingRequired, selectRestorableBots } from "../../../src/bot/lifecycle/selectors.ts";
import { applyDomainProjectionStreamItem, emptyDomainProjectionState } from "../../../src/protocol/projection/projectionReducer.ts";
import { makeArchiveBotEnvelope, makePermanentDeleteBotEnvelope, makeRestoreBotEnvelope, makeResumeDeletionCleanupEnvelope } from "../../../src/bot/lifecycle/envelopes.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const bot1Id = BotId.make("bot-1");
const bot2Id = BotId.make("bot-2");
const bot3Id = BotId.make("bot-3");
const bot4Id = BotId.make("bot-4");
const job1Id = BotDeletionJobId.make("job-1");
const job2Id = BotDeletionJobId.make("job-2");

const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeEnvelope = Schema.decodeSync(CommandEnvelope);
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeImpact = Schema.decodeUnknownSync(BotArchiveImpact);
const decodeJob = Schema.decodeUnknownSync(BotDeletionJob);
const decodeStep = Schema.decodeUnknownSync(BotDeletionStep);

describe("Bot lifecycle client-runtime projections", () => {
  it("builds valid lifecycle command envelopes", () => {
    const envelopes = [
      makeArchiveBotEnvelope({
        requestId: "req-archive",
        expectedVersion: 1,
        botId: bot1Id,
        successorMainBotId: bot2Id,
      }),
      makeRestoreBotEnvelope({
        requestId: "req-restore",
        expectedVersion: 2,
        botId: bot1Id,
      }),
      makePermanentDeleteBotEnvelope({
        requestId: "req-delete",
        expectedVersion: 2,
        botId: bot1Id,
      }),
      makeResumeDeletionCleanupEnvelope({
        requestId: "req-resume",
        botId: bot1Id,
        jobId: job1Id,
      }),
    ];

    expect(envelopes.map((item) => item.command)).toEqual([
      BotArchiveCommand,
      BotRestoreCommand,
      BotPermanentDeleteCommand,
      BotResumeDeletionCleanupCommand,
    ]);
    for (const envelope of envelopes) {
      expect(decodeEnvelope(envelope)).toEqual(envelope);
    }
  });

  it("derives onboarding-empty state and archived/restorable/deleting/deleted Bot lists", () => {
    expect(isOnboardingRequired([])).toBe(true);
    expect(selectIsOnboardingRequired(emptyDomainProjectionState)).toBe(true);

    const activeBot = decodeBot({
      botId: bot1Id,
      name: "Mint",
      avatar: null,
      identityColor: "sage",
      defaultModel: null,
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const archivedBot = decodeBot({
      botId: bot2Id,
      name: "Cedar",
      avatar: null,
      identityColor: "blue",
      defaultModel: null,
      lifecycle: "archived",
      deletionBarrierAt: null,
      isMain: false,
      version: 2,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const deletingBot = decodeBot({
      botId: bot3Id,
      name: "Birch",
      avatar: null,
      identityColor: "amber",
      defaultModel: null,
      lifecycle: "deleting",
      deletionBarrierAt: timestamp,
      isMain: false,
      version: 3,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const deletedBot = decodeBot({
      botId: bot4Id,
      name: "Ash",
      avatar: null,
      identityColor: "gray",
      defaultModel: null,
      lifecycle: "deleted",
      deletionBarrierAt: timestamp,
      isMain: false,
      version: 4,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    expect(isBotRestorable(activeBot)).toBe(false);
    expect(isBotRestorable(archivedBot)).toBe(true);
    expect(isBotRestorable(deletingBot)).toBe(false);
    expect(isBotRestorable(deletedBot)).toBe(false);

    expect(isOnboardingRequired([archivedBot, deletingBot, deletedBot])).toBe(true);
    expect(isOnboardingRequired([activeBot, archivedBot])).toBe(false);

    const state = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
          bots: [activeBot, archivedBot, deletingBot, deletedBot],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
        },
      }),
    );

    expect(selectIsOnboardingRequired(state)).toBe(false);
    expect(selectArchivedBots(state).map((b) => b.botId)).toEqual([bot2Id]);
    expect(selectRestorableBots(state).map((b) => b.botId)).toEqual([bot2Id]);
    expect(selectDeletingBots(state).map((b) => b.botId)).toEqual([bot3Id]);
    expect(selectDeletedBots(state).map((b) => b.botId)).toEqual([bot4Id]);

    const afterSoleArchive = applyDomainProjectionStreamItem(
      state,
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 2 }),
          event: {
            eventId: "evt-1",
            requestId: "req-1",
            occurredAt: timestamp,
            change: {
              kind: "upsert",
              entity: {
                entity: "bot",
                value: {
                  ...activeBot,
                  lifecycle: "archived",
                  isMain: false,
                  version: EntityVersion.make(2),
                },
              },
            },
          },
        },
      }),
    );
    expect(selectIsOnboardingRequired(afterSoleArchive)).toBe(true);
    expect(selectRestorableBots(afterSoleArchive).map((b) => b.botId)).toEqual([bot1Id, bot2Id]);
  });

  it("projects Bot archive impact and permanent deletion job/step progress", () => {
    const impact = decodeImpact({
      botId: bot1Id,
      isMain: true,
      isSoleActiveBot: false,
      returnsToOnboarding: false,
      blockers: [
        { kind: "main_bot_successor_required", candidateBotIds: [bot2Id] },
        { kind: "room_coordinator_assigned", roomId: RoomId.make("room-1") },
        { kind: "active_work_item", workItemId: WorkItemId.make("work-1") },
        {
          kind: "pending_room_delivery",
          deliveryId: DeliveryId.make("deliv-1"),
          roomId: RoomId.make("room-1"),
        },
      ],
      activeObservationRuleIds: [ObservationRuleId.make("rule-1")],
      exclusiveSubscriptionIds: [ObservationSubscriptionId.make("sub-1")],
      canArchive: false,
    });

    const job1 = decodeJob({
      jobId: job1Id,
      botId: bot3Id,
      barrierAt: timestamp,
      status: "failed_retryable",
      lastError: "Session cleanup failed",
      startedAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      version: 2,
    });
    const job2 = decodeJob({
      jobId: job2Id,
      botId: bot4Id,
      barrierAt: timestamp,
      status: "completed",
      lastError: null,
      startedAt: timestamp,
      updatedAt: timestamp,
      completedAt: timestamp,
      version: 3,
    });

    const job1Steps = BotDeletionStepKinds.map((stepKind, index) =>
      decodeStep({
        jobId: job1Id,
        stepKind,
        status: index < 4 ? "completed" : index === 4 ? "failed" : "pending",
        attempts: index <= 4 ? 1 : 0,
        detail: null,
        lastError: index === 4 ? "EACCES" : null,
        updatedAt: timestamp,
        completedAt: index < 4 ? timestamp : null,
      }),
    );

    const lifecycleState = buildBotLifecycleProjectionState({
      archiveImpacts: [impact],
      deletionJobs: [job1, job2],
      deletionSteps: job1Steps,
    });

    expect(selectBotArchiveImpact(lifecycleState, bot1Id)).toEqual(impact);
    expect(selectBotArchiveImpactView(impact)).toEqual({
      botId: bot1Id,
      canArchive: false,
      isMain: true,
      isSoleActiveBot: false,
      returnsToOnboarding: false,
      requiresMainSuccessor: true,
      candidateSuccessorBotIds: [bot2Id],
      coordinatorRoomIds: [RoomId.make("room-1")],
      activeWorkItemIds: [WorkItemId.make("work-1")],
      pendingRoomDeliveries: [
        { deliveryId: DeliveryId.make("deliv-1"), roomId: RoomId.make("room-1") },
      ],
      activeObservationRuleIds: [ObservationRuleId.make("rule-1")],
      exclusiveSubscriptionIds: [ObservationSubscriptionId.make("sub-1")],
      blockerCount: 4,
    });

    // Stale job version does not regress state.
    const staleJob = decodeJob({ ...job1, status: "barrier_active", version: 1 });
    const guarded = applyBotDeletionProgress(lifecycleState, staleJob, []);
    expect(selectDeletionJobProgressFromState(guarded, job1Id)?.job.version).toBe(2);

    const updated = applyBotArchiveImpact(emptyBotLifecycleProjectionState, impact);
    expect(selectBotArchiveImpact(updated, bot1Id)?.botId).toBe(bot1Id);

    expect(selectIncompleteDeletionJobs(lifecycleState).map((j) => j.jobId)).toEqual([job1Id]);
    expect(selectIncompleteDeletionJobs([job1, job2]).map((j) => j.jobId)).toEqual([job1Id]);

    const progress1 = selectDeletionJobProgressFromState(lifecycleState, job1Id);
    expect(progress1).toEqual({
      job: job1,
      steps: job1Steps,
      totalSteps: 8,
      completedSteps: 4,
      pendingSteps: 3,
      failedSteps: 1,
      isCompleted: false,
      isRetryable: true,
      canResume: true,
      currentStep: "cleanup_private_sessions",
      percentComplete: 50,
    });

    const progress2 = selectDeletionJobProgress(job2, []);
    expect(progress2).toEqual({
      job: job2,
      steps: [],
      totalSteps: 0,
      completedSteps: 0,
      pendingSteps: 0,
      failedSteps: 0,
      isCompleted: true,
      isRetryable: false,
      canResume: false,
      currentStep: null,
      percentComplete: 100,
    });
  });
});
