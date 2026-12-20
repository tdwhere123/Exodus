import {
  isOrchestrationV2WorkActive,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadDetailSnapshot,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type {
  EnvironmentId as EnvironmentIdType,
  ThreadId as ThreadIdType,
} from "@exodus/contracts/protocol/identity";
import { pendingBackgroundTurnItems } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient } from "effect/http";

import * as RemoteEnvironmentAuthorization from "../../../../access/session/service.ts";
import * as ManagedRelay from "../../../../host/connection/relay/managedRelay.ts";
import * as Persistence from "../../../../host/connection/storage/persistence.ts";
import * as EnvironmentSupervisor from "../../../../host/connection/supervisor/supervisor.ts";
import { request } from "../../../../transport/rpc/client.ts";
import { applyThreadHistoryPage, threadStreamWindow } from "../../../threadStream.ts";
import { fetchEnvironmentThreadHistoryPage } from "../threadHistoryHttp.ts";
import * as ThreadHistoryController from "./threadHistoryController.ts";
import {
  clearActiveHistoryLoading,
  deferredWorkCursor,
  EMPTY_THREAD_HISTORY_META,
  isActiveHistoryRequestCursor,
  type ThreadHistoryMeta,
} from "./threadHistoryMerge.ts";
import { type EnvironmentThreadState } from "../threadState.ts";
import {
  WORK_HISTORY_CHANGED_ERROR,
  formatHistoryError,
  settleTurnItems,
  shouldPersistThread,
  startsTurn,
} from "./threadStateHelpers.ts";

export interface ThreadHistoryLiveContext {
  readonly environmentId: EnvironmentIdType;
  readonly threadId: ThreadIdType;
  readonly supervisor: Context.Service.Shape<typeof EnvironmentSupervisor.EnvironmentSupervisor>;
  readonly cache: Context.Service.Shape<typeof Persistence.EnvironmentCacheStore>;
  readonly httpClient: HttpClient.HttpClient;
  readonly dpopSigner: Option.Option<
    Context.Service.Shape<typeof ManagedRelay.ManagedRelayDpopSigner>
  >;
  readonly remoteAuthorization: Option.Option<
    Context.Service.Shape<typeof RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization>
  >;
  readonly state: SubscriptionRef.SubscriptionRef<EnvironmentThreadState>;
  readonly awaitingCompletion: Ref.Ref<boolean>;
  readonly applyLock: Semaphore.Semaphore;
  readonly remember: Effect.Effect<void>;
  readonly patchHistoryMeta: (
    patch: (history: ThreadHistoryMeta) => ThreadHistoryMeta,
  ) => Effect.Effect<void>;
  readonly setThread: (thread: OrchestrationV2ThreadProjection) => Effect.Effect<unknown>;
  readonly queuePersist: (snapshot: OrchestrationV2ThreadDetailSnapshot) => Effect.Effect<unknown>;
  readonly getQueuedSnapshot: () => OrchestrationV2ThreadDetailSnapshot | undefined;
}

export function makeThreadHistoryLoaders(ctx: ThreadHistoryLiveContext) {
  const {
    environmentId,
    threadId,
    supervisor,
    cache,
    httpClient,
    dpopSigner,
    remoteAuthorization,
    state,
    awaitingCompletion,
    applyLock,
    remember,
    patchHistoryMeta,
    setThread,
    queuePersist,
    getQueuedSnapshot,
  } = ctx;

  const loadEarlier = Effect.fn("EnvironmentThreadState.loadEarlier")(function* (
    throughEntryId?: string,
    workAnchorId?: string,
  ): Effect.fn.Return<ThreadHistoryController.ThreadHistoryLoadEarlierResult> {
    const workCursor = (latest: EnvironmentThreadState, anchorId: string) =>
      deferredWorkCursor(Option.getOrNull(latest.data), anchorId);
    const current = yield* SubscriptionRef.get(state);
    const initialCursor =
      workAnchorId === undefined
        ? current.history.historyCursor
        : workCursor(current, workAnchorId);
    if (
      current.status === "deleted" ||
      Option.isNone(current.data) ||
      initialCursor === null ||
      (workAnchorId === undefined && !current.history.hasMoreHistory)
    )
      return { _tag: "noop" };
    if (workAnchorId === undefined && current.history.loading) return { _tag: "busy" };
    let requestCursor = initialCursor;
    const isCurrent = (latest: EnvironmentThreadState) =>
      workAnchorId === undefined
        ? isActiveHistoryRequestCursor(requestCursor, latest.history)
        : workCursor(latest, workAnchorId) === requestCursor;
    const staleResult = (
      latest: EnvironmentThreadState,
    ): ThreadHistoryController.ThreadHistoryLoadEarlierResult =>
      workAnchorId !== undefined && workCursor(latest, workAnchorId) !== null
        ? { _tag: "error", message: WORK_HISTORY_CHANGED_ERROR }
        : { _tag: "noop" };
    if (workAnchorId === undefined)
      yield* patchHistoryMeta((history) =>
        isActiveHistoryRequestCursor(requestCursor, history)
          ? { ...history, loading: true, error: null }
          : history,
      );
    const failLoad = (message: string) =>
      SubscriptionRef.modify(
        state,
        (
          latest,
        ): readonly [
          ThreadHistoryController.ThreadHistoryLoadEarlierResult,
          EnvironmentThreadState,
        ] =>
          isCurrent(latest)
            ? [
                { _tag: "error", message },
                {
                  ...latest,
                  history:
                    workAnchorId === undefined
                      ? { ...latest.history, loading: false, error: message }
                      : latest.history,
                },
              ]
            : [staleResult(latest), latest],
      );

    const runLoad = Effect.gen(function* () {
      while (true) {
        const preparedOption = yield* SubscriptionRef.get(supervisor.prepared);
        if (Option.isNone(preparedOption)) return yield* failLoad("Environment is not connected.");
        const views =
          workAnchorId !== undefined
            ? [{ anchorId: workAnchorId }]
            : throughEntryId === undefined
              ? [undefined]
              : ["conversation" as const, undefined];
        let nextCursor: string | null = null;
        for (const view of views) {
          const pageResult = yield* fetchEnvironmentThreadHistoryPage({
            prepared: preparedOption.value,
            threadId,
            cursor: requestCursor,
            throughEntryId: workAnchorId ?? throughEntryId,
            view: typeof view === "object" ? "work" : view,
            signer: dpopSigner,
            remoteAuthorization,
          }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient), Effect.result);
          if (Result.isFailure(pageResult))
            return yield* failLoad(formatHistoryError(pageResult.failure));
          const page = pageResult.success;
          const complete = view !== "conversation";
          const keepPaging =
            complete &&
            (workAnchorId !== undefined
              ? page.nextCursor !== null
              : throughEntryId === undefined &&
                page.hasMoreHistory &&
                !page.items.some(({ item }) => startsTurn(item)));
          if (keepPaging && (page.nextCursor === null || page.nextCursor === requestCursor))
            return yield* failLoad(
              workAnchorId === undefined
                ? "History did not advance."
                : "Work history did not advance.",
            );
          const waiting = yield* Ref.get(awaitingCompletion);
          const result = yield* applyLock.withPermits(1)(
            SubscriptionRef.modify(
              state,
              (
                latest,
              ): readonly [
                ThreadHistoryController.ThreadHistoryLoadEarlierResult,
                EnvironmentThreadState,
              ] => {
                if (Option.isNone(latest.data) || latest.status === "deleted") {
                  if (!isCurrent(latest)) return [staleResult(latest), latest];
                  return [{ _tag: "noop" }, { ...latest, history: EMPTY_THREAD_HISTORY_META }];
                }
                const window = threadStreamWindow(
                  latest.data.value,
                  latest.sequence,
                  latest.history,
                );
                const next = applyThreadHistoryPage(window, requestCursor, page, view);
                if (next === window || next.projection === null)
                  return [staleResult(latest), latest];
                const advancesHistory = view === undefined;
                return [
                  { _tag: "loaded" },
                  {
                    ...latest,
                    data: Option.some(next.projection),
                    status: advancesHistory && waiting ? "synchronizing" : latest.status,
                    history: advancesHistory
                      ? {
                          ...latest.history,
                          historyCursor: next.historyCursor,
                          hasMoreHistory: page.hasMoreHistory,
                          loading: keepPaging,
                          error: null,
                          expanded: true,
                        }
                      : { ...latest.history, expanded: true },
                  },
                ];
              },
            ),
          );
          if (result._tag !== "loaded") return result;
          if (complete) yield* applyLock.withPermits(1)(remember);
          nextCursor = keepPaging ? page.nextCursor : null;
        }
        if (nextCursor === null) return { _tag: "loaded" } as const;
        requestCursor = nextCursor;
      }
    });
    return yield* runLoad.pipe(
      Effect.onInterrupt(() =>
        SubscriptionRef.update(state, (latest) => ({
          ...latest,
          history: clearActiveHistoryLoading(requestCursor, latest.history),
        })),
      ),
    );
  });

  const reconcilePendingWork = Effect.fn("EnvironmentThreadState.reconcilePendingWork")(
    function* () {
      const current = yield* SubscriptionRef.get(state);
      if (current.status === "deleted" || Option.isNone(current.data)) return;
      const pending = pendingBackgroundTurnItems(current.data.value);
      if (pending.length === 0) return;
      const queried = new Set<string>(pending.map((item) => item.id));
      const fetched = yield* Effect.forEach(
        pending,
        (item) =>
          request(ORCHESTRATION_V2_WS_METHODS.getTurnItem, { threadId, itemId: item.id }).pipe(
            Effect.timeout("10 seconds"),
            Effect.map((result) => result.item),
            Effect.orElseSucceed(() => null),
          ),
        { concurrency: 4 },
      );
      const settled = new Map(
        fetched.flatMap((item) =>
          item === null || isOrchestrationV2WorkActive(item.status) ? [] : [[item.id, item]],
        ),
      );
      yield* applyLock.withPermits(1)(
        Effect.gen(function* () {
          const latest = yield* SubscriptionRef.get(state);
          if (latest.status === "deleted" || Option.isNone(latest.data)) return;
          const thread = settleTurnItems(threadId, latest.data.value, settled);
          if (thread !== latest.data.value) {
            yield* setThread(thread);
            yield* remember;
          }
          // An expanded timeline is never saved, so reload would bring the stale row back.
          // Repair the snapshot last handed to the cache instead, keeping its window and cursor.
          // A resumed state skipped the cache load, so read the saved snapshot then.
          if (shouldPersistThread(thread, latest.history)) return;
          // A terminal event that landed during the lookup is newer than any reply, and the
          // expanded live state never saves it, whatever the lookup returned.
          const latestItems = new Map(settled);
          for (const item of thread.turnItems) {
            if (queried.has(item.id) && !isOrchestrationV2WorkActive(item.status)) {
              latestItems.set(item.id, item);
            }
          }
          if (latestItems.size === 0) return;
          const saved =
            getQueuedSnapshot() ??
            Option.getOrUndefined(
              yield* cache
                .loadThread(environmentId, threadId)
                .pipe(Effect.orElseSucceed(() => Option.none())),
            );
          if (saved === undefined) return;
          const projection = settleTurnItems(threadId, saved.projection, latestItems);
          if (projection !== saved.projection) yield* queuePersist({ ...saved, projection });
        }),
      );
    },
  );

  return { loadEarlier, reconcilePendingWork };
}
