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
import type {
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
} from "@exodus/contracts/execution";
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

export function canRetryWorker(workItem: WorkItemProjection): boolean {
  return (
    workItem.origin.conversationId !== null &&
    workItem.status === "waiting" &&
    workItem.waitingReason === "failed"
  );
}

export function buildRetryWorkerEnvelope(
  workItem: WorkItemProjection,
  requestId: RequestId,
  options?: { readonly prompt?: string; readonly modelSelection?: PiModelSelection },
): CommandEnvelope | null {
  if (!canRetryWorker(workItem)) return null;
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

type WorkerReceipt = Pick<WorkDeliveryProjection, "deliveryId" | "version">;
interface WorkerReceiptContext {
  readonly acknowledgedKeys: Set<string>;
  readonly dispatchCommand:
    | ((envelope: CommandEnvelope) => Promise<boolean> | boolean | void)
    | undefined;
  readonly createRequestId: () => RequestId;
}

/** True means submitted, not acknowledged. Only a positive server result keeps the reservation. */
function submitWorkerReceipt(
  input: WorkerReceiptContext,
  delivery: WorkerReceipt,
  buildEnvelope: (delivery: WorkerReceipt, requestId: RequestId) => CommandEnvelope,
): boolean {
  const { acknowledgedKeys, dispatchCommand } = input;
  const key = `${delivery.deliveryId}:${delivery.version}`;
  if (!dispatchCommand || acknowledgedKeys.has(key)) return false;
  // Reserve before invoking the dispatcher to dedupe overlapping renders and duplicate rows.
  acknowledgedKeys.add(key);
  const send = async () => dispatchCommand(buildEnvelope(delivery, input.createRequestId()));
  void send().then(
    (accepted) => {
      if (accepted !== true) acknowledgedKeys.delete(key);
    },
    () => acknowledgedKeys.delete(key),
  );
  // No timer or state change here: an eligible render on reconnect/open may retry.
  return true;
}

export function acknowledgeWorkerUserViewedReceipt(
  input: WorkerReceiptContext & { readonly delivery: WorkerReceipt | null },
): boolean {
  return (
    input.delivery !== null &&
    submitWorkerReceipt(input, input.delivery, buildMarkWorkerUserViewedEnvelope)
  );
}

export function acknowledgeWorkerUiDeliveredReceipts(
  input: WorkerReceiptContext & { readonly deliveries: ReadonlyArray<WorkerReceipt> },
): number {
  let count = 0;
  for (const delivery of input.deliveries) {
    if (submitWorkerReceipt(input, delivery, buildMarkWorkerUiDeliveredEnvelope)) count += 1;
  }
  return count;
}

export function buildAnswerWorkerQuestionEnvelope(input: {
  readonly workItemId: WorkItemId;
  readonly attempt: Pick<WorkAttemptProjection, "attemptId" | "childThreadId">;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly answers: ProviderUserInputAnswers;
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
      answers: input.answers,
    },
    answeredBy: { kind: "user" },
  });
}

export function buildOverrideWorkerQuestionEnvelope(input: {
  readonly workItemId: WorkItemId;
  readonly attempt: Pick<WorkAttemptProjection, "attemptId" | "childThreadId">;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly answers: ProviderUserInputAnswers;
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
  readonly request: Pick<
    ProjectGrantRequest,
    "requestId" | "version" | "requestedAccess" | "operation"
  >;
  readonly approve: boolean;
  readonly once?: boolean;
  readonly requestId: RequestId;
}): CommandEnvelope {
  const base = {
    requestId: input.requestId,
    grantRequestId: input.request.requestId,
    expectedVersion: input.request.version,
  };
  return input.approve
    ? makeApproveProjectGrantRequestEnvelope({
        ...base,
        ...(input.request.operation && input.request.requestedAccess
          ? { access: input.request.requestedAccess, once: !!input.once }
          : {}),
      })
    : makeRejectProjectGrantRequestEnvelope(base);
}
