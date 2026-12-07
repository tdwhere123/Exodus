import {
  makeRichViewCommandEnvelope,
  type RichAnyView,
  type RichArtifactPreviewSelection,
} from "@exodus/client-runtime/content";
import {
  RichViewActionError,
  RichViewActionReceipt,
  RichViewId,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import type { HtmlRenderReference } from "@exodus/shared/htmlRender";
import { htmlRenderFromToolItem } from "@exodus/shared/toolOutput";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { exodusStreams, newExodusRequestId, useExodusDispatchCommand } from "~/state/exodus";
import { useAtomCommand } from "~/state/use-atom-command";
import { Info } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import type { RichHtmlRenderView } from "./html/RichHtmlRenderCard";
import { feedbackWithReceipts } from "./richActionFeedback";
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

const decodeRichViewReceipt = Schema.decodeUnknownOption(RichViewActionReceipt);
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

/** Reads an L2 exodus_ui view strictly from the authoritative persisted replay map. */
export function extractL2RichViewBlock(
  row: TimelineWindowItem,
  persistedViewsById?: ReadonlyMap<string, RichAnyView>,
): RichAnyView | null {
  const { item } = row;
  if (item.type !== "dynamic_tool") return null;
  if (resolveExodusMcpToolId(item.toolName) !== "exodus_ui") return null;
  const output = unwrapToolOutput(item.output);
  if (output === null) return null;

  const viewId = readL2ViewId(output);
  if (viewId === null) return null;
  return persistedViewsById?.get(viewId) ?? null;
}

function extractPendingL2ViewId(
  row: TimelineWindowItem,
  persistedViewsById?: ReadonlyMap<string, RichAnyView>,
): string | null {
  const { item } = row;
  if (item.type !== "dynamic_tool") return null;
  if (resolveExodusMcpToolId(item.toolName) !== "exodus_ui") return null;
  const output = unwrapToolOutput(item.output);
  if (output === null) return null;
  const viewId = readL2ViewId(output);
  if (viewId === null) return null;
  return persistedViewsById?.has(viewId) ? null : viewId;
}

interface ExtractedL3HtmlRender {
  readonly viewId: string;
  readonly htmlRender: HtmlRenderReference;
  readonly status?: RichHtmlRenderView["status"] | undefined;
  readonly failed?: boolean | undefined;
  readonly reason?: string | undefined;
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
  const l2 = extractL2RichViewBlock(row, persistedViewsById);
  const l2PendingViewId = l2 === null ? extractPendingL2ViewId(row, persistedViewsById) : null;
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
  const currentKey = JSON.stringify([environmentId, conversationId]);
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly viewsById: ReadonlyMap<string, RichAnyView>;
    readonly actionReceipts: readonly RichViewActionReceipt[];
    readonly status: "ready" | "error";
  } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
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

  const fetchViews = useEffectEvent(
    (
      targetEnvironmentId: EnvironmentId,
      targetConversationId: ConversationId,
      signal: AbortSignal,
    ) =>
      listViews(
        { environmentId: targetEnvironmentId, input: { conversationId: targetConversationId } },
        { signal },
      ),
  );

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
          { environmentId: targetEnvironmentId, input: { viewId: RichViewId.make(viewId) } },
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

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads persisted server-replayed L2 rich views for the active conversation
  useEffect(() => {
    const key = JSON.stringify([environmentId, conversationId]);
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
    let cancelled = false;
    void fetchViews(environmentId, conversationId, controller.signal)
      .catch(() => ({ _tag: "Failure" as const }))
      .then((result) => {
        if (cancelled || scopeRef.current.generation !== generation) return;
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
    return () => {
      cancelled = true;
      controller.abort();
      if (scopeRef.current.generation === generation) {
        scopeRef.current.controller = null;
        scopeRef.current.inFlight = false;
        scopeRef.current.activeBatchIds.clear();
        scopeRef.current.generation += 1;
      }
    };
  }, [conversationId, environmentId, reloadNonce]);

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
        reloadActionReceipts: () => setReloadNonce((nonce) => nonce + 1),
        requestReplay,
      }
    : {
        viewsById: EMPTY_VIEWS_MAP,
        actionReceipts: EMPTY_RECEIPTS,
        status: "loading",
        replayingViewIds: EMPTY_VIEW_ID_SET,
        failedViewIds: EMPTY_VIEW_ID_SET,
        reloadActionReceipts: () => setReloadNonce((nonce) => nonce + 1),
        requestReplay,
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

function ConnectedHtmlRenderHost({
  environmentId,
  baseBlocks,
  l3,
  registry,
  onOpenArtifactPreview,
  onJumpToSource,
  htmlFrameOptions,
  onServerAction,
  actionFeedbackByComponentId,
}: {
  readonly environmentId: EnvironmentId;
  readonly baseBlocks: readonly RichContentBlock[];
  readonly l3: ExtractedL3HtmlRender;
  readonly registry: RichContentRegistry;
  readonly onJumpToSource?: RichContentHostProps["onJumpToSource"];
  readonly onOpenArtifactPreview?: ((selection: RichArtifactPreviewSelection) => void) | undefined;
  readonly htmlFrameOptions?: RichContentHostProps["htmlFrameOptions"];
  readonly onServerAction?:
    | ((envelope: RichViewServerActionEnvelope) => void | Promise<unknown>)
    | undefined;
  readonly actionFeedbackByComponentId?:
    | Readonly<Record<string, RichComponentActionFeedback>>
    | undefined;
}) {
  const resource = {
    _tag: "attachment" as const,
    attachmentId: l3.htmlRender.attachmentId,
    disposition: "inline" as const,
  };
  const assetUrl = useAssetUrlState(environmentId, resource);
  const refreshAssetUrl = useAssetUrlRefresh(environmentId, resource);

  const htmlBlock: RichHtmlRenderView = {
    kind: "html_render",
    viewId: l3.viewId,
    htmlRender: l3.htmlRender,
    src: assetUrl._tag === "Success" ? assetUrl.url : null,
    status:
      l3.status ??
      (assetUrl._tag === "Success"
        ? "ready"
        : assetUrl._tag === "Failure"
          ? "unavailable"
          : "loading"),
    ...(l3.failed || assetUrl._tag === "Failure" ? { failed: true } : {}),
    ...(l3.reason === undefined ? {} : { reason: l3.reason }),
  };

  return (
    <RichContentHost
      blocks={[...baseBlocks, htmlBlock]}
      registry={registry}
      htmlFrameOptions={{
        ...htmlFrameOptions,
        onRequestExpandedSrc: htmlFrameOptions?.onRequestExpandedSrc ?? refreshAssetUrl,
      }}
      onJumpToSource={onJumpToSource}
      {...(onOpenArtifactPreview === undefined ? {} : { onOpenArtifactPreview })}
      {...(onServerAction === undefined ? {} : { onServerAction })}
      {...(actionFeedbackByComponentId === undefined ? {} : { actionFeedbackByComponentId })}
    />
  );
}

function ConnectedRichContentSlot({
  environmentId,
  row,
  extracted,
  persistedViewsStatus,
  actionReceipts,
  onReconcileActionReceipts,
  replayingViewIds,
  failedViewIds,
  onRequestViewReplay,
  registry,
  onOpenArtifactPreview,
  onJumpToSource,
  htmlFrameOptions,
}: {
  readonly environmentId: EnvironmentId | null;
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
  const requestIds = useRef(new Map<string, ReturnType<typeof newExodusRequestId>>());
  const [feedbackByComponentId, setFeedbackByComponentId] = useState<
    Readonly<Record<string, RichComponentActionFeedback>>
  >({});
  const actionFeedback = feedbackWithReceipts(
    feedbackByComponentId,
    actionReceipts,
    extracted.l2?.viewId ?? null,
  );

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
          const requestId = requestIds.current.get(envelope.actionId) ?? newExodusRequestId();
          requestIds.current.set(envelope.actionId, requestId);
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
            setFeedbackByComponentId((prev) => ({
              ...prev,
              [envelope.componentId]: { status: "error", error },
            }));
            return { status: "error" as const, error };
          }
          if (result._tag === "Success" && result.value.outcome.kind === "success") {
            const receipt = decodeRichViewReceipt(result.value.outcome.value);
            if (Option.isSome(receipt)) {
              requestIds.current.delete(envelope.actionId);
              setFeedbackByComponentId((prev) => ({
                ...prev,
                [envelope.componentId]: { status: "committed", receipt: receipt.value },
              }));
              return { status: "committed" as const, receipt: receipt.value };
            }
          }
          const rawError =
            result._tag === "Success" && result.value.outcome.kind === "error"
              ? result.value.outcome.error
              : { _tag: "internal_fault" as const };
          const decodedError = decodeRichViewActionError(rawError);
          const error = Option.isSome(decodedError)
            ? decodedError.value
            : ({ _tag: "internal_fault" } as RichViewActionError);
          setFeedbackByComponentId((prev) => ({
            ...prev,
            [envelope.componentId]: { status: "error", error },
          }));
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
          onJumpToSource={onJumpToSource}
          {...(handleOpenArtifactPreview === undefined
            ? {}
            : { onOpenArtifactPreview: handleOpenArtifactPreview })}
          {...(htmlFrameOptions === undefined ? {} : { htmlFrameOptions })}
          {...(handleServerAction === undefined ? {} : { onServerAction: handleServerAction })}
          actionFeedbackByComponentId={actionFeedback}
        />
      ) : null}
    </>
  );
}

export function renderTimelineRichContent(input: {
  readonly row: TimelineWindowItem;
  readonly environmentId: EnvironmentId | null;
  readonly persistedViewsById?: ReadonlyMap<string, RichAnyView> | undefined;
  readonly persistedViewsStatus?: ConversationRichViewsStatus | undefined;
  readonly actionReceipts?: readonly RichViewActionReceipt[] | undefined;
  readonly onReconcileActionReceipts?: (() => void) | undefined;
  readonly replayingViewIds?: ReadonlySet<string> | undefined;
  readonly failedViewIds?: ReadonlySet<string> | undefined;
  readonly onRequestViewReplay?:
    | ((viewId: string, options?: RequestViewReplayOptions) => void)
    | undefined;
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
  const extracted = extractTimelineRichContent(input.row, input.persistedViewsById);
  if (extracted === null) return null;
  return (
    <ConnectedRichContentSlot
      environmentId={input.environmentId}
      row={input.row}
      extracted={extracted}
      persistedViewsStatus={input.persistedViewsStatus ?? "ready"}
      actionReceipts={input.actionReceipts ?? EMPTY_RECEIPTS}
      onReconcileActionReceipts={input.onReconcileActionReceipts}
      replayingViewIds={input.replayingViewIds}
      failedViewIds={input.failedViewIds}
      onRequestViewReplay={input.onRequestViewReplay}
      registry={registry}
      onOpenArtifactPreview={input.onOpenArtifactPreview}
      onJumpToSource={input.onJumpToSource}
      htmlFrameOptions={input.htmlFrameOptions}
    />
  );
}
