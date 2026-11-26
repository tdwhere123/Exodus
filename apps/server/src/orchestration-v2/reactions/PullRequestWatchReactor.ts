import {
  CommandId,
  isOrchestrationV2WorkActive,
  MessageId,
  type PullRequestActivity,
  type PullRequestComment,
  type PullRequestDetail,
  type PullRequestRef,
  type ThreadPullRequestLink,
  type ThreadId,
  type ThreadPullRequestWatch,
} from "@exodus/contracts";
import { commandIndicatesFailure } from "@exodus/shared/toolOutput";
import {
  changeRequestsClosedBy,
  isChangeRequestCloseCommand,
} from "../../sourceControl/sourceControlDefinitions.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../../sourceControl/threadPullRequests.ts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  type ProviderChangeRequestWatchFingerprint,
  PullRequestProviderError,
} from "@exodus/source-control-core/server/PullRequestProvider";
import * as SourceAuthorization from "../../exodus/authorization/SourceAuthorization.ts";
import { MainService } from "../../exodus/main/MainService.ts";
import { ObservationExecutionAdmission } from "../../exodus/observation/observationExecution.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import {
  pullRequestSharedReadKey,
  type PullRequestSharedReadKey,
} from "../../pullRequest/pullRequestSyncKey.ts";
import * as PullRequestSharedObservation from "../../pullRequest/observation/PullRequestSharedObservation.ts";
import {
  addBoundedSet,
  pruneMapByAge,
  setBoundedMap,
  type PullRequestSharedReadStats,
} from "../../pullRequest/observation/PullRequestSharedReadCache.ts";
import type { PullRequestWakeSuppression } from "../../pullRequest/observation/PullRequestWakeAuthorization.ts";
import {
  dispatchPullRequestWatchBatch,
  pullRequestWatchSyncEntry,
  type PullRequestWatchNotice,
} from "../../pullRequest/observation/pullRequestWatchDelivery.ts";
import {
  buildLastWatchRead,
  collectWatchGroups,
  commitTerminalWatchObservation,
  evaluateGroupWatchObservers,
  FINGERPRINT_REREAD_MS,
  planPullRequestWatchRead,
  QUIET_REREAD_MS,
  readSharedWatchPayloads,
  watchBaselineKey,
  watchBaselinesEqual,
  watchLifeKey,
  watchLifeKeyOf,
  type LastWatchRead,
  type WatchEndReason,
  type WatchLife,
} from "../../pullRequest/observation/PullRequestWatchPlanner.ts";
import {
  readPullRequestRemarks,
  type WatchThreadTailCacheEntry,
} from "../../pullRequest/observation/PullRequestWatchRemarks.ts";
import { awaitStartupRecovery } from "../../exodus/recovery/startupBarriers.ts";
import { forkParked } from "../../host/startup/serverActivation.ts";
import * as Orchestrator from "../commands/Orchestrator.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import { isTerminalRunStatus } from "../threads/ThreadManagementService.ts";
import {
  evaluatePullRequestWatch,
  pullRequestWatchEndMessage,
  pullRequestWatchMessage,
} from "../policy/pullRequestWatch.ts";

/** Checks take minutes; faster sweeps waste the account's shared host quota. */
const SWEEP_MINUTES = 2;
const READ_FAILURE_LIMIT = 8;
/** Group reads in flight at once, inside the host's own request limit. */
const GROUP_READS = 4;
const MAX_WATCH_GROUPS = 2_048;
const MAX_TRACKED_THREADS = 1_024;
const MAX_FINISHED_COMMANDS = 2_048;
const WATCH_STATE_RETENTION_MS = FINGERPRINT_REREAD_MS * 2;

const isProviderError = Schema.is(PullRequestProviderError);

const providerFailureReason = (cause: Cause.Cause<PullRequestService.PullRequestError>) =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => null,
    onSome: (error) =>
      error._tag === "PullRequestOperationError" && isProviderError(error.cause)
        ? error.cause.reason
        : null,
  });

const logFailure =
  (message: string, fields: Record<string, unknown>) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void> =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(message, { ...fields, cause });

interface WatchTarget {
  readonly thread: ProjectionStore.ProjectionThreadPullRequests;
  readonly link: ThreadPullRequestLink;
  readonly watch: ThreadPullRequestWatch;
}

interface WatchGroup {
  readonly key: string;
  readonly detailKey: PullRequestSharedReadKey;
  readonly activityKey: PullRequestSharedReadKey;
  readonly targets: ReadonlyArray<WatchTarget>;
  readonly observers: ReadonlyArray<PullRequestSharedObservation.RegisteredWatchObserver>;
  readonly fingerprint: string;
}

/** A wake a pass holds back so each thread gets one for everything the pass found. */
interface HeldWake extends PullRequestWatchNotice {
  readonly groupKey: string;
  readonly target: WatchTarget;
  readonly reason?: WatchEndReason;
}

const watchKey = ({ thread, watch }: WatchTarget) => watchBaselineKey(thread.id, watch);

const watchesEqual = watchBaselinesEqual;

export class PullRequestWatchReactor extends Context.Service<
  PullRequestWatchReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly sweep: Effect.Effect<void>;
    readonly registerWatchObserver: (
      observer: PullRequestSharedObservation.PullRequestWatchObserverInput,
    ) => Effect.Effect<() => Effect.Effect<void>>;
    readonly streamObservationFacts: Stream.Stream<PullRequestSharedObservation.PullRequestObservationFact>;
    readonly wakeSuppressions: () => Effect.Effect<ReadonlyArray<PullRequestWakeSuppression>>;
    readonly sharedCacheStats: () => Effect.Effect<PullRequestSharedReadStats>;
  }
>()("@exodus/server/orchestration-v2/reactions/PullRequestWatchReactor") {}

/** @public */
export const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const random = yield* SecureRandom.SecureRandom;
  const sharedObservationOption = yield* Effect.serviceOption(
    PullRequestSharedObservation.PullRequestSharedObservation,
  );
  const observation = Option.isSome(sharedObservationOption)
    ? sharedObservationOption.value
    : yield* PullRequestSharedObservation.makePullRequestSharedObservation();
  const authorization = Option.getOrUndefined(
    yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
  );
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const admission = yield* ObservationExecutionAdmission;
  const main = Option.getOrUndefined(yield* Effect.serviceOption(MainService)) ?? admission.main;
  const bootedAt = yield* Clock.currentTimeMillis;
  const lives = new Map<string, WatchLife>();
  const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));
  const lifeOf = (target: WatchTarget): WatchLife => {
    const key = watchLifeKey(target);
    const existing = lives.get(key);
    if (existing !== undefined) return existing;
    const startedAt = Date.parse(target.watch.startedAt);
    const life: WatchLife = {
      threadId: target.thread.id,
      pullRequest: threadPullRequestKeyOf(target.link),
      startedAt,
      headSha: target.watch.headSha,
      pushedAt: startedAt,
      longestQuietMs: 0,
      wakes: 0,
      reads: 0,
    };
    setBoundedMap(lives, key, life, MAX_WATCH_GROUPS);
    return life;
  };
  const woke = (target: WatchTarget) =>
    Effect.sync(() => {
      const life = lifeOf(target);
      setBoundedMap(
        lives,
        watchLifeKey(target),
        { ...life, wakes: life.wakes + 1 },
        MAX_WATCH_GROUPS,
      );
    });
  const reportEnd = Effect.fn("PullRequestWatchReactor.reportEnd")(function* (
    key: string,
    life: WatchLife,
    reason: WatchEndReason,
  ) {
    lives.delete(key);
    const now = yield* Clock.currentTimeMillis;
    const quietMs = now - life.pushedAt;
    yield* Effect.logInfo("pull request watch ended", {
      threadId: life.threadId,
      pullRequest: life.pullRequest,
      reason,
      minutes: minutes(now - life.startedAt),
      quietMinutes: minutes(quietMs),
      longestQuietMinutes: minutes(Math.max(life.longestQuietMs, quietMs)),
      wakes: life.wakes,
      reads: life.reads,
      partial: life.startedAt < bootedAt,
    });
  });
  const ended = (target: WatchTarget, reason: WatchEndReason) =>
    Effect.suspend(() => reportEnd(watchLifeKey(target), lifeOf(target), reason));
  const readFailures = new Map<string, number>();
  /** The last sweep's groups, whose pull requests get host change feeds. */
  let currentGroups: ReadonlyArray<WatchGroup> = [];
  // A pass reads watches and records new ones, so passes must not overlap.
  const passes = Semaphore.makeUnsafe(1);
  const lastReads = new Map<string, LastWatchRead>();
  /**
   * Each thread's merge and close commands, by item, with the pull requests each names. One counts
   * while it runs and, if it succeeded, until the read at its end is done.
   */
  const agentEnds = new Map<ThreadId, Map<string, ReadonlySet<number> | "any">>();
  // The agent needs no wake for a merge or close it made itself. Anything ending later, as a
  // `--auto` merge does, is news.
  const endedByAgent = (target: WatchTarget) =>
    [...(agentEnds.get(target.thread.id)?.values() ?? [])].some(
      (named) => named === "any" || named.has(target.link.number),
    );
  const threadTails = new Map<string, WatchThreadTailCacheEntry>();

  const identityOf = (link: ThreadPullRequestLink) => ({
    host: normalizeThreadPullRequestKey(link).host,
    repository: link.repository,
    number: link.number,
  });

  /**
   * The orchestrator applies this only while the same watch is on, so a stop or restart
   * that lands during the host read wins.
   */
  const record = Effect.fn("PullRequestWatchReactor.record")(function* (
    target: WatchTarget,
    next: ThreadPullRequestWatch | null,
  ) {
    const uuid = yield* random.uuidV4();
    yield* engine.dispatch({
      type: "thread.pull-request-watch.sync",
      commandId: CommandId.make(`server:pr-watch:${target.thread.id}:${uuid}`),
      threadId: target.thread.id,
      ...pullRequestWatchSyncEntry({ target, next }),
    });
  });

  const giveUp = (
    groupKey: string,
    target: WatchTarget,
    cause: Cause.Cause<PullRequestService.PullRequestError>,
  ) =>
    hold({
      groupKey,
      target,
      next: null,
      reason: "unreadable",
      payload: { reason: "unreadable" },
      wake: () => {
        const error = Option.getOrUndefined(Cause.findErrorOption(cause));
        // The message is the host's own setup instruction, never the subprocess output in `cause`.
        const unusable =
          error?._tag === "PullRequestUnavailableError" && error.reason !== "provider-unsupported"
            ? error.message
            : null;
        return {
          text:
            unusable === null
              ? `Exodus stopped watching pull request #${target.link.number} (${target.link.url}) because it failed to read it from the host ${READ_FAILURE_LIMIT} times in a row. Check it yourself, and call watch_pull_request only if it is still open.`
              : `Exodus stopped watching pull request #${target.link.number} (${target.link.url}) because the Exodus server cannot use the host: ${unusable} Fix that on the server, then call watch_pull_request only if it is still open.`,
          notification: {
            source: { kind: "monitor" },
            outcome: "failed",
            summary: `#${target.link.number}: stopped watching, ${unusable === null ? "could not read it" : "host not set up on the server"}`,
          },
        };
      },
    });

  const readRemarks = (
    key: string,
    reference: PullRequestRef | null,
    activity: PullRequestActivity,
    now: number,
    rereadMs: number,
  ) =>
    readPullRequestRemarks({
      key,
      reference,
      activity,
      now,
      rereadMs,
      threadTails,
      maxGroups: MAX_WATCH_GROUPS,
      readThreadComments: pullRequests.threadComments,
    });

  /** Wakes the current pass found, sent by `sendHeld` once every read of the pass is done. */
  let held: Array<HeldWake> = [];
  const hold = (wake: HeldWake) => Effect.sync(() => void held.push(wake));

  const sendOne = (item: HeldWake) =>
    sendTogether([item]).pipe(
      Effect.catchCause((cause) => {
        lastReads.delete(item.groupKey);
        return logFailure("pull request watch update failed", {
          threadId: item.target.thread.id,
          pullRequest: item.groupKey,
        })(cause).pipe(
          Effect.andThen(
            item.reason === "unreadable"
              ? record(item.target, null).pipe(
                  Effect.andThen(ended(item.target, "unreadable")),
                  Effect.catchCause(
                    logFailure("pull request watch termination failed", {
                      threadId: item.target.thread.id,
                    }),
                  ),
                )
              : Effect.void,
          ),
        );
      }),
    );

  const sendTogether = Effect.fn("PullRequestWatchReactor.sendTogether")(function* (
    items: readonly [HeldWake, ...ReadonlyArray<HeldWake>],
  ) {
    const uuid = yield* random.uuidV4();
    const threadId = items[0].target.thread.id;
    const admitted = yield* dispatchPullRequestWatchBatch({
      items,
      commandId: CommandId.make(`server:pr-watch:${threadId}:${uuid}`),
      messageId: MessageId.make(`message:pr-watch:${uuid}`),
      dispatch: engine.dispatch,
      authorization,
      sql,
      main,
      onSuppressed: observation.recordWakeSuppression,
    });
    yield* Effect.forEach(
      items,
      (item) =>
        (admitted ? woke(item.target) : Effect.void).pipe(
          Effect.andThen(item.reason === undefined ? Effect.void : ended(item.target, item.reason)),
        ),
      { discard: true },
    );
  });

  const sendHeld = Effect.suspend(() => {
    const byThread = new Map<string, Array<HeldWake>>();
    for (const item of held) {
      const key = `${Number(item.wake !== undefined)}:${item.target.thread.id}`;
      const batch = byThread.get(key) ?? [];
      batch.push(item);
      byThread.set(key, batch);
    }
    held = [];
    return Effect.forEach(
      byThread.values(),
      ([first, ...rest]) =>
        rest.length === 0
          ? sendOne(first!)
          : // A watch that ended or moved during the pass fails the whole command; each then
            // goes on its own, as the orchestrator decides for it alone.
            sendTogether([first!, ...rest]).pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                () => Effect.forEach([first!, ...rest], sendOne, { discard: true }),
              ),
            ),
      { discard: true },
    );
  });

  const finished = Effect.fnUntraced(function* (
    groupKey: string,
    target: WatchTarget,
    detail: Pick<PullRequestDetail, "state" | "baseBranch" | "mergeCommitSha" | "mergedBy">,
  ) {
    const reason = detail.state === "merged" ? "merged" : "closed";
    yield* hold({
      groupKey,
      target,
      next: null,
      payload: {
        state: detail.state,
        baseBranch: detail.baseBranch,
        mergeCommitSha: detail.mergeCommitSha ?? null,
      },
      ...(endedByAgent(target)
        ? {}
        : {
            wake: () =>
              pullRequestWatchEndMessage({
                number: target.link.number,
                url: target.link.url,
                detail,
              }),
          }),
      reason,
    });
  });

  // A merged snapshot still gets one read, so the wake can name the merge commit.
  const endsWithoutRead = ({ thread }: WatchTarget): WatchEndReason | undefined =>
    thread.settledOverride === "settled" || thread.settledAt !== null
      ? "settled"
      : thread.lineage.relationshipToParent === "subagent"
        ? "subagent"
        : undefined;

  const eachTarget = <E>(
    group: WatchGroup,
    step: (target: WatchTarget) => Effect.Effect<void, E>,
  ) =>
    Effect.forEach(group.targets, (target) =>
      step(target).pipe(
        Effect.as(true),
        Effect.catchCause((cause) => {
          lastReads.delete(group.key);
          return logFailure("pull request watch update failed", {
            threadId: target.thread.id,
            pullRequest: group.key,
          })(cause).pipe(Effect.as(false));
        }),
      ),
    ).pipe(Effect.map((landed) => landed.every(Boolean)));

  // A merged PR's watch holds its thread from settling, so it must not wait out the host.
  const endMergedSnapshots = (group: WatchGroup) => {
    const merged = group.targets.filter((target) => target.link.snapshot?.state === "merged");
    return eachTarget({ ...group, targets: merged }, (target) =>
      target.link.snapshot ? finished(group.key, target, target.link.snapshot) : Effect.void,
    ).pipe(
      Effect.as({ ...group, targets: group.targets.filter((target) => !merged.includes(target)) }),
    );
  };

  const referenceOf = (group: WatchGroup): PullRequestRef | null => {
    const first = group.targets[0];
    if (first !== undefined)
      return { projectId: first.thread.projectId, ...identityOf(first.link) };
    const observer = group.observers[0];
    if (observer === undefined || observer.projectId == null) return null;
    return {
      projectId: observer.projectId,
      ...observer.detailKey.target,
      ...(observer.expectedAccountId ? { expectedAccountId: observer.expectedAccountId } : {}),
    };
  };

  const fingerprintOf = (group: WatchGroup) => {
    const reference = referenceOf(group);
    if (reference === null) return Effect.succeed(null);
    return pullRequests.watchFingerprint(reference).pipe(
      Effect.catchCause(
        (cause): Effect.Effect<ProviderChangeRequestWatchFingerprint | null | "paused"> =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : providerFailureReason(cause) === "rate-limited"
              ? Effect.succeed("paused")
              : Effect.logDebug("pull request watch fingerprint failed", {
                  pullRequest: group.key,
                  cause,
                }).pipe(Effect.as(null)),
      ),
    );
  };

  const fetchGroupPayloads = (
    group: WatchGroup,
    reference: PullRequestRef | null,
    includeActivity: boolean,
    bypassCache: boolean,
    staleBeforeMs: number | undefined,
  ) =>
    readSharedWatchPayloads({
      observation,
      group,
      reference,
      hostDetail: (ref) => pullRequests.detail({ ...ref, allowStale: false }),
      hostActivity: pullRequests.activity,
      includeActivity,
      bypassCache,
      staleBeforeMs,
    });

  const readGroup = Effect.fn("PullRequestWatchReactor.readGroup")(function* (
    group: WatchGroup,
    fingerprint: ProviderChangeRequestWatchFingerprint | null,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const last = lastReads.get(group.key);
    const plan = planPullRequestWatchRead(group, last, fingerprint, now);
    if (!plan.detail) return;
    if (
      last === undefined ||
      group.targets.some((target) => !last.watches.has(watchKey(target))) ||
      (fingerprint !== null && last.remarks !== fingerprint.remarks)
    ) {
      // A new watch or changed host remarks needs a fresh view of every tail.
      threadTails.delete(group.key);
    }
    const reference = referenceOf(group);
    // Invalidate cached reads before using the newer fingerprint; clients receive no notification.
    if (fingerprint !== null && reference !== null) yield* pullRequests.invalidate({ reference });
    const [detailRead, activityRead] = yield* fetchGroupPayloads(
      group,
      reference,
      plan.activity,
      fingerprint !== null || (last !== undefined && !last.remarksComplete),
      last?.recordedAtMs,
    );
    if (Exit.isFailure(detailRead)) {
      if (Cause.hasInterruptsOnly(detailRead.cause)) {
        return yield* Effect.failCause(detailRead.cause);
      }
      lastReads.delete(group.key);
      const unended = yield* endMergedSnapshots(group);
      if (unended.targets.length === 0) {
        readFailures.delete(group.key);
        return;
      }
      const reason = providerFailureReason(detailRead.cause);
      if (reason === "rate-limited") return;
      // Transport and host failures can outlast the failure limit; keep the watch for recovery.
      if (reason === "failed") {
        readFailures.delete(group.key);
        return yield* Effect.failCause(detailRead.cause);
      }
      const failures = (readFailures.get(group.key) ?? 0) + 1;
      setBoundedMap(readFailures, group.key, failures, MAX_WATCH_GROUPS);
      if (
        failures >= READ_FAILURE_LIMIT &&
        (yield* eachTarget(unended, (target) => giveUp(group.key, target, detailRead.cause)))
      ) {
        readFailures.delete(group.key);
      }
      return yield* Effect.failCause(detailRead.cause);
    }
    readFailures.delete(group.key);
    const detail = detailRead.value;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(now));
    for (const target of group.targets) {
      const life = lifeOf(target);
      const headSha = detail.headSha ?? life.headSha;
      const pushed = life.headSha !== null && headSha !== life.headSha;
      setBoundedMap(
        lives,
        watchLifeKey(target),
        {
          ...life,
          headSha,
          reads: life.reads + 1,
          ...(pushed
            ? { pushedAt: now, longestQuietMs: Math.max(life.longestQuietMs, now - life.pushedAt) }
            : {}),
        },
        MAX_WATCH_GROUPS,
      );
    }
    if (detail.state !== "open") {
      lastReads.delete(group.key);
      yield* commitTerminalWatchObservation({
        observation,
        detailKey: group.detailKey,
        observers: group.observers,
        detail,
        observedAtMs: now,
        observedAtIso: nowIso,
        hasTargets: group.targets.length > 0,
      });
      return yield* eachTarget(group, (target) => finished(group.key, target, detail));
    }

    // A failed comments read leaves remarks incomplete, so the next pass reads them again;
    // checks, head and conflicts from the detail still reach the evaluator.
    if (Exit.isFailure(activityRead)) {
      threadTails.delete(group.key);
      if (providerFailureReason(activityRead.cause) !== "rate-limited") {
        yield* logFailure("pull request watch activity read failed", { pullRequest: group.key })(
          activityRead.cause,
        );
      }
    }
    const activity = Exit.isSuccess(activityRead)
      ? activityRead.value
      : Option.none<PullRequestActivity>();

    // Never advance the remark watermark past comments an incomplete read could have missed.
    const remarks = Option.isSome(activity)
      ? yield* readRemarks(
          group.key,
          reference,
          activity.value,
          now,
          fingerprint === null ? QUIET_REREAD_MS : FINGERPRINT_REREAD_MS,
        )
      : null;
    setBoundedMap(
      lastReads,
      group.key,
      buildLastWatchRead({
        group,
        detail,
        remarks,
        fetchedAt: threadTails.get(group.key)?.fetchedAt,
        last,
        fingerprint,
        plan,
        now,
      }),
      MAX_WATCH_GROUPS,
    );
    yield* evaluateGroupWatchObservers({
      observation,
      observers: group.observers,
      detail,
      remarks,
      observedAtMs: now,
      observedAtIso: nowIso,
    });
    yield* eachTarget(group, (target) =>
      evaluateWatchedTarget(group, target, detail, remarks, now, nowIso),
    );
  });

  const evaluateWatchedTarget = Effect.fnUntraced(function* (
    group: WatchGroup,
    target: WatchTarget,
    detail: PullRequestDetail,
    remarks: ReadonlyArray<PullRequestComment> | null,
    now: number,
    nowIso: string,
  ) {
    const report = evaluatePullRequestWatch(target.watch, detail, remarks, now);
    if (report.changes.length === 0) {
      if (!watchesEqual(report.next, target.watch)) yield* record(target, report.next);
      return;
    }
    // Phase A commits observation facts & updated watch baseline even when wake is suppressed.
    yield* observation.commitWatchFact({
      detailKey: group.detailKey,
      detail,
      observedAtIso: nowIso,
      changes: report.changes,
      watchBaseline: { ...report.next, wakes: target.watch.wakes },
      ...(report.exhausted ? { terminalReason: "comment-limit" as const } : {}),
      observers: [],
    });
    const wake = () => ({
      ...pullRequestWatchMessage({
        number: target.link.number,
        url: target.link.url,
        baseBranch: detail.baseBranch,
        headSha: report.next.headSha,
        report,
      }),
      includesRemarks: report.changes.some((change) => change.kind === "remarks"),
    });
    yield* hold({
      groupKey: group.key,
      target,
      next: report.exhausted ? null : report.next,
      ...(report.exhausted ? { endedWatch: report.next, reason: "comment-limit" } : {}),
      payload: {
        state: detail.state,
        headSha: report.next.headSha,
        changes: report.changes.map(({ kind }) => kind),
        failedChecks: report.next.failedChecks,
        remarks: report.changes.flatMap((change) =>
          change.kind === "remarks"
            ? change.remarks.map((remark) => ({
                id: remark.id,
                author: remark.author?.login ?? null,
                body: remark.body,
                createdAt: remark.createdAt,
                editedAt: remark.editedAt ?? null,
                url: remark.url,
                path: remark.path,
              }))
            : [],
        ),
      },
      wake,
    });
  });

  /** Every watch, or with `changed`, only that pull request's after its host reported a change. */
  // The sweep and change reads each name their own span.
  const pass = Effect.fnUntraced(function* (changed: string | undefined) {
    held = [];
    const now = yield* Clock.currentTimeMillis;
    const threads = yield* projections.getThreadsWithPullRequests();
    const observers = yield* observation.listWatchObservers();
    const targets = threads.flatMap((thread) =>
      visibleThreadPullRequests(thread.pullRequests ?? []).flatMap((link) =>
        link.watch === undefined ||
        (changed !== undefined && threadPullRequestKeyOf(link) !== changed)
          ? []
          : [{ thread, link, watch: link.watch }],
      ),
    );
    if (changed === undefined) {
      const present = new Set(targets.map(watchLifeKey));
      yield* Effect.forEach(
        [...lives].filter(([key]) => !present.has(key)),
        ([key, life]) => reportEnd(key, life, "stopped"),
        { discard: true },
      );
    }
    for (const target of targets) lifeOf(target);
    const { groups, groupKeys, ending } = collectWatchGroups({
      targets,
      observers,
      changed,
      endsWithoutRead,
    });
    if (changed === undefined) {
      currentGroups = groups;
      pruneMapByAge(lastReads, (entry) => entry.recordedAtMs, WATCH_STATE_RETENTION_MS, now);
      pruneMapByAge(threadTails, (entry) => entry.fetchedAt, WATCH_STATE_RETENTION_MS, now);
      for (const cache of [readFailures, lastReads, threadTails]) {
        for (const key of cache.keys()) if (!groupKeys.has(key)) cache.delete(key);
      }
    } else {
      yield* observation.readCache.invalidateTarget(changed);
    }
    yield* Effect.forEach(
      ending,
      ([target, reason]) =>
        record(target, null).pipe(
          Effect.tap(() => ended(target, reason)),
          Effect.catchCause(
            logFailure("pull request watch stop failed", {
              threadId: target.thread.id,
              pullRequest: threadPullRequestKeyOf(target.link),
            }),
          ),
        ),
      { discard: true },
    );
    // Every fingerprint is asked for at once so the host can batch them, and each group reads
    // as soon as its own answer lands rather than waiting on the slowest host.
    const reads = yield* Semaphore.make(GROUP_READS);
    yield* Effect.forEach(
      groups,
      (group) => {
        const ref = referenceOf(group);
        return (
          changed === undefined || ref === null
            ? Effect.void
            : pullRequests.invalidate({ reference: ref })
        ).pipe(
          Effect.andThen(fingerprintOf(group)),
          Effect.tap((fingerprint) => {
            const last = lastReads.get(group.key);
            return ref !== null &&
              changed !== undefined &&
              fingerprint !== null &&
              fingerprint !== "paused" &&
              (last === undefined ||
                last.status !== fingerprint.status ||
                last.remarks !== fingerprint.remarks)
              ? pullRequests.invalidate({ reference: ref }, { notifyReaders: true })
              : Effect.void;
          }),
          Effect.flatMap((fingerprint) =>
            fingerprint === "paused"
              ? endMergedSnapshots(group).pipe(Effect.asVoid)
              : reads.withPermit(
                  readGroup(group, fingerprint).pipe(
                    Effect.catchCause(
                      logFailure("pull request watch check failed", { pullRequest: group.key }),
                    ),
                  ),
                ),
          ),
        );
      },
      { concurrency: "unbounded", discard: true },
    );
    yield* sendHeld;
  }, passes.withPermit);

  const sweep = pass(undefined).pipe(
    Effect.catchCause(logFailure("pull request watch sweep failed", {})),
    Effect.withSpan("PullRequestWatchReactor.sweep"),
  );

  const pullRequestOf = (group: WatchGroup) => group.detailKey.targetKey;

  const readOnChange = (pullRequest: string) =>
    pass(pullRequest).pipe(
      Effect.catchCause(logFailure("pull request watch change read failed", { pullRequest })),
      Effect.withSpan("PullRequestWatchReactor.readOnChange"),
    );

  // A full read, since an unchanged fingerprint or snapshot would otherwise skip the detail.
  const readThreadWatches = (threadId: ThreadId) =>
    projections.getThreadsWithPullRequests(threadId).pipe(
      Effect.flatMap((threads) =>
        Effect.forEach(
          threads.flatMap((thread) =>
            visibleThreadPullRequests(thread.pullRequests ?? [])
              .filter((link) => link.watch !== undefined)
              .map((link) => ({
                groupKey: pullRequestSharedReadKey({
                  target: link,
                  scope: { projectId: thread.projectId },
                  filter: { operation: "detail" },
                }).key,
                pullRequest: threadPullRequestKeyOf(link),
              })),
          ),
          ({ groupKey, pullRequest }) =>
            passes
              .withPermit(
                Effect.sync(() => lastReads.delete(groupKey)).pipe(
                  Effect.andThen(observation.readCache.invalidateTarget(pullRequest)),
                ),
              )
              .pipe(Effect.andThen(readOnChange(pullRequest))),
          { discard: true },
        ),
      ),
      Effect.catchCause(logFailure("pull request watch read after a merge failed", { threadId })),
    );

  const start: PullRequestWatchReactor["Service"]["start"] = Effect.fn(
    "PullRequestWatchReactor.start",
  )(function* () {
    // Reading a thread's watches as its agent's merge or close ends lets them end at once.
    const agentReads = yield* FiberMap.make<string>();
    const finished = new Set<string>();
    const forkAfterRecovery = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      forkParked(Effect.andThen(awaitStartupRecovery, effect));
    yield* forkAfterRecovery(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        if (event.type === "run.updated") {
          // A run can stop before its command reports that it ended.
          const commands = agentEnds.get(event.threadId);
          if (commands === undefined || !isTerminalRunStatus(event.payload.status)) {
            return Effect.void;
          }
          for (const id of commands.keys()) if (!finished.has(id)) commands.delete(id);
          if (commands.size === 0) agentEnds.delete(event.threadId);
          return Effect.void;
        }
        if (event.type !== "turn-item.updated") return Effect.void;
        const item = event.payload;
        if (
          item.type !== "command_execution" ||
          finished.has(item.id) ||
          !isChangeRequestCloseCommand(item.input)
        ) {
          return Effect.void;
        }
        const commands = agentEnds.get(event.threadId) ?? new Map();
        setBoundedMap(agentEnds, event.threadId, commands, MAX_TRACKED_THREADS);
        commands.set(item.id, changeRequestsClosedBy(item.input));
        if (isOrchestrationV2WorkActive(item.status)) return Effect.void;
        addBoundedSet(finished, item.id, MAX_FINISHED_COMMANDS);
        const done = Effect.sync(() => {
          commands.delete(item.id);
          if (commands.size === 0 && agentEnds.get(event.threadId) === commands) {
            agentEnds.delete(event.threadId);
          }
        });
        // Some providers report a command that failed as completed.
        return Effect.andThen(
          item.status === "completed" && !commandIndicatesFailure(item) ? Effect.void : done,
          FiberMap.run(
            agentReads,
            item.id,
          )(readThreadWatches(event.threadId).pipe(Effect.ensuring(done))),
        );
      }).pipe(Effect.catchCause(logFailure("pull request watch command stream failed", {}))),
    );
    // One feed per pull request: the host keeps one subscription per pull request and account.
    const feeds = yield* FiberMap.make<string>();
    const follow = Effect.gen(function* () {
      const wanted = new Map(currentGroups.map((group) => [pullRequestOf(group), group]));
      const stale = Array.from(feeds, ([pullRequest]) => pullRequest).filter(
        (pullRequest) => !wanted.has(pullRequest),
      );
      yield* Effect.forEach(stale, (pullRequest) => FiberMap.remove(feeds, pullRequest), {
        discard: true,
      });
      for (const [pullRequest, group] of wanted) {
        const ref = referenceOf(group);
        if (ref === null) continue;
        // An ended feed restarts here, so a host that refused it is asked again each sweep.
        yield* FiberMap.run(feeds, pullRequest, { onlyIfMissing: true })(
          pullRequests.changes(ref).pipe(
            // A review sends an event per comment; those landing during a read make one more.
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
            Stream.runForEach(() => readOnChange(pullRequest)),
          ),
        );
      }
    });
    // A watch's first read is its baseline, so it reads now: CI that finishes before the next
    // sweep would otherwise be taken as old news and never wake the thread.
    yield* forkAfterRecovery(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        if (event.type !== "thread.pull-request-synced") return Effect.void;
        const unread = visibleThreadPullRequests(event.payload.pullRequests ?? []).flatMap(
          (link) =>
            link.watch === undefined || lives.has(watchLifeKeyOf(event.threadId, link, link.watch))
              ? []
              : [threadPullRequestKeyOf(link)],
        );
        return Effect.forEach(new Set(unread), readOnChange, { discard: true });
      }).pipe(Effect.catchCause(logFailure("pull request watch event stream failed", {}))),
    );
    yield* forkAfterRecovery(
      sweep.pipe(
        Effect.andThen(follow),
        Effect.repeat(Schedule.spaced(`${SWEEP_MINUTES} minutes`)),
        Effect.asVoid,
      ),
    );
  });

  return {
    start,
    sweep,
    registerWatchObserver: observation.registerWatchObserver,
    streamObservationFacts: observation.streamFacts,
    wakeSuppressions: observation.wakeSuppressions,
    sharedCacheStats: observation.readCache.stats,
  } satisfies PullRequestWatchReactor["Service"];
});

export const layer = Layer.effect(PullRequestWatchReactor, make);
