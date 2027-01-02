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
import type {
  BotId,
  ConversationId,
  EnvironmentId,
  RequestId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import type { InteractionTargetStore } from "./interactionTargetStore.ts";
import {
  resolveComposerAttachments,
  type ComposerDispatchHandler,
  type ComposerDispatchResult,
  type ComposerSendDispositionPromptState,
  type ComposerSendEnvelopeBuildResult,
  type ComposerSendReceiptClassification,
  type ComposerSendState,
  type ConversationDraft,
  type FrozenComposerSubmission,
  type UploadedComposerAttachment,
} from "./interactionTargetTypes.ts";

export interface ClassifySendReceiptContext {
  readonly activeRunPresent?: boolean | undefined;
  readonly pausedQueue?:
    | {
        readonly isPaused: boolean;
        readonly pauseVersion: number;
        readonly heldCount: number;
      }
    | undefined;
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

const isCommandError = Schema.is(CommandError);

function composerFailureReason(error: CommandError): string {
  if (error._tag !== "configuration_unavailable") return error._tag;
  const detail = error.detail;
  if (detail?._tag === "model_readiness") return detail.reason;
  return error._tag;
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
    return { kind: acceptedKind, accepted: true, messageId: value.messageId };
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

export function getComposerSendScope(
  environmentId: EnvironmentId | null | undefined,
  conversationId: ConversationId | null,
): string {
  return JSON.stringify([environmentId ?? null, conversationId]);
}

type SendError = Extract<ComposerSendReceiptClassification, { readonly kind: "error" }>;

export type ComposerSubmissionEnvelopeResult =
  | ComposerSendEnvelopeBuildResult
  | { readonly kind: "error"; readonly reason: string; readonly scopeKey?: string };

export interface ExecuteComposerSubmissionInput {
  readonly store: InteractionTargetStore;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly conversationId: ConversationId;
  readonly requestId: RequestId;
  readonly dispatchEnvelope: ComposerDispatchHandler;
  /** null sends a standalone command without reading or clearing the draft. */
  readonly submittedDraft?: ConversationDraft | null | undefined;
  readonly activeRunPresent: boolean;
  readonly pausedQueue: {
    readonly isPaused: boolean;
    readonly pauseVersion: number;
    readonly heldCount: number;
  };
  readonly steered: boolean;
  readonly buildEnvelope: (context: {
    readonly currentDraft: ConversationDraft | undefined;
    readonly submittedDraft: ConversationDraft | undefined;
    readonly attachments: readonly UploadedComposerAttachment[];
  }) => ComposerSubmissionEnvelopeResult;
  readonly onPhaseChange?: ((state: ComposerSendState) => void) | undefined;
  readonly onDispositionRequired?:
    | ((prompt: ComposerSendDispositionPromptState) => void)
    | undefined;
  readonly onStalePauseVersion?: (() => void) | undefined;
}

export type ComposerSubmissionResult =
  | { readonly status: "dispatched"; readonly classification: ComposerSendReceiptClassification }
  | { readonly status: "disposition_required"; readonly prompt: ComposerSendDispositionPromptState }
  | { readonly status: "stale_pause_version" }
  | {
      readonly status: "error";
      readonly reason: string;
      readonly classification: SendError;
    }
  | { readonly status: "empty" }
  | { readonly status: "blocked" };

export async function executeComposerSubmission(
  input: ExecuteComposerSubmissionInput,
): Promise<ComposerSubmissionResult> {
  const { store, conversationId } = input;
  const origin = store.getSession();
  if (!store.canSend(input.environmentId)) return { status: "blocked" };
  const sendScope = getComposerSendScope(input.environmentId, conversationId);
  const phase = store.getComposerSendState(sendScope)?.phase;
  if (phase === "sending" || phase === "unknown") return { status: "blocked" };
  const fail = (reason: string) => {
    const classification: SendError = { kind: "error", accepted: false, reason };
    const state = { phase: "error", requestId: input.requestId, reason } as const;
    store.setComposerSendState(sendScope, state);
    input.onPhaseChange?.(state);
    return { status: "error", reason, classification } as const;
  };
  const currentDraft = store.getDraft(conversationId);
  if (input.submittedDraft != null && input.submittedDraft !== currentDraft) {
    return { status: "blocked" };
  }
  const submittedDraft =
    input.submittedDraft === null ? undefined : (input.submittedDraft ?? currentDraft);

  const attachments = resolveComposerAttachments(
    submittedDraft?.attachments ?? [],
    store.getDraftAttachmentUploads(),
    input.environmentId,
  );
  const built =
    attachments === null
      ? ({ kind: "error", reason: "attachment_upload_required" } as const)
      : input.buildEnvelope({ currentDraft, submittedDraft, attachments });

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

  // A client that cannot express the saved Room intent must never fall back to delivery.
  if (submittedDraft?.recordOnly || submittedDraft?.replyToMessageId) {
    const { command, payload } = built.envelope;
    if (
      command !== "room.sendMessage" ||
      (submittedDraft.recordOnly && payload.recordOnly !== true) ||
      (submittedDraft.replyToMessageId &&
        payload.replyToMessageId !== submittedDraft.replyToMessageId)
    )
      return { status: "blocked" };
  }

  const submission: FrozenComposerSubmission = {
    envelope: built.envelope,
    conversationId,
    submittedDraft,
    activeRunPresent: !submittedDraft?.recordOnly && input.activeRunPresent,
    pausedQueue: input.pausedQueue,
    heldQueueDisposition: built.heldQueueDisposition,
    steered: input.steered,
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

export function retryComposerSend(
  store: InteractionTargetStore,
  scope: string,
  dispatch: ComposerDispatchHandler,
): Promise<ComposerSendReceiptClassification> | null {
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
    const hasReceipt =
      isCommandReceiptValue(rawResult) || ("_tag" in rawResult && rawResult._tag === "Success");
    classification =
      hasReceipt && !extractCorrelatedCommandReceipt(rawResult, envelope)
        ? { kind: "unknown", accepted: false, requestId }
        : classifyComposerDispatchResult(rawResult, submission);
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
    const roomReceipt =
      envelope.command === "room.sendMessage" && rawResult !== undefined
        ? extractCorrelatedCommandReceipt(rawResult, envelope)
        : null;
    const roomMessage =
      roomReceipt?.command === "room.sendMessage" && roomReceipt.outcome.kind === "success"
        ? (roomReceipt.outcome.value as RoomSendMessageResult).message
        : undefined;
    // Do not derive a Room identity from a local draft or from a classification-only result.
    const acceptedRoomMessage =
      envelope.command === "room.sendMessage" &&
      roomMessage?.roomId === envelope.payload.roomId &&
      roomMessage.author.kind === "user" &&
      roomMessage.publicationStatus === "committed" &&
      roomMessage.messageId === classification.messageId
        ? roomMessage
        : undefined;
    store.setComposerSendState(
      scope,
      submittedDraft?.recordOnly
        ? { phase: "idle" }
        : compaction
          ? { phase: "accepted_running", requestId, compaction }
          : { phase: classification.kind, requestId },
      (envelope.command === "main.send" ||
        envelope.command === "fork.sendMessage" ||
        (envelope.command === "room.sendMessage" && acceptedRoomMessage !== undefined)) &&
        submittedDraft !== undefined &&
        !compaction &&
        classification.messageId !== undefined
        ? {
            requestId,
            messageId: classification.messageId,
            text: acceptedRoomMessage?.bodyText ?? envelope.payload.text,
            attachments: envelope.payload.attachments ?? [],
            ...(acceptedRoomMessage === undefined
              ? {}
              : {
                  roomId: acceptedRoomMessage.roomId,
                  ...(acceptedRoomMessage.replyToMessageId === null
                    ? {}
                    : {
                        replyToMessageId: acceptedRoomMessage.replyToMessageId,
                      }),
                }),
          }
        : undefined,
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

export type ComposerControlKind = "model" | "queue" | "stop";

export function getComposerControlScope(
  environmentId: EnvironmentId | null,
  conversationId: ConversationId | null,
  roomId: RoomId | null,
  botId: BotId | null,
  kind: ComposerControlKind,
) {
  return JSON.stringify([environmentId, conversationId, roomId, botId, kind]);
}

function controlTarget(
  envelope: CommandEnvelope,
): { kind: ComposerControlKind; botId: BotId; roomId: RoomId | null } | null {
  switch (envelope.command) {
    case "main.updateModel":
      return { kind: "model", botId: envelope.payload.botId, roomId: null };
    case "main.stopRun":
    case "main.resumeQueue":
    case "main.clearQueue":
      return {
        kind: envelope.command === "main.stopRun" ? "stop" : "queue",
        botId: envelope.payload.botId,
        roomId: null,
      };
    case "room.stopMemberRun":
    case "room.resumeMemberQueue":
    case "room.clearMemberQueue":
      return {
        kind: envelope.command === "room.stopMemberRun" ? "stop" : "queue",
        botId: envelope.payload.botId,
        roomId: envelope.payload.roomId,
      };
    default:
      return null;
  }
}

export async function executeComposerControl(input: {
  readonly store: InteractionTargetStore;
  readonly scope: string;
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly envelope: CommandEnvelope;
  readonly dispatch: ComposerDispatchHandler;
}) {
  const { store, scope, environmentId, conversationId, envelope, dispatch } = input;
  const session = store.getSession();
  const target = controlTarget(envelope);
  if (
    !store.canSend(environmentId) ||
    !target ||
    getComposerControlScope(
      environmentId,
      conversationId,
      target.roomId,
      target.botId,
      target.kind,
    ) !== scope
  )
    return;
  const current = store.getComposerSendState(scope);
  if (
    current?.phase === "sending" ||
    (current?.phase === "unknown" && current.submission.envelope !== envelope)
  )
    return;
  const { requestId } = envelope;
  const frozen = store.setFrozenSubmission(scope, {
    envelope,
    conversationId,
    submittedDraft: undefined,
    activeRunPresent: false,
    steered: false,
    heldQueueDisposition: undefined,
    pausedQueue: { isPaused: false, heldCount: 0, pauseVersion: 0 },
  });
  if (!frozen.ok) {
    if (current?.phase === "unknown")
      store.markFrozenSubmissionUnknown(scope, { retryBlockedReason: frozen.reason });
    else store.setComposerSendState(scope, { phase: "error", reason: frozen.reason, requestId });
    return;
  }
  const started = store.getComposerSendState(scope);
  if (store.getSession() !== session || started?.phase !== "sending" || !started.submission) return;
  let receipt: CommandReceipt | null = null;
  try {
    receipt = extractCorrelatedCommandReceipt(await dispatch(envelope), envelope);
  } catch {
    // Transport failure cannot determine whether the host committed the command.
  }
  if (store.getSession() !== session || store.getComposerSendState(scope) !== started) return;
  if (!receipt) {
    store.markFrozenSubmissionUnknown(scope);
  } else if (receipt.outcome.kind === "error") {
    const reason = receipt.outcome.error._tag;
    if (
      reason === "unknown_outcome" ||
      (current?.phase === "unknown" && !isPersistedBusinessRejectionReceipt(receipt))
    ) {
      store.markFrozenSubmissionUnknown(scope);
    } else store.setComposerSendState(scope, { phase: "error", reason, requestId });
  } else if (receipt.command === "main.updateModel" && receipt.outcome.kind === "success") {
    const { botId, version } = receipt.outcome.value;
    if (
      botId !== target.botId ||
      !store.setFrozenSubmission(scope, { ...started.submission, confirmedModelVersion: version })
        .ok
    ) {
      store.markFrozenSubmissionUnknown(scope);
    }
  } else store.setComposerSendState(scope, { phase: "idle" });
}
