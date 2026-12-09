import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ProjectGrantRequest } from "@exodus/contracts/access";
import { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import { ExecutionBindingProjection, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import type { AttentionThread } from "~/domains/work/attention/attentionController";

export const timestamp = "2026-11-26T00:00:00.000Z";
export const emptyObservation = emptyObservationProjectionState;
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeRuntimeRequest = Schema.decodeUnknownSync(OrchestrationV2RuntimeRequest);

export const grantRequest = Schema.decodeSync(ProjectGrantRequest)({
  requestId: "grant-request",
  targetKind: "main_project_switch",
  botId: "bot:alpha",
  projectId: "project:target",
  conversationId: "conversation:main",
  workItemId: null,
  status: "pending",
  reason: null,
  decidedAt: null,
  version: 3,
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const domainWithGrant = {
  ...emptyDomainProjectionState,
  projectGrantRequests: { [grantRequest.requestId]: grantRequest },
};

export function bindingFor(kind: ExecutionBindingProjection["kind"]) {
  return decodeBinding({
    bindingId: `binding:${kind}`,
    kind,
    botId: "bot:alpha",
    generation: 1,
    projectId: "project:target",
    threadId: `thread:${kind}`,
    conversationId: kind === "ephemeral_worker" ? null : `conversation:${kind}`,
    status: "valid",
    invalidationReason: null,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

export const attempt = Schema.decodeSync(WorkAttemptProjection)({
  workItemId: "work:item",
  attemptId: "work:attempt",
  attemptOrdinal: 1,
  bindingId: "binding:ephemeral_worker",
  childThreadId: "thread:ephemeral_worker",
  launchMode: "parent_run_delegation",
  parentRunId: "run:main",
  delegatedTaskId: null,
  runId: "run:worker",
  executionSnapshotId: null,
  phase: "result_pending",
  terminalOutcome: null,
  result: null,
  failureReason: null,
  isArchivedLateResult: false,
  version: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
});

export function workItem(status: string, waitingReason: string | null = null) {
  return decodeWorkItem({
    workItemId: attempt.workItemId,
    title: m(msg("Investigate build")),
    goal: "Find the failing step",
    completionCondition: "Report cause",
    origin: {
      conversationId: "conversation:bot_main",
      bindingId: "binding:bot_main",
      messageId: null,
      initiator: { kind: "bot", botId: "bot:alpha" },
      audience: { kind: "bot_private", botId: "bot:alpha" },
    },
    responsibleBotId: "bot:alpha",
    projectId: "project:target",
    currentAttemptId: attempt.attemptId,
    result: null,
    artifacts: [],
    status,
    waitingReason,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

export const delivery = Schema.decodeUnknownSync(WorkDeliveryProjection)({
  deliveryId: "delivery:result",
  workItemId: attempt.workItemId,
  attemptId: attempt.attemptId,
  kind: "waiting_notice",
  result: null,
  targetConversationId: null,
  targetBindingId: null,
  uiDeliveredAt: null,
  userViewedAt: null,
  observedByRunId: null,
  observedAt: null,
  version: 1,
  publishedAt: timestamp,
  updatedAt: timestamp,
});

// The unviewed published result belongs to completed work; the running item only has a stale waiting notice.
const running = workItem("running");
const publishedResult = { sourceId: "source:finished", revision: 1 };
const completed = decodeWorkItem({
  ...workItem("completed"),
  workItemId: "work:completed",
  currentAttemptId: "attempt:completed",
  result: publishedResult,
});
export const publishedDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection)({
  ...delivery,
  deliveryId: "delivery:published",
  workItemId: completed.workItemId,
  attemptId: completed.currentAttemptId,
  kind: "result_published",
  result: publishedResult,
  uiDeliveredAt: timestamp,
});
export const domainWithRunningAndPublishedWork = {
  ...emptyDomainProjectionState,
  workItems: { [running.workItemId]: running, [completed.workItemId]: completed },
  workDeliveries: {
    [delivery.deliveryId]: delivery,
    [publishedDelivery.deliveryId]: publishedDelivery,
  },
};

export function runtimeRequest(
  kind: OrchestrationV2RuntimeRequest["kind"],
  values: Record<string, unknown> = {},
) {
  return decodeRuntimeRequest({
    id: `runtime:${kind}`,
    nodeId: "node:request",
    providerTurnId: null,
    nativeRequestRef: null,
    kind,
    status: "pending",
    responseCapability: { type: "live", providerSessionId: "session:provider" },
    createdAt: DateTime.makeUnsafe(timestamp),
    resolvedAt: null,
    ...values,
  });
}

export function attentionThread(
  kind: ExecutionBindingProjection["kind"],
  runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>,
): AttentionThread {
  return {
    id: ThreadId.make(`thread:${kind}`),
    title: kind === "ephemeral_worker" ? m(msg("Build worker")) : m(msg("Conversation")),
    updatedAt: timestamp,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtimeRequests,
    approvals: runtimeRequests
      .filter((request) => request.kind === "permission")
      .map((request) => ({
        requestId: request.id,
        requestKind: "permission",
        createdAt: timestamp,
        responseCapability: "live",
      })),
    userInputs: runtimeRequests
      .filter((request) => request.kind === "user_input")
      .map((request) => ({
        requestId: request.id,
        createdAt: timestamp,
        responseCapability: "live",
        dismissible: false,
        questions: [
          {
            id: "tool",
            header: "Build",
            question: "Which build system?",
            multiSelect: false,
            allowCustomAnswer: false,
            options: [
              {
                label: m(msg("Make")),
                description: m(msg("Use the Makefile")),
                value: "make",
              },
            ],
          },
        ],
      })),
  };
}
