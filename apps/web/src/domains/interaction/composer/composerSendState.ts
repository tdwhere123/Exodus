import { getComposerSendScope } from "@exodus/client-runtime/conversation/composer";
import type { ForkProjection, RoomMessage } from "@exodus/contracts/conversation";
import type {
  Bot,
  BotId,
  ConversationId,
  EnvironmentId,
  PiModelSelection,
} from "@exodus/contracts/protocol/identity";
import {
  isSlashCommand,
  replaceTextRange,
  serializeComposerFileLink,
  type ComposerTrigger,
} from "@exodus/shared/composerTrigger";

import { defaultSpaceStore } from "~/space/spaceStore";
import { requestComposerFocus } from "./placement/composerFocus";
import {
  shouldSuppressSubmitForIme,
  type ImeKeyboardEventLike,
  type UnifiedMentionCandidate,
} from "../controls/composerMentions";
import { serializeBotMention } from "../controls/botMention";
import { isQueueStateAuthoritative } from "../queue/queueController";
import type { ConversationQueueState } from "../queue/queueTypes";
import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "../target/interactionTargetStore";
import type { ConversationDraft, SelectionReference } from "../target/interactionTargetTypes";
import { commitDictationTranscript } from "../voice/VoiceDictationControl";
import {
  buildComposerModelUpdateEnvelope,
  buildComposerSendEnvelope,
  createDefaultQueueState,
  getComposerQueueScopeKey,
  getComposerScopeKey,
  mainDraftConflict,
} from "./composerEnvelope";
import {
  matchesRoomRecipientQueue,
  roomRecordConflict,
  roomDraftRecipients,
  resolveEffectiveRoomRecipients,
} from "./composerRoomRecipients";
export {
  roomDraftRecipients,
  roomProjectRecipients,
  roomRecordConflict,
  resolveEffectiveRoomRecipients,
  toggleRoomDraftRecipient,
} from "./composerRoomRecipients";
export { executeComposerSend } from "../send/composerSubmission";
import type {
  ComposerSendState,
  ComposerTargetBinding,
  ExodusComposerProps,
  RoomRecipientQueue,
} from "./composerTypes";

export {
  buildComposerModelUpdateEnvelope,
  buildComposerSendEnvelope,
  createDefaultQueueState,
  getComposerQueueScopeKey,
  getComposerScopeKey,
};

export function resolveComposerSteerTarget(
  target: ComposerTargetBinding,
  queue: ConversationQueueState,
  draft: ConversationDraft | undefined,
  behavior: ExodusComposerProps["followUpBehavior"],
) {
  // Only main.send can target a run. A held-queue choice and a steer are
  // mutually exclusive, and slash commands run in their own turn.
  if (behavior !== "steer" || target.kind !== "main" || queue.scope.kind !== "main") {
    return undefined;
  }
  if (
    draft?.mainTarget?.matterId !== undefined ||
    queue.scope.botId !== target.botId ||
    !isQueueStateAuthoritative(queue) ||
    queue.pausedQueue.isPaused
  ) {
    return undefined;
  }
  return queue.activeRun?.canSteer && draft && !isSlashCommand(draft)
    ? queue.activeRun.runId
    : undefined;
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
    input.sendPhase === "unknown" ||
    Boolean(input.inFlight) ||
    input.disabled ||
    Boolean(input.readOnlyReason)
  ) {
    return false;
  }
  return input.hasChosenDisposition || input.canSubmit;
}

export function resolveComposerSubmitEligibility(input: {
  readonly target: ComposerTargetBinding | null;
  readonly draft: ConversationDraft | undefined;
  readonly sendPhase: ComposerSendState["phase"];
  readonly queueState: ConversationQueueState;
  readonly roomRecipientQueues?: readonly RoomRecipientQueue[] | undefined;
  readonly attachmentsReady?: boolean;
  readonly modelBlocked?: boolean;
  readonly pendingRoomChoice?: boolean;
  readonly disabled?: boolean;
  readonly readOnlyReason?: string | null;
}) {
  const hasText = (input.draft?.text.trim().length ?? 0) > 0;
  const hasAttachments = (input.draft?.attachments.length ?? 0) > 0;
  const hasSelection = input.draft?.selection != null;
  const hasContent = hasText || hasAttachments || hasSelection;
  const loadStatus = input.queueState.loadState?.status;
  const isSending = input.sendPhase === "sending";
  const sendFrozen = isSending || input.sendPhase === "unknown";
  const hasActiveRun =
    (loadStatus === undefined || loadStatus === "ready") && input.queueState.activeRun !== null;

  const room = input.target?.kind === "room" ? input.target : null;
  const draft = input.draft;
  const roomRouting =
    room === null
      ? null
      : resolveEffectiveRoomRecipients(
          {
            ...room,
            explicitRecipientBotIds: draft
              ? roomDraftRecipients(draft)
              : room.explicitRecipientBotIds,
            roomRecipientSelectionInvalid:
              draft?.roomRecipientSelectionInvalid ?? room.roomRecipientSelectionInvalid,
          },
          draft?.text ?? "",
        );
  const recordOnly = room !== null && draft?.recordOnly === true;
  const recordConflict =
    recordOnly &&
    roomRouting !== null &&
    roomRecordConflict(roomRouting, hasAttachments, hasSelection, Boolean(input.pendingRoomChoice));
  const roomBlocked =
    room !== null &&
    roomRouting !== null &&
    (roomRouting.blockedReason !== null ||
      !matchesRoomRecipientQueue(room.roomId, roomRouting, input.queueState.scope));

  const threadBlocked =
    loadStatus === "loading" ||
    loadStatus === "error" ||
    loadStatus === "unbound" ||
    input.roomRecipientQueues?.some(({ queueState }) => {
      const status = queueState.loadState?.status;
      return status === "error" || status === "loading" || status === "unbound";
    }) === true;
  const isBlocked =
    Boolean(input.disabled) || Boolean(input.readOnlyReason) || input.target === null;

  return {
    ...(roomRouting ? { roomRouting, recordOnly, recordConflict } : {}),
    hasContent,
    canSubmit:
      !isBlocked &&
      !mainDraftConflict(input.target, draft) &&
      !(draft?.mainTarget?.matterId !== undefined && input.queueState.pausedQueue.isPaused) &&
      !input.modelBlocked &&
      (recordOnly ? !recordConflict : !threadBlocked && !roomBlocked) &&
      !sendFrozen &&
      hasContent &&
      (!hasAttachments || input.attachmentsReady === true),
    showStopAsPrimary: !isBlocked && !threadBlocked && !isSending && hasActiveRun && !hasContent,
    showDedicatedStop: !isBlocked && !threadBlocked && hasActiveRun && (hasContent || isSending),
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
  readonly sendShortcut?: ExodusComposerProps["sendShortcut"];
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

  const { event, sendShortcut = "enter" } = input;
  if (event.key !== "Enter" || event.shiftKey) return false;
  if (sendShortcut !== "enter" && !event.ctrlKey && !event.metaKey) return false;

  event.preventDefault?.();
  input.onSubmit();
  return true;
}

export function formatSelectionChipLabel(selection: SelectionReference): string {
  const { startLine, endLine } = selection.range ?? {};
  if (startLine === undefined) return selection.label;
  if (endLine === undefined || endLine === startLine) return `${selection.label} L${startLine}`;
  return `${selection.label} L${startLine}-${endLine}`;
}

export function isForkInteractionAvailable(fork: ForkProjection | null, bot: Bot | null) {
  return (
    bot?.lifecycle === "active" &&
    bot.deletionBarrierAt === null &&
    (fork?.status === "active" || fork?.status === "pending_native_fork")
  );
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

export function beginRoomReply(
  environmentId: EnvironmentId,
  conversationId: ConversationId,
  message: RoomMessage,
) {
  const store = defaultInteractionTargetStore;
  if (!store.canSend(environmentId) || message.author.kind !== "bot") return;
  const phase = store.getComposerSendState(
    getComposerSendScope(environmentId, conversationId),
  )?.phase;
  if (phase === "sending" || phase === "unknown") return;
  store.setDraftRoomReply(conversationId, {
    messageId: message.messageId,
    botId: message.author.botId,
  });
  requestComposerFocus(conversationId, defaultSpaceStore, store);
}
