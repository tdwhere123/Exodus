import { IDLE_COMPACTION_TEXT } from "@exodus/contracts/execution";
import {
  RequestId,
  type ConversationId,
  type PiModelSelection,
} from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useId, useRef, useState, useSyncExternalStore } from "react";

import { Pause } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { ComposerEditor } from "./mention/ComposerEditor";
import { ComposerDraftChips } from "../controls/attachments/ComposerDraftChips";
import {
  buildComposerQueueBannerItems,
  useComposerQueueController,
} from "../queue/ComposerQueueSection";
import { QueuePauseLabel } from "../queue/PausedQueueBar";
import { isQueueStateAuthoritative, stopActiveRun } from "../queue/queueController";
import type { QueuedSendDisposition } from "../queue/queueTypes";
import { ComposerSendRecovery } from "../send/ComposerSendRecovery";
import { useDockedComposerDrag } from "./placement/useDockedComposerDrag";
import {
  executeComposerSend,
  getComposerSendScope,
  retryComposerSend,
} from "../send/composerSubmission";
import { defaultInteractionTargetStore } from "../target/interactionTargetStore";
import type { ConversationDraft } from "../target/interactionTargetTypes";
import { ComposerTargetStrip, SendStatusPill } from "./ComposerControls";
import { ComposerFooter, ComposerContextMeter } from "./ComposerFooter";
import {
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
  resolveComposerSteerTarget,
  resolveComposerSubmitEligibility,
} from "./composerSendState";
import { RoomPausedSend } from "./queued-send/RoomPausedSend";
import { RoomDraftControls } from "./mention/RoomDraftControls";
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
  canRecord = true,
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
  onOpenSelection,
  onCursorOffsetChange,
  topSlot,
  extraBanners = [],
  leftToolbarSlot,
  canUseFileTaskReview = false,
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
  sendShortcut,
  followUpBehavior,
  contextUsage,
  workLocation,
  contextCompaction,
  initialSendState,
  initialDispositionPrompt = null,
  onDispatchEnvelope,
  onDispatchQueueAction,
  onAttachFiles,
  onFilesSelected,
  onSelectMentionFile,
  onSendAccepted,
  onUpdateModel,
  onDetachToFloat,
  createRequestId = createFallbackRequestId,
  className,
}: ExodusComposerProps) {
  const gt = useGT();
  const recordLabel = gt("Record only");
  const inputId = useId();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const detachDrag = useDockedComposerDrag(
    onDetachToFloat,
    () => hostRef.current?.getBoundingClientRect() ?? null,
  );
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const focusInput = useStableCallback(() => textareaRef.current?.focus({ preventScroll: true }));
  const effectiveQueueState = queueStateProp ?? createDefaultQueueState(target, resourceWait);
  const queueAuthoritative = isQueueStateAuthoritative(effectiveQueueState);
  const scopeKey = getComposerScopeKey(target, effectiveQueueState.scope);
  const draftSession = useSyncExternalStore(store.subscribe, store.getSession, store.getSession);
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
  // Steering uses the running attempt's frozen model. The default only gates new turns.
  const modelBlock =
    target?.kind === "main" || target?.kind === "fork"
      ? (modelSummary?.blockedReason ?? (modelSummary?.selection === null ? "unconfigured" : null))
      : null;
  const blockedForDraft =
    modelBlock !== null &&
    target !== null &&
    resolveComposerSteerTarget(target, effectiveQueueState, draft, followUpBehavior) === undefined;
  const [modelPickerOpenFor, setModelPickerOpenFor] = useState<ConversationId | null>(null);
  const modelPickerOpen = conversationId !== null && modelPickerOpenFor === conversationId;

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
    !blockedForDraft &&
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

  const stoppableRun = queueAuthoritative && target !== null ? effectiveQueueState.activeRun : null;
  const queueCtrl = useComposerQueueController({
    queuedItems: effectiveQueueState.queuedItems,
    pauseScopeKey: JSON.stringify([
      environmentId,
      scopeKey,
      effectiveQueueState.threadId,
      effectiveQueueState.pausedQueue.pauseVersion,
    ]),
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

  const knownBots = getKnownComposerBots(target, mentionBots);
  const eligibility = resolveComposerSubmitEligibility({
    target,
    draft,
    sendPhase: sendState.phase,
    queueState: effectiveQueueState,
    roomRecipientQueues,
    pendingRoomChoice:
      (roomPrompt?.key === roomQueueKey && pausedRoomRecipients.length > 0) ||
      (dispositionPrompt?.scopeKey === scopeKey && effectiveQueueState.pausedQueue.isPaused),
    modelBlocked: blockedForDraft,
    attachmentsReady:
      resolveComposerAttachments(draft?.attachments ?? [], uploads, environmentId) !== null,
    disabled: disabled || (target?.kind === "room" && draft?.recordOnly === true && !canRecord),
    readOnlyReason,
  });

  const stageFiles = (files: readonly File[]) => {
    if (files.length === 0 || conversationId === null) return;
    void stageComposerFiles({
      files,
      conversationId,
      store,
      uploadTarget: attachmentUploadTarget,
      mainVersion: target?.kind === "main" ? target.expectedVersion : undefined,
    });
  };

  const handleSend = (
    chosenDisposition?: QueuedSendDisposition,
    roomChoices?: readonly RoomRecipientChoice[],
    fileTaskReview?: true,
  ) => {
    if (target === null || !onDispatchEnvelope || draftSession !== store.getSession()) return;
    const liveDraft = store.getDraft(target.conversationId);
    if (target.kind !== "fork" && liveDraft !== draft) return;
    const steerTargetRunId = resolveComposerSteerTarget(
      target,
      effectiveQueueState,
      liveDraft,
      followUpBehavior,
    );
    if (modelBlock !== null && steerTargetRunId === undefined) return;
    if (
      fileTaskReview &&
      (!canUseFileTaskReview ||
        target.kind !== "main" ||
        target.projectId === null ||
        target.expectedVersion == null ||
        liveDraft?.mainTarget?.matterId !== undefined ||
        liveDraft?.attachments.length ||
        liveDraft?.selection ||
        liveDraft?.replyToMessageId ||
        steerTargetRunId ||
        effectiveQueueState.activeRun ||
        effectiveQueueState.pausedQueue.isPaused ||
        effectiveQueueState.queuedItems.length ||
        chosenDisposition !== undefined)
    )
      return;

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
    if (!eligibility.recordOnly && pausedRoomRecipients.length > 0 && roomChoices === undefined) {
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
      fileTaskReview,
      steerTargetRunId,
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
      if (draftSession !== store.getSession()) return;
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

  const handleModelSelection = async (nextSelection: PiModelSelection | null) => {
    if (target === null) return;
    const envelope = buildComposerModelUpdateEnvelope(target, nextSelection, createRequestId());
    if (onUpdateModel) {
      await onUpdateModel(nextSelection, envelope);
      return;
    }
    if (envelope !== null && onDispatchEnvelope) await onDispatchEnvelope(envelope);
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
    (eligibility.recordOnly ? recordLabel : placeholder) ??
    (target === null
      ? gt("Choose a Bot or Room to start")
      : queueAuthoritative && effectiveQueueState.activeRun !== null
        ? gt("Send to queue or steer…")
        : gt("Ask or describe what you want…"));

  const isInputDisabled = disabled || Boolean(readOnlyReason) || target === null || sendUncertain;
  const compactionReceipt =
    sendState.phase === "accepted_running" ? sendState.compaction : undefined;
  const compactionRequested = Boolean(
    compactionReceipt &&
    target?.kind === "main" &&
    compactionReceipt.expectedVersion === target.expectedVersion &&
    contextCompaction &&
    !contextCompaction.hasRun(compactionReceipt.messageId),
  );
  const compact =
    target?.kind === "main" &&
    target.expectedVersion != null &&
    contextCompaction &&
    onDispatchEnvelope
      ? {
          requested: compactionRequested,
          compacting: contextCompaction.compacting === true,
          disabled:
            isInputDisabled ||
            !queueAuthoritative ||
            queueCtrl.inFlight ||
            sendState.phase === "sending" ||
            contextCompaction.busy ||
            compactionRequested,
          onClick: () => {
            if (draftSession !== store.getSession()) return;
            void executeComposerSend({
              store,
              target,
              environmentId,
              requestId: createRequestId(),
              submittedDraft: null,
              text: IDLE_COMPACTION_TEXT,
              queueState: effectiveQueueState,
              dispatchEnvelope: onDispatchEnvelope,
            });
          },
        }
      : undefined;
  const showTargetStrip = showTargetStripProp ?? target?.kind !== "main";
  // A send receipt is historical; the current binding's queue decides whether it is still queued.
  const displayedSendState =
    sendState.phase === "accepted_queued" &&
    (!queueAuthoritative ||
      effectiveQueueState.pausedQueue.isPaused ||
      !effectiveQueueState.queuedItems.some((item) => item.status === "queued"))
      ? IDLE_SEND_STATE
      : sendState;
  const queueBanners = buildComposerQueueBannerItems({
    queueState: effectiveQueueState,
    queueAuthoritative,
    roomRecipients: Boolean(roomRecipientQueues),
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
    onCancelDisposition: () => {
      setDispositionPrompt(null);
      focusInput();
    },
  });
  const stackedBanners = [
    ...extraBanners,
    ...queueBanners,
    ...(!eligibility.recordOnly && pausedRoomRecipients.length > 0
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
              <div data-slot="queue-status" role="status">
                {pausedRoomRecipients.map(({ botId, queueState }) => (
                  <div data-slot="queue-status-line" key={botId}>
                    <Pause aria-hidden />
                    <span>
                      {knownBots.get(botId) ?? botId} ·{" "}
                      <QueuePauseLabel count={queueState.pausedQueue.heldCount} />
                    </span>
                  </div>
                ))}
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <ComposerSurface.Shell {...(className === undefined ? {} : { className })}>
      {topSlot == null ? null : (
        <div data-slot="composer-top" inert={sendUncertain}>
          {topSlot}
        </div>
      )}
      <SendStatusPill state={displayedSendState} />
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
        <ComposerBanner.Stack items={stackedBanners} />
        {target?.kind === "room" && eligibility.roomRouting && (
          <RoomDraftControls
            environmentId={environmentId}
            target={target}
            draft={draft}
            store={store}
            routing={eligibility.roomRouting}
            members={mentionBots}
            recordLabel={recordLabel}
            conflict={Boolean(eligibility.recordConflict)}
            disabled={isInputDisabled || sendState.phase === "sending"}
            onResolved={() => {
              setDispositionPrompt(null);
              setRoomPrompt(null);
              focusInput();
            }}
          />
        )}

        <ComposerSurface.Host
          ref={hostRef}
          style={
            detachDrag.pullOffsetY !== 0
              ? { transform: `translate3d(0, ${detachDrag.pullOffsetY}px, 0)` }
              : undefined
          }
        >
          {onDetachToFloat ? (
            <div
              data-slot="composer-drag-handle"
              aria-label={gt("Drag to float composer")}
              {...detachDrag.handleProps}
            >
              <span data-slot="composer-drag-pill" aria-hidden="true" />
            </div>
          ) : null}
          <ComposerSurface.Main>
            {showTargetStrip && <ComposerTargetStrip target={target} showProject={!workLocation} />}
            {sendUncertain && (
              <ComposerSendRecovery
                onRetry={
                  disabled || readOnlyReason || !onDispatchEnvelope
                    ? undefined
                    : () => {
                        if (draftSession !== store.getSession()) return;
                        void retryComposerSend(store, sendScope, onDispatchEnvelope)?.then(
                          (result) => {
                            if (result.accepted && draftSession === store.getSession())
                              onSendAccepted?.();
                          },
                        );
                      }
                }
                onDismiss={() => {
                  if (draftSession === store.getSession() && readSendState().phase === "unknown")
                    store.setComposerSendState(sendScope, IDLE_SEND_STATE);
                }}
              />
            )}
            <ComposerDraftChips
              key={conversationId}
              onResumeWriting={focusInput}
              onOpenSelection={onOpenSelection}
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

            <ComposerEditor
              recordOnly={Boolean(eligibility.recordOnly)}
              target={target}
              store={store}
              hostRef={hostRef}
              textareaRef={textareaRef}
              text={text}
              inputId={inputId}
              resolvedPlaceholder={resolvedPlaceholder}
              isInputDisabled={isInputDisabled}
              readOnlyReason={readOnlyReason}
              sendShortcut={sendShortcut}
              mentionBots={mentionBots}
              mentionPaths={mentionPaths}
              skills={skills}
              slashCommands={slashCommands}
              pullRequests={pullRequests}
              onSelectMentionFile={onSelectMentionFile}
              onCursorOffsetChange={onCursorOffsetChange}
              stageFiles={stageFiles}
              handleSend={() => handleSend()}
              onEdit={() => {
                setDispositionPrompt(null);
                setRoomPrompt(null);
                if (sendState.phase === "error")
                  store.setComposerSendState(sendScope, IDLE_SEND_STATE);
              }}
            />

            {readOnlyReason ? (
              <div data-slot="composer-readonly-note" role="status">
                {readOnlyReason}
              </div>
            ) : blockedForDraft &&
              eligibility.hasContent &&
              !sendUncertain &&
              sendState.phase !== "sending" ? (
              <div data-slot="composer-model-status" role="status">
                <span>
                  {modelBlock === "unconfigured"
                    ? gt("Model not configured")
                    : modelBlock === "provider_unavailable"
                      ? gt("Provider unavailable")
                      : modelBlock === "model_unavailable"
                        ? gt("Model unavailable")
                        : modelBlock === "effort_unavailable"
                          ? gt("Effort unavailable")
                          : gt("Checking model availability…")}
                </span>
                {target !== null &&
                target.kind !== "room" &&
                modelSummary !== undefined &&
                !isInputDisabled &&
                !(target.kind === "fork" && target.canUpdateModelOverride === false) &&
                modelBlock !== "unknown" ? (
                  <button
                    type="button"
                    data-slot="composer-model-status-action"
                    onClick={() => setModelPickerOpenFor(conversationId)}
                  >
                    {gt("Choose model")}
                  </button>
                ) : null}
              </div>
            ) : null}

            <ComposerFooter
              target={target}
              conversationId={conversationId}
              store={store}
              sendState={sendState}
              sendShortcut={sendShortcut}
              isInputDisabled={isInputDisabled}
              canSubmit={eligibility.canSubmit}
              recordLabel={eligibility.recordOnly ? gt("Save to Room history") : undefined}
              showDedicatedStop={eligibility.showDedicatedStop}
              showStopAsPrimary={eligibility.showStopAsPrimary}
              stopPending={queueCtrl.stopFeedback?.kind === "pending"}
              {...(modelSummary === undefined ? {} : { modelSummary })}
              {...(effortDisplay === undefined ? {} : { effortDisplay })}
              {...(modelFavorites === undefined ? {} : { modelFavorites })}
              {...(onToggleModelFavorite === undefined ? {} : { onToggleModelFavorite })}
              {...(onManageModels === undefined ? {} : { onManageModels })}
              modelPickerOpen={modelPickerOpen}
              onModelPickerOpenChange={(nextOpen) =>
                setModelPickerOpenFor(nextOpen ? conversationId : null)
              }
              leftToolbarSlot={
                <>
                  {leftToolbarSlot}
                  {canUseFileTaskReview &&
                    target?.kind === "main" &&
                    target.projectId !== null &&
                    target.expectedVersion != null &&
                    !effectiveQueueState.activeRun &&
                    !effectiveQueueState.pausedQueue.isPaused &&
                    effectiveQueueState.queuedItems.length === 0 &&
                    draft?.mainTarget?.matterId === undefined &&
                    !draft?.attachments.length &&
                    !draft?.selection &&
                    !draft?.replyToMessageId && (
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={isInputDisabled || !eligibility.canSubmit}
                        title={gt("Prepare file changes for review without modifying originals")}
                        onClick={() => handleSend(undefined, undefined, true)}
                      >
                        {gt("Prepare changes")}
                      </Button>
                    )}
                </>
              }
              {...(voiceControl === undefined
                ? {}
                : { voiceControl: { ...voiceControl, shortcutHost: hostRef } })}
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
        {workLocation || contextUsage !== undefined ? (
          <ComposerSurface.ContextStrip>
            {workLocation && <div data-slot="composer-location">{workLocation}</div>}
            {contextUsage !== undefined ? (
              <ComposerContextMeter usage={contextUsage} compact={compact} />
            ) : null}
          </ComposerSurface.ContextStrip>
        ) : null}
      </div>
    </ComposerSurface.Shell>
  );
}
