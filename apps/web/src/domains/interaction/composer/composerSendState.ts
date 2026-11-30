import {
  makeMainSendEnvelope,
  makeMainUpdateModelEnvelope,
  makeSendForkMessageEnvelope,
  makeSendRoomMessageEnvelope,
  makeUpdateForkModelOverrideEnvelope,
} from "@exodus/client-runtime/conversation";
import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type {
  ChatAttachment,
  ComposerContextRecord,
  OrchestrationMessageContext,
} from "@exodus/contracts/content";
import type {
  ForkSendMessageResult,
  MainHeldQueueDisposition,
  MainSendResult,
  RoomMention,
  RoomSendMessageResult,
} from "@exodus/contracts/conversation";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import type {
  BindingId,
  BotId,
  ConversationId,
  PiModelSelection,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import { EntityVersion } from "@exodus/contracts/protocol/identity";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@exodus/shared/composerContextReferences";
import {
  replaceTextRange,
  serializeComposerFileLink,
  type ComposerTrigger,
} from "@exodus/shared/composerTrigger";
import * as Cause from "effect/Cause";

import {
  extractStructuredMentions,
  shouldSuppressSubmitForIme,
  type ImeKeyboardEventLike,
  type UnifiedMentionCandidate,
} from "../controls/composerMentions";
import { serializeBotMention } from "../editor/doc/botMention";
import { resolveSendDispositionGate } from "../queue/queueController";
import type { ConversationQueueState } from "../queue/queueTypes";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type {
  ConversationDraft,
  DraftAttachmentRef,
  SelectionReference,
} from "../target/interactionTargetTypes";
import { commitDictationTranscript } from "../voice/VoiceDictationControl";
import type {
  ComposerDispatchHandler,
  ComposerDispatchResult,
  ComposerSendDispositionPromptState,
  ComposerSendEnvelopeBuildInput,
  ComposerSendEnvelopeBuildResult,
  ComposerSendReceiptClassification,
  ComposerSendState,
  ComposerTargetBinding,
  RoomComposerTargetBinding,
} from "./composerTypes";

export function getComposerQueueScopeKey(scope: ConversationQueueState["scope"]): string {
  switch (scope.kind) {
    case "main":
      return `main:${scope.botId}`;
    case "fork":
      return `fork:${scope.forkConversationId}`;
    case "room_member":
      return `room:${scope.roomId}:member:${scope.botId}`;
  }
}

export function getComposerScopeKey(
  target: ComposerTargetBinding | null,
  queueScope?: ConversationQueueState["scope"],
): string {
  if (target === null) return "unbound";
  if (queueScope) return `${target.conversationId}:${getComposerQueueScopeKey(queueScope)}`;
  const targetPart =
    target.kind === "main"
      ? `main:${target.botId}`
      : target.kind === "fork"
        ? `fork:${target.forkConversationId}`
        : `room:${target.roomId}`;
  return `${target.conversationId}:${targetPart}`;
}

export function createDefaultQueueState(
  target: ComposerTargetBinding | null,
  resourceWait: PhysicalResourceWaitSummary | null = null,
): ConversationQueueState {
  const scope: ConversationQueueState["scope"] =
    target?.kind === "fork"
      ? { kind: "fork", forkConversationId: target.forkConversationId }
      : target?.kind === "room"
        ? {
            kind: "room_member",
            roomId: target.roomId,
            botId: target.recipientBotIds[0] ?? ("" as BotId),
          }
        : { kind: "main", botId: target?.botId ?? ("" as BotId) };

  return {
    scope,
    activeRun: null,
    queuedItems: [],
    pausedQueue: { isPaused: false, pauseVersion: 1, heldCount: 0 },
    resourceWait,
  };
}

function toChatAttachment(ref: DraftAttachmentRef): ChatAttachment {
  if (/^image\//i.test(ref.mimeType)) {
    return {
      type: "image",
      id: ref.id,
      name: ref.name,
      mimeType: ref.mimeType,
      sizeBytes: ref.sizeBytes,
    };
  }
  return {
    type: "file",
    id: ref.id,
    name: ref.name,
    mimeType: ref.mimeType,
    sizeBytes: Math.max(1, ref.sizeBytes),
  };
}

function selectionToContextRecord(selection: SelectionReference): ComposerContextRecord {
  const rangePart = selection.range
    ? `${selection.range.startLine ?? ""}-${selection.range.endLine ?? ""}`
    : "";
  const producerId = `${selection.resource.kind}:${selection.label}:${rangePart}`;
  return {
    version: 1,
    kind: "selection",
    contextId: toKindScopedComposerContextId("selection", producerId),
    label: sanitizeComposerContextLabel(selection.label, "selection"),
    payload: {
      resource: selection.resource,
      excerpt: selection.excerpt,
      ...(selection.range === undefined ? {} : { range: selection.range }),
    },
  };
}

function mergeComposerContexts(
  ...contexts: ReadonlyArray<OrchestrationMessageContext | undefined>
): OrchestrationMessageContext | undefined {
  const byId = new Map<string, ComposerContextRecord>();
  for (const context of contexts) {
    if (!context) continue;
    for (const record of context.records) {
      if (!byId.has(record.contextId)) byId.set(record.contextId, record);
    }
  }
  const records = [...byId.values()];
  return records.length > 0 ? { version: 1, records } : undefined;
}

function lookupBotLabel(
  botId: BotId,
  botLabelsById: ComposerSendEnvelopeBuildInput["botLabelsById"],
): string | undefined {
  if (!botLabelsById) return undefined;
  const raw =
    botLabelsById instanceof Map
      ? botLabelsById.get(botId)
      : (botLabelsById as Readonly<Record<string, string>>)[botId];
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function buildKnownBotIdSet(input: ComposerSendEnvelopeBuildInput): ReadonlySet<BotId | string> {
  const ids = new Set<BotId | string>(input.knownBotIds ?? []);
  if (input.target.kind === "main" || input.target.kind === "fork") {
    ids.add(input.target.botId);
  } else {
    for (const id of input.target.recipientBotIds) ids.add(id);
  }
  if (input.botLabelsById) {
    const keys =
      input.botLabelsById instanceof Map
        ? input.botLabelsById.keys()
        : Object.keys(input.botLabelsById);
    for (const key of keys) ids.add(key);
  }
  return ids;
}

function buildRoomSendMentions(
  target: RoomComposerTargetBinding,
  extracted: ReturnType<typeof extractStructuredMentions>,
  botLabelsById: ComposerSendEnvelopeBuildInput["botLabelsById"],
): readonly RoomMention[] {
  const mentions: RoomMention[] = [...extracted.roomMentions];
  const mentionedSet = new Set<BotId>(extracted.mentionedBotIds);
  for (const recipientBotId of target.recipientBotIds) {
    if (mentionedSet.has(recipientBotId)) continue;
    mentionedSet.add(recipientBotId);
    const label = lookupBotLabel(recipientBotId, botLabelsById);
    mentions.push({
      kind: "bot",
      botId: recipientBotId,
      ...(label === undefined ? {} : { label }),
    });
  }
  return mentions;
}

function buildRoomHeldQueueDispositions(
  target: RoomComposerTargetBinding,
  scope: ConversationQueueState["scope"],
  heldQueueDisposition: MainHeldQueueDisposition | undefined,
):
  | {
      readonly ok: true;
      readonly value:
        | readonly ({
            readonly botId: BotId;
            readonly bindingId: BindingId;
          } & MainHeldQueueDisposition)[]
        | undefined;
    }
  | { readonly ok: false; readonly reason: "missing_recipient_binding" } {
  if (heldQueueDisposition === undefined) return { ok: true, value: undefined };
  if (scope.kind !== "room_member") return { ok: false, reason: "missing_recipient_binding" };
  const binding = target.recipientBindings?.find((entry) => entry.botId === scope.botId);
  if (!binding) return { ok: false, reason: "missing_recipient_binding" };
  return {
    ok: true,
    value: [{ botId: scope.botId, bindingId: binding.bindingId, ...heldQueueDisposition }],
  };
}

function prepareSendPayload(input: ComposerSendEnvelopeBuildInput) {
  const attachments = (input.attachments ?? []).map(toChatAttachment);
  const selection = input.selection ?? null;
  const extracted = extractStructuredMentions(input.text, buildKnownBotIdSet(input));
  const selectionContext: OrchestrationMessageContext | undefined =
    selection === null ? undefined : { version: 1, records: [selectionToContextRecord(selection)] };
  const mergedContext = mergeComposerContexts(
    input.composerContext,
    extracted.messageContext,
    selectionContext,
  );
  const text =
    selection !== null && extracted.plainText.trim().length === 0 && attachments.length === 0
      ? selection.excerpt.trim() || selection.label
      : extracted.plainText;
  return { attachments, extracted, mergedContext, text };
}

export function buildComposerSendEnvelope(
  input: ComposerSendEnvelopeBuildInput,
):
  | ComposerSendEnvelopeBuildResult
  | { readonly kind: "error"; readonly reason: string; readonly scopeKey: string } {
  const hasAttachments = (input.attachments?.length ?? 0) > 0;
  if (input.text.trim().length === 0 && !hasAttachments && (input.selection ?? null) === null) {
    return { kind: "empty" };
  }

  const scopeKey = getComposerScopeKey(input.target, input.queueState.scope);
  // Check paused-queue disposition before constructing any dispatchable envelope.
  const gate = resolveSendDispositionGate(input.queueState.pausedQueue, input.chosenDisposition);
  if (gate.kind === "disposition_required") {
    return {
      kind: "disposition_required",
      pauseVersion: gate.pauseVersion,
      heldCount: gate.heldCount,
      scopeKey,
    };
  }
  if (gate.kind === "stale_pause_version") {
    return { kind: "stale_pause_version", scopeKey };
  }

  const heldQueueDisposition = gate.heldQueueDisposition;
  const roomDispositions =
    input.target.kind === "room"
      ? buildRoomHeldQueueDispositions(input.target, input.queueState.scope, heldQueueDisposition)
      : ({ ok: true, value: undefined } as const);
  if (!roomDispositions.ok) {
    return { kind: "error", reason: roomDispositions.reason, scopeKey };
  }

  const payload = prepareSendPayload(input);
  const envelope = buildTargetSendEnvelope(
    input,
    payload,
    heldQueueDisposition,
    roomDispositions.value,
  );
  return { kind: "ready", scopeKey, heldQueueDisposition, envelope };
}

function buildTargetSendEnvelope(
  input: ComposerSendEnvelopeBuildInput,
  payload: ReturnType<typeof prepareSendPayload>,
  heldQueueDisposition: MainHeldQueueDisposition | undefined,
  roomDispositions?: readonly ({
    readonly botId: BotId;
    readonly bindingId: BindingId;
  } & MainHeldQueueDisposition)[],
): CommandEnvelope {
  const { attachments, extracted, mergedContext, text } = payload;
  if (input.target.kind === "main") {
    return makeMainSendEnvelope({
      requestId: input.requestId,
      botId: input.target.botId,
      text,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(mergedContext !== undefined ? { composerContext: mergedContext } : {}),
      ...(heldQueueDisposition !== undefined ? { heldQueueDisposition } : {}),
      ...(input.target.expectedVersion !== undefined
        ? { expectedVersion: input.target.expectedVersion }
        : {}),
      ...(input.steerTargetRunId !== undefined ? { steerTargetRunId: input.steerTargetRunId } : {}),
    });
  }
  if (input.target.kind === "fork") {
    return makeSendForkMessageEnvelope({
      requestId: input.requestId,
      forkConversationId: input.target.forkConversationId,
      text,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(input.explicitSources !== undefined ? { explicitSources: input.explicitSources } : {}),
      ...(heldQueueDisposition !== undefined ? { heldQueueDisposition } : {}),
    });
  }
  const mentions = buildRoomSendMentions(input.target, extracted, input.botLabelsById);
  return makeSendRoomMessageEnvelope({
    requestId: input.requestId,
    roomId: input.target.roomId,
    text,
    ...(mentions.length > 0 ? { mentions } : {}),
    ...(input.replyToMessageId !== undefined ? { replyToMessageId: input.replyToMessageId } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(mergedContext !== undefined ? { composerContext: mergedContext } : {}),
    ...(roomDispositions !== undefined ? { heldQueueDispositions: roomDispositions } : {}),
  });
}

export function buildComposerModelUpdateEnvelope(
  target: ComposerTargetBinding | null,
  selection: PiModelSelection | null,
  requestId: RequestId,
): CommandEnvelope | null {
  if (target === null) return null;
  switch (target.kind) {
    case "main":
      if (selection === null) return null;
      return makeMainUpdateModelEnvelope({
        requestId,
        botId: target.botId,
        defaultModel: selection,
        expectedVersion:
          target.botVersion !== undefined ? target.botVersion : (target.expectedVersion ?? null),
      });
    case "fork":
      return makeUpdateForkModelOverrideEnvelope({
        requestId,
        forkConversationId: target.forkConversationId,
        modelOverride: selection,
        expectedVersion: target.expectedVersion ?? EntityVersion.make(1),
      });
    case "room":
      return null;
  }
}

export interface ClassifySendReceiptContext {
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
    return { kind: "error", accepted: false, reason: error._tag };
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

export function classifyComposerDispatchResult(
  result: ComposerDispatchResult,
  context?: ClassifySendReceiptContext,
): ComposerSendReceiptClassification {
  if (isClassificationValue(result)) return result;
  if (isCommandReceiptValue(result)) return classifyComposerSendReceipt(result, context);
  if (result._tag === "Success") return classifyComposerSendReceipt(result.value, context);

  const squashed = Cause.squash(result.cause) as Partial<CommandError> & { message?: string };
  if (squashed?._tag === "unknown_outcome") {
    return {
      kind: "unknown",
      accepted: false,
      ...(squashed.requestId === undefined ? {} : { requestId: squashed.requestId }),
    };
  }
  return {
    kind: "error",
    accepted: false,
    reason: typeof squashed?._tag === "string" ? squashed._tag : "transport_error",
    ...(typeof squashed?.message === "string" ? { message: squashed.message } : {}),
  };
}

export interface ExecuteComposerSendInput extends Omit<ComposerSendEnvelopeBuildInput, "text"> {
  readonly store: InteractionTargetStore;
  readonly dispatchEnvelope: ComposerDispatchHandler;
  readonly submittedDraft?: ConversationDraft | undefined;
  readonly text?: string | undefined;
  readonly onPhaseChange?: ((state: ComposerSendState) => void) | undefined;
  readonly onDispositionRequired?:
    | ((prompt: ComposerSendDispositionPromptState) => void)
    | undefined;
  readonly onStalePauseVersion?: (() => void) | undefined;
}

function extractTransportErrorMessage(error: unknown): string | undefined {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return undefined;
}

export function canDispatchComposerSend(input: {
  readonly target: ComposerTargetBinding | null;
  readonly hasDispatchHandler: boolean;
  readonly sendPhase: ComposerSendState["phase"];
  readonly disabled: boolean;
  readonly readOnlyReason: string | null;
  readonly hasChosenDisposition: boolean;
  readonly canSubmit: boolean;
  readonly inFlight?: boolean;
}): boolean {
  if (input.target === null || !input.hasDispatchHandler) return false;
  if (
    input.sendPhase === "sending" ||
    Boolean(input.inFlight) ||
    input.disabled ||
    Boolean(input.readOnlyReason)
  ) {
    return false;
  }
  return input.hasChosenDisposition || input.canSubmit;
}

export async function executeComposerSend(input: ExecuteComposerSendInput): Promise<
  | { readonly status: "dispatched"; readonly classification: ComposerSendReceiptClassification }
  | { readonly status: "disposition_required"; readonly prompt: ComposerSendDispositionPromptState }
  | { readonly status: "stale_pause_version" }
  | {
      readonly status: "error";
      readonly reason: string;
      readonly classification: Extract<
        ComposerSendReceiptClassification,
        { readonly kind: "error" }
      >;
    }
  | { readonly status: "empty" }
> {
  const submittedDraft = input.submittedDraft ?? input.store.getDraft(input.target.conversationId);
  const built = buildComposerSendEnvelope({
    target: input.target,
    requestId: input.requestId,
    text: input.text ?? submittedDraft?.text ?? "",
    attachments: input.attachments ?? submittedDraft?.attachments ?? [],
    selection:
      input.selection !== undefined ? input.selection : (submittedDraft?.selection ?? null),
    queueState: input.queueState,
    chosenDisposition: input.chosenDisposition,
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
  if (built.kind === "error") {
    const classification: Extract<ComposerSendReceiptClassification, { readonly kind: "error" }> = {
      kind: "error",
      accepted: false,
      reason: built.reason,
    };
    input.onPhaseChange?.({
      phase: "error",
      requestId: input.requestId,
      reason: built.reason,
    });
    return { status: "error", reason: built.reason, classification };
  }

  input.onPhaseChange?.({ phase: "sending", requestId: input.requestId });
  let classification: ComposerSendReceiptClassification;
  try {
    const dispatchResult = await input.dispatchEnvelope(built.envelope);
    classification = classifyComposerDispatchResult(dispatchResult, {
      activeRunPresent: input.queueState.activeRun !== null,
      pausedQueue: input.queueState.pausedQueue,
      heldQueueDisposition: built.heldQueueDisposition,
      steered: input.steerTargetRunId !== undefined,
    });
  } catch (error) {
    const message = extractTransportErrorMessage(error);
    classification = {
      kind: "error",
      accepted: false,
      reason: "transport_error",
      ...(message === undefined ? {} : { message }),
    };
  }

  if (classification.kind === "accepted_running" || classification.kind === "accepted_queued") {
    input.onPhaseChange?.({ phase: classification.kind, requestId: input.requestId });
    // Clear draft strictly on native acceptance, preserving newer edits made while in-flight.
    input.store.clearDraft(input.target.conversationId, submittedDraft);
  } else if (classification.kind === "unknown") {
    input.onPhaseChange?.({ phase: "unknown", requestId: input.requestId });
  } else {
    input.onPhaseChange?.({
      phase: "error",
      requestId: input.requestId,
      reason: classification.reason,
      ...(classification.message === undefined ? {} : { message: classification.message }),
    });
  }

  return { status: "dispatched", classification };
}

export function resolveComposerSubmitEligibility(input: {
  readonly target: ComposerTargetBinding | null;
  readonly draft: ConversationDraft | undefined;
  readonly sendPhase: ComposerSendState["phase"];
  readonly queueState: ConversationQueueState;
  readonly disabled?: boolean;
  readonly readOnlyReason?: string | null;
}) {
  const hasText = (input.draft?.text.trim().length ?? 0) > 0;
  const hasAttachments = (input.draft?.attachments.length ?? 0) > 0;
  const hasSelection = input.draft?.selection != null;
  const hasContent = hasText || hasAttachments || hasSelection;
  const isBlocked =
    Boolean(input.disabled) || Boolean(input.readOnlyReason) || input.target === null;
  const isSending = input.sendPhase === "sending";
  const hasActiveRun = input.queueState.activeRun !== null;

  return {
    hasContent,
    canSubmit: !isBlocked && !isSending && hasContent,
    showStopAsPrimary: !isBlocked && !isSending && hasActiveRun && !hasContent,
    showDedicatedStop: !isBlocked && hasActiveRun && (hasContent || isSending),
  };
}

export function insertComposerDraftTranscript(
  store: InteractionTargetStore,
  conversationId: ConversationId,
  rawTranscript: string | null | undefined,
): boolean {
  return commitDictationTranscript(rawTranscript, (transcript) => {
    const current = store.getDraft(conversationId)?.text ?? "";
    const separator = current.length === 0 || /\s$/.test(current) ? "" : " ";
    store.setDraftText(conversationId, `${current}${separator}${transcript}`);
  });
}

export function applyComposerMentionSelection(input: {
  readonly store: InteractionTargetStore;
  readonly conversationId: ConversationId;
  readonly text: string;
  readonly trigger: ComposerTrigger;
  readonly candidate: UnifiedMentionCandidate;
}): { readonly text: string; readonly cursor: number } {
  const token =
    input.candidate.kind === "bot"
      ? serializeBotMention({ botId: input.candidate.botId, label: input.candidate.name })
      : serializeComposerFileLink(input.candidate.path);
  const replaced = replaceTextRange(
    input.text,
    input.trigger.rangeStart,
    input.trigger.rangeEnd,
    `${token} `,
  );
  input.store.setDraftText(input.conversationId, replaced.text);
  return replaced;
}

export interface ComposerTextareaKeyDownInput {
  readonly event: ImeKeyboardEventLike & {
    readonly shiftKey?: boolean;
    readonly metaKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly preventDefault?: () => void;
  };
  readonly composing: boolean;
  readonly mentionOpen: boolean;
  readonly mentionCount: number;
  readonly highlightedIndex: number;
  readonly onMoveHighlight: (delta: -1 | 1) => void;
  readonly onSelectMention: (index: number) => void;
  readonly onCloseMentions: () => void;
  readonly onSubmit: () => void;
}

export function handleComposerTextareaKeyDown(input: ComposerTextareaKeyDownInput): boolean {
  if (shouldSuppressSubmitForIme(input.event, input.composing)) return false;

  if (input.mentionOpen && input.mentionCount > 0) {
    if (input.event.key === "ArrowDown") {
      input.event.preventDefault?.();
      input.onMoveHighlight(1);
      return true;
    }
    if (input.event.key === "ArrowUp") {
      input.event.preventDefault?.();
      input.onMoveHighlight(-1);
      return true;
    }
    if (input.event.key === "Escape") {
      input.event.preventDefault?.();
      input.onCloseMentions();
      return true;
    }
    if (input.event.key === "Enter" || input.event.key === "Tab") {
      input.event.preventDefault?.();
      input.onSelectMention(Math.max(0, Math.min(input.mentionCount - 1, input.highlightedIndex)));
      return true;
    }
  }

  if (input.event.key === "Enter" && !input.event.shiftKey) {
    input.event.preventDefault?.();
    input.onSubmit();
    return true;
  }

  return false;
}

export function formatSelectionChipLabel(selection: SelectionReference): string {
  const { startLine, endLine } = selection.range ?? {};
  if (startLine === undefined) return selection.label;
  if (endLine === undefined || endLine === startLine) return `${selection.label} L${startLine}`;
  return `${selection.label} L${startLine}-${endLine}`;
}

export function buildComposerScopeModelSelection(
  current: PiModelSelection | null,
  next: Partial<PiModelSelection>,
): PiModelSelection | null {
  const instanceId = next.instanceId ?? current?.instanceId;
  const model = next.model ?? current?.model;
  if (!instanceId || !model) return null;
  const effort = next.effort !== undefined ? next.effort : (current?.effort ?? null);
  return { instanceId, model, effort };
}

export function getKnownComposerBots(
  target: ComposerTargetBinding | null,
  mentionBots: ReadonlyArray<{ readonly botId: BotId; readonly name: string }>,
) {
  const labels = new Map<BotId, string>();
  for (const bot of mentionBots) {
    labels.set(bot.botId, bot.name);
  }
  if (target && (target.kind === "main" || target.kind === "fork") && !labels.has(target.botId)) {
    labels.set(target.botId, target.targetLabel);
  }
  return labels;
}
