import { arrayElementsEqual, parseThreadKey } from "@exodus/client-runtime/protocol/identity";
import type { EnvironmentThreadState } from "@exodus/client-runtime/execution";
import {
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  makeTimelineWindowPageRequest,
} from "@exodus/client-runtime/conversation/timeline";
import type {
  ConversationReadAnchor,
  TimelineRulerResponse,
  TimelineWindowAroundResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import {
  BindingId,
  type ConversationId,
  type EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { environmentThreadDetails } from "~/state/threads";
import { useStableCallback } from "~/ui/hooks/useStableCallback";

import type { TimelineQueries } from "./timelineQueries";
import {
  emptyTimeline,
  mergeTimelinePage,
  openTimelineWindow,
  readAnchorKey,
  refreshTimelineTail,
  timelineItemKey,
  type TimelineAnchorTarget,
  type TimelineState,
} from "./timelineState";

type NativeAnchorTarget = Exclude<TimelineAnchorTarget, { readonly roomMessageKey: string }>;

interface RetainedTimelineWindow {
  readonly retentionKey: string;
  readonly window: TimelineState;
}

const retainedTimelineWindows = new Map<ConversationId, RetainedTimelineWindow>();
/** Distinct from a live projection so a restored window still reconciles once. */
const restoredTimelineSync = new Map<string, TimelineWindowItem["item"]>();

export function clearRetainedTimelineWindows() {
  retainedTimelineWindows.clear();
}

/** Stable cache identity for one environment session, its grants, and history validity. */
export function timelineRetentionKey(input: {
  readonly environmentId: string;
  readonly environmentGeneration: number;
  readonly sessionPermissions: string;
}): string {
  return `${input.environmentId}\n${input.environmentGeneration}\n${input.sessionPermissions}`;
}

export function timelineSessionPermissionKey(session: {
  readonly authenticated: boolean;
  readonly permissions?: readonly string[] | undefined;
  readonly scopes?: readonly string[] | undefined;
}): string {
  const grants = session.permissions ?? session.scopes ?? [];
  return `${session.authenticated ? "auth" : "anon"}:${[...grants].sort().join(",")}`;
}

/** Changes only when a binding's history is invalidated, not on ordinary turns. */
export function timelineHistoryEpoch(
  bindings: readonly {
    readonly bindingId: string;
    readonly status: string;
    readonly invalidationReason: string | null;
    readonly version: number;
  }[],
): string {
  return bindings
    .filter((binding) => binding.status === "invalidated")
    .map(
      (binding) => `${binding.bindingId}\t${binding.invalidationReason ?? ""}\t${binding.version}`,
    )
    .sort()
    .join("\n");
}

function rememberTimelineWindow(
  conversationId: ConversationId,
  retentionKey: string,
  state: TimelineState,
) {
  retainedTimelineWindows.set(conversationId, { retentionKey, window: state });
}

/** A jump that never returns must not leave Loading up for minutes. */
const JUMP_ATTEMPT_LIMIT_MS = 8000;

function blankWindowView(conversationId: ConversationId, identity: string | null): WindowView {
  return {
    window: emptyTimeline,
    ruler: null,
    ready: false,
    scrollVersion: 0,
    syncedItems: undefined,
    retentionKey: identity,
    historyEpoch: "",
    conversationId,
  };
}

function restoredWindowView(
  conversationId: ConversationId,
  retentionKey: string,
  window: TimelineState,
): WindowView {
  return {
    window,
    ruler: null,
    ready: true,
    scrollVersion: 0,
    syncedItems: restoredTimelineSync,
    retentionKey,
    historyEpoch: "",
    conversationId,
  };
}

function initialWindowView(conversationId: ConversationId, identity: string | null): WindowView {
  // Unknown grants are not a session. Do not read or delete another key's window.
  if (identity === null) return blankWindowView(conversationId, null);
  const retained = retainedTimelineWindows.get(conversationId);
  if (!retained || retained.retentionKey !== identity) {
    return blankWindowView(conversationId, identity);
  }
  return restoredWindowView(conversationId, identity, retained.window);
}

type Operation =
  | { readonly kind: "latest" | "refresh" }
  | { readonly kind: "jump"; readonly target: NativeAnchorTarget; readonly revealLoaded?: true }
  | { readonly kind: "older" | "newer" };

export type TimelineLiveItems = ReadonlyMap<string, TimelineWindowItem["item"]>;

type LiveItemsBindingsInput =
  | readonly [string, string][]
  | {
      readonly activeBindingId: string | null;
      readonly bindings: readonly [string, string][];
    };

interface LiveItemsAtomMeta {
  readonly bindingIds: ReadonlyArray<string>;
  readonly slices: ReadonlyArray<unknown>;
  readonly drainingBindingIds: ReadonlySet<string>;
  readonly settledCarryover: ReadonlyMap<string, TimelineWindowItem["item"]>;
}

const liveItemsMetaByMap = new WeakMap<TimelineLiveItems, LiveItemsAtomMeta>();

function isHistoricalSegmentSettled(state: EnvironmentThreadState): boolean {
  if (state.status === "deleted" || state.status === "absent" || Option.isSome(state.error)) {
    return true;
  }
  if (state.status !== "live") return false;
  return !Option.exists(
    state.data,
    (projection) =>
      projection.runs.some(
        (run) =>
          run.status === "preparing" ||
          run.status === "queued" ||
          run.status === "starting" ||
          run.status === "running",
      ) ||
      projection.turnItems.some(
        (item) =>
          item.status === "pending" ||
          item.status === "running" ||
          (item.type === "assistant_message" && item.streaming),
      ),
  );
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const entry of left) {
    if (!right.has(entry)) return false;
  }
  return true;
}

export const liveItemsAtom = Atom.family((bindingsKey: string) => {
  const parsed = JSON.parse(bindingsKey) as LiveItemsBindingsInput;
  const rawPairs = Array.isArray(parsed)
    ? parsed
    : (parsed as { readonly bindings: readonly [string, string][] }).bindings;
  const scopedActiveBindingId = Array.isArray(parsed)
    ? undefined
    : (parsed as { readonly activeBindingId: string | null }).activeBindingId;
  const bindings = rawPairs.map(([bindingId, key]) => {
    const ref = parseThreadKey(key);
    return {
      bindingId: BindingId.make(bindingId),
      ref,
      environmentId: ref.environmentId,
      threadId: ref.threadId,
      atom: environmentThreadDetails.timelineVisibleTurnItemsAtom(ref),
    };
  });
  const distinctEnvironmentIds: readonly EnvironmentId[] = [
    ...new Set(bindings.map((entry) => entry.environmentId)),
  ];

  return Atom.make((get): TimelineLiveItems => {
    const previousItems = Option.getOrNull(get.self<TimelineLiveItems>());
    const previousMeta = previousItems ? liveItemsMetaByMap.get(previousItems) : undefined;
    const filterInactiveHistory =
      scopedActiveBindingId !== undefined &&
      typeof environmentThreadDetails.activeThreadIdsAtom === "function";

    const nextDraining = new Set<string>();
    const nextCarryover = new Map(previousMeta?.settledCarryover);
    let carryoverChanged = false;

    if (filterInactiveHistory) {
      const runningThreadIds = new Set<string>();
      for (const envId of distinctEnvironmentIds) {
        for (const id of get(environmentThreadDetails.activeThreadIdsAtom(envId))) {
          runningThreadIds.add(id);
        }
      }
      for (const entry of bindings) {
        if (entry.bindingId === scopedActiveBindingId) continue;
        if (runningThreadIds.has(entry.threadId)) {
          nextDraining.add(entry.bindingId);
        } else if (previousMeta?.drainingBindingIds.has(entry.bindingId)) {
          const detailStateAtom =
            typeof environmentThreadDetails.stateAtom === "function"
              ? environmentThreadDetails.stateAtom(entry.ref)
              : null;
          const detailState = detailStateAtom !== null ? get.once(detailStateAtom) : null;
          if (
            detailStateAtom !== null &&
            detailState !== null &&
            !isHistoricalSegmentSettled(detailState)
          ) {
            nextDraining.add(entry.bindingId);
            get.subscribe(detailStateAtom, (nextState) => {
              if (isHistoricalSegmentSettled(nextState)) get.refreshSelf();
            });
          } else {
            for (const { item } of get.once(entry.atom)) {
              nextCarryover.set(
                timelineItemKey({ bindingId: entry.bindingId, turnItemId: item.id }),
                item,
              );
            }
            carryoverChanged = true;
          }
        }
      }
    }

    const activeEntries = filterInactiveHistory
      ? bindings.filter(
          (entry) => entry.bindingId === scopedActiveBindingId || nextDraining.has(entry.bindingId),
        )
      : bindings;

    const currentBindingIds = activeEntries.map((entry) => entry.bindingId);
    const currentSlices = activeEntries.map((entry) => get(entry.atom));
    if (
      !carryoverChanged &&
      previousItems !== null &&
      previousMeta !== undefined &&
      sameStringSet(previousMeta.drainingBindingIds, nextDraining) &&
      arrayElementsEqual(previousMeta.bindingIds, currentBindingIds) &&
      arrayElementsEqual(previousMeta.slices, currentSlices)
    ) {
      return previousItems;
    }

    const items = new Map<string, TimelineWindowItem["item"]>(nextCarryover);
    for (let index = 0; index < activeEntries.length; index += 1) {
      const { bindingId } = activeEntries[index]!;
      const rows = currentSlices[index] as ReturnType<
        typeof environmentThreadDetails.timelineVisibleTurnItemsAtom
      > extends Atom.Atom<infer R>
        ? R
        : never;
      for (const { item } of rows) {
        items.set(timelineItemKey({ bindingId, turnItemId: item.id }), item);
      }
    }
    liveItemsMetaByMap.set(items, {
      bindingIds: currentBindingIds,
      slices: currentSlices,
      drainingBindingIds: nextDraining,
      settledCarryover: nextCarryover,
    });
    return items;
  }).pipe(Atom.setIdleTTL(0));
});

interface WindowView {
  readonly window: typeof emptyTimeline;
  readonly ruler: TimelineRulerResponse | null;
  readonly ready: boolean;
  readonly scrollVersion: number;
  readonly syncedItems: TimelineLiveItems | undefined;
  readonly retentionKey: string | null;
  readonly historyEpoch: string;
  readonly conversationId: ConversationId;
}

type OperationResult =
  | {
      readonly ok: true;
      readonly response: TimelineWindowAroundResponse | null;
      readonly ruler?: TimelineRulerResponse | null;
    }
  | { readonly ok: false };

async function fetchTimelineOperation(
  queries: TimelineQueries,
  conversationId: ConversationId,
  operation: Operation,
  cursor: TimelineState["olderCursor"] | TimelineState["newerCursor"],
  { signal }: AbortController,
): Promise<OperationResult> {
  try {
    if (operation.kind === "jump") {
      const response = await queries.windowAround(
        "anchorId" in operation.target
          ? makeTimelineWindowAroundAnchorRequest({ conversationId, ...operation.target })
          : makeTimelineWindowAroundTurnItemRequest({ conversationId, ...operation.target }),
        signal,
      );
      return response.conversationId !== conversationId ? { ok: false } : { ok: true, response };
    }
    if ((operation.kind === "older" || operation.kind === "newer") && cursor) {
      const response = await queries.windowAround(
        makeTimelineWindowPageRequest({ conversationId, cursor, direction: operation.kind }),
        signal,
      );
      return response.conversationId !== conversationId ? { ok: false } : { ok: true, response };
    }
    if (queries.latestSnapshot) {
      const snapshot = await queries.latestSnapshot(signal);
      if (
        snapshot.ruler.conversationId !== conversationId ||
        (snapshot.window && snapshot.window.conversationId !== conversationId)
      ) {
        return { ok: false };
      }
      return { ok: true, response: snapshot.window, ruler: snapshot.ruler };
    }
    const response = await queries.latest(signal);
    return response && response.conversationId !== conversationId
      ? { ok: false }
      : { ok: true, response };
  } catch {
    return { ok: false };
  }
}

export function useTimelineWindow({
  conversationId,
  enabled,
  visible,
  queries,
  liveItems,
  committed,
  retentionKey = "",
  historyEpoch = "",
}: {
  readonly conversationId: ConversationId;
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly queries: TimelineQueries | undefined;
  readonly liveItems: TimelineLiveItems | undefined;
  readonly committed: ConversationReadAnchor | null;
  /** Null while environment or session grants are still unknown. */
  readonly retentionKey?: string | null;
  /** Invalidated-history generation. A response from an older generation is dropped. */
  readonly historyEpoch?: string;
}) {
  // Null grants are unknown. They must not inherit the previous session's key.
  const identity: string | null = retentionKey === null ? null : retentionKey;
  const [view, setView] = useState<WindowView>(() => initialWindowView(conversationId, identity));
  const [pending, setPending] = useState<Operation["kind"] | null>(null);
  const [failed, setFailed] = useState<Operation | null>(null);
  const [jumpMissed, setJumpMissed] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const activeOperation = useRef<Operation | null>(null);
  const jumpAttemptTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queuedJump = useRef<Extract<Operation, { readonly kind: "jump" }> | null>(null);
  const activeRequestEpoch = useRef(historyEpoch);
  const appliedScope = useRef<{ identity: string | null; conversationId: ConversationId } | null>(
    null,
  );
  const scopeChanged = view.conversationId !== conversationId || view.retentionKey !== identity;
  // Never render a previous grant's history, even before effects commit. Reading
  // the retained window does not evict data or cancel work for an abandoned render.
  let visibleView = view;
  if (scopeChanged) {
    visibleView = initialWindowView(conversationId, identity);
    setView(visibleView);
    if (pending !== null) setPending(null);
    if (failed !== null) setFailed(null);
    if (jumpMissed) setJumpMissed(false);
  }
  const currentContext = useStableCallback(() => ({
    identity,
    conversationId,
    historyEpoch,
    visibleView,
    enabled,
    queries,
    liveItems,
  }));
  // Child layout handlers can issue a jump before the parent's layout effect.
  // Reconcile ownership on both paths, always using the latest committed inputs.
  function reconcileRequestScope(nextId: ConversationId, nextIdentity: string | null) {
    const previous = appliedScope.current;
    if (previous?.identity === nextIdentity && previous.conversationId === nextId) {
      return;
    }
    if (previous !== null) {
      if (previous.conversationId !== nextId) queuedJump.current = null;
      else if (activeOperation.current?.kind === "jump")
        queuedJump.current = activeOperation.current;
      activeRequest.current?.abort();
      activeRequest.current = null;
      activeOperation.current = null;
      if (jumpAttemptTimer.current !== null) {
        clearTimeout(jumpAttemptTimer.current);
        jumpAttemptTimer.current = null;
      }
    }
    // Unknown grants hide the transcript without destroying its confirmed cache.
    if (nextIdentity !== null) {
      const retained = retainedTimelineWindows.get(nextId);
      if (retained && retained.retentionKey !== nextIdentity) {
        retainedTimelineWindows.delete(nextId);
      }
    }
    appliedScope.current = { identity: nextIdentity, conversationId: nextId };
  }
  const hasQueries = queries !== undefined;
  const epochStale = identity !== null && visibleView.historyEpoch !== historyEpoch;
  const needsRefresh =
    identity !== null &&
    (!visibleView.ready ||
      epochStale ||
      visibleView.syncedItems !== liveItems ||
      visibleView.window.hasNewer);
  const pendingRefresh = visibleView.window.mode === "live" && needsRefresh;
  const settled =
    visibleView.ready && !pendingRefresh && pending === null && failed === null && !scopeChanged;

  const run = async function runOperation(operation: Operation) {
    const {
      identity: requestIdentity,
      conversationId: requestConversationId,
      historyEpoch: requestEpoch,
      visibleView,
      enabled,
      queries,
      liveItems,
    } = currentContext();
    reconcileRequestScope(requestConversationId, requestIdentity);
    if (!enabled || !queries) return;
    if (requestIdentity === null) {
      if (operation.kind === "jump") queuedJump.current = operation;
      return;
    }
    const { kind } = operation;
    // A jump must not abort the first load. That used to leave a blank ready window.
    // When nothing is in flight yet, the jump itself is that first load.
    if (kind === "jump" && !visibleView.ready && activeRequest.current) {
      queuedJump.current = operation;
      return;
    }
    const page = kind === "older" || kind === "newer";
    const cursor =
      kind === "older" ? visibleView.window.olderCursor : visibleView.window.newerCursor;
    if (page && (!cursor || activeRequest.current)) return;

    activeRequest.current?.abort();
    const request = new AbortController();
    activeRequest.current = request;
    activeOperation.current = operation;
    activeRequestEpoch.current = requestEpoch;
    setPending(kind);
    setFailed(null);
    if (jumpAttemptTimer.current !== null) {
      clearTimeout(jumpAttemptTimer.current);
      jumpAttemptTimer.current = null;
    }
    if (kind === "jump") {
      const timer = setTimeout(() => {
        if (jumpAttemptTimer.current === timer) jumpAttemptTimer.current = null;
        if (activeRequest.current !== request) return;
        const current = currentContext();
        if (
          current.identity !== requestIdentity ||
          current.conversationId !== requestConversationId
        )
          return;
        // The epoch moved while this jump was waiting. Drop the old request and
        // locate again on the current generation instead of leaving pending set.
        const epochMoved = current.historyEpoch !== requestEpoch;
        request.abort();
        activeRequest.current = null;
        activeOperation.current = null;
        setPending(null);
        if (epochMoved) {
          void runOperation(operation);
          return;
        }
        setJumpMissed(true);
        void runOperation({ kind: "latest" });
      }, JUMP_ATTEMPT_LIMIT_MS);
      jumpAttemptTimer.current = timer;
    }
    const result = await fetchTimelineOperation(
      queries,
      requestConversationId,
      operation,
      cursor,
      request,
    );
    if (jumpAttemptTimer.current !== null && activeRequest.current === request) {
      clearTimeout(jumpAttemptTimer.current);
      jumpAttemptTimer.current = null;
    }
    if (activeRequest.current === request) {
      activeRequest.current = null;
      activeOperation.current = null;
      setPending(null);
    }
    const current = currentContext();
    const epochChanged = current.historyEpoch !== requestEpoch;
    const sameConversation =
      current.identity === requestIdentity && current.conversationId === requestConversationId;
    // The first window stays hidden while the user's jump is still outstanding.
    if (
      queuedJump.current &&
      !visibleView.ready &&
      operation.kind !== "jump" &&
      !request.signal.aborted &&
      sameConversation
    ) {
      const next = queuedJump.current;
      queuedJump.current = null;
      void runOperation(next);
      return;
    }
    // A later grant or history generation must not adopt this response.
    if (request.signal.aborted || !sameConversation || epochChanged) {
      if (
        epochChanged &&
        sameConversation &&
        !request.signal.aborted &&
        operation.kind === "jump"
      ) {
        void runOperation(operation);
      }
      return;
    }
    if (!result.ok) {
      // A cold jump is the only load so far. Missing the hit must not block the latest window.
      if (operation.kind === "jump" && !visibleView.ready) {
        setJumpMissed(true);
        return;
      }
      setFailed(operation);
      return;
    }
    if (operation.kind === "jump") setJumpMissed(false);
    const { response, ruler } = result;
    const jumpTarget = operation.kind === "jump" ? operation.target : null;
    const stillCurrent = (previous: WindowView) =>
      previous.conversationId === requestConversationId &&
      previous.retentionKey === requestIdentity;
    setView((previous) => {
      if (!stillCurrent(previous)) return previous;
      if (response && page) {
        const window = mergeTimelinePage(previous.window, response, kind);
        rememberTimelineWindow(requestConversationId, requestIdentity, window);
        return { ...previous, window, historyEpoch: requestEpoch };
      }
      if (response && jumpTarget) {
        const opened = openTimelineWindow(response, "anchored");
        const targetLoaded =
          "bindingId" in jumpTarget &&
          previous.window.items.some(
            (item) =>
              item.bindingId === jumpTarget.bindingId && item.turnItemId === jumpTarget.turnItemId,
          );
        // Passive navigation preserves the cached body; an explicit source jump
        // must reveal its target even if loaded but offscreen.
        if (targetLoaded && !(operation.kind === "jump" && operation.revealLoaded)) {
          return { ...previous, ready: true, historyEpoch: requestEpoch };
        }
        rememberTimelineWindow(requestConversationId, requestIdentity, opened);
        return {
          ...previous,
          window: opened,
          ready: true,
          historyEpoch: requestEpoch,
          scrollVersion: previous.scrollVersion + 1,
        };
      }
      const opened = response
        ? kind === "refresh"
          ? refreshTimelineTail(previous.window, response)
          : openTimelineWindow(response, "live")
        : emptyTimeline;
      rememberTimelineWindow(requestConversationId, requestIdentity, opened);
      return {
        ...previous,
        window: opened,
        ruler: ruler !== undefined ? ruler : previous.ruler,
        ready: true,
        historyEpoch: requestEpoch,
        syncedItems: liveItems,
        scrollVersion:
          previous.scrollVersion + (kind === "latest" && opened !== previous.window ? 1 : 0),
      };
    });
  };

  function abandonUnpaintedJump() {
    if (currentContext().identity === null) return;
    if (activeOperation.current && activeOperation.current.kind !== "jump") return;
    if (jumpAttemptTimer.current !== null) {
      clearTimeout(jumpAttemptTimer.current);
      jumpAttemptTimer.current = null;
    }
    if (activeOperation.current?.kind === "jump") {
      activeRequest.current?.abort();
      activeRequest.current = null;
      activeOperation.current = null;
      queuedJump.current = null;
      setPending(null);
    }
    setJumpMissed(true);
    void run({ kind: "latest" });
  }

  const flushQueuedJump = useEffectEvent(() => {
    const operation = queuedJump.current;
    if (!operation) return;
    queuedJump.current = null;
    void run(operation);
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Start a jump that was held for an in-flight load or unknown grants.
  useEffect(() => {
    if (identity === null || !queuedJump.current) return;
    if (
      activeRequest.current &&
      (!visibleView.ready || pending !== "jump" || activeOperation.current?.kind !== "jump")
    )
      return;
    flushQueuedJump();
  }, [identity, visibleView.ready, pending]);

  const relocateStaleJump = useEffectEvent((epoch: string) => {
    const operation = activeOperation.current;
    if (operation?.kind !== "jump" || activeRequestEpoch.current === epoch) return;
    const request = activeRequest.current;
    if (!request) return;
    request.abort();
    if (activeRequest.current === request) {
      activeRequest.current = null;
      activeOperation.current = null;
    }
    if (jumpAttemptTimer.current !== null) {
      clearTimeout(jumpAttemptTimer.current);
      jumpAttemptTimer.current = null;
    }
    setPending(null);
    void run(operation);
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- A new history generation must cancel the jump that started on the previous one.
  useLayoutEffect(() => {
    reconcileRequestScope(conversationId, identity);
    if (identity !== null) relocateStaleJump(historyEpoch);
  }, [conversationId, historyEpoch, identity, reconcileRequestScope]);

  const refresh = useEffectEvent(
    () => void run({ kind: visibleView.ready ? "refresh" : "latest" }),
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Coalesce thread projection updates before refreshing the server-owned timeline window.
  useEffect(() => {
    if (!visibleView.ready && (queuedJump.current || activeOperation.current?.kind === "jump")) {
      return;
    }
    if (
      identity === null ||
      !enabled ||
      !hasQueries ||
      !visible ||
      !needsRefresh ||
      pending ||
      failed ||
      (visibleView.window.mode === "anchored" && !epochStale)
    )
      return;
    const timer = setTimeout(refresh, visibleView.ready ? 150 : 0);
    return () => clearTimeout(timer);
  }, [
    enabled,
    hasQueries,
    visible,
    needsRefresh,
    pending,
    failed,
    visibleView.window.mode,
    visibleView.ready,
    identity,
    epochStale,
  ]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Reconcile aborted RPC ownership when a hidden or StrictMode view reconnects its effects.
  useLayoutEffect(() => {
    const interrupted = activeOperation.current;
    if (interrupted !== null && activeRequest.current === null) {
      activeOperation.current = null;
      if (interrupted.kind === "jump" && queuedJump.current === null) {
        queuedJump.current = interrupted;
      }
      setPending(null);
    }
    return () => {
      if (jumpAttemptTimer.current !== null) {
        clearTimeout(jumpAttemptTimer.current);
        jumpAttemptTimer.current = null;
      }
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, []);

  const [cursorPosition, setCursorPosition] = useState<{
    key: string;
    version: number;
    item: TimelineWindowItem;
  } | null>(null);
  const cursorKey = committed?.kind === "timeline_item" ? readAnchorKey(committed) : null;
  const lookupCursor =
    visibleView.window.mode === "live" &&
    visibleView.ready &&
    cursorKey !== null &&
    !visibleView.window.items.some((item) => timelineItemKey(item) === cursorKey);

  const loadCursorPosition = useEffectEvent(
    async (key: string, version: number, signal: AbortSignal) => {
      if (!queries || committed?.kind !== "timeline_item") return;
      try {
        const response = await queries.windowAround(
          makeTimelineWindowAroundTurnItemRequest({
            conversationId,
            bindingId: committed.bindingId,
            turnItemId: committed.turnItemId,
            beforeCount: 0,
            afterCount: 0,
          }),
          signal,
        );
        const item = response.items[0];
        if (
          !signal.aborted &&
          item &&
          timelineItemKey(item) === key &&
          response.snapshotVersion === version &&
          response.conversationId === conversationId
        ) {
          setCursorPosition({ key, version: response.snapshotVersion, item });
        }
      } catch {
        // The bounded live window provides no ordering proof for an unresolved cursor.
      }
    },
  );
  const snapshotVersion = visibleView.window.snapshotVersion;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Resolve the native committed anchor against the active timeline snapshot.
  useEffect(() => {
    if (!enabled || !visible || !lookupCursor || cursorKey === null || snapshotVersion === null)
      return;
    const request = new AbortController();
    const timer = setTimeout(
      () => void loadCursorPosition(cursorKey, snapshotVersion, request.signal),
      0,
    );
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [enabled, visible, lookupCursor, cursorKey, snapshotVersion]);

  return {
    ...visibleView,
    settled,
    pending: scopeChanged || identity === null ? null : pending,
    failed: scopeChanged || identity === null ? null : failed,
    jumpMissed: scopeChanged || identity === null ? false : jumpMissed,
    cursorItem:
      cursorPosition?.key === cursorKey &&
      cursorPosition.version === visibleView.window.snapshotVersion
        ? cursorPosition.item
        : null,
    isReadBlocked: () => needsRefresh || failed !== null || activeRequest.current !== null,
    abandonUnpaintedJump,
    run,
  };
}
