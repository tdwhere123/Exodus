import {
  makeRichViewCommandEnvelope,
  type RichAnyView,
  type RichArtifactPreviewSelection,
} from "@exodus/client-runtime/content";
import {
  RichViewActionError,
  type RichViewActionReceipt,
  RichViewId,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import {
  RequestId,
  type ConversationId,
  type EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import { TimelineBotReceiptStack } from "./TimelineBotReceiptStack";
import { renderWorkflowProposal } from "./renderWorkflowProposal";
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import {
  RichReceiptRefreshErrorCard,
  UnresolvedL2ViewCard,
  type ConversationRichViewsStatus,
  type RequestViewReplayOptions,
} from "./UnresolvedL2ViewCard";
import { ExtensionInstallCard } from "./ExtensionInstallCard";
import { exodusStreams, useExodusDispatchCommand } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import type { RichHtmlRenderView } from "../html-frame/HtmlRenderFrame";
import {
  ConnectedHtmlRenderHost,
  extractL3HtmlRenderRef,
  type ExtractedL3HtmlRender,
} from "./html/TimelineHtmlRenderHost";
import {
  feedbackWithReceipts,
  isAuthorizationFailure,
  matchingActionReceipt,
  resolveTimelineRichView,
  unwrapToolOutput,
} from "./richActionFeedback";
export { extractL3HtmlRenderRef, resolveTimelineRichView };
import type { RichViewSaveInput } from "./primitives/SavePinViewBar";
import {
  RichContentHost,
  type RichContentBlock,
  type RichContentHostProps,
} from "./registry/RichContentHostView";
import {
  defaultRichContentRegistry,
  type RichComponentActionFeedback,
  type RichContentRegistry,
} from "./registry/richContentRegistry";

const decodeRichViewActionError = Schema.decodeUnknownOption(RichViewActionError);

export type ReceiptRefreshOutcome = "ok" | "error" | "aborted";

interface ConversationRichViewsState {
  readonly viewsById: ReadonlyMap<string, RichAnyView>;
  readonly actionReceipts: readonly RichViewActionReceipt[];
  readonly status: ConversationRichViewsStatus;
  readonly replayingViewIds: ReadonlySet<string>;
  readonly failedViewIds: ReadonlySet<string>;
  readonly reloadActionReceipts: () => Promise<ReceiptRefreshOutcome>;
  readonly requestReplay: (viewId: string, options?: RequestViewReplayOptions) => void;
  readonly saveView: (input: RichViewSaveInput) => Promise<boolean>;
}

const EMPTY_RECEIPTS: readonly RichViewActionReceipt[] = [];

interface ExtractedTimelineRichContent {
  readonly l2: RichAnyView | null;
  readonly l2PendingViewId: string | null;
  readonly l3: ExtractedL3HtmlRender | null;
}

function extractTimelineRichContent(
  row: TimelineWindowItem,
  persistedViewsById?: ReadonlyMap<string, RichAnyView>,
): ExtractedTimelineRichContent | null {
  const replay = resolveTimelineRichView(row, persistedViewsById);
  const l2 = typeof replay === "string" ? null : replay;
  const l2PendingViewId = typeof replay === "string" ? replay : null;
  const l3 = extractL3HtmlRenderRef(row);
  if (l2 === null && l2PendingViewId === null && l3 === null) return null;
  return { l2, l2PendingViewId, l3 };
}

const EMPTY_VIEWS_MAP: ReadonlyMap<string, RichAnyView> = new Map();
const EMPTY_VIEW_ID_SET: ReadonlySet<string> = new Set();

export function useConversationRichViews(
  environmentId: EnvironmentId | null,
  conversationId: ConversationId | null,
): ConversationRichViewsState {
  const listViews = useAtomCommand(exodusStreams.richContentList, { reportFailure: false });
  const replayView = useAtomCommand(exodusStreams.richContentReplay, { reportFailure: false });
  const saveRichView = useAtomCommand(exodusStreams.richContentSave, { reportFailure: false });
  const currentKey = JSON.stringify([environmentId, conversationId]);
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly viewsById: ReadonlyMap<string, RichAnyView>;
    readonly actionReceipts: readonly RichViewActionReceipt[];
    readonly status: "ready" | "error";
  } | null>(null);
  const [replaying, setReplaying] = useState<{
    readonly key: string;
    readonly viewIds: ReadonlySet<string>;
  }>({ key: currentKey, viewIds: EMPTY_VIEW_ID_SET });
  const [failed, setFailed] = useState<{
    readonly key: string;
    readonly viewIds: ReadonlySet<string>;
  }>({ key: currentKey, viewIds: EMPTY_VIEW_ID_SET });
  const loadedRef = useRef(loaded);
  const scopeRef = useRef<{
    key: string;
    attemptedViewIds: Set<string>;
    activeBatchIds: Set<string>;
    queuedViewIds: Set<string>;
    inFlight: boolean;
    controller: AbortController | null;
    generation: number;
  }>({
    key: currentKey,
    attemptedViewIds: new Set(),
    activeBatchIds: new Set(),
    queuedViewIds: new Set(),
    inFlight: false,
    controller: null,
    generation: 0,
  });
  const receiptRefreshRef = useRef<{
    key: string;
    controller: AbortController | null;
    generation: number;
    inFlight: Promise<ReceiptRefreshOutcome> | null;
  }>({
    key: currentKey,
    controller: null,
    generation: 0,
    inFlight: null,
  });

  const startReplayFetch = (
    key: string,
    targetEnvironmentId: EnvironmentId,
    batchIds: readonly string[],
  ) => {
    const scope = scopeRef.current;
    if (conversationId === null || scope.key !== key) return;
    const controller = new AbortController();
    const generation = scope.generation;
    scope.inFlight = true;
    scope.activeBatchIds = new Set(batchIds);
    scope.controller = controller;
    void Promise.all(
      batchIds.map(async (viewId) => {
        const result = await replayView(
          {
            environmentId: targetEnvironmentId,
            input: { viewId: RichViewId.make(viewId), conversationId },
          },
          { signal: controller.signal },
        ).catch(() => ({ _tag: "Failure" as const }));
        return { viewId, result };
      }),
    ).then((results) => {
      if (scopeRef.current.generation !== generation || scopeRef.current.key !== key) return;
      scopeRef.current.inFlight = false;
      scopeRef.current.activeBatchIds.clear();
      scopeRef.current.controller = null;

      const previousLoaded = loadedRef.current;
      const next = new Map(
        previousLoaded !== null && previousLoaded.key === key ? previousLoaded.viewsById : [],
      );
      const failedIds: string[] = [];
      for (const item of results) {
        if (item.result._tag !== "Success") {
          failedIds.push(item.viewId);
          continue;
        }
        if (item.result.value.kind === "ready") {
          next.set(item.result.value.view.viewId, item.result.value.view);
        }
      }
      const nextViews = failedIds.length === results.length ? null : next;
      if (nextViews !== null) {
        const readyLoaded = {
          key,
          viewsById: nextViews,
          actionReceipts:
            previousLoaded?.key === key ? previousLoaded.actionReceipts : EMPTY_RECEIPTS,
          status: "ready" as const,
        };
        loadedRef.current = readyLoaded;
        setLoaded(readyLoaded);
      }
      setFailed((previous) => {
        const base = previous.key === key ? previous.viewIds : EMPTY_VIEW_ID_SET;
        const failedSet = new Set(base);
        for (const id of failedIds) failedSet.add(id);
        if (nextViews !== null) {
          for (const id of nextViews.keys()) failedSet.delete(id);
          for (const id of batchIds) {
            if (!failedIds.includes(id)) failedSet.delete(id);
          }
        }
        return failedSet.size === base.size && previous.key === key
          ? previous
          : { key, viewIds: failedSet.size === 0 ? EMPTY_VIEW_ID_SET : failedSet };
      });

      const followUp: string[] = [];
      for (const queuedId of scopeRef.current.queuedViewIds) {
        if (nextViews === null || !nextViews.has(queuedId)) {
          followUp.push(queuedId);
        }
      }
      scopeRef.current.queuedViewIds.clear();

      setReplaying((previous) => {
        if (previous.key !== key || previous.viewIds.size === 0) return previous;
        const next = new Set(previous.viewIds);
        for (const id of batchIds) next.delete(id);
        if (nextViews !== null) {
          for (const id of next) {
            if (nextViews.has(id)) next.delete(id);
          }
        }
        return next.size === previous.viewIds.size
          ? previous
          : { key, viewIds: next.size === 0 ? EMPTY_VIEW_ID_SET : next };
      });

      if (followUp.length > 0) {
        startReplayFetch(key, targetEnvironmentId, followUp);
      }
    });
  };

  const requestReplay = (viewId: string, options?: RequestViewReplayOptions) => {
    if (environmentId === null || conversationId === null) return;
    const scope = scopeRef.current;
    if (scope.key !== currentKey) return;
    if (loaded === null || loaded.key !== currentKey) return;
    if (loaded.viewsById.has(viewId)) return;
    const force = options?.force === true;
    if (!force && scope.attemptedViewIds.has(viewId)) return;
    if (scope.activeBatchIds.has(viewId) || scope.queuedViewIds.has(viewId)) return;
    scope.attemptedViewIds.add(viewId);
    setFailed((previous) => {
      if (previous.key !== currentKey || !previous.viewIds.has(viewId)) return previous;
      const next = new Set(previous.viewIds);
      next.delete(viewId);
      return { key: currentKey, viewIds: next.size === 0 ? EMPTY_VIEW_ID_SET : next };
    });
    setReplaying((previous) => {
      const base = previous.key === currentKey ? previous.viewIds : EMPTY_VIEW_ID_SET;
      if (base.has(viewId)) return previous;
      const next = new Set(base);
      next.add(viewId);
      return { key: currentKey, viewIds: next };
    });
    if (scope.inFlight) {
      scope.queuedViewIds.add(viewId);
      return;
    }
    startReplayFetch(currentKey, environmentId, [viewId]);
  };

  function loadConversationViews(hostId: EnvironmentId, targetId: ConversationId) {
    const key = JSON.stringify([hostId, targetId]);
    scopeRef.current.controller?.abort();
    receiptRefreshRef.current.controller?.abort();
    receiptRefreshRef.current = {
      key,
      controller: null,
      generation: receiptRefreshRef.current.generation + 1,
      inFlight: null,
    };
    const controller = new AbortController();
    const generation = scopeRef.current.generation + 1;
    scopeRef.current = {
      key,
      attemptedViewIds: new Set(),
      activeBatchIds: new Set(),
      queuedViewIds: new Set(),
      inFlight: true,
      controller,
      generation,
    };
    void listViews(
      { environmentId: hostId, input: { conversationId: targetId } },
      { signal: controller.signal },
    )
      .catch(() => ({ _tag: "Failure" as const }))
      .then((result) => {
        if (controller.signal.aborted || scopeRef.current.generation !== generation) return;
        scopeRef.current.inFlight = false;
        scopeRef.current.controller = null;
        if (result._tag !== "Success") {
          const errorLoaded = {
            key,
            viewsById: EMPTY_VIEWS_MAP,
            actionReceipts: EMPTY_RECEIPTS,
            status: "error" as const,
          };
          loadedRef.current = errorLoaded;
          setLoaded(errorLoaded);
          return;
        }
        const next = new Map<string, RichAnyView>();
        for (const view of result.value.views) {
          next.set(view.viewId, view);
        }
        const readyLoaded = {
          key,
          viewsById: next,
          actionReceipts: result.value.actionReceipts ?? EMPTY_RECEIPTS,
          status: "ready" as const,
        };
        loadedRef.current = readyLoaded;
        setLoaded(readyLoaded);
      });
  }

  const loadOnMount = useEffectEvent(loadConversationViews);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- owns Host view fetch and replay cancellation for the mounted conversation.
  useEffect(() => {
    if (environmentId === null || conversationId === null) return;
    const key = JSON.stringify([environmentId, conversationId]);
    loadOnMount(environmentId, conversationId);
    return () => {
      const scope = scopeRef.current;
      if (scope.key !== key) return;
      scope.controller?.abort();
      scope.controller = null;
      scope.inFlight = false;
      scope.activeBatchIds.clear();
      scope.generation += 1;
      if (receiptRefreshRef.current.key === key) {
        receiptRefreshRef.current.controller?.abort();
        receiptRefreshRef.current.controller = null;
        receiptRefreshRef.current.inFlight = null;
        receiptRefreshRef.current.generation += 1;
      }
    };
  }, [conversationId, environmentId]);

  function reloadActionReceipts(): Promise<ReceiptRefreshOutcome> {
    if (environmentId === null || conversationId === null) return Promise.resolve("aborted");
    const key = currentKey;
    if (scopeRef.current.key !== key) return Promise.resolve("aborted");
    const previousLoaded = loadedRef.current;
    if (previousLoaded === null || previousLoaded.key !== key) {
      loadConversationViews(environmentId, conversationId);
      return Promise.resolve("ok");
    }
    if (receiptRefreshRef.current.key === key && receiptRefreshRef.current.inFlight !== null) {
      return receiptRefreshRef.current.inFlight;
    }
    receiptRefreshRef.current.controller?.abort();
    const controller = new AbortController();
    const generation = receiptRefreshRef.current.generation + 1;
    const promise = (async (): Promise<ReceiptRefreshOutcome> => {
      const result = await listViews(
        { environmentId, input: { conversationId } },
        { signal: controller.signal },
      ).catch((cause) => ({ _tag: "Failure" as const, cause }));
      if (
        controller.signal.aborted ||
        receiptRefreshRef.current.generation !== generation ||
        receiptRefreshRef.current.key !== key ||
        scopeRef.current.key !== key
      ) {
        return "aborted";
      }
      receiptRefreshRef.current.controller = null;
      receiptRefreshRef.current.inFlight = null;
      if (result._tag !== "Success") {
        if (isAuthorizationFailure(result)) {
          const errorLoaded = {
            key,
            viewsById: EMPTY_VIEWS_MAP,
            actionReceipts: EMPTY_RECEIPTS,
            status: "error" as const,
          };
          loadedRef.current = errorLoaded;
          setLoaded(errorLoaded);
        }
        return "error";
      }
      const latestLoaded = loadedRef.current;
      if (latestLoaded !== null && latestLoaded.key === key && latestLoaded.status === "ready") {
        const updated = {
          ...latestLoaded,
          actionReceipts: result.value.actionReceipts ?? EMPTY_RECEIPTS,
        };
        loadedRef.current = updated;
        setLoaded(updated);
        return "ok";
      }
      const next = new Map<string, RichAnyView>();
      for (const view of result.value.views) {
        next.set(view.viewId, view);
      }
      const readyLoaded = {
        key,
        viewsById: next,
        actionReceipts: result.value.actionReceipts ?? EMPTY_RECEIPTS,
        status: "ready" as const,
      };
      loadedRef.current = readyLoaded;
      setLoaded(readyLoaded);
      return "ok";
    })();
    receiptRefreshRef.current = { key, controller, generation, inFlight: promise };
    return promise;
  }

  async function saveView(input: RichViewSaveInput) {
    if (environmentId === null || conversationId === null) return false;
    const result = await saveRichView({
      environmentId,
      input: {
        viewId: input.viewId,
        ...(input.savedName !== undefined ? { savedName: input.savedName } : {}),
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        ...(input.reusable !== undefined ? { reusable: input.reusable } : {}),
        conversationId,
      },
    }).catch(() => ({ _tag: "Failure" as const }));
    if (result._tag === "Success" && result.value.kind === "saved") {
      const savedView = result.value.view;
      setLoaded((prev) => {
        if (prev === null || prev.key !== currentKey) return prev;
        const next = new Map(prev.viewsById);
        next.set(savedView.viewId, savedView);
        const updated = { ...prev, viewsById: next };
        loadedRef.current = updated;
        return updated;
      });
      return true;
    }
    return false;
  }

  const activeReplayingViewIds =
    replaying.key === currentKey ? replaying.viewIds : EMPTY_VIEW_ID_SET;
  const activeFailedViewIds = failed.key === currentKey ? failed.viewIds : EMPTY_VIEW_ID_SET;

  return loaded !== null && loaded.key === currentKey
    ? {
        viewsById: loaded.viewsById,
        actionReceipts: loaded.actionReceipts,
        status: loaded.status,
        replayingViewIds: activeReplayingViewIds,
        failedViewIds: activeFailedViewIds,
        reloadActionReceipts,
        requestReplay,
        saveView,
      }
    : {
        viewsById: EMPTY_VIEWS_MAP,
        actionReceipts: EMPTY_RECEIPTS,
        status: environmentId === null || conversationId === null ? "unbound" : "loading",
        replayingViewIds: EMPTY_VIEW_ID_SET,
        failedViewIds: EMPTY_VIEW_ID_SET,
        reloadActionReceipts,
        requestReplay,
        saveView,
      };
}

function ConnectedRichContentSlot({
  environmentId,
  conversationId,
  row,
  extracted,
  persistedViewsStatus,
  actionReceipts,
  onReconcileActionReceipts,
  replayingViewIds,
  failedViewIds,
  onRequestViewReplay,
  onSaveView,
  registry,
  onOpenArtifactPreview,
  onJumpToSource,
  htmlFrameOptions,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly conversationId?: ConversationId | undefined;
  readonly row: TimelineWindowItem;
  readonly extracted: ExtractedTimelineRichContent;
  readonly persistedViewsStatus: ConversationRichViewsStatus;
  readonly actionReceipts: readonly RichViewActionReceipt[];
  readonly onReconcileActionReceipts?:
    | (() =>
        | void
        | boolean
        | ReceiptRefreshOutcome
        | Promise<void | boolean | ReceiptRefreshOutcome>)
    | undefined;
  readonly replayingViewIds?: ReadonlySet<string> | undefined;
  readonly failedViewIds?: ReadonlySet<string> | undefined;
  readonly onRequestViewReplay?:
    | ((viewId: string, options?: RequestViewReplayOptions) => void)
    | undefined;
  readonly onSaveView?: RichContentHostProps["onSaveView"];
  readonly registry: RichContentRegistry;
  readonly onJumpToSource?: RichContentHostProps["onJumpToSource"];
  readonly onOpenArtifactPreview?:
    | ((
        selection: RichArtifactPreviewSelection,
        row: TimelineWindowItem,
        view: RichAnyView | null,
      ) => void)
    | undefined;
  readonly htmlFrameOptions?: RichContentHostProps["htmlFrameOptions"];
}) {
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const [feedbackByComponentId, setFeedbackByComponentId] = useState<
    Readonly<Record<string, RichComponentActionFeedback>>
  >({});
  const actionFeedback = feedbackWithReceipts(feedbackByComponentId, actionReceipts, extracted.l2);

  const queuedContinuation = Object.values(actionFeedback).find(
    (feedback) =>
      feedback.status === "committed" && feedback.receipt.continuationDispatch === "queued",
  );
  const queuedActionId =
    queuedContinuation?.status === "committed" ? queuedContinuation.receipt.actionId : null;
  const [failedRefreshActionId, setFailedRefreshActionId] = useState<string | null>(null);
  const [retryingReceiptRefresh, setRetryingReceiptRefresh] = useState(false);
  const receiptRefreshError = queuedActionId !== null && failedRefreshActionId === queuedActionId;
  const reconcile = useEffectEvent(async () => {
    if (onReconcileActionReceipts === undefined || queuedActionId === null) return;
    const actionId = queuedActionId;
    setRetryingReceiptRefresh(true);
    const outcome = await Promise.resolve()
      .then(() => onReconcileActionReceipts())
      .catch(() => "error" as const);
    if (outcome === "aborted") {
      setRetryingReceiptRefresh(false);
      return;
    }
    const failed = outcome === false || outcome === "error";
    setFailedRefreshActionId((prev) => (failed ? actionId : prev === actionId ? null : prev));
    setRetryingReceiptRefresh(false);
  });
  // Bound reconciliation to a recently queued action. A pending or disconnected
  // host never leaves a receipt poll running indefinitely.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- refresh the durable outcome after background dispatch
  useEffect(() => {
    if (queuedActionId === null) return;
    const timers = [700, 2_500, 7_500].map((delay) => setTimeout(() => void reconcile(), delay));
    return () => timers.forEach(clearTimeout);
  }, [queuedActionId]);

  const proposal = renderWorkflowProposal(environmentId, row, extracted.l2);
  if (proposal) return proposal;
  const baseBlocks: RichContentBlock[] = [];
  if (extracted.l2 !== null) baseBlocks.push(extracted.l2);

  const handleOpenArtifactPreview =
    onOpenArtifactPreview === undefined
      ? undefined
      : (selection: RichArtifactPreviewSelection) =>
          onOpenArtifactPreview(selection, row, extracted.l2);

  const handleServerAction =
    environmentId === null
      ? undefined
      : async (envelope: RichViewServerActionEnvelope) => {
          const requestId = RequestId.make(`rich-action:${envelope.actionId}`);
          const settle = (feedback: RichComponentActionFeedback) =>
            setFeedbackByComponentId((prev) => {
              const active = prev[envelope.componentId];
              return active?.status === "submitting" && active.actionId === envelope.actionId
                ? { ...prev, [envelope.componentId]: feedback }
                : prev;
            });
          setFeedbackByComponentId((prev) => ({
            ...prev,
            [envelope.componentId]: { status: "submitting", actionId: envelope.actionId },
          }));
          const result = await dispatch(
            environmentId,
            makeRichViewCommandEnvelope({ requestId, envelope }),
          );
          const unclear =
            result._tag === "Failure" ||
            (result.value.outcome.kind === "error" &&
              result.value.outcome.error._tag === "unknown_outcome");
          if (unclear) {
            // The same action/request IDs are retained for a safe retry. Replaying the whole
            // conversation during a disconnection would unmount the card and lose the draft.
            const error = { _tag: "unknown_outcome" } as const;
            settle({ status: "error", actionId: envelope.actionId, error });
            return { status: "error" as const, error };
          }
          if (result._tag === "Success" && result.value.outcome.kind === "success") {
            const receipt = matchingActionReceipt(result.value.outcome.value, envelope);
            if (receipt) {
              settle({ status: "committed", receipt });
              return { status: "committed" as const, receipt };
            }
            const error = { _tag: "unknown_outcome" } as const;
            settle({ status: "error", actionId: envelope.actionId, error });
            return { status: "error" as const, error };
          }
          const rawError =
            result._tag === "Success" && result.value.outcome.kind === "error"
              ? result.value.outcome.error
              : { _tag: "internal_fault" as const };
          const decodedError = decodeRichViewActionError(rawError);
          const error = Option.isSome(decodedError)
            ? decodedError.value
            : ({ _tag: "internal_fault" } as RichViewActionError);
          settle({ status: "error", actionId: envelope.actionId, error });
          return { status: "error" as const, error };
        };

  const pendingL2Card =
    extracted.l2PendingViewId !== null ? (
      <UnresolvedL2ViewCard
        viewId={extracted.l2PendingViewId}
        status={persistedViewsStatus}
        isReplaying={replayingViewIds?.has(extracted.l2PendingViewId) ?? false}
        isFailed={failedViewIds?.has(extracted.l2PendingViewId) ?? false}
        onRequestViewReplay={onRequestViewReplay}
      />
    ) : null;

  const receiptRefreshNotice = receiptRefreshError ? (
    <RichReceiptRefreshErrorCard
      retrying={retryingReceiptRefresh}
      onRetry={() => void reconcile()}
    />
  ) : null;

  if (extracted.l3 !== null && environmentId !== null) {
    return (
      <>
        {pendingL2Card}
        {receiptRefreshNotice}
        <ConnectedHtmlRenderHost
          environmentId={environmentId}
          baseBlocks={baseBlocks}
          l3={extracted.l3}
          registry={registry}
          onOpenArtifactPreview={handleOpenArtifactPreview}
          onJumpToSource={onJumpToSource}
          htmlFrameOptions={htmlFrameOptions}
          onServerAction={handleServerAction}
          actionFeedbackByComponentId={actionFeedback}
        />
      </>
    );
  }

  const unavailableHtmlBlock: RichHtmlRenderView | null =
    extracted.l3 !== null
      ? {
          kind: "html_render",
          viewId: extracted.l3.viewId,
          htmlRender: extracted.l3.htmlRender,
          src: null,
          status: extracted.l3.status ?? "unavailable",
          ...(extracted.l3.failed === undefined ? {} : { failed: extracted.l3.failed }),
          ...(extracted.l3.reason === undefined ? {} : { reason: extracted.l3.reason }),
        }
      : null;

  const blocks: RichContentBlock[] =
    unavailableHtmlBlock !== null ? [...baseBlocks, unavailableHtmlBlock] : baseBlocks;

  return (
    <>
      {pendingL2Card}
      {receiptRefreshNotice}
      {blocks.length > 0 ? (
        <RichContentHost
          blocks={blocks}
          registry={registry}
          conversationId={conversationId}
          onSaveView={onSaveView}
          onJumpToSource={onJumpToSource}
          {...(handleOpenArtifactPreview === undefined
            ? {}
            : { onOpenArtifactPreview: handleOpenArtifactPreview })}
          {...(htmlFrameOptions === undefined ? {} : { htmlFrameOptions })}
          onServerAction={handleServerAction}
          actionFeedbackByComponentId={actionFeedback}
        />
      ) : null}
    </>
  );
}

export function renderTimelineRichContent(input: {
  readonly row: TimelineWindowItem;
  readonly environmentId: EnvironmentId | null;
  readonly conversationId?: ConversationId | undefined;
  readonly persistedViewsById?: ReadonlyMap<string, RichAnyView> | undefined;
  readonly persistedViewsStatus?: ConversationRichViewsStatus | undefined;
  readonly actionReceipts?: readonly RichViewActionReceipt[] | undefined;
  readonly onReconcileActionReceipts?:
    | (() =>
        | void
        | boolean
        | ReceiptRefreshOutcome
        | Promise<void | boolean | ReceiptRefreshOutcome>)
    | undefined;
  readonly replayingViewIds?: ReadonlySet<string> | undefined;
  readonly failedViewIds?: ReadonlySet<string> | undefined;
  readonly onRequestViewReplay?:
    | ((viewId: string, options?: RequestViewReplayOptions) => void)
    | undefined;
  readonly onSaveView?: RichContentHostProps["onSaveView"];
  readonly registry?: RichContentRegistry | undefined;
  readonly onJumpToSource?: RichContentHostProps["onJumpToSource"];
  readonly onOpenArtifactPreview?:
    | ((
        selection: RichArtifactPreviewSelection,
        row: TimelineWindowItem,
        view: RichAnyView | null,
      ) => void)
    | undefined;
  readonly htmlFrameOptions?: RichContentHostProps["htmlFrameOptions"];
}): ReactNode {
  const registry = input.registry ?? defaultRichContentRegistry;
  const { item, runId, conversationId } = input.row;
  if (
    item.type === "dynamic_tool" &&
    resolveExodusMcpToolId(item.toolName) === "exodus_extensions" &&
    input.environmentId !== null &&
    input.conversationId === conversationId &&
    runId
  ) {
    const requestId = unwrapToolOutput(item.output)?.requestId;
    if (typeof requestId !== "string" || !requestId || requestId.length > 128) return null;
    return (
      <ExtensionInstallCard
        environmentId={input.environmentId}
        conversationId={conversationId}
        runId={runId}
        requestId={requestId}
      />
    );
  }
  if (
    input.row.item.type === "user_message" &&
    input.environmentId !== null &&
    input.row.botBatchResults?.length
  ) {
    return (
      <TimelineBotReceiptStack
        registry={registry}
        environmentId={input.environmentId}
        cards={input.row.botBatchResults}
      />
    );
  }
  const extracted = extractTimelineRichContent(input.row, input.persistedViewsById);
  if (extracted === null) return null;
  return (
    <ConnectedRichContentSlot
      key={JSON.stringify([
        input.environmentId,
        extracted.l2?.conversationId,
        extracted.l2?.viewId,
        extracted.l2?.sourceVersion,
      ])}
      environmentId={input.environmentId}
      conversationId={input.conversationId ?? extracted.l2?.conversationId}
      row={input.row}
      extracted={extracted}
      persistedViewsStatus={input.persistedViewsStatus ?? "ready"}
      actionReceipts={input.actionReceipts ?? EMPTY_RECEIPTS}
      onReconcileActionReceipts={input.onReconcileActionReceipts}
      replayingViewIds={input.replayingViewIds}
      failedViewIds={input.failedViewIds}
      onRequestViewReplay={input.onRequestViewReplay}
      onSaveView={input.onSaveView}
      registry={registry}
      onOpenArtifactPreview={input.onOpenArtifactPreview}
      onJumpToSource={input.onJumpToSource}
      htmlFrameOptions={input.htmlFrameOptions}
    />
  );
}
