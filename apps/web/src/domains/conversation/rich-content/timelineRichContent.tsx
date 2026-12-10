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
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import { htmlRenderFromToolItem } from "@exodus/shared/toolOutput";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { exodusStreams, useExodusDispatchCommand } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Info } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import type { RichHtmlRenderView } from "../html-frame/HtmlRenderFrame";
import { ConnectedHtmlRenderHost, type ExtractedL3HtmlRender } from "./html/TimelineHtmlRenderHost";
import { feedbackWithReceipts, matchingActionReceipt } from "./richActionFeedback";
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

type ConversationRichViewsStatus = "loading" | "ready" | "error";
type UnresolvedL2ReplayStatus = "loading" | "error" | "unavailable";

interface RequestViewReplayOptions {
  readonly force?: boolean | undefined;
}

interface ConversationRichViewsState {
  readonly viewsById: ReadonlyMap<string, RichAnyView>;
  readonly actionReceipts: readonly RichViewActionReceipt[];
  readonly status: ConversationRichViewsStatus;
  readonly replayingViewIds: ReadonlySet<string>;
  readonly failedViewIds: ReadonlySet<string>;
  readonly reloadActionReceipts: () => void;
  readonly requestReplay: (viewId: string, options?: RequestViewReplayOptions) => void;
  readonly saveView: (input: RichViewSaveInput) => Promise<boolean>;
}

const EMPTY_RECEIPTS: readonly RichViewActionReceipt[] = [];

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function unwrapToolOutput(output: unknown): Readonly<Record<string, unknown>> | null {
  const root = asRecord(output);
  if (root === null) return null;
  const nestedData = asRecord(root.data);
  if (nestedData !== null) return nestedData;
  const structured = asRecord(root.structuredContent);
  if (structured !== null) return structured;
  return root;
}

function readL2ViewId(output: Readonly<Record<string, unknown>>): string | null {
  if (typeof output.viewId === "string" && output.viewId.trim().length > 0) {
    return output.viewId.trim();
  }
  const nestedView = asRecord(output.view);
  if (
    nestedView !== null &&
    typeof nestedView.viewId === "string" &&
    nestedView.viewId.trim().length > 0
  ) {
    return nestedView.viewId.trim();
  }
  return null;
}

/** A tool result identifies a view; only the current conversation's persisted replay supplies its contents. */
export function resolveTimelineRichView(
  row: TimelineWindowItem,
  persistedViewsById?: ReadonlyMap<string, RichAnyView>,
): RichAnyView | string | null {
  const { item } = row;
  if (item.type !== "dynamic_tool" || resolveExodusMcpToolId(item.toolName) !== "exodus_ui") {
    return null;
  }
  const output = unwrapToolOutput(item.output);
  const id = output === null ? null : readL2ViewId(output);
  return id === null ? null : (persistedViewsById?.get(id) ?? id);
}

/** Reads an L3 html_render host attachment reference from a verified html_render tool item. Explicit raw `src` URLs are never accepted. */
export function extractL3HtmlRenderRef(row: TimelineWindowItem): ExtractedL3HtmlRender | null {
  const { item } = row;
  if (item.type !== "dynamic_tool") return null;

  const fromTool = htmlRenderFromToolItem(item);
  if (fromTool === undefined) return null;

  const output = unwrapToolOutput(item.output);
  const viewId =
    output !== null && typeof output.viewId === "string" && output.viewId.trim().length > 0
      ? output.viewId.trim()
      : row.turnItemId;
  const status =
    output !== null &&
    (output.status === "ready" ||
      output.status === "loading" ||
      output.status === "unavailable" ||
      output.status === "blocked" ||
      output.status === "invalidated")
      ? output.status
      : undefined;
  const failed = output !== null && output.failed === true ? true : undefined;
  const reason = output !== null && typeof output.reason === "string" ? output.reason : undefined;

  return {
    viewId,
    htmlRender: fromTool,
    ...(status === undefined ? {} : { status }),
    ...(failed === undefined ? {} : { failed }),
    ...(reason === undefined ? {} : { reason }),
  };
}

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
  environmentId: EnvironmentId,
  conversationId: ConversationId,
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

  const startReplayFetch = (
    key: string,
    targetEnvironmentId: EnvironmentId,
    batchIds: readonly string[],
  ) => {
    const scope = scopeRef.current;
    if (scope.key !== key) return;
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
    };
  }, [conversationId, environmentId]);

  function reloadActionReceipts() {
    if (scopeRef.current.key === currentKey) loadConversationViews(environmentId, conversationId);
  }

  async function saveView(input: RichViewSaveInput) {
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
        status: "loading",
        replayingViewIds: EMPTY_VIEW_ID_SET,
        failedViewIds: EMPTY_VIEW_ID_SET,
        reloadActionReceipts,
        requestReplay,
        saveView,
      };
}

function UnresolvedL2ViewCard({
  viewId,
  status,
  isReplaying,
  isFailed,
  onRequestViewReplay,
}: {
  readonly viewId: string;
  readonly status: ConversationRichViewsStatus;
  readonly isReplaying: boolean;
  readonly isFailed: boolean;
  readonly onRequestViewReplay?:
    | ((viewId: string, options?: RequestViewReplayOptions) => void)
    | undefined;
}) {
  const gt = useGT();
  const requestReplay = useEffectEvent((targetViewId: string) => {
    onRequestViewReplay?.(targetViewId);
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- triggers a single bounded host replay lookup for a newly observed L2 viewId
  useEffect(() => {
    if (status === "loading") return;
    requestReplay(viewId);
  }, [status, viewId]);

  const effectiveStatus: UnresolvedL2ReplayStatus =
    isReplaying || status === "loading"
      ? "loading"
      : isFailed || status === "error"
        ? "error"
        : "unavailable";
  const label =
    effectiveStatus === "loading"
      ? gt("Loading interactive view")
      : effectiveStatus === "error"
        ? gt("Could not load interactive view")
        : gt("Interactive view unavailable");
  return (
    <div
      data-slot="rich-view-pending"
      data-view-id={viewId}
      data-view-replay-status={effectiveStatus}
      data-tone={effectiveStatus === "error" ? "error" : undefined}
      role={effectiveStatus === "error" ? "alert" : "status"}
      aria-label={label}
    >
      <div data-slot="rich-fallback-main">
        <Info size={15} weight="regular" aria-hidden="true" data-slot="rich-fallback-icon" />
        <div data-slot="rich-fallback-copy">
          <p data-slot="rich-fallback-title">{label}</p>
          <p data-slot="rich-fallback-detail">
            {effectiveStatus === "loading" ? (
              <T>Waiting for verified view replay from the server…</T>
            ) : effectiveStatus === "error" ? (
              <T>Could not verify this interactive view with the server.</T>
            ) : (
              <T>This interactive view is not available in persisted replay.</T>
            )}
          </p>
        </div>
        {effectiveStatus === "error" && onRequestViewReplay !== undefined ? (
          <Button
            size="compact"
            variant="secondary"
            onClick={() => onRequestViewReplay(viewId, { force: true })}
          >
            <T>Retry</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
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
  readonly onReconcileActionReceipts?: (() => void) | undefined;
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
  const reconcile = useEffectEvent(() => onReconcileActionReceipts?.());
  // Bound reconciliation to a recently queued action. A pending or disconnected
  // host never leaves a receipt poll running indefinitely.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- refresh the durable outcome after background dispatch
  useEffect(() => {
    if (queuedActionId === null) return;
    const timers = [700, 2_500, 7_500].map((delay) => setTimeout(() => reconcile(), delay));
    return () => timers.forEach(clearTimeout);
  }, [queuedActionId]);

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

  if (extracted.l3 !== null && environmentId !== null) {
    return (
      <>
        {pendingL2Card}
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
  readonly onReconcileActionReceipts?: (() => void) | undefined;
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
  if (
    input.row.item.type === "user_message" &&
    input.environmentId !== null &&
    input.row.botBatchResults?.length
  ) {
    return (
      <RichContentHost
        registry={registry}
        l1EnvironmentId={input.environmentId}
        blocks={input.row.botBatchResults.map((card) => ({
          layer: "system",
          blockId: card.batchRequestId,
          card,
        }))}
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
