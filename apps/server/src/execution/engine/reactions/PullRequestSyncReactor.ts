import { CommandId, type ThreadId } from "@exodus/contracts/protocol/identity";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type {
  PullRequestSummary,
  ThreadPullRequestKey,
  ThreadPullRequestLink,
  ThreadPullRequestStack,
} from "@exodus/contracts/workspace";
import { makeDrainableWorker } from "@exodus/shared/DrainableWorker";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import {
  threadPullRequestKeyOf,
  normalizeThreadPullRequestKey,
  threadPullRequestKeysEqual,
  visibleThreadPullRequests,
} from "../../../workspace/source-control/forge/threadPullRequests.ts";
import { isChangeRequestCloseCommand } from "../../../workspace/source-control/forge/sourceControlDefinitions.ts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as GitManager from "../../../workspace/source-control/git/workflows/GitManager.ts";
import * as PullRequestService from "../../../workspace/source-control/pull-request/core/PullRequestService.ts";
import { pullRequestSharedReadKey } from "../../../workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
import * as PullRequestSharedObservation from "../../../workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import {
  addBoundedSet,
  setBoundedMap,
  type PullRequestSharedReadStats,
} from "../../../workspace/source-control/pull-request/observation/PullRequestSharedReadCache.ts";
import {
  findStaleSiblingStackKeys,
  snapshotFieldsEqual,
  stacksEqual,
  withKnownMergeability,
  type SnapshotFields,
} from "../../../workspace/source-control/pull-request/observation/PullRequestSnapshotEquality.ts";
import { awaitStartupRecovery } from "../../recovery/startupBarriers.ts";
import { forkParked } from "../../../platform/lifecycle/serverActivation.ts";
import * as VcsProcess from "../../../workspace/source-control/git/driver/VcsProcess.ts";
import { ThreadLinkWrites } from "../commands/thread/threadLinks.ts";
import type { OrchestratorV2Error } from "../commands/router/errors.ts";
import { EventSinkV2, liveDomainEvents } from "../commit/EventSink.ts";
import { type DueSweepController, registerDueSweep } from "../policy/dueSchedule.ts";
import {
  ACTIVE_SYNC_INTERVAL_MS,
  changeRequestsCreatedBy,
  FAILED_READ_BACKOFF_MS,
  isPullRequestGroupDue,
  isUnsettledThread,
  MAX_CLOSE_COMMAND_THREADS,
  MAX_CLOSE_COMMANDS_PER_THREAD,
  MAX_PAUSED_SCOPES,
  MAX_PENDING_REQUESTS,
  MAX_SYNC_GROUPS,
  nextPullRequestSyncDueAtMs,
  pullRequestPauseKeyOf,
  pullRequestReferenceOf,
  pullRequestSkipReason,
  siblingChangeRequestUrl,
  SLOW_SYNC_INTERVAL_MS,
  type PullRequestLinkEntry,
} from "./pullRequestSyncHelpers.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import * as RuntimePolicy from "../projects/RuntimePolicy.ts";
import { isTerminalRunStatus } from "../threads/ThreadManagementService.ts";

const snapshotFieldsOf = PullRequestSharedObservation.buildSummarySnapshotFields;
const rateLimitRetryAt = PullRequestSharedObservation.rateLimitRetryAtFromCause;
type CommandExecution = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;

const logSkipped =
  (message: string, fields: Record<string, unknown>) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void, E> =>
    Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.logWarning(message, fields);

function groupVisibleThreadLinks(
  threads: ReadonlyArray<ProjectionStore.ProjectionThreadPullRequests>,
): Map<string, Array<PullRequestLinkEntry>> {
  const groups = new Map<string, Array<PullRequestLinkEntry>>();
  for (const thread of threads) {
    for (const link of visibleThreadPullRequests(thread.pullRequests ?? [])) {
      const key = `${thread.projectId}\0${threadPullRequestKeyOf(link)}`;
      const entries = groups.get(key) ?? [];
      entries.push({ thread, link });
      groups.set(key, entries);
    }
  }
  return groups;
}

export class PullRequestSyncReactor extends Context.Service<
  PullRequestSyncReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
    /** Forces reread on the next sweep, including terminal snapshots; rate-limited hosts wait until the pause ends. */
    readonly requestSync: (key: ThreadPullRequestKey) => Effect.Effect<void>;
    readonly registerObservationSubscriber: (
      observer: PullRequestSharedObservation.PullRequestSummaryObserverInput,
    ) => Effect.Effect<() => Effect.Effect<void>>;
    readonly readSharedSummary: (
      input: PullRequestSharedObservation.SharedSummaryReadRequest,
    ) => Effect.Effect<PullRequestSummary, PullRequestService.PullRequestError>;
    readonly streamObservationFacts: Stream.Stream<PullRequestSharedObservation.PullRequestObservationFact>;
    readonly sharedCacheStats: () => Effect.Effect<PullRequestSharedReadStats>;
  }
>()("@exodus/server/execution/engine/reactions/PullRequestSyncReactor") {}

/** @public */
export const make = Effect.gen(function* () {
  const eventSink = yield* EventSinkV2;
  const writeThreadLink = yield* ThreadLinkWrites;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const git = yield* GitManager.GitManager;
  const random = yield* SecureRandom.SecureRandom;
  const observation = yield* PullRequestSharedObservation.PullRequestSharedObservation;
  const scopedThreads = yield* RuntimePolicy.scopedThreadReader(
    projections.getThreadsWithPullRequests,
  );

  const lastSyncedAt = new Map<string, number>();
  const requested = new Set<string>();
  const pendingRequests = new Set<string>();
  let requestedSweepQueued = false;
  const retryStacks = new Set<string>();
  const failedReads = new Map<string, { readonly retryAtMs: number; readonly backoffMs: number }>();
  const missing = new Set<string>();
  const pausedUntil = new Map<string, number>();
  const closeCommands = new Map<ThreadId, Set<string>>();

  let lastComputedDueAtMs = Number.POSITIVE_INFINITY;
  let dueController: DueSweepController | null = null;

  const recordPause = (pauseKey: string, retryAt: number) =>
    setBoundedMap(
      pausedUntil,
      pauseKey,
      Math.max(retryAt, pausedUntil.get(pauseKey) ?? 0),
      MAX_PAUSED_SCOPES,
    );

  const recordReadFailure = (key: string, nowMs: number) => {
    const previous = failedReads.get(key);
    const backoffMs =
      previous === undefined
        ? FAILED_READ_BACKOFF_MS
        : Math.min(previous.backoffMs * 2, SLOW_SYNC_INTERVAL_MS);
    setBoundedMap(failedReads, key, { retryAtMs: nowMs + backoffMs, backoffMs }, MAX_SYNC_GROUPS);
  };

  const handleStackLookupCause = (
    key: string,
    cause: Cause.Cause<PullRequestService.PullRequestError>,
  ) =>
    rateLimitRetryAt(cause) !== undefined
      ? Effect.sync(() => addBoundedSet(retryStacks, key, MAX_SYNC_GROUPS)).pipe(
          Effect.andThen(Effect.failCause(cause)),
        )
      : Effect.logWarning("pull request stack lookup failed", { key }).pipe(Effect.as(null));

  const recordMissingSummaryError = (
    key: string,
    nowMs: number,
    error: PullRequestService.PullRequestError,
  ) =>
    error.reason === "not-found" || error._tag === "PullRequestUnavailableError"
      ? Effect.sync(() => {
          addBoundedSet(missing, key, MAX_SYNC_GROUPS);
          setBoundedMap(lastSyncedAt, key, nowMs, MAX_SYNC_GROUPS);
          requested.delete(key);
        })
      : Effect.void;

  const recordSkipFailure = Effect.fn("PullRequestSyncReactor.recordSkipFailure")(function* (
    key: string,
    pauseKey: string,
    nowMs: number,
    skips: Map<string, { count: number; readonly key: string }>,
    cause: Cause.Cause<PullRequestService.PullRequestError | OrchestratorV2Error>,
  ) {
    if (Cause.hasInterruptsOnly(cause)) return yield* Effect.failCause(cause);
    const retryAt = rateLimitRetryAt(cause);
    if (retryAt !== undefined) recordPause(pauseKey, retryAt);
    else recordReadFailure(key, nowMs);
    const reason = pullRequestSkipReason(cause);
    const skip = skips.get(reason);
    if (skip === undefined) skips.set(reason, { count: 1, key });
    else skip.count += 1;
  });

  const syncEntry = Effect.fnUntraced(function* (
    entry: PullRequestLinkEntry,
    hostFields: SnapshotFields,
    fetchedStack: { readonly stack: ThreadPullRequestStack | null } | null,
    provider: PullRequestSummary["provider"],
    nowIso: string,
    linkedThisSweep: Set<string>,
  ) {
    const { thread, link } = entry;
    const fields = withKnownMergeability(link.snapshot, hostFields, provider);
    const nextStack = fetchedStack === null ? link.stack : fetchedStack.stack;
    const changed =
      link.snapshot === null ||
      !snapshotFieldsEqual(link.snapshot, fields) ||
      !stacksEqual(link.stack, nextStack);
    for (const layer of isUnsettledThread(thread) ? (fetchedStack?.stack?.layers ?? []) : []) {
      const layerKey = {
        host: normalizeThreadPullRequestKey(link).host,
        repository: link.repository,
        number: layer.number,
      };
      const dedupeKey = `${thread.id}:${threadPullRequestKeyOf(layerKey)}`;
      if (linkedThisSweep.has(dedupeKey)) continue;
      if ((thread.pullRequests ?? []).some((e) => threadPullRequestKeysEqual(e, layerKey)))
        continue;
      const url = siblingChangeRequestUrl(link.url, layer.number);
      if (url === null) continue;
      const uuid = yield* random.uuidV4();
      yield* writeThreadLink({
        type: "thread.pull-request.link",
        commandId: CommandId.make(`server:pr-stack-link:${thread.id}:${uuid}`),
        threadId: thread.id,
        ...layerKey,
        url,
        source: "stack",
      });
      linkedThisSweep.add(dedupeKey);
    }
    if (changed) {
      const uuid = yield* random.uuidV4();
      yield* writeThreadLink({
        type: "thread.pull-request-link.sync",
        commandId: CommandId.make(`server:pr-sync:${thread.id}:${uuid}`),
        threadId: thread.id,
        host: normalizeThreadPullRequestKey(link).host,
        repository: link.repository,
        number: link.number,
        snapshot: { ...fields, syncedAt: nowIso },
        stack: nextStack,
      });
    }
  }, Effect.withSpan("PullRequestSyncReactor.syncEntry"));

  const resolveGroupStack = Effect.fnUntraced(function* (input: {
    readonly key: string;
    readonly entries: ReadonlyArray<PullRequestLinkEntry>;
    readonly ref: ReturnType<typeof pullRequestReferenceOf>;
    readonly refreshRequested: boolean;
    readonly invalidated: boolean;
    readonly previousSyncMs: number | undefined;
    readonly summary: PullRequestSummary;
    readonly fields: SnapshotFields;
    readonly ctx: {
      readonly groups: ReadonlyMap<string, ReadonlyArray<PullRequestLinkEntry>>;
      readonly stacksReadThisSweep: Map<string, ThreadPullRequestStack | null>;
    };
  }) {
    const { key, entries, ref, summary, fields, ctx } = input;
    const first = entries[0]!;
    const needsStack =
      input.refreshRequested ||
      retryStacks.has(key) ||
      entries.some(
        (entry) =>
          entry.link.snapshot === null ||
          !snapshotFieldsEqual(
            entry.link.snapshot,
            withKnownMergeability(entry.link.snapshot, fields, summary.provider),
          ) ||
          (summary.stack !== undefined &&
            (entry.link.stack?.number ?? null) !== (summary.stack?.number ?? null)),
      );
    const knownUnstacked =
      summary.stack === null && entries.every((entry) => entry.link.stack === null);
    const stackRetry = !input.invalidated && retryStacks.has(key) && !knownUnstacked;
    if (stackRetry) yield* pullRequests.invalidate({ reference: ref });
    if (needsStack) retryStacks.delete(key);
    const stackKey = pullRequestSharedReadKey({
      target: ref,
      scope: { projectId: first.thread.projectId },
      filter: { operation: "stack", includeDetails: false },
    });
    const fetchedStack = !needsStack
      ? null
      : knownUnstacked
        ? { stack: null }
        : yield* observation.readCache
            .getOrFetch(stackKey, pullRequests.stack(ref, { includeDetails: false }), {
              bypassCache: input.invalidated || stackRetry,
              staleBeforeMs: input.previousSyncMs,
            })
            .pipe(
              Effect.map((stack) => ({
                stack: stack === null ? null : ({ kind: "native", ...stack } as const),
              })),
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) => handleStackLookupCause(key, cause),
              ),
            );
    if (needsStack) {
      if (fetchedStack === null) {
        addBoundedSet(retryStacks, key, MAX_SYNC_GROUPS);
        return null;
      }
      ctx.stacksReadThisSweep.set(key, fetchedStack.stack);
      findStaleSiblingStackKeys(
        key,
        first,
        fetchedStack.stack,
        ctx.groups,
        ctx.stacksReadThisSweep,
      ).forEach((s) => addBoundedSet(retryStacks, s, MAX_SYNC_GROUPS));
    }
    return { fetchedStack };
  });

  const syncGroup = Effect.fnUntraced(function* (
    key: string,
    entries: ReadonlyArray<PullRequestLinkEntry>,
    ctx: {
      readonly nowMs: number;
      readonly nowIso: string;
      readonly persistence: Semaphore.Semaphore;
      readonly groups: ReadonlyMap<string, ReadonlyArray<PullRequestLinkEntry>>;
      readonly linkedThisSweep: Set<string>;
      readonly syncedSummaryKeys: Set<string>;
      readonly syncedSnapshots: Map<string, SnapshotFields>;
      readonly stacksReadThisSweep: Map<string, ThreadPullRequestStack | null>;
    },
  ) {
    const first = entries[0]!;
    const ref = pullRequestReferenceOf(first);
    const summaryKey = pullRequestSharedReadKey({
      target: ref,
      scope: { projectId: first.thread.projectId },
      filter: { operation: "summary" },
    });
    const refreshRequested = requested.has(key);
    const missingMergedAt = entries.some(
      (entry) => entry.link.snapshot?.state === "merged" && entry.link.snapshot.mergedAt == null,
    );
    const invalidated = refreshRequested || missingMergedAt || retryStacks.has(key);
    if (invalidated) yield* pullRequests.invalidate({ reference: ref });
    const previousSyncMs = lastSyncedAt.get(key);
    const summary = yield* observation.readCache
      .getOrFetch(summaryKey, pullRequests.summary(ref, { recoverTransientFailure: false }), {
        bypassCache: invalidated,
        staleBeforeMs: previousSyncMs,
      })
      .pipe(Effect.tapError((error) => recordMissingSummaryError(key, ctx.nowMs, error)));
    missing.delete(key);
    ctx.syncedSummaryKeys.add(summaryKey.key);
    yield* observation.commitSummaryFact({
      sharedKey: summaryKey,
      summary,
      observedAtIso: ctx.nowIso,
    });
    const fields = snapshotFieldsOf(summary);
    const resolvedStack = yield* resolveGroupStack({
      key,
      entries,
      ref,
      refreshRequested,
      invalidated,
      previousSyncMs,
      summary,
      fields,
      ctx,
    });
    if (resolvedStack === null) return;
    ctx.syncedSnapshots.set(key, fields);
    setBoundedMap(lastSyncedAt, key, ctx.nowMs, MAX_SYNC_GROUPS);
    failedReads.delete(key);
    requested.delete(key);
    yield* Effect.forEach(
      entries,
      (entry) =>
        syncEntry(
          entry,
          fields,
          resolvedStack.fetchedStack,
          summary.provider,
          ctx.nowIso,
          ctx.linkedThisSweep,
        ).pipe(
          ctx.persistence.withPermits(1),
          Effect.catchCause((cause) => {
            if (!Cause.hasInterruptsOnly(cause)) addBoundedSet(retryStacks, key, MAX_SYNC_GROUPS);
            return logSkipped("pull request sync skipped", { threadId: entry.thread.id, key })(
              cause,
            );
          }),
        ),
      { discard: true },
    );
  }, Effect.withSpan("PullRequestSyncReactor.syncGroup"));

  const sweep = Effect.fn("PullRequestSyncReactor.sweep")(function* (scope: "all" | "requested") {
    const threads = yield* scopedThreads();
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const nowIso = DateTime.formatIso(now);
    const groups = groupVisibleThreadLinks(threads);
    for (const [pauseKey, retryAt] of pausedUntil)
      if (retryAt <= nowMs) pausedUntil.delete(pauseKey);
    const pendingTargetKeys = new Set(pendingRequests);
    for (const [key, entries] of groups) {
      if (!pendingRequests.has(threadPullRequestKeyOf(entries[0]!.link))) continue;
      addBoundedSet(requested, key, MAX_SYNC_GROUPS);
      const failed = failedReads.get(key);
      if (failed !== undefined) {
        setBoundedMap(failedReads, key, { ...failed, retryAtMs: nowMs }, MAX_SYNC_GROUPS);
      }
    }
    pendingRequests.clear();
    for (const cache of [lastSyncedAt, retryStacks, failedReads, missing, requested]) {
      for (const key of cache.keys()) if (!groups.has(key)) cache.delete(key);
    }
    const ctx = {
      nowMs,
      nowIso,
      persistence: yield* Semaphore.make(1),
      groups,
      linkedThisSweep: new Set<string>(),
      syncedSummaryKeys: new Set<string>(),
      syncedSnapshots: new Map<string, SnapshotFields>(),
      stacksReadThisSweep: new Map<string, ThreadPullRequestStack | null>(),
    };
    const skips = new Map<string, { count: number; readonly key: string }>();
    const pools = {
      batched: { width: 100, reads: yield* Semaphore.make(100) },
      unbatched: { width: 25, reads: yield* Semaphore.make(25) },
    };
    const isPaused = (pauseKey: string, atMs: number) => (pausedUntil.get(pauseKey) ?? 0) > atMs;
    const isDueNow = (key: string, entries: ReadonlyArray<PullRequestLinkEntry>) =>
      isPullRequestGroupDue(key, entries, {
        nowMs,
        lastSyncedAt,
        requested,
        retryStacks,
        missing,
        failedReads,
      });
    const groupsByHost = Map.groupBy(
      Array.from(groups).filter(([key]) => scope === "all" || requested.has(key)),
      ([, entries]) => pullRequestPauseKeyOf(entries[0]!),
    );
    yield* Effect.forEach(
      groupsByHost,
      ([pauseKey, hostGroups]) => {
        if (isPaused(pauseKey, nowMs) || !hostGroups.some(([k, entries]) => isDueNow(k, entries))) {
          return Effect.void;
        }
        return pullRequests.batchesReads(pullRequestReferenceOf(hostGroups[0]![1][0]!)).pipe(
          Effect.flatMap((batches) => {
            const { width, reads } = batches ? pools.batched : pools.unbatched;
            return Effect.forEach(
              hostGroups,
              ([key, entries]) =>
                reads.withPermits(1)(
                  Effect.suspend(() =>
                    isDueNow(key, entries)
                      ? Clock.currentTimeMillis.pipe(
                          Effect.flatMap((startedAtMs) =>
                            isPaused(pauseKey, startedAtMs)
                              ? Effect.void
                              : syncGroup(key, entries, ctx).pipe(
                                  Effect.catchCause((cause) =>
                                    recordSkipFailure(key, pauseKey, nowMs, skips, cause),
                                  ),
                                ),
                          ),
                        )
                      : Effect.void,
                  ),
                ),
              { concurrency: width, discard: true },
            );
          }),
        );
      },
      { concurrency: "unbounded", discard: true },
    );
    yield* PullRequestSharedObservation.syncUnmatchedSummaryObservers({
      observation,
      syncedKeys: ctx.syncedSummaryKeys,
      scope,
      pendingTargetKeys,
      readServiceSummary: (ref) => pullRequests.summary(ref, { recoverTransientFailure: false }),
      nowMs,
      nowIso,
      isPaused,
      onRateLimit: recordPause,
    });
    for (const [reason, { count, key }] of skips) {
      yield* Effect.logWarning("pull request sync skipped", { count, key, reason });
    }
    const observers = yield* observation.listSummaryObservers();
    const baseNextDueAtMs = nextPullRequestSyncDueAtMs({
      nowMs,
      groups,
      syncedSnapshots: ctx.syncedSnapshots,
      lastSyncedAt,
      requested,
      pendingRequests,
      retryStacks,
      missing,
      failedReads,
      pausedUntil,
    });
    const observerDueAtMs =
      observers.length > 0 ? nowMs + ACTIVE_SYNC_INTERVAL_MS : Number.POSITIVE_INFINITY;
    lastComputedDueAtMs = Math.min(baseNextDueAtMs, observerDueAtMs);
    if (scope === "requested" && dueController !== null) {
      yield* dueController.reschedule(lastComputedDueAtMs);
    }
  });

  const worker = yield* makeDrainableWorker((scope: "all" | "requested") =>
    Effect.suspend(() => {
      if (scope === "requested") requestedSweepQueued = false;
      return pullRequests.withSharedProjectReads(sweep(scope));
    }).pipe(
      (tick) => Effect.andThen(awaitStartupRecovery, tick),
      Effect.provideService(VcsProcess.Background, true),
      Effect.catchCause(logSkipped("pull request sync sweep failed", {})),
    ),
  );

  const refreshActiveLinks = (threadId: ThreadId, includeUnsynced = false) =>
    scopedThreads(threadId).pipe(
      Effect.flatMap((threads) =>
        Effect.forEach(
          threads.flatMap((t) =>
            visibleThreadPullRequests(t.pullRequests ?? []).filter(
              (l) =>
                (includeUnsynced && l.snapshot === null) ||
                l.snapshot?.state === "open" ||
                l.snapshot?.state === "closed",
            ),
          ),
          requestSync,
          { discard: true },
        ),
      ),
      Effect.catchCause(logSkipped("pull request refresh after run skipped", { threadId })),
    );

  const requestUnsyncedLinks = Effect.fnUntraced(
    function* (threadId: ThreadId, links: ReadonlyArray<ThreadPullRequestLink>) {
      const unsynced = links.filter((link) => link.snapshot === null);
      if (unsynced.length === 0) return;
      const [thread] = missing.size === 0 ? [] : yield* scopedThreads(threadId);
      for (const link of unsynced) {
        if (thread && missing.has(`${thread.projectId}\0${threadPullRequestKeyOf(link)}`)) continue;
        yield* requestSync(link);
      }
    },
    Effect.catchCause(logSkipped("pull request refresh after link update skipped", {})),
  );

  const linkCreatedChangeRequests = Effect.fn("PullRequestSyncReactor.linkCreatedChangeRequests")(
    function* (threadId: ThreadId, item: CommandExecution) {
      if (isOrchestrationV2WorkActive(item.status)) return;
      yield* Effect.forEach(
        changeRequestsCreatedBy(item.input, item.output ?? ""),
        (created) =>
          writeThreadLink({
            type: "thread.pull-request.link",
            commandId: CommandId.make(
              `server:pr-created-link:${threadId}:${item.id}:${threadPullRequestKeyOf(created)}`,
            ),
            threadId,
            ...created,
            source: "created",
          }).pipe(
            Effect.catchCause(
              logSkipped("linking a pull request a command created failed", { threadId }),
            ),
          ),
        { discard: true },
      );
    },
  );

  const handleDomainEvent = (
    event: OrchestrationV2DomainEvent,
    inThreadOrder: <Err>(
      threadId: ThreadId,
      reaction: Effect.Effect<void, Err>,
    ) => Effect.Effect<void>,
  ) => {
    switch (event.type) {
      case "thread.pull-request-link-updated":
        return requestUnsyncedLinks(event.threadId, [event.payload]);
      case "thread.pull-request-synced":
        return requestUnsyncedLinks(
          event.threadId,
          visibleThreadPullRequests(event.payload.pullRequests ?? []),
        );
      case "turn-item.updated": {
        const item = event.payload;
        if (item.type !== "command_execution") return Effect.void;
        const active = isOrchestrationV2WorkActive(item.status);
        let shouldRefresh = false;
        if (isChangeRequestCloseCommand(item.input)) {
          const ended = closeCommands.get(event.threadId) ?? new Set<string>();
          setBoundedMap(closeCommands, event.threadId, ended, MAX_CLOSE_COMMAND_THREADS);
          if (!active && !ended.has(item.id)) {
            addBoundedSet(ended, item.id, MAX_CLOSE_COMMANDS_PER_THREAD);
            shouldRefresh = true;
          }
        }
        const linkReaction = linkCreatedChangeRequests(event.threadId, item);
        const reaction = shouldRefresh
          ? Effect.andThen(linkReaction, refreshActiveLinks(event.threadId))
          : linkReaction;
        return active ? Effect.void : inThreadOrder(event.threadId, reaction);
      }
      case "thread.settled":
        return inThreadOrder(event.threadId, refreshActiveLinks(event.threadId));
      case "thread.unsettled":
      case "thread.unarchived":
        return inThreadOrder(event.threadId, refreshActiveLinks(event.threadId, true));
      case "run.updated":
        return isTerminalRunStatus(event.payload.status) && closeCommands.delete(event.threadId)
          ? inThreadOrder(event.threadId, refreshActiveLinks(event.threadId))
          : Effect.void;
      default:
        return Effect.void;
    }
  };

  const start: PullRequestSyncReactor["Service"]["start"] = Effect.fn(
    "PullRequestSyncReactor.start",
  )(function* () {
    const events = liveDomainEvents(eventSink).pipe(
      Stream.filterEffect(scopedThreads.isEventScoped),
    );
    const threadReactions = yield* KeyedLock.makeRunner<ThreadId>();
    const inThreadOrder = <E>(threadId: ThreadId, reaction: Effect.Effect<void, E>) =>
      threadReactions.run(
        threadId,
        Effect.catchCause(reaction, (cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("pull request sync reaction failed", { threadId, cause }),
        ),
      );
    const stateChanges = Stream.merge(
      yield* pullRequests.subscribeStateChanges,
      yield* git.subscribePullRequestStateChanges,
    );
    const forkAfterRecovery = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      forkParked(Effect.andThen(awaitStartupRecovery, effect));

    dueController = yield* registerDueSweep({
      name: "pull-request-sync",
      errorMessage: "pull request sync sweep failed",
      park: forkAfterRecovery,
      run: worker
        .enqueue("all")
        .pipe(Effect.andThen(worker.drain), Effect.andThen(Effect.sync(() => lastComputedDueAtMs))),
    });

    yield* forkAfterRecovery(
      Stream.runForEach(stateChanges, requestSync).pipe(
        Effect.catchCause(logSkipped("pull request state change stream failed", {})),
      ),
    );
    yield* forkAfterRecovery(
      Stream.runForEach(events, (event) => handleDomainEvent(event, inThreadOrder)).pipe(
        Effect.catchCause(logSkipped("pull request sync event stream failed", {})),
      ),
    );
  });

  const requestSync: PullRequestSyncReactor["Service"]["requestSync"] = (key) =>
    Effect.suspend(() => {
      const targetKey = threadPullRequestKeyOf(key);
      addBoundedSet(pendingRequests, targetKey, MAX_PENDING_REQUESTS);
      return observation.readCache.invalidateTarget(targetKey).pipe(
        Effect.andThen(
          requestedSweepQueued
            ? Effect.void
            : Effect.suspend(() => {
                requestedSweepQueued = true;
                return worker.enqueue("requested");
              }),
        ),
      );
    });

  const registerObservationSubscriber: PullRequestSyncReactor["Service"]["registerObservationSubscriber"] =
    (observer) =>
      observation
        .registerSummaryObserver(observer)
        .pipe(
          Effect.tap(() =>
            dueController !== null && !Number.isFinite(lastComputedDueAtMs)
              ? dueController.wakeNow
              : Effect.void,
          ),
        );

  const readSharedSummary: PullRequestSyncReactor["Service"]["readSharedSummary"] = (request) =>
    PullRequestSharedObservation.readSharedSummaryWithObservation({
      observation,
      request,
      readServiceSummary: (ref) => pullRequests.summary(ref, { recoverTransientFailure: false }),
    });

  return {
    start,
    drain: worker.drain,
    requestSync,
    registerObservationSubscriber,
    readSharedSummary,
    streamObservationFacts: observation.streamFacts,
    sharedCacheStats: observation.readCache.stats,
  } satisfies PullRequestSyncReactor["Service"];
});

export const layer = Layer.effect(PullRequestSyncReactor, make);
