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
import type { MainHeldQueueDisposition, RoomMention } from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  EntityVersion,
  type BindingId,
  type BotId,
  type PiModelSelection,
  type RequestId,
} from "@exodus/contracts/protocol/identity";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@exodus/shared/composerContextReferences";

import { extractStructuredMentions } from "../controls/composerMentions";
import type { UploadedComposerAttachment } from "../controls/attachments/composerAttachments";
import { resolveSendDispositionGate } from "../queue/queueController";
import type { ConversationQueueLoadState, ConversationQueueState } from "../queue/queueTypes";
import type { SelectionReference } from "../target/interactionTargetTypes";
import {
  matchesRoomRecipientQueue,
  resolveEffectiveRoomRecipients,
  type EffectiveRoomRecipients,
} from "./composerRoomRecipients";
import type {
  ComposerSendEnvelopeBuildInput,
  ComposerSendEnvelopeBuildResult,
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
  botLabelsById: ComposerSendEnvelopeBuildInput["botLabelsById"],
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
  return { attachments, mergedContext, text };
}

function resolveThreadLoadSendBlocker(
  loadState: ConversationQueueLoadState | undefined,
): string | null {
  if (loadState === undefined || loadState.status === "ready" || loadState.status === "no_thread") {
    return null;
  }
  switch (loadState.status) {
    case "loading":
      return "thread_loading";
    case "error":
      return "thread_unavailable";
    case "unbound":
      return "target_unbound";
  }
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
  const roomRouting =
    input.target.kind === "room" ? resolveEffectiveRoomRecipients(input.target, input.text) : null;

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

  const envelope = buildTargetSendEnvelope(
    input,
    prepareSendPayload(input, roomRouting),
    roomRouting === null ? [] : buildRoomSendMentions(roomRouting, input.botLabelsById),
    heldQueueDisposition,
    roomDispositions.value,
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
