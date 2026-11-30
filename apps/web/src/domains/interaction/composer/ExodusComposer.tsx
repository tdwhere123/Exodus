import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { RequestId, type PiModelSelection, type RunId } from "@exodus/contracts/protocol/identity";
import { detectComposerTrigger } from "@exodus/shared/composerTrigger";
import * as Option from "effect/Option";
import { T, useGT } from "gt-react";
import { useId, useRef, useState, useSyncExternalStore } from "react";

import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusPhysicalResource,
} from "~/state/exodus";
import { useEnvironmentThread } from "~/state/threads";
import { ArrowUp, Paperclip } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { buildUnifiedMentionCandidates } from "../controls/composerMentions";
import { PausedQueueBar, ResourceWaitBanner } from "../queue/PausedQueueBar";
import { QueuedItemsDrawer } from "../queue/QueuedItemsDrawer";
import {
  cancelQueuedItem,
  classifyQueueReceiptOutcome,
  clearPausedQueue,
  editQueuedItem,
  promoteQueuedItemToSteer,
  resumePausedQueue,
  stopActiveRun,
} from "../queue/queueController";
import type { QueuedSendDisposition, QueueReceiptOutcome } from "../queue/queueTypes";
import { defaultInteractionTargetStore } from "../target/interactionTargetStore";
import type { ConversationDraft } from "../target/interactionTargetTypes";
import { useActiveInteractionTarget } from "../target/useInteractionTarget";
import { VoiceDictationControl } from "../voice/VoiceDictationControl";
import {
  ComposerDraftChips,
  ComposerMentionPopover,
  ComposerModelPicker,
  ComposerStopButton,
  ComposerTargetStrip,
} from "./ComposerControls";
import {
  deriveComposerModelSummary,
  deriveComposerTargetBinding,
  deriveConversationQueueStateFromThread,
  deriveMentionBotsFromProjection,
  resolveComposerThreadId,
} from "./composerProjection";
import {
  applyComposerMentionSelection,
  buildComposerModelUpdateEnvelope,
  canDispatchComposerSend,
  createDefaultQueueState,
  executeComposerSend,
  getComposerScopeKey,
  getKnownComposerBots,
  handleComposerTextareaKeyDown,
  insertComposerDraftTranscript,
  resolveComposerSubmitEligibility,
} from "./composerSendState";
import type {
  ComposerDispatchResult,
  ComposerSendDispositionPromptState,
  ComposerSendState,
  ConnectedExodusComposerProps,
  ExodusComposerProps,
} from "./composerTypes";
import "./composer.css";

const EMPTY_SERVER_DRAFT: ConversationDraft | undefined = undefined;
let fallbackRequestCounter = 0;

function createFallbackRequestId(): RequestId {
  fallbackRequestCounter += 1;
  return RequestId.make(`composer-${fallbackRequestCounter}`);
}

function classifyActionOutcome(raw: unknown): QueueReceiptOutcome {
  if (raw && typeof raw === "object" && "outcome" in raw) {
    return classifyQueueReceiptOutcome(raw as Parameters<typeof classifyQueueReceiptOutcome>[0]);
  }
  if (raw && typeof raw === "object" && "_tag" in raw && raw._tag === "Success" && "value" in raw) {
    return classifyQueueReceiptOutcome(
      raw.value as Parameters<typeof classifyQueueReceiptOutcome>[0],
    );
  }
  return { kind: "error" };
}

export function ExodusComposer({
  target,
  store = defaultInteractionTargetStore,
  queueState: queueStateProp,
  resourceWait = null,
  modelSummary,
  modelPickerSlot,
  topSlot,
  extraBanners = [],
  leftToolbarSlot,
  mentionBots = [],
  mentionPaths = [],
  voiceControl,
  openQuestionCount = 0,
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
  onAttachFiles,
  onSelectMentionFile,
  onUpdateModel,
  createRequestId = createFallbackRequestId,
  className,
}: ExodusComposerProps) {
  const gt = useGT();
  const inputId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inFlightScopeRef = useRef<string | null>(null);

  const effectiveQueueState = queueStateProp ?? createDefaultQueueState(target, resourceWait);
  const scopeKey = getComposerScopeKey(target, effectiveQueueState.scope);
  const conversationId = target?.conversationId ?? null;

  const draft = useSyncExternalStore(
    store.subscribe,
    () => (conversationId === null ? EMPTY_SERVER_DRAFT : store.getDraft(conversationId)),
    () => (conversationId === null ? EMPTY_SERVER_DRAFT : store.getDraft(conversationId)),
  );
  const text = draft?.text ?? "";

  const [sendStatesByScope, setSendStatesByScope] = useState<
    Readonly<Record<string, ComposerSendState>>
  >({});
  const sendState = sendStatesByScope[scopeKey] ?? initialSendState ?? { phase: "idle" };
  const setScopeSendState = (targetScopeKey: string, next: ComposerSendState) => {
    setSendStatesByScope((previous) => ({ ...previous, [targetScopeKey]: next }));
  };

  const [dispositionPrompt, setDispositionPrompt] =
    useState<ComposerSendDispositionPromptState | null>(initialDispositionPrompt);
  const activeDispositionPrompt =
    dispositionPrompt !== null &&
    dispositionPrompt.scopeKey === scopeKey &&
    effectiveQueueState.pausedQueue.isPaused
      ? dispositionPrompt
      : null;

  const [localQueueBusy, setLocalQueueBusy] = useState(false);
  const [localQueueFailure, setLocalQueueFailure] = useState<{
    readonly scopeKey: string;
    readonly failure: Exclude<QueueReceiptOutcome, { kind: "success" }>;
  } | null>(null);
  const [localPendingRunIds, setLocalPendingRunIds] = useState<readonly RunId[]>([]);
  const [localItemFailures, setLocalItemFailures] = useState<
    ReadonlyMap<RunId, Exclude<QueueReceiptOutcome, { kind: "success" }>>
  >(() => new Map());

  const [composing, setComposing] = useState(false);
  const [cursorState, setCursorState] = useState<{
    readonly conversationId: string;
    readonly offset: number;
  } | null>(null);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [highlightedMentionIndex, setHighlightedMentionIndex] = useState(0);

  const activeCursor =
    conversationId !== null && cursorState?.conversationId === conversationId
      ? Math.min(cursorState.offset, text.length)
      : text.length;
  const activeTrigger =
    conversationId !== null && text.length > 0 ? detectComposerTrigger(text, activeCursor) : null;
  const mentionTriggerKey =
    activeTrigger?.kind === "path" && conversationId !== null
      ? `${conversationId}:${activeTrigger.rangeStart}`
      : null;
  const mentionCandidates =
    activeTrigger?.kind === "path"
      ? buildUnifiedMentionCandidates({
          bots: mentionBots,
          paths: mentionPaths,
          projectId: target?.projectId ?? null,
          query: activeTrigger.query,
        })
      : [];
  const mentionOpen =
    activeTrigger?.kind === "path" &&
    mentionTriggerKey !== dismissedTriggerKey &&
    mentionCandidates.length > 0 &&
    !disabled &&
    !readOnlyReason;

  const effectiveQueueFailure =
    queueFailure ??
    (localQueueFailure?.scopeKey === scopeKey ? localQueueFailure.failure : undefined);
  const effectivePendingRunIds =
    pendingQueuedRunIds ??
    (localPendingRunIds.length > 0 ? new Set(localPendingRunIds) : undefined);
  const effectiveItemFailures = queuedItemFailures ?? localItemFailures;
  const eligibility = resolveComposerSubmitEligibility({
    target,
    draft,
    sendPhase: sendState.phase,
    queueState: effectiveQueueState,
    disabled,
    readOnlyReason,
  });

  const knownBots = getKnownComposerBots(target, mentionBots);
  const handleSend = (chosenDisposition?: QueuedSendDisposition) => {
    const currentScope = scopeKey;
    if (
      !canDispatchComposerSend({
        target,
        hasDispatchHandler: Boolean(onDispatchEnvelope),
        sendPhase: sendState.phase,
        disabled,
        readOnlyReason,
        hasChosenDisposition: chosenDisposition !== undefined,
        canSubmit: eligibility.canSubmit,
        inFlight: inFlightScopeRef.current === currentScope,
      }) ||
      target === null ||
      !onDispatchEnvelope
    ) {
      return;
    }

    inFlightScopeRef.current = currentScope;
    const submittedDraftSnapshot = chosenDisposition
      ? activeDispositionPrompt?.submittedDraft
      : store.getDraft(target.conversationId);

    void executeComposerSend({
      target,
      store,
      requestId: createRequestId(),
      submittedDraft: submittedDraftSnapshot,
      queueState: effectiveQueueState,
      ...(chosenDisposition === undefined ? {} : { chosenDisposition }),
      knownBotIds: [...knownBots.keys()],
      botLabelsById: knownBots,
      dispatchEnvelope: onDispatchEnvelope,
      onPhaseChange: (nextState) => setScopeSendState(currentScope, nextState),
      onDispositionRequired: (prompt) => setDispositionPrompt(prompt),
      onStalePauseVersion: () =>
        setScopeSendState(currentScope, {
          phase: "error",
          requestId: createRequestId(),
          reason: "stale_pause_version",
        }),
    })
      .then((outcome) => {
        if (outcome.status === "dispatched" && outcome.classification.accepted) {
          setDispositionPrompt(null);
        }
      })
      .finally(() => {
        if (inFlightScopeRef.current === currentScope) {
          inFlightScopeRef.current = null;
        }
      });
  };

  const dispatchQueueAction = async (envelope: CommandEnvelope | null, runId?: RunId) => {
    if (envelope === null || !onDispatchEnvelope) return;
    const currentScope = scopeKey;
    if (runId === undefined) setLocalQueueBusy(true);
    else setLocalPendingRunIds((prev) => [...prev, runId]);
    try {
      const outcome = classifyActionOutcome(await onDispatchEnvelope(envelope));
      if (outcome.kind !== "success") {
        if (runId === undefined) setLocalQueueFailure({ scopeKey: currentScope, failure: outcome });
        else setLocalItemFailures((prev) => new Map(prev).set(runId, outcome));
      } else if (runId === undefined) {
        setLocalQueueFailure(null);
      }
    } finally {
      if (runId === undefined) setLocalQueueBusy(false);
      else setLocalPendingRunIds((prev) => prev.filter((id) => id !== runId));
    }
  };

  const handleSelectMention = (index: number) => {
    if (conversationId === null || activeTrigger?.kind !== "path") return;
    const candidate = mentionCandidates[index];
    if (!candidate) return;
    const updated = applyComposerMentionSelection({
      store,
      conversationId,
      text,
      trigger: activeTrigger,
      candidate,
    });
    setCursorState({ conversationId, offset: updated.cursor });
    setHighlightedMentionIndex(0);
    if (dispositionPrompt !== null) setDispositionPrompt(null);
    if (candidate.kind === "file") onSelectMentionFile?.(candidate);
    textareaRef.current?.focus();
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

  const handleStop = () => {
    void dispatchQueueAction(stopActiveRun(effectiveQueueState, createRequestId()));
  };

  const resolvedPlaceholder =
    placeholder ??
    (target === null
      ? gt("Choose a Bot or Room to start")
      : effectiveQueueState.activeRun !== null
        ? gt("Send to queue or steer…")
        : gt("Ask or describe what you want…"));

  const isInputDisabled = disabled || Boolean(readOnlyReason) || target === null;
  const showModelControl =
    modelPickerSlot !== undefined ||
    (target !== null && target.kind !== "room" && modelSummary !== undefined);

  return (
    <ComposerSurface.Shell {...(className === undefined ? {} : { className })}>
      <div data-slot="exodus-composer">
        {topSlot}
        <ComposerBanner.Stack items={extraBanners} />
        <ResourceWaitBanner resourceWait={effectiveQueueState.resourceWait} />
        <PausedQueueBar
          pausedQueue={effectiveQueueState.pausedQueue}
          inFlight={queueBusy || localQueueBusy || sendState.phase === "sending"}
          {...(effectiveQueueFailure === undefined ? {} : { failure: effectiveQueueFailure })}
          onResume={(expectedPauseVersion) =>
            void dispatchQueueAction(
              resumePausedQueue(effectiveQueueState, createRequestId(), expectedPauseVersion),
            )
          }
          onClear={(expectedPauseVersion) =>
            void dispatchQueueAction(
              clearPausedQueue(effectiveQueueState, createRequestId(), expectedPauseVersion),
            )
          }
          {...(activeDispositionPrompt !== null
            ? {
                dispositionPromptOpen: true as const,
                dispositionPauseVersion: activeDispositionPrompt.pauseVersion,
                onDisposition: (choice: QueuedSendDisposition) => handleSend(choice),
                onCancelDisposition: () => setDispositionPrompt(null),
              }
            : { dispositionPromptOpen: false as const })}
        />
        <QueuedItemsDrawer
          state={effectiveQueueState}
          openQuestionCount={openQuestionCount}
          {...(effectivePendingRunIds === undefined
            ? {}
            : { pendingRunIds: effectivePendingRunIds })}
          failures={effectiveItemFailures}
          onEdit={(editTarget) =>
            void dispatchQueueAction(
              editQueuedItem(effectiveQueueState, createRequestId(), editTarget),
              editTarget.runId,
            )
          }
          onCancel={(cancelTarget) =>
            void dispatchQueueAction(
              cancelQueuedItem(effectiveQueueState, createRequestId(), cancelTarget),
              cancelTarget.runId,
            )
          }
          onPromoteToSteer={(steerTarget) =>
            void dispatchQueueAction(
              promoteQueuedItemToSteer(effectiveQueueState, createRequestId(), steerTarget),
              steerTarget.runId,
            )
          }
        />

        <ComposerSurface.Host>
          <ComposerSurface.Main>
            <ComposerTargetStrip target={target} sendState={sendState} />
            <ComposerDraftChips
              conversationId={conversationId}
              selection={draft?.selection ?? null}
              attachments={draft?.attachments ?? []}
              store={store}
            />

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
              onChange={(event) => {
                if (conversationId === null) return;
                store.setDraftText(conversationId, event.currentTarget.value);
                setCursorState({
                  conversationId,
                  offset: event.currentTarget.selectionStart ?? event.currentTarget.value.length,
                });
                setDismissedTriggerKey(null);
                setHighlightedMentionIndex(0);
                if (dispositionPrompt !== null) {
                  setDispositionPrompt(null);
                }
                if (sendState.phase === "error" || sendState.phase === "unknown") {
                  setScopeSendState(scopeKey, { phase: "idle" });
                }
              }}
              onSelect={(event) => {
                if (conversationId === null) return;
                setCursorState({
                  conversationId,
                  offset: event.currentTarget.selectionStart ?? text.length,
                });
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
                  mentionCount: mentionCandidates.length,
                  highlightedIndex: highlightedMentionIndex,
                  onMoveHighlight: (delta) =>
                    setHighlightedMentionIndex((previous) => {
                      const count = mentionCandidates.length;
                      return count === 0 ? 0 : (previous + delta + count) % count;
                    }),
                  onSelectMention: handleSelectMention,
                  onCloseMentions: () => setDismissedTriggerKey(mentionTriggerKey),
                  onSubmit: () => handleSend(),
                });
              }}
            />

            {mentionOpen ? (
              <ComposerMentionPopover
                candidates={mentionCandidates}
                highlightedIndex={highlightedMentionIndex}
                onSelectMention={handleSelectMention}
              />
            ) : null}

            {readOnlyReason ? (
              <div data-slot="composer-readonly-note" role="status">
                {readOnlyReason}
              </div>
            ) : null}

            <div data-slot="composer-footer">
              <div data-slot="composer-footer-lead">
                {onAttachFiles ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          data-slot="composer-icon-btn"
                          aria-label={gt("Attach files")}
                          disabled={isInputDisabled}
                          onClick={onAttachFiles}
                        >
                          <Paperclip size={16} />
                        </button>
                      }
                    />
                    <TooltipPopup side="top">
                      <T>Attach files</T>
                    </TooltipPopup>
                  </Tooltip>
                ) : null}
                {leftToolbarSlot}
              </div>

              <div data-slot="composer-spacer" />

              <div data-slot="composer-footer-trail">
                {modelPickerSlot ? (
                  modelPickerSlot
                ) : showModelControl && target && modelSummary ? (
                  <ComposerModelPicker
                    target={target}
                    summary={modelSummary}
                    disabled={isInputDisabled}
                    onSelectModel={handleModelSelection}
                  />
                ) : null}

                {voiceControl ? (
                  <VoiceDictationControl
                    {...voiceControl}
                    size="compact"
                    disabled={isInputDisabled || voiceControl.disabled}
                    onInsertTranscript={(transcript) => {
                      if (conversationId === null) return false;
                      const inserted = insertComposerDraftTranscript(
                        store,
                        conversationId,
                        transcript,
                      );
                      if (inserted && dispositionPrompt !== null) setDispositionPrompt(null);
                      return inserted;
                    }}
                  />
                ) : null}

                {eligibility.showDedicatedStop ? <ComposerStopButton onStop={handleStop} /> : null}

                {eligibility.showStopAsPrimary ? (
                  <ComposerStopButton onStop={handleStop} />
                ) : (
                  <button
                    type="button"
                    data-slot="composer-send-button"
                    aria-label={sendState.phase === "sending" ? gt("Sending…") : gt("Send")}
                    disabled={!eligibility.canSubmit}
                    onClick={() => handleSend()}
                  >
                    {sendState.phase === "sending" ? (
                      <Spinner size="xs" />
                    ) : (
                      <ArrowUp size={16} weight="bold" />
                    )}
                  </button>
                )}
              </div>
            </div>
          </ComposerSurface.Main>
        </ComposerSurface.Host>
      </div>
    </ComposerSurface.Shell>
  );
}

export function ConnectedExodusComposer({
  environmentId: environmentIdProp,
  store = defaultInteractionTargetStore,
  targetOverride,
  roomRecipientBotIds,
  topSlot,
  extraBanners,
  leftToolbarSlot,
  modelPickerSlot,
  mentionPaths,
  voiceControl,
  onAttachFiles,
  onSelectMentionFile,
  className,
}: ConnectedExodusComposerProps) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentIdProp ?? primaryEnvironmentId;
  const allProjects = useProjects();
  const domainProjection = useExodusDomainProjection(resolvedEnvironmentId);
  const domainState = domainProjection.state;
  const resource = useExodusPhysicalResource(resolvedEnvironmentId);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const activeTarget = useActiveInteractionTarget(store);

  const envProjects =
    resolvedEnvironmentId === null
      ? []
      : allProjects.filter(
          (project) =>
            project.environmentId === resolvedEnvironmentId && project.isScratch !== true,
        );
  const scratchIds = new Set(
    resolvedEnvironmentId === null
      ? []
      : allProjects
          .filter(
            (project) =>
              project.environmentId === resolvedEnvironmentId && project.isScratch === true,
          )
          .map((project) => project.id),
  );

  const target =
    targetOverride !== undefined
      ? targetOverride
      : deriveComposerTargetBinding({
          domainState,
          activeTarget,
          projects: envProjects,
          isInternalScratchProject: (projectId) => scratchIds.has(projectId),
          ...(roomRecipientBotIds === undefined ? {} : { roomRecipientBotIds }),
        });

  const threadId = resolveComposerThreadId(domainState, target);
  const threadState = useEnvironmentThread(resolvedEnvironmentId, threadId);
  const { queueState, openQuestionCount } = deriveConversationQueueStateFromThread({
    target,
    thread: Option.getOrUndefined(threadState.data),
    resourceWait: resource.waitSummary,
  });
  const modelSummary = deriveComposerModelSummary(domainState, target);
  const mentionBots = deriveMentionBotsFromProjection(domainState);

  return (
    <ExodusComposer
      target={target}
      store={store}
      queueState={queueState}
      resourceWait={resource.waitSummary}
      {...(modelSummary === undefined ? {} : { modelSummary })}
      {...(modelPickerSlot === undefined ? {} : { modelPickerSlot })}
      {...(topSlot === undefined ? {} : { topSlot })}
      {...(extraBanners === undefined ? {} : { extraBanners })}
      {...(leftToolbarSlot === undefined ? {} : { leftToolbarSlot })}
      mentionBots={mentionBots}
      {...(mentionPaths === undefined ? {} : { mentionPaths })}
      {...(voiceControl === undefined ? {} : { voiceControl })}
      openQuestionCount={openQuestionCount}
      onDispatchEnvelope={(envelope): Promise<ComposerDispatchResult> => {
        if (resolvedEnvironmentId === null) {
          return Promise.resolve({
            kind: "error",
            accepted: false,
            reason: "no_environment",
          });
        }
        return dispatchCommand(resolvedEnvironmentId, envelope);
      }}
      onUpdateModel={(_selection, envelope) => {
        if (envelope !== null && resolvedEnvironmentId !== null) {
          return dispatchCommand(resolvedEnvironmentId, envelope);
        }
        return undefined;
      }}
      {...(onAttachFiles === undefined ? {} : { onAttachFiles })}
      {...(onSelectMentionFile === undefined ? {} : { onSelectMentionFile })}
      createRequestId={() => newExodusRequestId()}
      {...(className === undefined ? {} : { className })}
    />
  );
}
