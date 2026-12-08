import { RequestId, type PiModelSelection } from "@exodus/contracts/protocol/identity";
import { detectComposerTrigger } from "@exodus/shared/composerTrigger";
import { useGT } from "gt-react";
import { useId, useRef, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { ComposerPromptEditorTiptap } from "../editor/ComposerPromptEditorTiptap";
import type { ComposerPromptEditorHandle } from "../editor/composerPromptEditorTypes";
import { collapseExpandedComposerCursor } from "../editor/composer-logic";
import { ComposerDraftChips } from "../controls/attachments/ComposerDraftChips";
import {
  buildComposerQueueBannerItems,
  useComposerQueueController,
} from "../queue/ComposerQueueSection";
import { isQueueStateAuthoritative, stopActiveRun } from "../queue/queueController";
import type { QueuedSendDisposition } from "../queue/queueTypes";
import { ComposerSendRecovery } from "../send/ComposerSendRecovery";
import {
  executeComposerSend,
  getComposerSendScope,
  retryComposerSend,
} from "../send/composerSubmission";
import { defaultInteractionTargetStore } from "../target/interactionTargetStore";
import type { ConversationDraft } from "../target/interactionTargetTypes";
import { ComposerMentionPopover, ComposerTargetStrip, SendStatusPill } from "./ComposerControls";
import { ComposerFooter } from "./ComposerFooter";
import {
  extractClipboardImageFiles,
  extractDroppedFiles,
  resolveComposerAttachments,
  stageComposerFiles,
  uploadComposerDraftAttachment,
} from "../controls/attachments/composerAttachments";
import {
  buildComposerModelUpdateEnvelope,
  canDispatchComposerSend,
  createDefaultQueueState,
  getComposerScopeKey,
  getKnownComposerBots,
  handleComposerTextareaKeyDown,
  resolveComposerSubmitEligibility,
} from "./composerSendState";
import { applyComposerTriggerSelection, buildComposerTriggerCandidates } from "./composerTriggers";
import { RoomPausedSend } from "./queued-send/RoomPausedSend";
import type {
  ComposerSendDispositionPromptState,
  ExodusComposerProps,
  RoomRecipientChoice,
} from "./composerTypes";
import "./composer.css";

const EMPTY_SERVER_DRAFT: ConversationDraft | undefined = undefined;
const IDLE_SEND_STATE = { phase: "idle" } as const;
let fallbackRequestCounter = 0;

function createFallbackRequestId(): RequestId {
  fallbackRequestCounter += 1;
  return RequestId.make(`composer-${fallbackRequestCounter}`);
}

export function ExodusComposer({
  target,
  environmentId,
  attachmentUploadTarget,
  store = defaultInteractionTargetStore,
  queueState: queueStateProp,
  roomRecipientQueues,
  resourceWait = null,
  modelSummary,
  effortDisplay,
  modelFavorites,
  onToggleModelFavorite,
  onManageModels,
  onCursorOffsetChange,
  modelPickerSlot,
  topSlot,
  extraBanners = [],
  leftToolbarSlot,
  mentionBots = [],
  mentionPaths = [],
  slashCommands,
  skills,
  pullRequests,
  voiceControl,
  openQuestionCount = 0,
  showTargetStrip: showTargetStripProp,
  queueBusy = false,
  queueFailure,
  pendingQueuedRunIds,
  queuedItemFailures,
  disabled = false,
  readOnlyReason = null,
  placeholder,
  initialSendState,
  initialDispositionPrompt = null,
  onDispatchEnvelope,
  onDispatchQueueAction,
  onAttachFiles,
  onFilesSelected,
  onSelectMentionFile,
  onSendAccepted,
  onUpdateModel,
  createRequestId = createFallbackRequestId,
  className,
}: ExodusComposerProps) {
  const gt = useGT();
  const inputId = useId();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const roomEditorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const focusInput = () =>
    target?.kind === "room"
      ? roomEditorRef.current?.focus()
      : textareaRef.current?.focus({ preventScroll: true });
  const effectiveQueueState = queueStateProp ?? createDefaultQueueState(target, resourceWait);
  const queueAuthoritative = isQueueStateAuthoritative(effectiveQueueState);
  const scopeKey = getComposerScopeKey(target, effectiveQueueState.scope);
  const conversationId = target?.conversationId ?? null;

  const draft = useSyncExternalStore(
    store.subscribe,
    () => (conversationId === null ? EMPTY_SERVER_DRAFT : store.getDraft(conversationId)),
    () => (conversationId === null ? EMPTY_SERVER_DRAFT : store.getDraft(conversationId)),
  );
  const text = draft?.text ?? "";

  const sendScope = getComposerSendScope(environmentId, conversationId);
  const readSendState = () =>
    store.getComposerSendState(sendScope) ?? initialSendState ?? IDLE_SEND_STATE;
  const sendState = useSyncExternalStore(store.subscribe, readSendState, readSendState);
  const sendUncertain = sendState.phase === "unknown";

  const [dispositionPrompt, setDispositionPrompt] =
    useState<ComposerSendDispositionPromptState | null>(initialDispositionPrompt);
  const pausedRoomRecipients =
    roomRecipientQueues?.filter(({ queueState }) => queueState.pausedQueue.isPaused) ?? [];
  const roomQueueKey = JSON.stringify([
    environmentId,
    conversationId,
    roomRecipientQueues?.map(({ botId, bindingId, queueState }) => [
      botId,
      bindingId,
      queueState.threadId,
      queueState.loadState?.status,
      queueState.pausedQueue.isPaused,
      queueState.pausedQueue.pauseVersion,
      queueState.pausedQueue.heldCount,
    ]),
  ]);
  const [roomPrompt, setRoomPrompt] = useState<{
    key: string;
    draft: ConversationDraft | undefined;
  } | null>(null);
  const roomPromptActive =
    roomPrompt !== null &&
    roomPrompt.key === roomQueueKey &&
    roomPrompt.draft === draft &&
    !sendUncertain &&
    sendState.phase !== "sending" &&
    !disabled &&
    !readOnlyReason &&
    pausedRoomRecipients.length > 0;
  const activeDispositionPrompt =
    dispositionPrompt !== null &&
    dispositionPrompt.scopeKey === scopeKey &&
    dispositionPrompt.submittedDraft === draft &&
    !sendUncertain &&
    queueAuthoritative &&
    effectiveQueueState.pausedQueue.isPaused
      ? dispositionPrompt
      : null;

  const uploads = useSyncExternalStore(
    store.subscribe,
    store.getDraftAttachmentUploads,
    store.getDraftAttachmentUploads,
  );
  const [dragActive, setDragActive] = useState(false);
  const [composing, setComposing] = useState(false);
  const [cursorState, setCursorState] = useState<{
    readonly conversationId: string;
    readonly offset: number;
  } | null>(null);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [highlightedMentionIndex, setHighlightedMentionIndex] = useState(0);

  const stoppableRun = queueAuthoritative && target !== null ? effectiveQueueState.activeRun : null;
  const queueCtrl = useComposerQueueController({
    scopeKey,
    stopScopeKey:
      stoppableRun === null
        ? null
        : JSON.stringify([
            environmentId,
            scopeKey,
            effectiveQueueState.threadId,
            stoppableRun.runId,
            stoppableRun.attemptVersion,
          ]),
    queueBusy,
    queueFailure,
    pendingQueuedRunIds,
    queuedItemFailures,
    onDispatchEnvelope,
    onDispatchQueueAction,
  });

  const activeCursor =
    conversationId !== null && cursorState?.conversationId === conversationId
      ? Math.min(cursorState.offset, text.length)
      : text.length;
  const activeTrigger =
    conversationId !== null && text.length > 0 ? detectComposerTrigger(text, activeCursor) : null;
  const triggerKey =
    activeTrigger !== null && conversationId !== null
      ? `${conversationId}:${activeTrigger.kind}:${activeTrigger.rangeStart}`
      : null;
  const triggerCandidates = buildComposerTriggerCandidates({
    trigger: activeTrigger,
    bots: mentionBots,
    activeRoomMemberBotIds: target?.kind === "room" ? target.activeMemberBotIds : undefined,
    paths: mentionPaths,
    projectId: target?.projectId ?? null,
    slashCommands,
    skills,
    pullRequests,
  });
  const mentionOpen =
    activeTrigger !== null &&
    triggerKey !== dismissedTriggerKey &&
    triggerCandidates.length > 0 &&
    !disabled &&
    !readOnlyReason &&
    !sendUncertain;

  const knownBots = getKnownComposerBots(target, mentionBots);
  const eligibility = resolveComposerSubmitEligibility({
    target,
    draft,
    sendPhase: sendState.phase,
    queueState: effectiveQueueState,
    roomRecipientQueues,
    attachmentsReady:
      resolveComposerAttachments(draft?.attachments ?? [], uploads, environmentId) !== null,
    disabled,
    readOnlyReason,
  });

  const stageFiles = (files: readonly File[]) => {
    if (files.length === 0 || conversationId === null) return;
    void stageComposerFiles({ files, conversationId, store, uploadTarget: attachmentUploadTarget });
  };

  const handleSend = (
    chosenDisposition?: QueuedSendDisposition,
    roomChoices?: readonly RoomRecipientChoice[],
  ) => {
    if (target === null || !onDispatchEnvelope) return;
    const liveDraft = store.getDraft(target.conversationId);
    if (
      !canDispatchComposerSend({
        target,
        hasDispatchHandler: Boolean(onDispatchEnvelope),
        sendPhase: readSendState().phase,
        disabled,
        readOnlyReason,
        hasChosenDisposition: chosenDisposition !== undefined,
        canSubmit: eligibility.canSubmit,
      }) ||
      (chosenDisposition !== undefined &&
        (dispositionPrompt === null ||
          dispositionPrompt.scopeKey !== scopeKey ||
          dispositionPrompt.submittedDraft !== liveDraft ||
          sendUncertain ||
          !queueAuthoritative ||
          !effectiveQueueState.pausedQueue.isPaused))
    ) {
      return;
    }

    if (roomChoices !== undefined && (!roomPromptActive || roomPrompt?.draft !== liveDraft)) return;
    if (pausedRoomRecipients.length > 0 && roomChoices === undefined) {
      setRoomPrompt({ key: roomQueueKey, draft: liveDraft });
      return;
    }
    const requestId = createRequestId();
    void executeComposerSend({
      target,
      store,
      environmentId,
      requestId,
      submittedDraft: liveDraft,
      queueState: effectiveQueueState,
      roomRecipientQueues,
      roomRecipientChoices: roomChoices,
      ...(chosenDisposition === undefined ? {} : { chosenDisposition }),
      knownBotIds: [...knownBots.keys()],
      botLabelsById: knownBots,
      dispatchEnvelope: onDispatchEnvelope,
      onDispositionRequired: (prompt) => setDispositionPrompt(prompt),
      onStalePauseVersion: () =>
        store.setComposerSendState(sendScope, {
          phase: "error",
          requestId,
          reason: "stale_pause_version",
        }),
    }).then((outcome) => {
      if (outcome.status === "dispatched" && outcome.classification.accepted) {
        setDispositionPrompt(null);
        setRoomPrompt(null);
        onSendAccepted?.();
      }
    });
  };

  // Typing changes the submission closure, not the footer. Use the current
  // committed draft/guards without retargeting a click from an older footer.
  const sendFromFooter = useStableCallback((originTarget: typeof target, originScope: string) => {
    if (originTarget === target && originScope === sendScope) handleSend();
  });

  const handleSelectMention = (index: number) => {
    if (conversationId === null || activeTrigger === null) return;
    const candidate = triggerCandidates[index];
    if (!candidate) return;
    const updated = applyComposerTriggerSelection({
      store,
      conversationId,
      text,
      trigger: activeTrigger,
      candidate,
    });
    setCursorState({ conversationId, offset: updated.cursor });
    onCursorOffsetChange?.(updated.cursor);
    setHighlightedMentionIndex(0);
    if (dispositionPrompt !== null) setDispositionPrompt(null);
    if (candidate.kind === "file") onSelectMentionFile?.(candidate);
    focusInput();
  };

  const handleModelSelection = (nextSelection: PiModelSelection) => {
    if (target === null) return;
    const envelope = buildComposerModelUpdateEnvelope(target, nextSelection, createRequestId());
    if (onUpdateModel) {
      void onUpdateModel(nextSelection, envelope);
      return;
    }
    if (envelope !== null && onDispatchEnvelope) void onDispatchEnvelope(envelope);
  };

  const handleNativeFilesSelected = (files: FileList | null) => {
    if (!files || files.length === 0 || conversationId === null) return;
    if (onFilesSelected) {
      onFilesSelected(files);
      return;
    }
    stageFiles(Array.from(files));
  };

  const resolvedPlaceholder =
    placeholder ??
    (target === null
      ? gt("Choose a Bot or Room to start")
      : queueAuthoritative && effectiveQueueState.activeRun !== null
        ? gt("Send to queue or steer…")
        : gt("Ask or describe what you want…"));

  const isInputDisabled = disabled || Boolean(readOnlyReason) || target === null || sendUncertain;
  const showTargetStrip = showTargetStripProp ?? target?.kind !== "main";
  // A send receipt is historical; the current binding's queue decides whether it is still queued.
  const displayedSendState =
    sendState.phase === "accepted_queued" &&
    (!queueAuthoritative ||
      !effectiveQueueState.queuedItems.some((item) => item.status === "queued"))
      ? IDLE_SEND_STATE
      : sendState;
  const showInlineStatus =
    !showTargetStrip &&
    displayedSendState.phase !== "idle" &&
    displayedSendState.phase !== "accepted_running";
  const queueBanners = buildComposerQueueBannerItems({
    queueState: effectiveQueueState,
    queueAuthoritative,
    inFlight: queueCtrl.inFlight || sendState.phase === "sending",
    queueFailure: queueCtrl.queueFailure,
    stopFeedback: queueCtrl.stopFeedback,
    pendingRunIds: queueCtrl.pendingRunIds,
    itemFailures: queueCtrl.itemFailures,
    openQuestionCount,
    activeDispositionPrompt,
    createRequestId,
    onDispatchAction: queueCtrl.dispatchAction,
    onDisposition: (choice) => handleSend(choice),
    onCancelDisposition: () => setDispositionPrompt(null),
  });
  const stackedBanners = [
    ...extraBanners,
    ...queueBanners.filter((item) => !(roomRecipientQueues && item.id === "composer-queue-paused")),
    ...(pausedRoomRecipients.length > 0
      ? [
          {
            id: "composer-room-paused-choices",
            content: roomPromptActive ? (
              <RoomPausedSend
                key={roomQueueKey}
                queues={pausedRoomRecipients}
                botLabel={(botId) => knownBots.get(botId) ?? botId}
                onSubmit={(choices) => handleSend(undefined, choices)}
                onCancel={() => {
                  setRoomPrompt(null);
                  focusInput();
                }}
              />
            ) : (
              <ComposerBanner.Attachment>
                <ComposerBanner.Root variant="warning">
                  <ComposerBanner.Content role="status">
                    {pausedRoomRecipients
                      .map(
                        ({ botId, queueState }) =>
                          (knownBots.get(botId) ?? botId) +
                          " · " +
                          gt("Stopped · {count} queued paused", {
                            count: queueState.pausedQueue.heldCount,
                          }),
                      )
                      .join("； ")}
                  </ComposerBanner.Content>
                </ComposerBanner.Root>
              </ComposerBanner.Attachment>
            ),
          },
        ]
      : []),
  ];

  return (
    <ComposerSurface.Shell {...(className === undefined ? {} : { className })}>
      <div
        data-slot="exodus-composer"
        data-target-kind={target?.kind ?? "none"}
        data-thread-status={effectiveQueueState.loadState?.status ?? "ready"}
        data-drag-active={dragActive ? "true" : undefined}
        onDragOver={(event) => {
          if (isInputDisabled || !event.dataTransfer?.types.includes("Files")) return;
          event.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(event) => {
          setDragActive(false);
          if (isInputDisabled) return;
          const dropped = extractDroppedFiles(event.dataTransfer);
          if (dropped.length === 0) return;
          event.preventDefault();
          stageFiles(dropped);
        }}
      >
        {topSlot == null ? null : <div inert={sendUncertain}>{topSlot}</div>}
        <ComposerBanner.Stack items={stackedBanners} />

        <ComposerSurface.Host ref={hostRef}>
          <ComposerSurface.Main>
            {showTargetStrip ? (
              <ComposerTargetStrip target={target} sendState={displayedSendState} />
            ) : showInlineStatus ? (
              <div data-slot="composer-inline-status">
                <SendStatusPill state={displayedSendState} />
              </div>
            ) : null}
            {sendUncertain && (
              <ComposerSendRecovery
                onRetry={
                  disabled || readOnlyReason || !onDispatchEnvelope
                    ? undefined
                    : () => {
                        void retryComposerSend(store, sendScope, onDispatchEnvelope)?.then(
                          (result) => {
                            if (result.accepted) onSendAccepted?.();
                          },
                        );
                      }
                }
                onDismiss={() => {
                  if (readSendState().phase === "unknown")
                    store.setComposerSendState(sendScope, IDLE_SEND_STATE);
                }}
              />
            )}
            <ComposerDraftChips
              key={conversationId}
              onResumeWriting={focusInput}
              draft={draft}
              uploads={uploads}
              environmentId={environmentId}
              store={store}
              disabled={isInputDisabled || sendState.phase === "sending"}
              onRetryAttachment={
                conversationId === null || attachmentUploadTarget === undefined
                  ? undefined
                  : (id) =>
                      void uploadComposerDraftAttachment(
                        { conversationId, store, uploadTarget: attachmentUploadTarget },
                        id,
                      )
              }
            />

            {target?.kind === "room" ? (
              <ComposerPromptEditorTiptap
                editorRef={roomEditorRef}
                draftKey={conversationId ?? ""}
                value={text}
                cursor={collapseExpandedComposerCursor(text, activeCursor)}
                richTextEnabled={false}
                skills={[]}
                disabled={isInputDisabled || Boolean(readOnlyReason)}
                ariaLabel={gt("Message composer")}
                placeholder={resolvedPlaceholder}
                className="min-h-18 max-h-72 overflow-y-auto outline-none"
                onPaste={(event) => {
                  if (isInputDisabled || readOnlyReason) return;
                  const pastedImages = extractClipboardImageFiles(event.clipboardData);
                  if (pastedImages.length === 0) return;
                  event.preventDefault();
                  stageFiles(pastedImages);
                }}
                onChange={(
                  nextValue,
                  _collapsed,
                  expandedCursor,
                  _adjacent,
                  _contextIds,
                  textChanged,
                ) => {
                  if (conversationId === null) return;
                  if (textChanged) store.setDraftText(conversationId, nextValue);
                  setCursorState({ conversationId, offset: expandedCursor });
                  onCursorOffsetChange?.(expandedCursor);
                  if (textChanged) {
                    setDismissedTriggerKey(null);
                    setHighlightedMentionIndex(0);
                    if (dispositionPrompt !== null) setDispositionPrompt(null);
                    if (sendState.phase === "error")
                      store.setComposerSendState(sendScope, IDLE_SEND_STATE);
                  }
                }}
                onCommandKeyDown={(_key, event) =>
                  handleComposerTextareaKeyDown({
                    event,
                    composing: event.isComposing || event.keyCode === 229,
                    mentionOpen,
                    mentionCount: triggerCandidates.length,
                    highlightedIndex: highlightedMentionIndex,
                    onMoveHighlight: (delta) =>
                      setHighlightedMentionIndex((previous) => {
                        const count = triggerCandidates.length;
                        return count === 0 ? 0 : (previous + delta + count) % count;
                      }),
                    onSelectMention: handleSelectMention,
                    onCloseMentions: () => setDismissedTriggerKey(triggerKey),
                    onSubmit: () => handleSend(),
                  })
                }
              />
            ) : (
              <textarea
                ref={textareaRef}
                id={inputId}
                data-slot="composer-input"
                aria-label={gt("Message composer")}
                aria-expanded={mentionOpen}
                placeholder={resolvedPlaceholder}
                disabled={isInputDisabled}
                readOnly={Boolean(readOnlyReason)}
                value={text}
                rows={2}
                onPaste={(event) => {
                  if (isInputDisabled) return;
                  const pastedImages = extractClipboardImageFiles(event.clipboardData);
                  if (pastedImages.length === 0) return;
                  event.preventDefault();
                  stageFiles(pastedImages);
                }}
                onChange={(event) => {
                  if (conversationId === null) return;
                  const nextOffset =
                    event.currentTarget.selectionStart ?? event.currentTarget.value.length;
                  store.setDraftText(conversationId, event.currentTarget.value);
                  setCursorState({
                    conversationId,
                    offset: nextOffset,
                  });
                  onCursorOffsetChange?.(nextOffset);
                  setDismissedTriggerKey(null);
                  setHighlightedMentionIndex(0);
                  if (dispositionPrompt !== null) setDispositionPrompt(null);
                  if (sendState.phase === "error") {
                    store.setComposerSendState(sendScope, IDLE_SEND_STATE);
                  }
                }}
                onSelect={(event) => {
                  if (conversationId === null) return;
                  const nextOffset = event.currentTarget.selectionStart ?? text.length;
                  setCursorState({
                    conversationId,
                    offset: nextOffset,
                  });
                  onCursorOffsetChange?.(nextOffset);
                }}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
                onKeyDown={(event) => {
                  handleComposerTextareaKeyDown({
                    event: {
                      key: event.key,
                      isComposing: event.nativeEvent.isComposing,
                      keyCode: event.nativeEvent.keyCode,
                      which: event.nativeEvent.which,
                      shiftKey: event.shiftKey,
                      metaKey: event.metaKey,
                      ctrlKey: event.ctrlKey,
                      preventDefault: () => event.preventDefault(),
                    },
                    composing,
                    mentionOpen,
                    mentionCount: triggerCandidates.length,
                    highlightedIndex: highlightedMentionIndex,
                    onMoveHighlight: (delta) =>
                      setHighlightedMentionIndex((previous) => {
                        const count = triggerCandidates.length;
                        return count === 0 ? 0 : (previous + delta + count) % count;
                      }),
                    onSelectMention: handleSelectMention,
                    onCloseMentions: () => setDismissedTriggerKey(triggerKey),
                    onSubmit: () => handleSend(),
                  });
                }}
              />
            )}

            <ComposerMentionPopover
              open={mentionOpen}
              anchorRef={hostRef}
              candidates={triggerCandidates}
              highlightedIndex={highlightedMentionIndex}
              onSelectMention={handleSelectMention}
            />

            {readOnlyReason ? (
              <div data-slot="composer-readonly-note" role="status">
                {readOnlyReason}
              </div>
            ) : null}

            <ComposerFooter
              target={target}
              conversationId={conversationId}
              store={store}
              sendState={sendState}
              isInputDisabled={isInputDisabled}
              canSubmit={eligibility.canSubmit}
              showDedicatedStop={eligibility.showDedicatedStop}
              showStopAsPrimary={eligibility.showStopAsPrimary}
              stopPending={queueCtrl.stopFeedback?.kind === "pending"}
              {...(modelSummary === undefined ? {} : { modelSummary })}
              {...(effortDisplay === undefined ? {} : { effortDisplay })}
              {...(modelFavorites === undefined ? {} : { modelFavorites })}
              {...(onToggleModelFavorite === undefined ? {} : { onToggleModelFavorite })}
              {...(onManageModels === undefined ? {} : { onManageModels })}
              {...(modelPickerSlot === undefined ? {} : { modelPickerSlot })}
              {...(leftToolbarSlot === undefined ? {} : { leftToolbarSlot })}
              {...(voiceControl === undefined ? {} : { voiceControl })}
              {...(onAttachFiles === undefined ? {} : { onAttachFiles })}
              onNativeFilesSelected={handleNativeFilesSelected}
              onSelectModel={handleModelSelection}
              onStop={() =>
                void queueCtrl.dispatchStop(() =>
                  stopActiveRun(effectiveQueueState, createRequestId()),
                )
              }
              onSend={() => sendFromFooter(target, sendScope)}
              onTranscriptInserted={() => {
                if (dispositionPrompt !== null) setDispositionPrompt(null);
              }}
            />
          </ComposerSurface.Main>
        </ComposerSurface.Host>
      </div>
    </ComposerSurface.Shell>
  );
}
