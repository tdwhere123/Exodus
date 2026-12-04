import {
  makeApproveProjectGrantRequestEnvelope,
  makeRejectProjectGrantRequestEnvelope,
} from "@exodus/client-runtime/access";
import {
  makeAnswerWorkRuntimeRequestEnvelope,
  makeCancelWorkEnvelope,
  makeMarkWorkUiDeliveredEnvelope,
  makeMarkWorkUserViewedEnvelope,
  makeRetryWorkEnvelope,
} from "@exodus/client-runtime/work";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type {
  ConversationId,
  IsoDateTime,
  PiModelSelection,
  RequestId,
  RuntimeRequestId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";

import type { InteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

export interface WorkerDraftCitationInput {
  readonly workItemId: WorkItemId;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly responsibleBotName?: string | undefined;
}

export interface WorkerDraftInsertResult {
  readonly inserted: boolean;
  readonly conversationId: ConversationId | null;
  readonly citation: string;
}

function formatWorkerOutcomeCitation(input: WorkerDraftCitationInput): string {
  const title = input.title.trim();
  const summary = input.summary?.trim();
  const base = title ? `Worker: ${title} (${input.workItemId})` : `Worker (${input.workItemId})`;
  return summary ? `${base}: ${summary}` : base;
}

function appendDraftText(existingText: string, citation: string): string {
  const trimmedCitation = citation.trim();
  if (trimmedCitation.length === 0) return existingText;
  if (existingText.trim().length === 0) return trimmedCitation;
  return /\s$/.test(existingText)
    ? `${existingText}${trimmedCitation}`
    : `${existingText}\n${trimmedCitation}`;
}

/**
 * Attaches a structured Worker selection chip into the currently active target's draft
 * (falling back to draft text only for minimal mock stores without `setDraftSelection`).
 * Never alters `activeTarget`, active Bot/Room, or working directory, and never auto-sends.
 */
export function bringWorkerIntoConversationDraft(
  store: Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText"> &
    Partial<Pick<InteractionTargetStore, "setDraftSelection">>,
  input: WorkerDraftCitationInput,
): WorkerDraftInsertResult {
  const citation = formatWorkerOutcomeCitation(input);
  const target = store.getActiveTarget();
  if (!target) {
    return { inserted: false, conversationId: null, citation };
  }
  if (typeof store.setDraftSelection === "function") {
    const label = input.title.trim() || `Worker (${input.workItemId})`;
    const excerpt = input.summary?.trim();
    store.setDraftSelection(target.conversationId, {
      resource: { kind: "background-work", filter: { workItemId: input.workItemId } },
      label,
      excerpt: excerpt || citation,
    });
    return { inserted: true, conversationId: target.conversationId, citation };
  }
  const existingText = store.getDraft(target.conversationId)?.text ?? "";
  const nextText = appendDraftText(existingText, citation);
  store.setDraftText(target.conversationId, nextText);
  return { inserted: true, conversationId: target.conversationId, citation };
}

export function buildCancelWorkerEnvelope(
  workItem: Pick<WorkItemProjection, "workItemId" | "version">,
  requestId: RequestId,
): CommandEnvelope {
  return makeCancelWorkEnvelope({
    requestId,
    workItemId: workItem.workItemId,
    expectedVersion: workItem.version,
  });
}

export function buildRetryWorkerEnvelope(
  workItem: WorkItemProjection,
  requestId: RequestId,
  options?: { readonly prompt?: string; readonly modelSelection?: PiModelSelection },
): CommandEnvelope | null {
  if (workItem.status === "waiting" && workItem.waitingReason === "unknown_outcome") {
    return null;
  }
  const retryable =
    (workItem.status === "waiting" && workItem.waitingReason === "failed") ||
    workItem.status === "cancelled";
  if (!retryable) return null;
  return makeRetryWorkEnvelope({
    requestId,
    workItemId: workItem.workItemId,
    expectedVersion: workItem.version,
    ...(options?.prompt === undefined ? {} : { prompt: options.prompt }),
    ...(options?.modelSelection === undefined ? {} : { modelSelection: options.modelSelection }),
  });
}

export function buildMarkWorkerUiDeliveredEnvelope(
  delivery: Pick<WorkDeliveryProjection, "deliveryId" | "version">,
  requestId: RequestId,
  deliveredAt?: IsoDateTime,
): CommandEnvelope {
  return makeMarkWorkUiDeliveredEnvelope({
    requestId,
    deliveryId: delivery.deliveryId,
    expectedVersion: delivery.version,
    ...(deliveredAt === undefined ? {} : { deliveredAt }),
  });
}

export function buildMarkWorkerUserViewedEnvelope(
  delivery: Pick<WorkDeliveryProjection, "deliveryId" | "version">,
  requestId: RequestId,
  viewedAt?: IsoDateTime,
): CommandEnvelope {
  return makeMarkWorkUserViewedEnvelope({
    requestId,
    deliveryId: delivery.deliveryId,
    expectedVersion: delivery.version,
    ...(viewedAt === undefined ? {} : { viewedAt }),
  });
}

export function acknowledgeWorkerUserViewedReceipt(input: {
  readonly delivery: Pick<WorkDeliveryProjection, "deliveryId" | "version"> | null;
  readonly acknowledgedKeys: Set<string>;
  readonly dispatchCommand:
    | ((envelope: CommandEnvelope) => Promise<boolean> | boolean | void)
    | undefined;
  readonly createRequestId: () => RequestId;
}): boolean {
  if (!input.dispatchCommand || input.delivery === null) return false;
  const key = `${input.delivery.deliveryId}:${input.delivery.version}`;
  if (input.acknowledgedKeys.has(key)) return false;
  input.acknowledgedKeys.add(key);
  void input.dispatchCommand(
    buildMarkWorkerUserViewedEnvelope(input.delivery, input.createRequestId()),
  );
  return true;
}

export function acknowledgeWorkerUiDeliveredReceipts(input: {
  readonly deliveries: ReadonlyArray<Pick<WorkDeliveryProjection, "deliveryId" | "version">>;
  readonly acknowledgedKeys: Set<string>;
  readonly dispatchCommand:
    | ((envelope: CommandEnvelope) => Promise<boolean> | boolean | void)
    | undefined;
  readonly createRequestId: () => RequestId;
}): number {
  if (!input.dispatchCommand) return 0;
  let count = 0;
  for (const delivery of input.deliveries) {
    const key = `${delivery.deliveryId}:${delivery.version}`;
    if (input.acknowledgedKeys.has(key)) continue;
    input.acknowledgedKeys.add(key);
    void input.dispatchCommand(
      buildMarkWorkerUiDeliveredEnvelope(delivery, input.createRequestId()),
    );
    count += 1;
  }
  return count;
}

export function buildAnswerWorkerQuestionEnvelope(input: {
  readonly workItemId: WorkItemId;
  readonly attempt: Pick<WorkAttemptProjection, "attemptId" | "childThreadId">;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly questionId: string;
  readonly answer: string;
  readonly requestId: RequestId;
}): CommandEnvelope {
  return makeAnswerWorkRuntimeRequestEnvelope({
    requestId: input.requestId,
    workItemId: input.workItemId,
    attemptId: input.attempt.attemptId,
    childThreadId: input.attempt.childThreadId,
    runtimeRequestId: input.runtimeRequestId,
    response: {
      kind: "user_input",
      answers: { [input.questionId]: input.answer },
    },
    answeredBy: { kind: "user" },
  });
}

export function buildOverrideWorkerQuestionEnvelope(input: {
  readonly workItemId: WorkItemId;
  readonly attempt: Pick<WorkAttemptProjection, "attemptId" | "childThreadId">;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly questionId: string;
  readonly answer: string;
  readonly requestId: RequestId;
}): CommandEnvelope {
  return buildAnswerWorkerQuestionEnvelope(input);
}

export function buildRespondWorkerApprovalEnvelope(input: {
  readonly workItemId: WorkItemId;
  readonly attempt: Pick<WorkAttemptProjection, "attemptId" | "childThreadId">;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly decision: ProviderApprovalDecision;
  readonly feedback?: string | undefined;
  readonly requestId: RequestId;
}): CommandEnvelope {
  return makeAnswerWorkRuntimeRequestEnvelope({
    requestId: input.requestId,
    workItemId: input.workItemId,
    attemptId: input.attempt.attemptId,
    childThreadId: input.attempt.childThreadId,
    runtimeRequestId: input.runtimeRequestId,
    response: {
      kind: "approval",
      decision: input.decision,
      ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
    },
    answeredBy: { kind: "user" },
  });
}

export function buildRespondProjectGrantEnvelope(input: {
  readonly request: Pick<ProjectGrantRequest, "requestId" | "version">;
  readonly approve: boolean;
  readonly requestId: RequestId;
}): CommandEnvelope {
  const builder = input.approve
    ? makeApproveProjectGrantRequestEnvelope
    : makeRejectProjectGrantRequestEnvelope;
  return builder({
    requestId: input.requestId,
    grantRequestId: input.request.requestId,
    expectedVersion: input.request.version,
  });
}
