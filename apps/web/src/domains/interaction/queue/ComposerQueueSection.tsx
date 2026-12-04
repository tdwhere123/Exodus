import type { RequestId, RunId } from "@exodus/contracts/protocol/identity";
import { useState } from "react";

import { ComposerBanner, type ComposerBannerStackItem } from "~/ui/surfaces/ComposerBanner";

import type {
  ComposerSendDispositionPromptState,
  ExodusComposerProps,
} from "../composer/composerTypes";
import { PausedQueueBar, ResourceWaitBanner } from "./PausedQueueBar";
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

export function useComposerQueueController(input: {
  readonly scopeKey: string;
  readonly queueBusy: boolean;
  readonly queueFailure: Exclude<QueueReceiptOutcome, { kind: "success" }> | undefined;
  readonly pendingQueuedRunIds: ReadonlySet<RunId> | undefined;
  readonly queuedItemFailures:
    | ReadonlyMap<RunId, Exclude<QueueReceiptOutcome, { kind: "success" }>>
    | undefined;
  readonly onDispatchEnvelope: ExodusComposerProps["onDispatchEnvelope"];
  readonly onDispatchQueueAction: ExodusComposerProps["onDispatchQueueAction"];
}) {
  const [localQueueBusy, setLocalQueueBusy] = useState(false);
  const [localQueueFailure, setLocalQueueFailure] = useState<{
    readonly scopeKey: string;
    readonly failure: Exclude<QueueReceiptOutcome, { kind: "success" }>;
  } | null>(null);
  const [localPendingRunIds, setLocalPendingRunIds] = useState<readonly RunId[]>([]);
  const [localItemFailures, setLocalItemFailures] = useState<
    ReadonlyMap<RunId, Exclude<QueueReceiptOutcome, { kind: "success" }>>
  >(() => new Map());

  const dispatchAction = async (action: QueueDispatchAction | null, runId?: RunId) => {
    if (action === null || (!input.onDispatchEnvelope && !input.onDispatchQueueAction)) return;
    const currentScope = input.scopeKey;
    if (runId === undefined) setLocalQueueBusy(true);
    else setLocalPendingRunIds((prev) => [...prev, runId]);
    const outcome = await dispatchComposerQueueAction(action, {
      onDispatchEnvelope: input.onDispatchEnvelope,
      onDispatchQueueAction: input.onDispatchQueueAction,
    });
    if (runId === undefined) {
      setLocalQueueBusy(false);
      setLocalQueueFailure(
        outcome.kind === "success" ? null : { scopeKey: currentScope, failure: outcome },
      );
      return;
    }
    setLocalPendingRunIds((prev) => prev.filter((id) => id !== runId));
    if (outcome.kind !== "success") {
      setLocalItemFailures((prev) => new Map(prev).set(runId, outcome));
    }
  };

  return {
    inFlight: input.queueBusy || localQueueBusy,
    queueFailure:
      input.queueFailure ??
      (localQueueFailure?.scopeKey === input.scopeKey ? localQueueFailure.failure : undefined),
    pendingRunIds:
      input.pendingQueuedRunIds ??
      (localPendingRunIds.length > 0 ? new Set(localPendingRunIds) : undefined),
    itemFailures: input.queuedItemFailures ?? localItemFailures,
    dispatchAction,
  };
}

export interface ComposerQueueBannerItemsInput {
  readonly queueState: ConversationQueueState;
  readonly queueAuthoritative: boolean;
  readonly inFlight: boolean;
  readonly queueFailure: Exclude<QueueReceiptOutcome, { kind: "success" }> | undefined;
  readonly pendingRunIds: ReadonlySet<RunId> | undefined;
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
  inFlight,
  queueFailure,
  pendingRunIds,
  itemFailures,
  openQuestionCount,
  activeDispositionPrompt,
  createRequestId,
  onDispatchAction,
  onDisposition,
  onCancelDisposition,
}: ComposerQueueBannerItemsInput): readonly ComposerBannerStackItem[] {
  const items: ComposerBannerStackItem[] = [];
  if (
    queueState.resourceWait?.status === "constrained" ||
    queueState.resourceWait?.status === "stale"
  ) {
    items.push({
      id: "composer-queue-resource-wait",
      content: <ResourceWaitBanner resourceWait={queueState.resourceWait} />,
    });
  }
  if (queueAuthoritative && queueState.pausedQueue.isPaused) {
    items.push({
      id: "composer-queue-paused",
      content: (
        <PausedQueueBar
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
      ),
    });
  }
  if (queueAuthoritative && queueState.queuedItems.some((item) => item.status === "queued")) {
    items.push({
      id: "composer-queue-items",
      content: (
        <QueuedItemsDrawer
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
