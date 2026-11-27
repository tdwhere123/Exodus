import {
  emptyDomainProjectionState,
  foldDomainProjectionStream,
  getExodusEnvironmentStreams,
} from "@exodus/client-runtime/protocol/projection";
import {
  emptyObservationProjectionState,
  foldObservationProjectionStream,
} from "@exodus/client-runtime/observation";
import type { EnvironmentThreadShell } from "@exodus/client-runtime/execution";
import {
  EventId,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  AnchorId,
  AutomationGrantId,
  BindingId,
  Bot,
  BotId,
  Conversation,
  ConversationId,
  CurrentExecutionBinding,
  DeliveryId,
  EntityVersion,
  ExecutionBindingProjection,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ReceiptId,
  RequestId,
  Revision,
  RoomId,
  SourceDisclosureId,
  SourceId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { AutomationGrant, SourceDisclosureGrant } from "@exodus/contracts/automation";
import {
  ChapterAnchorProjection,
  ForkProjection,
  HandoffId,
  MessageId,
  Room,
  RoomMember,
} from "@exodus/contracts/conversation";
import { CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import {
  ObservationCoverageInterval,
  ObservationCursor,
  ObservationDelivery,
  ObservationProjectionStreamItem,
  ObservationRule,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import { ToolId } from "@exodus/contracts/execution";
import {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { connectionAtomRuntime } from "../../connection/runtime";
import { resolveExodusDebugBarEnabled } from "./debugGate";
import {
  buildDebugRuntimeTelemetry,
  buildForkDebugEnvelope,
  buildObservationHealthView,
  buildSegmentRestartDebugEnvelope,
  buildSegmentSwitchDebugEnvelope,
  buildStartWorkerDebugEnvelope,
  exodusHostResourcesAtom,
  exodusObservationSnapshotCommand,
  exodusObservationSubscriptionAtom,
  exodusProjectionSubscriptionAtom,
  exodusResourceTelemetryAtom,
  formatTimestampMs,
  listBotsAndRooms,
  summarizeCommandReceipt,
  toEvidenceQueryRequest,
} from "./exodusDebugClient";

const T0 = "2026-11-26T00:00:00.000Z";
const T1 = "2026-11-26T00:05:00.000Z";
const T2 = "2026-11-26T00:10:00.000Z";

const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeConversation = Schema.decodeUnknownSync(Conversation);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCurrentBinding = Schema.decodeUnknownSync(CurrentExecutionBinding);
const decodeRoom = Schema.decodeUnknownSync(Room);
const decodeRoomMember = Schema.decodeUnknownSync(RoomMember);
const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeWorkAttempt = Schema.decodeUnknownSync(WorkAttemptProjection);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);
const decodeFork = Schema.decodeUnknownSync(ForkProjection);
const decodeChapterAnchor = Schema.decodeUnknownSync(ChapterAnchorProjection);
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeObservationSubscription = Schema.decodeUnknownSync(ObservationSubscription);
const decodeObservationCursor = Schema.decodeUnknownSync(ObservationCursor);
const decodeObservationCoverageInterval = Schema.decodeUnknownSync(ObservationCoverageInterval);
const decodeObservationRule = Schema.decodeUnknownSync(ObservationRule);
const decodeObservationDelivery = Schema.decodeUnknownSync(ObservationDelivery);
const decodeAutomationGrant = Schema.decodeUnknownSync(AutomationGrant);
const decodeDisclosureGrant = Schema.decodeUnknownSync(SourceDisclosureGrant);
const decodeObservationStreamItem = Schema.decodeUnknownSync(ObservationProjectionStreamItem);
const decodeReceipt = Schema.decodeUnknownSync(CommandReceipt);

describe("resolveExodusDebugBarEnabled", () => {
  it("shares environment-scoped client-runtime streams and commands across debug exports", () => {
    const shared = getExodusEnvironmentStreams(connectionAtomRuntime);
    expect(exodusProjectionSubscriptionAtom).toBe(shared.domainProjection);
    expect(exodusObservationSubscriptionAtom).toBe(shared.observationProjection);
    expect(exodusHostResourcesAtom).toBe(shared.hostResources);
    expect(exodusResourceTelemetryAtom).toBe(shared.resourceTelemetry);
    expect(exodusObservationSnapshotCommand).toBe(shared.observationSnapshot);
  });

  it("disables production bundles unless explicitly overridden with VITE_EXODUS_DEBUG_BAR=1", () => {
    expect(resolveExodusDebugBarEnabled({ DEV: false })).toBe(false);
    expect(resolveExodusDebugBarEnabled({ DEV: false, VITE_EXODUS_DEBUG_BAR: "0" })).toBe(false);
    expect(resolveExodusDebugBarEnabled({ DEV: false, VITE_EXODUS_DEBUG_BAR: "true" })).toBe(false);
    expect(resolveExodusDebugBarEnabled({ DEV: false, VITE_EXODUS_DEBUG_BAR: "1" })).toBe(true);
    expect(resolveExodusDebugBarEnabled({ DEV: true })).toBe(true);
    expect(resolveExodusDebugBarEnabled({ DEV: true, VITE_EXODUS_DEBUG_BAR: "0" })).toBe(true);
  });

  it("formats constant epoch milliseconds safely", () => {
    expect(formatTimestampMs(null)).toBeNull();
    expect(formatTimestampMs(undefined)).toBeNull();
    expect(formatTimestampMs(0)).toBeNull();
    expect(formatTimestampMs(1_700_000_000_000)).toBe("2023-11-14T22:13:20.000Z");
  });
});

describe("buildObservationHealthView", () => {
  it("folds observation updates and summarizes coverage intervals, grants, approvals, and suppressed deliveries", () => {
    const subCompleteId = ObservationSubscriptionId.make("sub-complete");
    const subPartialId = ObservationSubscriptionId.make("sub-partial");
    const subGapId = ObservationSubscriptionId.make("sub-gap");
    const subUninitializedId = ObservationSubscriptionId.make("sub-init");
    const projectAlpha = ProjectId.make("project-alpha");
    const botAtlasId = BotId.make("bot-atlas");
    const rulePausedId = ObservationRuleId.make("rule-1");
    const ruleAwaitingId = ObservationRuleId.make("rule-2");
    const grantId = AutomationGrantId.make("grant-1");
    const action = {
      schemaVersion: 1 as const,
      executorKind: "bot_worker" as const,
      subject: "Audit recent subscription events",
      params: {},
      toolIds: [ToolId.make("read_file")],
      audience: { kind: "restricted_work" as const },
    };

    const updates = [
      decodeObservationStreamItem({
        kind: "snapshot",
        snapshot: {
          cursor: ProjectionCursor.make({ streamId: "obs-test-epoch", sequence: 10 }),
          events: [],
          correlations: [],
          subscriptions: [
            decodeObservationSubscription({
              subscriptionId: subCompleteId,
              sourceKind: "schedule",
              targetKey: "personal-digest",
              credentialScopeKey: "user:personal",
              filterDigest: "interval:60000",
              ownerKind: "user_private",
              ownerId: "user",
              projectId: null,
              exclusiveBotId: null,
              schedule: { type: "interval", everyMs: 60_000 },
              nextDueAt: T1,
              status: "active",
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T0,
            }),
            decodeObservationSubscription({
              subscriptionId: subPartialId,
              sourceKind: "webhook",
              targetKey: "alpha:ci",
              credentialScopeKey: "project:alpha",
              filterDigest: "branch:main",
              ownerKind: "project",
              ownerId: projectAlpha,
              projectId: projectAlpha,
              exclusiveBotId: null,
              schedule: null,
              nextDueAt: null,
              status: "active",
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T0,
            }),
            decodeObservationSubscription({
              subscriptionId: subGapId,
              sourceKind: "pull_request",
              targetKey: "room:ops:pr",
              credentialScopeKey: "user:gh",
              filterDigest: "repo:exodus",
              ownerKind: "room",
              ownerId: "room-ops",
              projectId: null,
              exclusiveBotId: null,
              schedule: null,
              nextDueAt: null,
              status: "active",
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T0,
            }),
            decodeObservationSubscription({
              subscriptionId: subUninitializedId,
              sourceKind: "issue",
              targetKey: "issues:inbox",
              credentialScopeKey: "user:gh",
              filterDigest: "state:open",
              ownerKind: "user_private",
              ownerId: "user",
              projectId: null,
              exclusiveBotId: null,
              schedule: null,
              nextDueAt: null,
              status: "paused",
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T0,
            }),
          ],
          cursors: [
            decodeObservationCursor({
              subscriptionId: subCompleteId,
              cursorValue: "c-1",
              coverageMode: "full_catchup",
              coveredFromAt: T0,
              coveredThroughAt: T1,
              gapReason: null,
              lastSyncAt: T1,
              version: EntityVersion.make(1),
            }),
            decodeObservationCursor({
              subscriptionId: subPartialId,
              cursorValue: "c-2",
              coverageMode: "latest_snapshot",
              coveredFromAt: T1,
              coveredThroughAt: T1,
              gapReason: null,
              lastSyncAt: T1,
              version: EntityVersion.make(1),
            }),
            decodeObservationCursor({
              subscriptionId: subGapId,
              cursorValue: "c-3",
              coverageMode: "latest_snapshot",
              coveredFromAt: T1,
              coveredThroughAt: T1,
              gapReason: null,
              lastSyncAt: T0,
              version: EntityVersion.make(2),
            }),
          ],
          coverageIntervals: [
            decodeObservationCoverageInterval({
              subscriptionId: subGapId,
              cursorVersion: Revision.make(1),
              intervalOrdinal: 0,
              coverageMode: "history_gap",
              coveredFromAt: null,
              coveredThroughAt: null,
              gapReason: "relay offline window exceeded",
              createdAt: T0,
            }),
          ],
          rules: [
            decodeObservationRule({
              ruleId: rulePausedId,
              subscriptionId: subPartialId,
              executorKind: "bot_worker",
              responsibleBotId: botAtlasId,
              targetProjectId: projectAlpha,
              workflowName: null,
              creatorKind: "user",
              grantId,
              grantRevision: Revision.make(1),
              action,
              pendingProposal: null,
              resumeAfterSequence: null,
              coalesceWindowMs: 0,
              offlineCatchupEnabled: false,
              maxWakesPerWindow: PositiveInt.make(3),
              quotaWindowMs: PositiveInt.make(60_000),
              status: "paused",
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T1,
            }),
            decodeObservationRule({
              ruleId: ruleAwaitingId,
              subscriptionId: subGapId,
              executorKind: "bot_worker",
              responsibleBotId: botAtlasId,
              targetProjectId: null,
              workflowName: null,
              creatorKind: "bot",
              grantId: null,
              grantRevision: null,
              action,
              pendingProposal: {
                schemaVersion: 1,
                proposalDigest: "prop-2",
                expectedRuleVersion: EntityVersion.make(1),
                expectedGrantRevision: null,
                requestId: RequestId.make("req-prop-2"),
                proposedAction: action,
              },
              resumeAfterSequence: null,
              coalesceWindowMs: 0,
              offlineCatchupEnabled: false,
              maxWakesPerWindow: PositiveInt.make(3),
              quotaWindowMs: PositiveInt.make(60_000),
              status: "awaiting_approval",
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T1,
            }),
          ],
          automationGrants: [
            decodeAutomationGrant({
              grantId,
              botId: botAtlasId,
              projectId: projectAlpha,
              ceiling: {
                schemaVersion: 1,
                sourceSelectors: [{ ownerKind: "project", projectId: projectAlpha }],
                triggers: ["webhook"],
                allowedActions: [
                  {
                    schemaVersion: 1,
                    executorKind: "bot_worker",
                    toolIds: [ToolId.make("read_file")],
                    audience: { kind: "restricted_work" },
                  },
                ],
                allowedToolIds: [ToolId.make("read_file")],
                runtimeCeiling: { maxRuntimeMode: "auto-accept-edits" },
                allowedAudiences: [{ kind: "restricted_work" }],
                minIntervalMs: 1_000,
                quotaWindowMs: PositiveInt.make(60_000),
                maxRunsPerWindow: PositiveInt.make(5),
                maxCostUnitsPerWindow: null,
                maxConcurrency: PositiveInt.make(1),
                maxDepth: 2,
                maxFanOut: PositiveInt.make(3),
                allowWebhook: true,
                allowOfflineCatchup: false,
              },
              revision: Revision.make(1),
              revokedAt: null,
              commandRequestId: RequestId.make("req-grant-1"),
              createdAt: T0,
              updatedAt: T0,
            }),
          ],
          disclosureGrants: [
            decodeDisclosureGrant({
              disclosureId: SourceDisclosureId.make("disc-1"),
              targetBotId: botAtlasId,
              ruleId: rulePausedId,
              sourceId: SourceId.make("src-obs-1"),
              sourceRevision: Revision.make(1),
              subscriptionId: null,
              expiresAt: null,
              revokedAt: null,
              revision: Revision.make(1),
              commandRequestId: RequestId.make("req-disc-1"),
              createdAt: T0,
              updatedAt: T0,
            }),
          ],
          deliveries: [
            decodeObservationDelivery({
              deliveryId: ObservationDeliveryId.make("obs-del-1"),
              subscriptionId: subPartialId,
              ruleId: rulePausedId,
              ruleVersion: EntityVersion.make(1),
              channel: "worker_execution",
              grantId,
              grantRevision: Revision.make(1),
              coalesceKey: "k-1",
              eventIds: [ObservationEventId.make("obs-evt-1")],
              sourceRefs: [{ sourceId: SourceId.make("src-obs-1"), revision: Revision.make(1) }],
              sealedAction: null,
              timingGeneration: null,
              dueMonoMs: null,
              claimGeneration: null,
              claimedMonoMs: null,
              status: "suppressed_offline",
              executionRef: null,
              reason: "offline catchup disabled",
              createdAt: T1,
              updatedAt: T1,
            }),
            decodeObservationDelivery({
              deliveryId: ObservationDeliveryId.make("obs-del-2"),
              subscriptionId: subGapId,
              ruleId: ruleAwaitingId,
              ruleVersion: EntityVersion.make(1),
              channel: "worker_execution",
              grantId: null,
              grantRevision: null,
              coalesceKey: "k-2",
              eventIds: [ObservationEventId.make("obs-evt-2")],
              sourceRefs: [{ sourceId: SourceId.make("src-obs-2"), revision: Revision.make(1) }],
              sealedAction: null,
              timingGeneration: null,
              dueMonoMs: null,
              claimGeneration: null,
              claimedMonoMs: null,
              status: "suppressed_quota",
              executionRef: null,
              reason: "window quota reached",
              createdAt: T1,
              updatedAt: T1,
            }),
            decodeObservationDelivery({
              deliveryId: ObservationDeliveryId.make("obs-del-auth"),
              subscriptionId: subPartialId,
              ruleId: ruleAwaitingId,
              ruleVersion: EntityVersion.make(1),
              channel: "worker_execution",
              grantId: null,
              grantRevision: null,
              coalesceKey: "k-auth",
              eventIds: [ObservationEventId.make("obs-evt-auth")],
              sourceRefs: [{ sourceId: SourceId.make("src-obs-auth"), revision: Revision.make(1) }],
              sealedAction: null,
              timingGeneration: null,
              dueMonoMs: null,
              claimGeneration: null,
              claimedMonoMs: null,
              status: "denied_auth",
              executionRef: null,
              reason: "revoked grant",
              createdAt: T1,
              updatedAt: T1,
            }),
            decodeObservationDelivery({
              deliveryId: ObservationDeliveryId.make("obs-del-paused"),
              subscriptionId: subPartialId,
              ruleId: rulePausedId,
              ruleVersion: EntityVersion.make(1),
              channel: "worker_execution",
              grantId,
              grantRevision: Revision.make(1),
              coalesceKey: "k-paused",
              eventIds: [ObservationEventId.make("obs-evt-paused")],
              sourceRefs: [{ sourceId: SourceId.make("src-obs-paused"), revision: Revision.make(1) }],
              sealedAction: null,
              timingGeneration: null,
              dueMonoMs: null,
              claimGeneration: null,
              claimedMonoMs: null,
              status: "withheld_rule_paused",
              executionRef: null,
              reason: "automation rule paused",
              createdAt: T1,
              updatedAt: T1,
            }),
            decodeObservationDelivery({
              deliveryId: ObservationDeliveryId.make("obs-del-view"),
              subscriptionId: subCompleteId,
              ruleId: null,
              ruleVersion: null,
              channel: "notification_view",
              grantId: null,
              grantRevision: null,
              coalesceKey: "k-view",
              eventIds: [ObservationEventId.make("obs-evt-view")],
              sourceRefs: [{ sourceId: SourceId.make("src-obs-view"), revision: Revision.make(1) }],
              sealedAction: null,
              timingGeneration: null,
              dueMonoMs: null,
              claimGeneration: null,
              claimedMonoMs: null,
              status: "delivered",
              executionRef: null,
              reason: null,
              createdAt: T1,
              updatedAt: T1,
            }),
          ],
        },
      }),
      decodeObservationStreamItem({
        kind: "delta",
        delta: {
          cursor: ProjectionCursor.make({ streamId: "obs-test-epoch", sequence: 11 }),
          eventId: EventId.make("obs-proj-evt-11"),
          requestId: null,
          occurredAt: T2,
          change: {
            kind: "upsert",
            entity: {
              entity: "cursor",
              value: decodeObservationCursor({
                subscriptionId: subPartialId,
                cursorValue: "c-2-caught-up",
                coverageMode: "full_catchup",
                coveredFromAt: T0,
                coveredThroughAt: T2,
                gapReason: null,
                lastSyncAt: T2,
                version: EntityVersion.make(2),
              }),
            },
          },
        },
      }),
      decodeObservationStreamItem({
        kind: "delta",
        delta: {
          cursor: ProjectionCursor.make({ streamId: "obs-test-epoch", sequence: 12 }),
          eventId: EventId.make("obs-proj-evt-12"),
          requestId: null,
          occurredAt: T2,
          change: {
            kind: "upsert",
            entity: {
              entity: "delivery",
              value: decodeObservationDelivery({
                deliveryId: ObservationDeliveryId.make("obs-del-3"),
                subscriptionId: subCompleteId,
                ruleId: rulePausedId,
                ruleVersion: EntityVersion.make(1),
                channel: "worker_execution",
                grantId,
                grantRevision: Revision.make(1),
                coalesceKey: "k-3",
                eventIds: [ObservationEventId.make("obs-evt-3")],
                sourceRefs: [{ sourceId: SourceId.make("src-obs-3"), revision: Revision.make(1) }],
                sealedAction: null,
                timingGeneration: null,
                dueMonoMs: null,
                claimGeneration: null,
                claimedMonoMs: null,
                status: "suppressed_offline",
                executionRef: null,
                reason: "client offline",
                createdAt: T2,
                updatedAt: T2,
              }),
            },
          },
        },
      }),
    ];

    const folded = foldObservationProjectionStream(updates, emptyObservationProjectionState);
    const view = buildObservationHealthView(folded, T2);

    expect(view.subscriptions).toHaveLength(4);
    expect(view.coverageCounts).toEqual({
      complete: 2,
      partial: 0,
      historyGap: 1,
      uninitialized: 1,
    });
    expect(view.suppressed).toEqual({
      withheldRulePaused: 1,
      suppressedOffline: 2,
      suppressedQuota: 1,
      suppressedUnauthorized: 1,
      total: 5,
    });
    expect(view.awaitingApprovalRuleCount).toBe(1);
    expect(view.activeAutomationGrantCount).toBe(1);
    expect(view.activeDisclosureGrantCount).toBe(1);
    expect(view.lastRefreshedAt).toBe(T2);

    const gapRow = view.subscriptions.find((row) => row.subscription.subscriptionId === subGapId);
    expect(gapRow?.coverageLabel).toBe("history_gap");
    expect(gapRow?.cursorHealth.hasHistoryGap).toBe(true);
    expect(gapRow?.cursorHealth.coverageIntervals).toHaveLength(1);
    expect(gapRow?.cursorHealth.gapReason).toBe("relay offline window exceeded");
    const initRow = view.subscriptions.find(
      (row) => row.subscription.subscriptionId === subUninitializedId,
    );
    expect(initRow?.coverageLabel).toBe("uninitialized");
  });
});

describe("buildDebugRuntimeTelemetry", () => {
  it("projects main binding with scratch masking, active run ID, work items, forks, room members, and evidence candidates", () => {
    const botId = BotId.make("bot-atlas");
    const companionBotId = BotId.make("bot-lyra");
    const mainConvId = ConversationId.make("conv-atlas-main");
    const roomId = RoomId.make("room-design");
    const roomConvId = ConversationId.make("conv-room-design");
    const mainBindingId = BindingId.make("bind-atlas-gen2");
    const mainThreadId = ThreadId.make("thread-atlas-gen2");
    const scratchProjectId = ProjectId.make("project-scratch-internal");
    const realProjectId = ProjectId.make("project-core");
    const workItemId = WorkItemId.make("work-1");
    const attemptId = WorkAttemptId.make("attempt-1");
    const workerThreadId = ThreadId.make("thread-worker-1");
    const workerBindingId = BindingId.make("bind-worker-1");
    const activeRunId = RunId.make("run-live-1");
    const completedRunId = RunId.make("run-done-0");
    const handoffId = HandoffId.make("handoff-fork-1");
    const receiptId = ReceiptId.make("receipt-cmd-1");
    const requestId = RequestId.make("req-cmd-1");

    const streamItems = [
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: ProjectionCursor.make({
            streamId: "exodus-main-stream",
            sequence: 42,
          }),
          bots: [
            decodeBot({
              botId,
              name: "Atlas",
              avatar: null,
              identityColor: "mint",
              defaultModel: null,
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T0,
              lifecycle: "active",
              deletionBarrierAt: null,
              isMain: true,
            }),
            decodeBot({
              botId: companionBotId,
              name: "Lyra",
              avatar: null,
              identityColor: "sage",
              defaultModel: null,
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T0,
              lifecycle: "active",
              deletionBarrierAt: null,
              isMain: false,
            }),
          ],
          grants: [],
          conversations: [
            decodeConversation({
              conversationId: mainConvId,
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T0,
              kind: "main",
              botId,
            }),
            decodeConversation({
              conversationId: roomConvId,
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T0,
              kind: "room",
              roomId,
            }),
          ],
          bindings: [
            decodeBinding({
              bindingId: mainBindingId,
              conversationId: mainConvId,
              botId,
              kind: "bot_main",
              generation: PositiveInt.make(2),
              projectId: scratchProjectId,
              threadId: mainThreadId,
              version: EntityVersion.make(4),
              createdAt: T0,
              updatedAt: T1,
              status: "valid",
              invalidationReason: null,
            }),
          ],
          currentBindings: [
            decodeCurrentBinding({
              scope: { kind: "conversation", conversationId: mainConvId },
              bindingId: mainBindingId,
              version: EntityVersion.make(5),
              updatedAt: T1,
            }),
          ],
          rooms: [
            decodeRoom({
              roomId,
              conversationId: roomConvId,
              name: "Design Room",
              coordinatorBotId: botId,
              projectId: null,
              nextSeq: PositiveInt.make(3),
              revision: Revision.make(1),
              createdAt: T0,
              updatedAt: T0,
            }),
          ],
          roomMembers: [
            decodeRoomMember({
              roomId,
              botId,
              status: "active",
              revision: Revision.make(1),
              joinedAt: T0,
              removedAt: null,
              updatedAt: T0,
            }),
            decodeRoomMember({
              roomId,
              botId: companionBotId,
              status: "active",
              revision: Revision.make(2),
              joinedAt: T0,
              removedAt: null,
              updatedAt: T0,
            }),
          ],
          workItems: [
            decodeWorkItem({
              workItemId,
              title: "Audit sync cursor",
              goal: "Verify cursor catchup",
              completionCondition: "Report status",
              origin: {
                conversationId: mainConvId,
                bindingId: mainBindingId,
                messageId: MessageId.make("msg-origin-1"),
                initiator: { kind: "user" },
                audience: { kind: "bot_private", botId },
              },
              responsibleBotId: botId,
              projectId: null,
              currentAttemptId: attemptId,
              result: null,
              artifacts: [],
              status: "running",
              version: EntityVersion.make(1),
              createdAt: T1,
              updatedAt: T1,
            }),
          ],
          workAttempts: [
            decodeWorkAttempt({
              attemptId,
              workItemId,
              attemptOrdinal: PositiveInt.make(1),
              bindingId: workerBindingId,
              childThreadId: workerThreadId,
              launchMode: "idle_standalone",
              parentRunId: null,
              delegatedTaskId: null,
              runId: activeRunId,
              executionSnapshotId: null,
              phase: "result_pending",
              terminalOutcome: null,
              result: null,
              failureReason: null,
              isArchivedLateResult: false,
              version: EntityVersion.make(1),
              createdAt: T1,
              updatedAt: T1,
            }),
          ],
          workDeliveries: [
            decodeWorkDelivery({
              deliveryId: DeliveryId.make("del-work-1"),
              workItemId,
              attemptId,
              targetConversationId: mainConvId,
              targetBindingId: mainBindingId,
              kind: "result_published",
              result: null,
              publishedAt: T2,
              uiDeliveredAt: null,
              userViewedAt: null,
              observedByRunId: null,
              observedAt: null,
              version: EntityVersion.make(1),
            }),
          ],
          forks: [
            decodeFork({
              forkConversationId: ConversationId.make("conv-fork-1"),
              botId,
              originConversationId: mainConvId,
              originBindingId: mainBindingId,
              originThreadId: mainThreadId,
              originCutRunId: completedRunId,
              originTurnItemId: null,
              originDisplayOrder: 4,
              mode: "summary_continuation",
              projectId: null,
              bindingId: BindingId.make("bind-fork-1"),
              threadId: ThreadId.make("thread-fork-1"),
              modelOverride: null,
              handoffId,
              title: "Architecture Branch",
              status: "active",
              failureReason: null,
              version: EntityVersion.make(1),
              createdAt: T1,
              updatedAt: T1,
            }),
          ],
          chapterAnchors: [
            decodeChapterAnchor({
              anchorId: AnchorId.make("anchor-switch-1"),
              conversationId: mainConvId,
              bindingId: mainBindingId,
              threadId: mainThreadId,
              turnItemId: null,
              kind: "project_switch",
              title: "Switched to Personal",
              projectId: null,
              displayOrder: 2,
              anchoredAt: T0,
              metadata: {
                handoffId: HandoffId.make("handoff-anchor-1"),
              },
              deletedAt: null,
              version: EntityVersion.make(1),
              createdAt: T0,
              updatedAt: T0,
            }),
          ],
        },
      }),
    ];

    const folded = foldDomainProjectionStream(streamItems, emptyDomainProjectionState);
    const { bots, rooms } = listBotsAndRooms(folded);
    expect(bots.map((entry) => entry.name)).toEqual(["Atlas", "Lyra"]);
    expect(rooms.map((entry) => entry.name)).toEqual(["Design Room"]);

    const threadShells: ReadonlyArray<Pick<EnvironmentThreadShell, "id" | "latestRun" | "runtime">> =
      [
        {
          id: mainThreadId,
          latestRun: {
            runId: completedRunId,
            status: "completed",
            requestedAt: T0,
            startedAt: T0,
            completedAt: T1,
            assistantMessageId: null,
          },
          runtime: {
            status: "running",
            activeRunId,
            providerInstanceId: ProviderInstanceId.make("pi-default"),
            providerName: "Pi",
            lastError: null,
            updatedAt: T2,
          },
        },
      ];

    const lastReceipt = summarizeCommandReceipt(
      decodeReceipt({
        requestId,
        receiptId,
        command: "segment.switchProject",
        outcome: {
          kind: "success",
          value: {
            kind: "switched",
            botId,
            conversationId: mainConvId,
            binding: {
              botId,
              conversationId: mainConvId,
              bindingId: mainBindingId,
              generation: PositiveInt.make(2),
              threadId: mainThreadId,
              projectId: null,
              status: "valid",
              invalidationReason: null,
              version: EntityVersion.make(4),
            },
            previousBindingId: null,
            action: "resumed",
            handoffPrepared: true,
            handoffId: HandoffId.make("handoff-receipt-1"),
          },
        },
        createdAt: T2,
      }),
    );

    const telemetry = buildDebugRuntimeTelemetry({
      projection: folded,
      selectedBotId: botId,
      selectedRoomId: roomId,
      selectedProjectId: realProjectId,
      scratchProjectIds: new Set([scratchProjectId]),
      threadShells,
      lastReceipt,
    });

    expect(telemetry.mainBinding?.bindingId).toBe(mainBindingId);
    expect(telemetry.mainBinding?.projectId).toBeNull();
    expect(telemetry.pointerVersion).toBe(5);
    expect(telemetry.activeThreadRunId).toBe(activeRunId);
    expect(telemetry.activeThreadRunStatus).toBe("running");
    expect(telemetry.latestCompletedRunId).toBe(completedRunId);
    expect(telemetry.workItems).toHaveLength(1);
    expect(telemetry.workItems[0]?.currentAttempt?.attemptId).toBe(attemptId);
    expect(telemetry.workItems[0]?.latestDelivery?.deliveryId).toBe(DeliveryId.make("del-work-1"));
    expect(telemetry.forks).toHaveLength(1);
    expect(telemetry.roomDetail?.activeMembers).toHaveLength(2);
    expect(telemetry.roomDetail?.coordinator?.botId).toBe(botId);
    expect(telemetry.handoffCandidates.map((entry) => entry.handoffId)).toEqual([
      HandoffId.make("handoff-receipt-1"),
      handoffId,
      HandoffId.make("handoff-anchor-1"),
    ]);
    expect(telemetry.evidenceCandidates.map((entry) => entry.kind)).toEqual([
      "receipt",
      "request",
      "attempt",
    ]);
    expect(telemetry.evidenceCandidates.map(toEvidenceQueryRequest)).toEqual([
      { kind: "receipt", receiptId },
      { kind: "request", requestId },
      { kind: "attempt", attemptId },
    ]);
  });
});

describe("command envelope builders and receipt summarizer", () => {
  it("builds projectless and project-scoped envelopes and validates missing inputs", () => {
    const botId = BotId.make("bot-atlas");
    const convId = ConversationId.make("conv-main");
    const bindingId = BindingId.make("bind-main");
    const projectId = ProjectId.make("project-core");

    const invalidWorker = buildStartWorkerDebugEnvelope({
      botId,
      originConversationId: convId,
      originBindingId: bindingId,
      projectId: null,
      worker: {
        goal: " ",
        completionCondition: "Done",
        prompt: "Inspect workspace",
        grantProjectAccessOnConfirm: false,
      },
    });
    expect(invalidWorker).toEqual({
      ok: false,
      error: "Goal, completion condition, and prompt must be non-empty.",
    });

    const projectlessWorker = buildStartWorkerDebugEnvelope({
      botId,
      originConversationId: convId,
      originBindingId: bindingId,
      projectId: null,
      requestId: "req-worker-1",
      worker: {
        goal: "Audit telemetry",
        completionCondition: "Summarize counts",
        prompt: "Inspect current state cleanly.",
        grantProjectAccessOnConfirm: true,
      },
    });
    expect(projectlessWorker.ok).toBe(true);
    if (projectlessWorker.ok) {
      expect(projectlessWorker.envelope.command).toBe("work.startWorker");
      expect("expectedVersion" in projectlessWorker.envelope).toBe(false);
      expect(projectlessWorker.envelope.payload).toMatchObject({
        projectId: null,
        responsibleBotId: botId,
        grantProjectAccessOnConfirm: true,
      });
    }

    const missingNativeCut = buildForkDebugEnvelope({
      originConversationId: convId,
      originBindingId: bindingId,
      targetProjectId: projectId,
      fork: {
        mode: "native_fork",
        title: "Branch",
        originCutRunId: " ",
      },
    });
    expect(missingNativeCut).toEqual({
      ok: false,
      error: "Native fork requires an originCutRunId.",
    });

    const summaryFork = buildForkDebugEnvelope({
      originConversationId: convId,
      originBindingId: bindingId,
      targetProjectId: null,
      requestId: "req-fork-1",
      fork: {
        mode: "summary_continuation",
        title: "Projectless Exploration",
        originCutRunId: "",
      },
    });
    expect(summaryFork.ok).toBe(true);
    if (summaryFork.ok) {
      expect(summaryFork.envelope.command).toBe("fork.createSummaryContinuation");
      expect(summaryFork.envelope.payload).toMatchObject({
        targetProjectId: null,
        title: "Projectless Exploration",
      });
    }

    const nativeFork = buildForkDebugEnvelope({
      originConversationId: convId,
      originBindingId: bindingId,
      targetProjectId: projectId,
      requestId: "req-fork-2",
      fork: {
        mode: "native_fork",
        title: "",
        originCutRunId: "run-cut-9",
      },
    });
    expect(nativeFork.ok).toBe(true);
    if (nativeFork.ok) {
      expect(nativeFork.envelope.command).toBe("fork.createNative");
      expect(nativeFork.envelope.payload).toMatchObject({
        targetProjectId: projectId,
        originCutRunId: "run-cut-9",
      });
    }

    const switchEnvelope = buildSegmentSwitchDebugEnvelope({
      botId,
      projectId: null,
      expectedVersion: EntityVersion.make(3),
      createNew: true,
      requestId: "req-switch-1",
    });
    expect(switchEnvelope.command).toBe("segment.switchProject");
    if (switchEnvelope.command === "segment.switchProject") {
      expect(switchEnvelope.expectedVersion).toBe(3);
      expect(switchEnvelope.payload).toMatchObject({
        botId,
        projectId: null,
        createNew: true,
      });
    }

    const restartEnvelope = buildSegmentRestartDebugEnvelope({
      botId,
      mode: "with_summary",
      expectedVersion: EntityVersion.make(4),
      requestId: "req-restart-1",
    });
    expect(restartEnvelope.command).toBe("segment.restart");
    if (restartEnvelope.command === "segment.restart") {
      expect(restartEnvelope.expectedVersion).toBe(4);
      expect(restartEnvelope.payload).toMatchObject({
        botId,
        mode: "with_summary",
      });
    }

    const errorReceiptSummary = summarizeCommandReceipt(
      decodeReceipt({
        requestId: RequestId.make("req-err-1"),
        receiptId: ReceiptId.make("receipt-err-1"),
        command: "segment.switchProject",
        outcome: {
          kind: "error",
          error: {
            _tag: "version_conflict",
            expectedVersion: PositiveInt.make(3),
            actualVersion: PositiveInt.make(4),
          },
        },
        createdAt: T2,
      }),
    );
    expect(errorReceiptSummary.outcomeKind).toBe("error");
    expect(errorReceiptSummary.errorTag).toBe("version_conflict");
    expect(errorReceiptSummary.summary).toBe("segment.switchProject failed: version_conflict");
  });
});
