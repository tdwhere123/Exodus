import { T } from "gt-react";
import type { RequestId, RunId } from "@exodus/contracts/protocol/identity";
import { useRef, useState } from "react";

import { ComposerBanner, type ComposerBannerStackItem } from "~/ui/surfaces/ComposerBanner";

import type {
  ComposerSendDispositionPromptState,
  ExodusComposerProps,
} from "../composer/composerTypes";
import { PausedQueueBar, QueueActionFeedback, ResourceWaitBanner } from "./PausedQueueBar";
import { QueuedItemsDrawer } from "./QueuedItemsDrawer";
import {
  cancelQueuedItem,
  classifyQueueReceiptOutcome,
  clearPausedQueue,
  editQueuedItem,
  isOrchestrationQueueCommand,
  promoteQueuedItemToSteer,
  resumePausedQueue,
} from "./queueController";
import type {
  ConversationQueueState,
  QueueDispatchAction,
  QueuedSendDisposition,
  QueueReceiptOutcome,
} from "./queueTypes";

function classifyActionOutcome(raw: unknown): QueueReceiptOutcome {
  if (raw && typeof raw === "object" && "kind" in raw) {
    const kind = (raw as { readonly kind?: unknown }).kind;
    if (kind === "success" || kind === "conflict" || kind === "unknown" || kind === "error") {
      return raw as QueueReceiptOutcome;
    }
  }
  if (raw && typeof raw === "object" && "outcome" in raw) {
    return classifyQueueReceiptOutcome(raw as Parameters<typeof classifyQueueReceiptOutcome>[0]);
  }
  if (raw && typeof raw === "object" && "_tag" in raw && raw._tag === "Success" && "value" in raw) {
    const value = (raw as { readonly value: unknown }).value;
    if (value && typeof value === "object" && "outcome" in value) {
      return classifyQueueReceiptOutcome(
        value as Parameters<typeof classifyQueueReceiptOutcome>[0],
      );
    }
    return { kind: "success" };
  }
  return { kind: "error" };
}

async function dispatchComposerQueueAction(
  action: QueueDispatchAction,
  handlers: {
    readonly onDispatchQueueAction?: ExodusComposerProps["onDispatchQueueAction"];
    readonly onDispatchEnvelope?: ExodusComposerProps["onDispatchEnvelope"];
  },
): Promise<QueueReceiptOutcome> {
  try {
    if (handlers.onDispatchQueueAction) {
      return classifyActionOutcome(await handlers.onDispatchQueueAction(action));
    }
    if (handlers.onDispatchEnvelope && !isOrchestrationQueueCommand(action)) {
      return classifyActionOutcome(await handlers.onDispatchEnvelope(action));
    }
    return { kind: "error" };
  } catch {
    // A rejected dispatch never proves the queue command did not run.
    return { kind: "unknown" };
  }
}

type QueueFeedback =
  | { readonly kind: "pending" }
  | Exclude<QueueReceiptOutcome, { kind: "success" }>;

export function useComposerQueueController(input: {
  readonly pauseScopeKey: string;
  readonly queuedItems: ConversationQueueState["queuedItems"];
  readonly stopScopeKey: string | null;
  readonly queueBusy: boolean;
  readonly queueFailure: Exclude<QueueReceiptOutcome, { kind: "success" }> | undefined;
  readonly pendingQueuedRunIds: ReadonlySet<RunId> | undefined;
  readonly queuedItemFailures:
    | ReadonlyMap<RunId, Exclude<QueueReceiptOutcome, { kind: "success" }>>
    | undefined;
  readonly onDispatchEnvelope: ExodusComposerProps["onDispatchEnvelope"];
  readonly onDispatchQueueAction: ExodusComposerProps["onDispatchQueueAction"];
}) {
  const [pauseAction, setPauseAction] = useState<{
    readonly key: string;
    readonly feedback: QueueFeedback;
  } | null>(null);
  const pauseFeedback = pauseAction?.key === input.pauseScopeKey ? pauseAction.feedback : undefined;
  const [itemActions, setItemActions] = useState<
    ReadonlyMap<RunId, { readonly revision: number; readonly feedback: QueueFeedback }>
  >(() => new Map());
  const pendingRunIds = new Set<RunId>(input.pendingQueuedRunIds);
  const itemFailures = new Map(input.queuedItemFailures);
  for (const item of input.queuedItems) {
    const action = itemActions.get(item.runId);
    if (action?.revision !== item.revision) continue;
    if (action.feedback.kind === "pending") pendingRunIds.add(item.runId);
    else itemFailures.set(item.runId, action.feedback);
  }

  // A Stop receipt belongs to one view of an exact run attempt, not to the queue itself.
  const [stop, setStop] = useState<{
    readonly scope: { readonly key: string | null };
    readonly feedback: QueueFeedback | undefined;
  }>(() => ({ scope: { key: input.stopScopeKey }, feedback: undefined }));
  const pendingStop = useRef<{
    readonly scope: typeof stop.scope;
    readonly feedback: { readonly kind: "pending" };
  } | null>(null);
  if (stop.scope.key !== input.stopScopeKey) {
    setStop({ scope: { key: input.stopScopeKey }, feedback: undefined });
  }

  const dispatchStop = async (buildAction: () => QueueDispatchAction | null) => {
    if (
      stop.scope.key === null ||
      pendingStop.current?.scope === stop.scope ||
      (!input.onDispatchEnvelope && !input.onDispatchQueueAction)
    ) {
      return;
    }
    const action = buildAction();
    if (action === null) return;
    const pending = { scope: stop.scope, feedback: { kind: "pending" as const } };
    pendingStop.current = pending;
    setStop(pending);
    const outcome = await dispatchComposerQueueAction(action, input);
    if (pendingStop.current === pending) pendingStop.current = null;
    // Switching away and back creates a fresh scope; a late reply cannot revive this receipt.
    setStop((current) =>
      current === pending
        ? { scope: pending.scope, feedback: outcome.kind === "success" ? undefined : outcome }
        : current,
    );
  };

  const dispatchAction = async (action: QueueDispatchAction | null, runId?: RunId) => {
    if (action === null || (!input.onDispatchEnvelope && !input.onDispatchQueueAction)) return;
    if (runId === undefined) {
      if (input.queueBusy || pauseFeedback?.kind === "pending" || pauseFeedback?.kind === "unknown")
        return;
      const pending = { key: input.pauseScopeKey, feedback: { kind: "pending" as const } };
      setPauseAction(pending);
      const outcome = await dispatchComposerQueueAction(action, input);
      // A late receipt must not overwrite a newer hold's action on this binding.
      setPauseAction((current) => {
        if (current !== pending) return current;
        return outcome.kind === "success" ? null : { key: pending.key, feedback: outcome };
      });
      return;
    }
    const item = input.queuedItems.find((row) => row.runId === runId);
    if (!item || pendingRunIds.has(runId) || itemFailures.get(runId)?.kind === "unknown") return;
    const pending = { revision: item.revision, feedback: { kind: "pending" as const } };
    setItemActions((prev) => new Map(prev).set(runId, pending));
    const outcome = await dispatchComposerQueueAction(action, input);
    setItemActions((prev) => {
      if (prev.get(runId) !== pending) return prev;
      const next = new Map(prev);
      if (outcome.kind === "success") next.delete(runId);
      else next.set(runId, { revision: item.revision, feedback: outcome });
      return next;
    });
  };

  return {
    inFlight: input.queueBusy || pauseFeedback?.kind === "pending",
    queueFailure:
      input.queueFailure ?? (pauseFeedback?.kind === "pending" ? undefined : pauseFeedback),
    pendingRunIds,
    itemFailures,
    stopFeedback: stop.feedback,
    dispatchStop,
    dispatchAction,
  };
}

export interface ComposerQueueBannerItemsInput {
  readonly queueState: ConversationQueueState;
  readonly queueAuthoritative: boolean;
  readonly roomRecipients?: boolean;
  readonly inFlight: boolean;
  readonly queueFailure: Exclude<QueueReceiptOutcome, { kind: "success" }> | undefined;
  readonly pendingRunIds: ReadonlySet<RunId> | undefined;
  readonly stopFeedback?: QueueFeedback | undefined;
  readonly itemFailures: ReadonlyMap<RunId, Exclude<QueueReceiptOutcome, { kind: "success" }>>;
  readonly openQuestionCount: number | null;
  readonly activeDispositionPrompt: ComposerSendDispositionPromptState | null;
  readonly createRequestId: () => RequestId;
  readonly onDispatchAction: (action: QueueDispatchAction | null, runId?: RunId) => Promise<void>;
  readonly onDisposition: (choice: QueuedSendDisposition) => void;
  readonly onCancelDisposition: () => void;
}

export function buildComposerQueueBannerItems({
  queueState,
  queueAuthoritative,
  roomRecipients,
  inFlight,
  queueFailure,
  pendingRunIds,
  stopFeedback,
  itemFailures,
  openQuestionCount,
  activeDispositionPrompt,
  createRequestId,
  onDispatchAction,
  onDisposition,
  onCancelDisposition,
}: ComposerQueueBannerItemsInput): readonly ComposerBannerStackItem[] {
  const items: ComposerBannerStackItem[] = [];
  const queuedWork =
    queueAuthoritative && queueState.queuedItems.some((item) => item.status === "queued");
  // Host telemetry describes the environment, not an idle conversation or a run already started.
  // Keep it in Host settings when there is no work waiting in this conversation's queue.
  if (
    queuedWork &&
    queueState.activeRun === null &&
    !queueState.pausedQueue.isPaused &&
    (queueState.resourceWait?.status === "constrained" ||
      queueState.resourceWait?.status === "stale")
  ) {
    items.push({
      id: "composer-queue-resource-wait",
      content: <ResourceWaitBanner resourceWait={queueState.resourceWait} />,
    });
  }
  if (
    queueAuthoritative &&
    queueState.activeRun !== null &&
    !queueState.pausedQueue.isPaused &&
    stopFeedback
  ) {
    const pending = stopFeedback.kind === "pending";
    items.push({
      id: "composer-stop-action",
      content: (
        <div data-slot="queue-status">
          <div data-slot="queue-status-line">
            <T>Stop run</T>
            {pending ? (
              <p role="status">
                <T>Waiting for server confirmation…</T>
              </p>
            ) : (
              <QueueActionFeedback failure={stopFeedback} />
            )}
          </div>
        </div>
      ),
    });
  }
  const showPause = queueAuthoritative && queueState.pausedQueue.isPaused && !roomRecipients;
  if (queuedWork || showPause) {
    items.push({
      id: "composer-queue-items",
      content: (
        <QueuedItemsDrawer
          renderPause={
            showPause
              ? (disclosure) => (
                  <PausedQueueBar
                    disclosure={disclosure}
                    pausedQueue={queueState.pausedQueue}
                    inFlight={inFlight}
                    {...(queueFailure === undefined ? {} : { failure: queueFailure })}
                    onResume={(expectedPauseVersion) =>
                      void onDispatchAction(
                        resumePausedQueue(queueState, createRequestId(), expectedPauseVersion),
                      )
                    }
                    onClear={(expectedPauseVersion) =>
                      void onDispatchAction(
                        clearPausedQueue(queueState, createRequestId(), expectedPauseVersion),
                      )
                    }
                    {...(activeDispositionPrompt !== null
                      ? {
                          dispositionPromptOpen: true as const,
                          dispositionPauseVersion: activeDispositionPrompt.pauseVersion,
                          onDisposition,
                          onCancelDisposition,
                        }
                      : { dispositionPromptOpen: false as const })}
                  />
                )
              : undefined
          }
          state={queueState}
          openQuestionCount={openQuestionCount}
          {...(pendingRunIds === undefined ? {} : { pendingRunIds })}
          failures={itemFailures}
          onEdit={(editTarget) =>
            void onDispatchAction(
              editQueuedItem(queueState, createRequestId(), editTarget),
              editTarget.runId,
            )
          }
          onCancel={(cancelTarget) =>
            void onDispatchAction(
              cancelQueuedItem(queueState, createRequestId(), cancelTarget),
              cancelTarget.runId,
            )
          }
          onPromoteToSteer={(steerTarget) =>
            void onDispatchAction(
              promoteQueuedItemToSteer(queueState, createRequestId(), steerTarget),
              steerTarget.runId,
            )
          }
        />
      ),
    });
  }
  return items;
}

export function ComposerQueueSection(props: ComposerQueueBannerItemsInput) {
  return <ComposerBanner.Stack items={buildComposerQueueBannerItems(props)} />;
}
