import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  AnswerWorkRuntimeRequestPayload,
  StartWorkerPayload,
  WorkAnswerRuntimeRequestCommand,
  WorkAttempt,
  WorkCancelCommand,
  WorkCommand,
  WorkDelegationRowL1,
  WorkDeliveryProjection,
  WorkItem,
  WorkDecideHostGrantCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkOrigin,
  WorkRetryCommand,
  WorkSetForkRemoteFocusCommand,
  WorkUserCommands,
  deriveWorkDelegationRowL1,
} from "@exodus/contracts/work";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import { ObservationDeliveryId } from "@exodus/contracts/protocol/identity";

const timestamp = "2026-11-26T00:00:00.000Z";

const decodeWorkItem = Schema.decodeUnknownSync(WorkItem);
const decodeWorkItemSync = Schema.decodeSync(WorkItem);
const decodeWorkOrigin = Schema.decodeUnknownSync(WorkOrigin);
const decodeAttempt = Schema.decodeUnknownSync(WorkAttempt);
const decodeAttemptSync = Schema.decodeSync(WorkAttempt);
const decodeDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);
const decodeDeliverySync = Schema.decodeSync(WorkDeliveryProjection);
const decodeAnswer = Schema.decodeUnknownSync(AnswerWorkRuntimeRequestPayload);

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

const baseWorkItem = {
  workItemId: "work-1",
  title: "Analyze failing build",
  goal: "Find root cause of test failure",
  completionCondition: "Root cause identified with reproducible fix",
  origin: {
    conversationId: "conv-main",
    bindingId: "bind-main",
    messageId: null,
    initiator: { kind: "bot", botId: "bot-1" },
    audience: { kind: "bot_private", botId: "bot-1" },
  },
  responsibleBotId: "bot-1",
  projectId: "proj-1",
  currentAttemptId: "attempt-1",
  result: null,
  artifacts: [],
  version: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;

const baseAttempt = {
  attemptId: "attempt-1",
  workItemId: "work-1",
  attemptOrdinal: 1,
  bindingId: "bind-worker-1",
  childThreadId: "thread-worker-1",
  launchMode: "idle_standalone",
  parentRunId: null,
  delegatedTaskId: null,
  runId: null,
  executionSnapshotId: null,
  phase: "accepted",
  terminalOutcome: null,
  result: null,
  failureReason: null,
  isArchivedLateResult: false,
  version: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;

const baseDelivery = {
  deliveryId: "delivery-1",
  workItemId: "work-1",
  attemptId: "attempt-1",
  targetConversationId: "conv-main",
  targetBindingId: "bind-main",
  kind: "result_published",
  result: { sourceId: "source-1", revision: 1 },
  publishedAt: timestamp,
  uiDeliveredAt: null,
  userViewedAt: null,
  observedByRunId: null,
  observedAt: null,
  version: 1,
} as const;

describe("Exodus Work contracts", () => {
  it("validates WorkItem waitingReason discrimination and WorkAttempt invariants", () => {
    expectRoundTrip(WorkItem, { ...baseWorkItem, status: "open" });
    expectRoundTrip(WorkItem, {
      ...baseWorkItem,
      status: "waiting",
      waitingReason: "unknown_outcome",
    });
    expectRoundTrip(WorkItem, {
      ...baseWorkItem,
      status: "waiting",
      waitingReason: "project_grant_approval",
    });
    expectRoundTrip(WorkItem, {
      ...baseWorkItem,
      status: "rejected",
      rejectionReason: "Project grant denied by user",
      causalRootId: "causal-root-1",
      causalDepth: 1,
    });
    expect(() =>
      decodeWorkOrigin({ ...baseWorkItem.origin, initiator: { kind: "user" } }),
    ).toThrow();

    expect(() => decodeWorkItem({ ...baseWorkItem, status: "waiting" })).toThrow();
    const strippedRunning = decodeWorkItem({
      ...baseWorkItem,
      status: "running",
      waitingReason: "failed",
    });
    expect("waitingReason" in strippedRunning).toBe(false);

    expectRoundTrip(WorkAttempt, baseAttempt);
    expectRoundTrip(WorkAttempt, {
      ...baseAttempt,
      launchMode: "parent_run_delegation",
      parentRunId: "run-parent",
      delegatedTaskId: "node-1",
      runId: "run-child",
      phase: "result_committed",
      terminalOutcome: "completed",
      result: { sourceId: "source-1", revision: 1 },
      version: 2,
    });

    expect(() =>
      decodeAttempt({
        ...baseAttempt,
        launchMode: "parent_run_delegation",
        parentRunId: null,
      }),
    ).toThrow();
    expect(() =>
      decodeAttempt({
        ...baseAttempt,
        launchMode: "idle_standalone",
        delegatedTaskId: "node-1",
      }),
    ).toThrow();
    expect(() =>
      decodeAttempt({
        ...baseAttempt,
        phase: "result_committed",
        terminalOutcome: null,
      }),
    ).toThrow();
    expect(() =>
      decodeAttempt({
        ...baseAttempt,
        phase: "result_pending",
        isArchivedLateResult: true,
      }),
    ).toThrow();
  });

  it("keeps delivery publication, UI delivery, user view, and parent Run observation strictly separate", () => {
    expectRoundTrip(WorkDeliveryProjection, baseDelivery);
    expectRoundTrip(WorkDeliveryProjection, {
      ...baseDelivery,
      uiDeliveredAt: timestamp,
      userViewedAt: null,
      observedByRunId: null,
      observedAt: null,
      version: 2,
    });
    expectRoundTrip(WorkDeliveryProjection, {
      ...baseDelivery,
      uiDeliveredAt: timestamp,
      userViewedAt: timestamp,
      observedByRunId: "run-parent-2",
      observedAt: timestamp,
      version: 4,
    });

    expect(() =>
      decodeDelivery({
        ...baseDelivery,
        observedByRunId: null,
        observedAt: timestamp,
      }),
    ).toThrow();
    expect(() =>
      decodeDelivery({
        ...baseDelivery,
        observedByRunId: "run-parent",
        observedAt: null,
      }),
    ).toThrow();
  });

  it("strips client actor fields and decodes all typed WorkCommand variants", () => {
    const validAnswer = {
      workItemId: "work-1",
      attemptId: "attempt-1",
      childThreadId: "thread-worker-1",
      runtimeRequestId: "req-runtime-1",
      response: { kind: "approval", decision: "accept" },
    } as const;
    expectRoundTrip(AnswerWorkRuntimeRequestPayload, validAnswer);
    expect(() => decodeAnswer({ ...validAnswer, actor: "user" })).toThrow();
    expect(() => decodeAnswer({ ...validAnswer, actor: "bot" })).toThrow();
    expect(() => decodeAnswer({ ...validAnswer, caller: { kind: "user" } })).toThrow();

    expectRoundTrip(StartWorkerPayload, {
      origin: baseWorkItem.origin,
      responsibleBotId: "bot-1",
      projectId: "proj-1",
      goal: baseWorkItem.goal,
      completionCondition: baseWorkItem.completionCondition,
      prompt: "Investigate the failure logs.",
      causalRootId: "causal-root-1",
      causalDepth: 2,
    });

    expectRoundTrip(WorkCommand, {
      requestId: "req-work-cancel",
      command: WorkCancelCommand,
      payload: { workItemId: "work-1", expectedVersion: 1 },
    });
    expectRoundTrip(WorkCommand, {
      requestId: "req-work-retry",
      command: WorkRetryCommand,
      payload: { workItemId: "work-1", expectedVersion: 2, prompt: "Retry with verbose logs" },
    });
    expectRoundTrip(WorkCommand, {
      requestId: "req-work-delivered",
      command: WorkMarkUiDeliveredCommand,
      payload: { deliveryId: "delivery-1", expectedVersion: 1 },
    });
    expectRoundTrip(WorkCommand, {
      requestId: "req-work-viewed",
      command: WorkMarkUserViewedCommand,
      payload: { deliveryId: "delivery-1", expectedVersion: 2 },
    });
    expectRoundTrip(WorkCommand, {
      requestId: "req-work-answer",
      command: WorkAnswerRuntimeRequestCommand,
      payload: validAnswer,
    });
    expect(WorkUserCommands).toEqual([
      WorkCancelCommand,
      WorkRetryCommand,
      WorkMarkUiDeliveredCommand,
      WorkMarkUserViewedCommand,
      WorkAnswerRuntimeRequestCommand,
      WorkSetForkRemoteFocusCommand,
      WorkDecideHostGrantCommand,
    ]);
  });

  it("derives WorkDelegationRowL1 and round-trips work entities in DomainProjectionStreamItem", () => {
    const workItem = decodeWorkItemSync({
      ...baseWorkItem,
      title: null,
      status: "completed",
      result: { sourceId: "source-1", revision: 1 },
    });
    const delivery = decodeDeliverySync({
      ...baseDelivery,
      uiDeliveredAt: timestamp,
    });
    const row = deriveWorkDelegationRowL1({
      workItem,
      latestDelivery: delivery,
      hasPendingHumanRequest: true,
    });
    expectRoundTrip(WorkDelegationRowL1, row);
    expect(row.title).toBe(workItem.goal);
    expect(row.rejectionReason).toBeNull();
    expect(row.uiDeliveredAt).toBe(timestamp);
    expect(row.userViewedAt).toBeNull();
    expect(row.hasPendingHumanRequest).toBe(true);

    const rejectedWorkItem = decodeWorkItemSync({
      ...baseWorkItem,
      workItemId: "work-rejected",
      status: "rejected",
      rejectionReason: "Project grant denied by user",
    });
    const rejectedRow = deriveWorkDelegationRowL1({
      workItem: rejectedWorkItem,
      latestDelivery: null,
      hasPendingHumanRequest: false,
    });
    expectRoundTrip(WorkDelegationRowL1, rejectedRow);
    expect(rejectedRow.status).toBe("rejected");
    expect(rejectedRow.rejectionReason).toBe("Project grant denied by user");

    const rejectedWithoutReason = decodeWorkItemSync({
      ...baseWorkItem,
      workItemId: "work-rejected-empty",
      status: "rejected",
    });
    const rejectedWithoutReasonRow = deriveWorkDelegationRowL1({
      workItem: rejectedWithoutReason,
      latestDelivery: null,
      hasPendingHumanRequest: false,
    });
    expectRoundTrip(WorkDelegationRowL1, rejectedWithoutReasonRow);
    expect(rejectedWithoutReasonRow.rejectionReason).toBeNull();

    const attempt = decodeAttemptSync(baseAttempt);
    const cursor = { streamId: "stream-1", sequence: 5 } as const;
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor,
        bots: [],
        grants: [],
        conversations: [],
        bindings: [],
        currentBindings: [],
        workItems: [workItem],
        workAttempts: [attempt],
        workDeliveries: [delivery],
      },
    });
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "delta",
      delta: {
        cursor,
        event: {
          eventId: "event-work-1",
          requestId: "req-1",
          occurredAt: timestamp,
          change: {
            kind: "upsert",
            entity: { entity: "work_delivery", value: delivery },
          },
        },
      },
    });
  });

  it("supports detached automation and workflow_step WorkOrigin variants and nullable detached deliveries", () => {
    const automationOrigin = {
      conversationId: null,
      bindingId: null,
      messageId: null,
      initiator: { kind: "automation", deliveryId: ObservationDeliveryId.make("obs-del-1") },
      audience: { kind: "restricted_work", workItemId: "work-auto" },
    } as const;
    const workflowOrigin = {
      conversationId: null,
      bindingId: null,
      messageId: null,
      initiator: { kind: "workflow_step", runId: "wf-run-1", stepName: "build" },
      audience: { kind: "user_private" },
    } as const;
    expectRoundTrip(WorkOrigin, automationOrigin);
    expectRoundTrip(WorkOrigin, workflowOrigin);
    expect(() =>
      decodeWorkOrigin({
        ...automationOrigin,
        conversationId: "conv-main",
        bindingId: "bind-main",
      }),
    ).toThrow();
    expect(() =>
      decodeWorkOrigin({ ...baseWorkItem.origin, conversationId: null, bindingId: null }),
    ).toThrow();

    const detachedDelivery = {
      ...baseDelivery,
      deliveryId: "delivery-detached",
      workItemId: "work-auto",
      targetConversationId: null,
      targetBindingId: null,
    } as const;
    expectRoundTrip(WorkDeliveryProjection, detachedDelivery);
    expect(() => decodeDelivery({ ...detachedDelivery, targetBindingId: "bind-main" })).toThrow();

    const detachedItem = decodeWorkItemSync({
      ...baseWorkItem,
      workItemId: "work-auto",
      origin: automationOrigin,
      status: "completed",
    });
    const detachedRow = deriveWorkDelegationRowL1({
      workItem: detachedItem,
      latestDelivery: decodeDeliverySync(detachedDelivery),
      hasPendingHumanRequest: false,
    });
    expectRoundTrip(WorkDelegationRowL1, detachedRow);
    expect(detachedRow.originConversationId).toBeNull();
    expect(detachedRow.originBindingId).toBeNull();
  });
});
