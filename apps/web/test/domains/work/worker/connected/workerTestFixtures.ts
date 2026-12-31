import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { PhysicalResourceOperationProjection } from "@exodus/contracts/host";
import {
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  Revision,
  SourceId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";

export const TEST_ISO_TS = "2026-11-30T10:00:00.000Z";
export const TEST_NOW_MS = Date.parse("2026-11-30T10:05:00.000Z");
export const BOT_ADA = BotId.make("bot-ada");
export const BOT_LIN = BotId.make("bot-lin");
export const CONV_MAIN = ConversationId.make("conv-main");
export const BIND_MAIN = BindingId.make("bind-main");
const BIND_WORKER = BindingId.make("bind-worker");
const PROJECT_ID = ProjectId.make("proj-1");

export function makeWorkerBaseDomainState(): DomainProjectionState {
  return {
    ...emptyDomainProjectionState,
    bots: {
      [BOT_ADA]: {
        botId: BOT_ADA,
        name: "Ada",
        avatar: null,
        identityColor: "amber",
        defaultModel: null,
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: true,
        version: EntityVersion.make(1),
        createdAt: TEST_ISO_TS,
        updatedAt: TEST_ISO_TS,
      },
      [BOT_LIN]: {
        botId: BOT_LIN,
        name: "Lin",
        avatar: null,
        identityColor: "sky",
        defaultModel: null,
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: false,
        version: EntityVersion.make(1),
        createdAt: TEST_ISO_TS,
        updatedAt: TEST_ISO_TS,
      },
    },
    conversations: {
      [CONV_MAIN]: {
        conversationId: CONV_MAIN,
        kind: "main",
        botId: BOT_ADA,
        version: EntityVersion.make(1),
        createdAt: TEST_ISO_TS,
        updatedAt: TEST_ISO_TS,
      },
    },
    conversationReadStates: {
      [CONV_MAIN]: {
        conversationId: CONV_MAIN,
        conversationKind: "main",
        cursor: null,
        unreadCount: NonNegativeInt.make(0),
        firstUnreadAnchor: null,
        lastDeviceSource: null,
        version: Revision.make(1),
        markedAt: null,
        updatedAt: TEST_ISO_TS,
      },
    },
  };
}

export function makeWorkerItem(
  overrides: Partial<WorkItemProjection> & { readonly workItemId: WorkItemId },
): WorkItemProjection {
  return {
    title: "Verify sorting",
    goal: "Confirm pinned contact sorting stays stable",
    completionCondition: "Unit suite passes",
    origin: {
      conversationId: CONV_MAIN,
      bindingId: BIND_MAIN,
      messageId: null,
      initiator: { kind: "bot", botId: BOT_LIN },
      audience: { kind: "bot_private", botId: BOT_ADA },
    },
    responsibleBotId: BOT_ADA,
    projectId: PROJECT_ID,
    currentAttemptId: WorkAttemptId.make(`att-${overrides.workItemId}`),
    result: null,
    artifacts: [],
    version: EntityVersion.make(2),
    createdAt: TEST_ISO_TS,
    updatedAt: TEST_ISO_TS,
    status: "running",
    ...overrides,
  } as WorkItemProjection;
}

export function makeWorkerAttempt(
  workItemId: WorkItemId,
  overrides?: Partial<WorkAttemptProjection>,
): WorkAttemptProjection {
  return {
    attemptId: WorkAttemptId.make(`att-${workItemId}`),
    workItemId,
    attemptOrdinal: PositiveInt.make(1),
    bindingId: BIND_WORKER,
    childThreadId: ThreadId.make(`thread-${workItemId}`),
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
    runId: null,
    executionSnapshotId: null,
    phase: "result_pending",
    terminalOutcome: null,
    result: null,
    failureReason: null,
    isArchivedLateResult: false,
    version: EntityVersion.make(1),
    createdAt: TEST_ISO_TS,
    updatedAt: TEST_ISO_TS,
    ...overrides,
  };
}

export function makeWorkerDelivery(
  workItemId: WorkItemId,
  overrides?: Partial<WorkDeliveryProjection>,
): WorkDeliveryProjection {
  return {
    deliveryId: DeliveryId.make(`del-${workItemId}`),
    workItemId,
    attemptId: WorkAttemptId.make(`att-${workItemId}`),
    targetConversationId: CONV_MAIN,
    targetBindingId: BIND_MAIN,
    kind: "result_published",
    result: { sourceId: SourceId.make("src-report"), revision: Revision.make(1) },
    publishedAt: TEST_ISO_TS,
    uiDeliveredAt: null,
    userViewedAt: null,
    observedByRunId: null,
    observedAt: null,
    version: EntityVersion.make(1),
    ...overrides,
  };
}

export function makeConstrainedHostWait(): PhysicalResourceWaitSummary {
  return {
    status: "constrained",
    containment: "cgroup_and_host",
    memoryDomain: "cgroup_clamped_host",
    freshnessStatus: "fresh",
    availableBytes: 1024 * 1024 * 1024,
    totalBytes: 16 * 1024 * 1024 * 1024,
    limitingHeadroomBytes: 1024 * 1024 * 1024,
    cpuUtilization: 0.92,
    cpuQuotaPercent: 100,
    trackedProcessCount: 4,
  };
}

export function makeWaitingResourceOperation(
  workItemId: WorkItemId,
): PhysicalResourceOperationProjection {
  return {
    operationId: `op-${workItemId}`,
    phase: "waiting",
    waitReason: "memory_headroom",
    requestedBytes: NonNegativeInt.make(2 * 1024 * 1024 * 1024),
    estimatedBytes: NonNegativeInt.make(1024 * 1024 * 1024),
    linuxHardLimitBytes: NonNegativeInt.make(2 * 1024 * 1024 * 1024),
    availableBytes: NonNegativeInt.make(1024 * 1024 * 1024),
    reservedBytes: NonNegativeInt.make(0),
    queuePosition: NonNegativeInt.make(1),
    epoch: "ep-1",
    revision: NonNegativeInt.make(1),
    containmentLevel: "cgroup",
    executionRef: { workItemId },
    updatedAt: NonNegativeInt.make(TEST_NOW_MS),
  };
}
