import type {
  ForkSendMessageResult,
  MainHeldQueueDisposition,
  MainSendResult,
  RoomSendMessageResult,
} from "@exodus/contracts/conversation";
import { isCompactionCommandMessage } from "@exodus/contracts/execution";
import {
  CommandError,
  type CommandEnvelope,
  type CommandReceipt,
} from "@exodus/contracts/protocol/command";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import { buildComposerSendEnvelope } from "../composer/composerEnvelope";
import type {
  ComposerDispatchHandler,
  ComposerDispatchResult,
  ComposerSendDispositionPromptState,
  ComposerSendEnvelopeBuildInput,
  ComposerSendReceiptClassification,
  ComposerSendState,
  FrozenComposerSubmission,
} from "../composer/composerTypes";
import { resolveComposerAttachments } from "../controls/attachments/composerAttachments";
import type { ConversationQueueState } from "../queue/queueTypes";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type { ConversationDraft } from "../target/interactionTargetTypes";

interface ClassifySendReceiptContext {
  readonly activeRunPresent?: boolean | undefined;
  readonly pausedQueue?: ConversationQueueState["pausedQueue"] | undefined;
  readonly heldQueueDisposition?: MainHeldQueueDisposition | undefined;
  readonly steered?: boolean | undefined;
}

function isAcceptedQueuedSend(context?: ClassifySendReceiptContext): boolean {
  return (
    Boolean(context?.activeRunPresent) ||
    Boolean(
      context?.pausedQueue?.isPaused &&
      context.pausedQueue.heldCount > 0 &&
      context.heldQueueDisposition?.action === "resume_then_send",
    )
  );
}

export function classifyComposerSendReceipt(
  receipt: CommandReceipt,
  context?: ClassifySendReceiptContext,
): ComposerSendReceiptClassification {
  if (receipt.outcome.kind === "error") {
    const error = receipt.outcome.error;
    if (error._tag === "unknown_outcome") {
      return { kind: "unknown", accepted: false, requestId: error.requestId };
    }
    const message =
      "message" in error && typeof error.message === "string" && error.message.length > 0
        ? error.message
        : undefined;
    return {
      kind: "error",
      accepted: false,
      reason: composerFailureReason(error),
      ...(message === undefined ? {} : { message }),
    };
  }

  const acceptedKind = isAcceptedQueuedSend(context) ? "accepted_queued" : "accepted_running";
  if (receipt.command === "fork.sendMessage") {
    const value = receipt.outcome.value as ForkSendMessageResult;
    if (value.kind === "project_grant_required") {
      return { kind: "error", accepted: false, reason: value.kind, message: value.message };
    }
    return { kind: acceptedKind, accepted: true };
  }

  if (receipt.command === "room.sendMessage") {
    const value = receipt.outcome.value as RoomSendMessageResult;
    if (value.deliveries.length > 0) {
      if (value.deliveries.every((delivery) => delivery.status === "unknown")) {
        return { kind: "unknown", accepted: false };
      }
      if (value.deliveries.every((delivery) => delivery.status === "rejected")) {
        return { kind: "error", accepted: false, reason: "delivery_rejected" };
      }
    }
    return { kind: acceptedKind, accepted: true, messageId: value.message.messageId };
  }

  if (receipt.command === "main.send") {
    const value = receipt.outcome.value as MainSendResult;
    const steered = value.steeredTargetRunId !== null || Boolean(context?.steered);
    return {
      kind: steered ? "accepted_running" : acceptedKind,
      accepted: true,
      messageId: value.messageId,
    };
  }

  return { kind: acceptedKind, accepted: true };
}

function isCommandReceiptValue(value: unknown): value is CommandReceipt {
  return (
    typeof value === "object" &&
    value !== null &&
    "receiptId" in value &&
    "command" in value &&
    "outcome" in value
  );
}

function isClassificationValue(value: unknown): value is ComposerSendReceiptClassification {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    "accepted" in value &&
    (value.kind === "accepted_running" ||
      value.kind === "accepted_queued" ||
      value.kind === "error" ||
      value.kind === "unknown")
  );
}

const isCommandError = Schema.is(CommandError);

function composerFailureReason(error: CommandError): string {
  if (error._tag !== "configuration_unavailable") return error._tag;
  const detail = error.detail;
  if (detail?._tag === "model_readiness") return detail.reason;
  return error._tag;
}

export function classifyComposerDispatchResult(
  result: ComposerDispatchResult,
  context?: ClassifySendReceiptContext,
): ComposerSendReceiptClassification {
  if (isClassificationValue(result)) return result;
  if (isCommandReceiptValue(result)) return classifyComposerSendReceipt(result, context);
  if (result._tag === "Success") return classifyComposerSendReceipt(result.value, context);

  const failure = Cause.squash(result.cause);
  if (isCommandError(failure)) {
    if (failure._tag === "unknown_outcome") {
      return { kind: "unknown", accepted: false, requestId: failure.requestId };
    }
    const message =
      "message" in failure && typeof failure.message === "string" && failure.message.length > 0
        ? failure.message
        : undefined;
    return {
      kind: "error",
      accepted: false,
      reason: composerFailureReason(failure),
      ...(message === undefined ? {} : { message }),
    };
  }
  if (
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    (failure._tag === "EnvironmentAuthorizationError" ||
      failure._tag === "EnvironmentRpcUnavailableError")
  ) {
    return { kind: "error", accepted: false, reason: failure._tag };
  }
  return { kind: "unknown", accepted: false };
}

interface ExecuteComposerSendInput extends Omit<
  ComposerSendEnvelopeBuildInput,
  "text" | "attachments"
> {
  readonly store: InteractionTargetStore;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly dispatchEnvelope: ComposerDispatchHandler;
  /** null sends a standalone command without reading or clearing the draft. */
  readonly submittedDraft?: ConversationDraft | null | undefined;
  readonly text?: string | undefined;
  readonly onPhaseChange?: ((state: ComposerSendState) => void) | undefined;
  readonly onDispositionRequired?:
    | ((prompt: ComposerSendDispositionPromptState) => void)
    | undefined;
  readonly onStalePauseVersion?: (() => void) | undefined;
}

type SendError = Extract<ComposerSendReceiptClassification, { readonly kind: "error" }>;

export async function executeComposerSend(input: ExecuteComposerSendInput): Promise<
  | { readonly status: "dispatched"; readonly classification: ComposerSendReceiptClassification }
  | { readonly status: "disposition_required"; readonly prompt: ComposerSendDispositionPromptState }
  | { readonly status: "stale_pause_version" }
  | {
      readonly status: "error";
      readonly reason: string;
      readonly classification: SendError;
    }
  | { readonly status: "empty" }
  | { readonly status: "blocked" }
> {
  const { store, target } = input;
  const origin = store.getSession();
  if (!store.canSend(input.environmentId)) return { status: "blocked" };
  const sendScope = getComposerSendScope(input.environmentId, target.conversationId);
  const phase = store.getComposerSendState(sendScope)?.phase;
  if (phase === "sending" || phase === "unknown") return { status: "blocked" };
  const fail = (reason: string) => {
    const classification: SendError = { kind: "error", accepted: false, reason };
    const state = { phase: "error", requestId: input.requestId, reason } as const;
    store.setComposerSendState(sendScope, state);
    input.onPhaseChange?.(state);
    return { status: "error", reason, classification } as const;
  };
  const currentDraft = store.getDraft(target.conversationId);
  if (input.submittedDraft != null && input.submittedDraft !== currentDraft) {
    return { status: "blocked" };
  }
  const submittedDraft =
    input.submittedDraft === null ? undefined : (input.submittedDraft ?? currentDraft);
  // A storage update can reach the submit handler before the Room target is projected again.
  const submitTarget =
    target.kind === "room"
      ? {
          ...target,
          explicitRecipientBotIds: submittedDraft?.roomRecipientBotIds ?? [],
          roomRecipientSelectionInvalid:
            currentDraft?.roomRecipientSelectionInvalid ??
            submittedDraft?.roomRecipientSelectionInvalid ??
            target.roomRecipientSelectionInvalid,
        }
      : target;
  const attachments = resolveComposerAttachments(
    submittedDraft?.attachments ?? [],
    store.getDraftAttachmentUploads(),
    input.environmentId,
  );
  const built =
    attachments === null
      ? ({ kind: "error", reason: "attachment_upload_required" } as const)
      : buildComposerSendEnvelope({
          target: submitTarget,
          requestId: input.requestId,
          text: input.text ?? submittedDraft?.text ?? "",
          attachments,
          selection:
            input.selection !== undefined ? input.selection : (submittedDraft?.selection ?? null),
          queueState: input.queueState,
          chosenDisposition: input.chosenDisposition,
          roomRecipientQueues: input.roomRecipientQueues,
          roomRecipientChoices: input.roomRecipientChoices,
          knownBotIds: input.knownBotIds,
          botLabelsById: input.botLabelsById,
          composerContext: input.composerContext,
          explicitSources: input.explicitSources,
          steerTargetRunId: input.steerTargetRunId,
          replyToMessageId: input.replyToMessageId,
        });

  if (built.kind === "empty") return { status: "empty" };
  if (built.kind === "disposition_required") {
    const prompt: ComposerSendDispositionPromptState = {
      scopeKey: built.scopeKey,
      pauseVersion: built.pauseVersion,
      submittedDraft,
    };
    input.onDispositionRequired?.(prompt);
    return { status: "disposition_required", prompt };
  }
  if (built.kind === "stale_pause_version") {
    input.onStalePauseVersion?.();
    return { status: "stale_pause_version" };
  }
  if (built.kind === "error") return fail(built.reason);

  const submission: FrozenComposerSubmission = {
    envelope: built.envelope,
    conversationId: target.conversationId,
    submittedDraft,
    activeRunPresent: input.queueState.activeRun !== null,
    pausedQueue: input.queueState.pausedQueue,
    heldQueueDisposition: built.heldQueueDisposition,
    steered: input.steerTargetRunId !== undefined,
  };
  const frozen = store.setFrozenSubmission(sendScope, submission);
  if (!frozen.ok) return fail(frozen.reason);
  input.onPhaseChange?.({ phase: "sending", requestId: input.requestId, submission });
  if (store.getSession() !== origin) return { status: "blocked" };
  const classification = await dispatchFrozenComposerSend(
    submission,
    store,
    sendScope,
    input.dispatchEnvelope,
    false,
    input.onPhaseChange,
  );
  return { status: "dispatched", classification };
}

export function getComposerSendScope(
  environmentId: EnvironmentId | null | undefined,
  conversationId: ConversationId | null,
) {
  return JSON.stringify([environmentId ?? null, conversationId]);
}

export function retryComposerSend(
  store: InteractionTargetStore,
  scope: string,
  dispatch: ComposerDispatchHandler,
) {
  const state = store.getComposerSendState(scope);
  if (state?.phase !== "unknown") return null;
  const session = store.getSession();
  if (
    session !== undefined &&
    (typeof session === "string" ||
      !session.canSend ||
      scope !== getComposerSendScope(session.environmentId, state.submission.conversationId))
  )
    return null;
  const frozen = store.setFrozenSubmission(scope, state.submission);
  if (store.getSession() !== session) return null;
  if (!frozen.ok) {
    store.markFrozenSubmissionUnknown(scope, { retryBlockedReason: frozen.reason });
    return Promise.resolve<SendError>({ kind: "error", accepted: false, reason: frozen.reason });
  }
  return dispatchFrozenComposerSend(state.submission, store, scope, dispatch, true);
}

const PERSISTED_BUSINESS_REJECTION_TAGS = new Set<CommandError["_tag"]>([
  "configuration_unavailable",
  "target_invalidated",
  "version_conflict",
  "PersonaDocumentTooLargeError",
  "PersonaIntegrityError",
]);

function extractCorrelatedCommandReceipt(
  result: ComposerDispatchResult,
  envelope: CommandEnvelope,
): CommandReceipt | null {
  const receipt = isCommandReceiptValue(result)
    ? result
    : typeof result === "object" &&
        result !== null &&
        "_tag" in result &&
        result._tag === "Success" &&
        isCommandReceiptValue(result.value)
      ? result.value
      : null;
  if (
    receipt === null ||
    receipt.requestId !== envelope.requestId ||
    receipt.command !== envelope.command
  ) {
    return null;
  }
  return receipt;
}

function isPersistedBusinessRejectionReceipt(receipt: CommandReceipt): boolean {
  if (receipt.outcome.kind === "error") {
    return PERSISTED_BUSINESS_REJECTION_TAGS.has(receipt.outcome.error._tag);
  }
  if (receipt.command === "fork.sendMessage") {
    const value = receipt.outcome.value as ForkSendMessageResult;
    return value.kind === "project_grant_required";
  }
  if (receipt.command === "room.sendMessage") {
    const value = receipt.outcome.value as RoomSendMessageResult;
    return (
      value.deliveries.length > 0 &&
      value.deliveries.every((delivery) => delivery.status === "rejected")
    );
  }
  return false;
}

async function dispatchFrozenComposerSend(
  submission: FrozenComposerSubmission,
  store: InteractionTargetStore,
  scope: string,
  dispatch: ComposerDispatchHandler,
  reconciling: boolean,
  onPhaseChange?: (state: ComposerSendState) => void,
): Promise<ComposerSendReceiptClassification> {
  const { envelope, conversationId, submittedDraft } = submission;
  const origin = store.getSession();
  const { requestId } = envelope;
  let rawResult: ComposerDispatchResult | undefined;
  let classification: ComposerSendReceiptClassification;
  try {
    rawResult = await dispatch(envelope);
    classification = classifyComposerDispatchResult(rawResult, submission);
  } catch {
    classification = { kind: "unknown", accepted: false, requestId };
  }

  if (origin !== store.getSession()) return classification;
  const current = store.getComposerSendState(scope);
  if (
    (current?.phase !== "sending" && current?.phase !== "unknown") ||
    current.requestId !== requestId
  ) {
    return classification;
  }
  if (classification.accepted) {
    // Clear draft strictly on native acceptance, preserving newer edits made while in-flight.
    if (submittedDraft !== undefined) store.clearDraft(conversationId, submittedDraft);
    const compaction =
      classification.kind === "accepted_running" &&
      classification.messageId !== undefined &&
      envelope.command === "main.send" &&
      envelope.expectedVersion != null &&
      isCompactionCommandMessage({ role: "user", ...envelope.payload })
        ? { messageId: classification.messageId, expectedVersion: envelope.expectedVersion }
        : undefined;
    store.setComposerSendState(
      scope,
      compaction
        ? { phase: "accepted_running", requestId, compaction }
        : { phase: classification.kind, requestId },
    );
  } else if (
    classification.kind === "unknown" ||
    (reconciling &&
      !(
        rawResult !== undefined &&
        (() => {
          const receipt = extractCorrelatedCommandReceipt(rawResult, envelope);
          return receipt !== null && isPersistedBusinessRejectionReceipt(receipt);
        })()
      ))
  ) {
    classification = { kind: "unknown", accepted: false, requestId };
    store.markFrozenSubmissionUnknown(scope);
  } else {
    store.setComposerSendState(scope, {
      phase: "error",
      requestId,
      reason: classification.reason,
      ...(classification.message === undefined ? {} : { message: classification.message }),
    });
  }
  if (onPhaseChange !== undefined) {
    const settled = store.getComposerSendState(scope);
    if (settled !== undefined) onPhaseChange(settled);
  }

  return classification;
}
