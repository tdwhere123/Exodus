import {
  makeMainSendEnvelope,
  makeMainUpdateModelEnvelope,
  makeSendForkMessageEnvelope,
  makeSendRoomMessageEnvelope,
  makeUpdateForkModelOverrideEnvelope,
} from "@exodus/client-runtime/conversation";
import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import {
  isProviderSendTurnSupportedImageMimeType,
  type ChatAttachment,
  type ComposerContextRecord,
  type OrchestrationMessageContext,
} from "@exodus/contracts/content";
import {
  MessageId,
  type MainHeldQueueDisposition,
  type RoomMention,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type {
  BindingId,
  BotId,
  PiModelSelection,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@exodus/shared/composerContextReferences";

import { extractStructuredMentions } from "../controls/composerMentions";
import type { UploadedComposerAttachment } from "../controls/attachments/composerAttachments";
import { resolveRoomQueueGate, resolveThreadLoadSendBlocker } from "./queued-send/sendQueueGate";
import { resolveSendDispositionGate } from "../queue/queueController";
import type { ConversationQueueLoadState, ConversationQueueState } from "../queue/queueTypes";
import type { ConversationDraft, SelectionReference } from "../target/interactionTargetTypes";
import {
  matchesRoomRecipientQueue,
  roomRecordConflict,
  resolveEffectiveRoomRecipients,
  type EffectiveRoomRecipients,
} from "./composerRoomRecipients";
import type {
  ComposerSendEnvelopeBuildInput,
  ComposerSendEnvelopeBuildResult,
  ComposerTargetBinding,
} from "./composerTypes";

/** Only a literal writing draft may follow an explicit project switch.
 * A rich reference, selection, attachment, or separately chosen Matter remains
 * bound to its original target and must be confirmed by the person. */
export function canFollowProjectSwitch(
  draft: ConversationDraft | undefined,
  version: number | null | undefined,
) {
  if (
    !draft ||
    !draft.text.trim() ||
    draft.attachments.length ||
    draft.selection ||
    draft.replyToMessageId ||
    draft.replyBotId ||
    draft.mainTarget?.matterId !== undefined ||
    draft.mainTarget?.expectedVersion !== version
  )
    return false;
  // Rich editor snapshots can include resource links, inline mentions, and
  // attachments even when the serialized text looks ordinary.
  const plain = (node: unknown): boolean => {
    if (typeof node !== "object" || node === null) return false;
    const n = node as Record<string, unknown>;
    if (n.attrs !== undefined || n.marks !== undefined) return false;
    if (n.type === "text") return typeof n.text === "string";
    if (n.type === "hardBreak") return true;
    return (
      (n.type === "doc" || n.type === "paragraph") &&
      (n.content === undefined || (Array.isArray(n.content) && n.content.every(plain)))
    );
  };
  return draft.richDoc === undefined || plain(draft.richDoc);
}

export function mainDraftConflict(
  target: ComposerTargetBinding | null,
  draft: ConversationDraft | undefined,
) {
  return (
    target?.kind === "main" &&
    draft !== undefined &&
    (draft.mainTarget !== undefined || target.currentMatterId !== undefined) &&
    draft.mainTarget?.expectedVersion !== target.expectedVersion
  );
}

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
  loadState?: ConversationQueueLoadState,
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

  const resolvedLoadState = loadState ?? (target === null ? { status: "unbound" } : undefined);
  return {
    scope,
    ...(resolvedLoadState === undefined ? {} : { loadState: resolvedLoadState }),
    activeRun: null,
    queuedItems: [],
    pausedQueue: { isPaused: false, pauseVersion: 1, heldCount: 0 },
    resourceWait,
  };
}

function toChatAttachment({
  attachmentId,
  name,
  mimeType,
  sizeBytes,
}: UploadedComposerAttachment): ChatAttachment {
  return {
    type: isProviderSendTurnSupportedImageMimeType(mimeType) ? "image" : "file",
    id: attachmentId,
    name,
    mimeType,
    sizeBytes,
  };
}

function selectionToContextRecord(selection: SelectionReference): ComposerContextRecord {
  const rangePart = selection.range
    ? `${selection.range.startLine ?? ""}-${selection.range.endLine ?? ""}`
    : "";
  const sourceKey =
    selection.resource.kind === "conversation" && selection.messageAnchor
      ? `${selection.resource.conversationId}:${selection.messageAnchor}`
      : selection.label;
  const producerId = `${selection.resource.kind}:${sourceKey}:${rangePart}`;
  return {
    version: 1,
    kind: "selection",
    contextId: toKindScopedComposerContextId("selection", producerId),
    label: sanitizeComposerContextLabel(selection.label, "selection"),
    payload: {
      resource: selection.resource,
      excerpt: selection.excerpt,
      ...(selection.resource.kind === "conversation" && selection.messageAnchor
        ? { messageAnchor: selection.messageAnchor }
        : {}),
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
  routing: EffectiveRoomRecipients,
  input: ComposerSendEnvelopeBuildInput,
): readonly RoomMention[] {
  // The server routes to the Coordinator when there are no explicit Bot mentions.
  const remaining = new Set<BotId>(
    routing.explicitBotIds.length > 0 ? routing.recipientBotIds : [],
  );
  const mentions: RoomMention[] = [];
  for (const mention of routing.extracted.roomMentions) {
    if (mention.kind === "resource") {
      mentions.push(mention);
      continue;
    }
    if (remaining.delete(mention.botId)) {
      mentions.push(mention);
    }
  }
  for (const recipientBotId of remaining) {
    const label = lookupBotLabel(recipientBotId, input.botLabelsById);
    mentions.push({
      kind: "bot",
      botId: recipientBotId,
      ...(label === undefined ? {} : { label }),
    });
  }
  const selection = input.selection;
  if (
    input.target.kind === "room" &&
    selection?.resource.kind === "conversation" &&
    selection.resource.conversationId === input.target.conversationId &&
    selection.messageAnchor
  ) {
    mentions.push({
      kind: "resource",
      resourceKind: "source",
      messageRef: {
        roomId: input.target.roomId,
        messageId: MessageId.make(selection.messageAnchor),
      },
      label: selection.label,
    });
  }
  return mentions;
}

function prepareSendPayload(
  input: ComposerSendEnvelopeBuildInput,
  roomRouting: EffectiveRoomRecipients | null,
) {
  const attachments = (input.attachments ?? []).map(toChatAttachment);
  const selection = input.selection ?? null;
  const extracted =
    roomRouting?.extracted ?? extractStructuredMentions(input.text, buildKnownBotIdSet(input));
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
  // Page metadata is quoted only after recipient and mention resolution.
  const references =
    input.attachments?.flatMap(({ previewLabel }, index) =>
      previewLabel ? [`[Preview attachment ${index + 1}: ${JSON.stringify(previewLabel)}]`] : [],
    ) ?? [];
  return {
    attachments,
    mergedContext,
    text: references.length ? [text, ...references].filter(Boolean).join("\n") : text,
  };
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
  if (
    input.fileTaskReview &&
    (input.target.kind !== "main" ||
      input.target.projectId === null ||
      input.target.expectedVersion == null ||
      input.matterId !== undefined ||
      hasAttachments ||
      input.selection ||
      input.composerContext !== undefined ||
      input.explicitSources?.length ||
      input.steerTargetRunId !== undefined ||
      input.replyToMessageId ||
      input.chosenDisposition ||
      input.queueState.activeRun ||
      input.queueState.pausedQueue.isPaused ||
      input.queueState.queuedItems.length)
  )
    return { kind: "error", reason: "target_invalidated", scopeKey };
  const roomRouting =
    input.target.kind === "room" ? resolveEffectiveRoomRecipients(input.target, input.text) : null;

  if (input.recordOnly && input.target.kind === "room" && roomRouting) {
    if (
      roomRecordConflict(
        roomRouting,
        hasAttachments,
        input.selection != null || input.composerContext !== undefined,
        input.chosenDisposition !== undefined || Boolean(input.roomRecipientChoices?.length),
      )
    )
      return { kind: "error", reason: "record_only_conflict", scopeKey };
    // History has no member binding, pause disposition or coordinator prerequisite.
    return {
      kind: "ready",
      scopeKey,
      heldQueueDisposition: undefined,
      envelope: makeSendRoomMessageEnvelope({
        requestId: input.requestId,
        roomId: input.target.roomId,
        recordOnly: true,
        text: input.text,
        ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
      }),
    };
  }

  if (roomRouting?.blockedReason != null) {
    return {
      kind: "error",
      reason: roomRouting.blockedReason,
      scopeKey,
    };
  }

  if (
    input.target.kind === "room" &&
    roomRouting !== null &&
    !matchesRoomRecipientQueue(input.target.roomId, roomRouting, input.queueState.scope)
  ) {
    return { kind: "error", reason: "room_recipient_queue_changed", scopeKey };
  }
  const loadBlocker = resolveThreadLoadSendBlocker(input.queueState.loadState);
  if (loadBlocker !== null) {
    return { kind: "error", reason: loadBlocker, scopeKey };
  }

  const room =
    input.target.kind === "room" && roomRouting !== null
      ? resolveRoomQueueGate(input.target, roomRouting.recipientBotIds, input)
      : null;
  const gate =
    room ?? resolveSendDispositionGate(input.queueState.pausedQueue, input.chosenDisposition);
  if (gate.kind !== "ready") return { ...gate, scopeKey };
  const heldQueueDisposition = gate.heldQueueDisposition;

  const envelope = buildTargetSendEnvelope(
    input,
    prepareSendPayload(input, roomRouting),
    roomRouting === null ? [] : buildRoomSendMentions(roomRouting, input),
    heldQueueDisposition,
    room?.kind === "ready" ? room.dispositions : undefined,
  );
  return { kind: "ready", scopeKey, heldQueueDisposition, envelope };
}

function buildTargetSendEnvelope(
  input: ComposerSendEnvelopeBuildInput,
  payload: ReturnType<typeof prepareSendPayload>,
  mentions: readonly RoomMention[],
  heldQueueDisposition: MainHeldQueueDisposition | undefined,
  roomDispositions?: readonly ({
    readonly botId: BotId;
    readonly bindingId: BindingId;
  } & MainHeldQueueDisposition)[],
): CommandEnvelope {
  const { attachments, mergedContext, text } = payload;
  if (input.target.kind === "main") {
    return makeMainSendEnvelope({
      ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
      requestId: input.requestId,
      ...(input.fileTaskReview ? { fileTaskReview: true as const } : {}),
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
      ...(mergedContext !== undefined ? { composerContext: mergedContext } : {}),
      ...(input.explicitSources !== undefined ? { explicitSources: input.explicitSources } : {}),
      ...(heldQueueDisposition !== undefined ? { heldQueueDisposition } : {}),
    });
  }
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
      if (target.expectedVersion == null || target.canUpdateModelOverride === false) return null;
      return makeUpdateForkModelOverrideEnvelope({
        requestId,
        forkConversationId: target.forkConversationId,
        modelOverride: selection,
        expectedVersion: target.expectedVersion,
      });
    case "room":
      return null;
  }
}
