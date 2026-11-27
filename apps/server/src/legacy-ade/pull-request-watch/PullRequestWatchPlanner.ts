import {
  PullRequestOperationError,
  type PullRequestActivity,
  type PullRequestComment,
  type PullRequestDetail,
  type PullRequestRef,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { ProviderChangeRequestWatchFingerprint } from "@exodus/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import { PULL_REQUEST_WATCH_NO_CHECKS_MS } from "./pullRequestWatch.ts";
import { threadPullRequestKeyOf } from "../../workspace/source-control/forge/threadPullRequests.ts";
import { pullRequestSharedReadKey, type PullRequestSharedReadKey } from "../../workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
import type { PullRequestError } from "../../workspace/source-control/pull-request/core/pullRequestTypes.ts";
import type {
  PullRequestSharedObservationShape,
  RegisteredWatchObserver,
} from "../../workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";

/** Without fingerprints, reread quiet PRs on snapshot changes or this interval to catch edits. */
export const QUIET_REREAD_MS = 10 * 60_000;
/** Reread despite unchanged fingerprints; they miss review-thread comment edits. */
export const FINGERPRINT_REREAD_MS = 30 * 60_000;

export interface LastWatchRead {
  readonly at: number;
  readonly recordedAtMs: number;
  readonly fingerprint: string;
  readonly inFlight: boolean;
  readonly remarksComplete: boolean;
  readonly watches: ReadonlySet<string>;
  readonly status: string | null;
  readonly remarks: string | null;
}

export interface WatchReadPlan {
  readonly detail: boolean;
  readonly activity: boolean;
}

export interface WatchPlanGroup {
  readonly targets: ReadonlyArray<{
    readonly thread: { readonly id: string };
    readonly watch: ThreadPullRequestWatch;
  }>;
  readonly observers: ReadonlyArray<{
    readonly subscriberId: string;
    readonly baseline: ThreadPullRequestWatch;
    readonly detailKey: PullRequestSharedReadKey;
  }>;
  readonly fingerprint: string;
}

export const watchBaselineKey = (threadId: string, watch: ThreadPullRequestWatch): string =>
  `${threadId} ${watch.startedAt}`;

const observerBaselineKey = (subscriberId: string, watch: ThreadPullRequestWatch): string =>
  `obs:${subscriberId} ${watch.startedAt}`;

function groupWatchKeys(group: WatchPlanGroup): Array<string> {
  return [
    ...group.targets.map((target) => watchBaselineKey(target.thread.id, target.watch)),
    ...group.observers.map((observer) =>
      observerBaselineKey(observer.subscriberId, observer.baseline),
    ),
  ];
}

function snapshotFingerprint(link: ThreadPullRequestLink): string {
  const snapshot = link.snapshot;
  return snapshot === null
    ? ""
    : [
        snapshot.state,
        snapshot.updatedAt,
        snapshot.checksState,
        snapshot.mergeability,
        snapshot.rebaseRequired,
        snapshot.reviewDecision,
        snapshot.isDraft,
      ].join(" ");
}

export function planPullRequestWatchRead(
  group: WatchPlanGroup,
  last: LastWatchRead | undefined,
  fingerprint: ProviderChangeRequestWatchFingerprint | null,
  now: number,
): WatchReadPlan {
  if (last === undefined || groupWatchKeys(group).some((key) => !last.watches.has(key))) {
    return { detail: true, activity: true };
  }
  const checksDue =
    group.targets.some(
      ({ watch }) =>
        watch.checksPending === undefined ||
        (watch.checksAwaitedSince != null &&
          now - Date.parse(watch.checksAwaitedSince) >= PULL_REQUEST_WATCH_NO_CHECKS_MS),
    ) ||
    group.observers.some(
      ({ baseline }) =>
        baseline.checksPending === undefined ||
        (baseline.checksAwaitedSince != null &&
          now - Date.parse(baseline.checksAwaitedSince) >= PULL_REQUEST_WATCH_NO_CHECKS_MS),
    );
  if (fingerprint === null) {
    const read =
      last.inFlight ||
      !last.remarksComplete ||
      last.fingerprint !== group.fingerprint ||
      now - last.at >= QUIET_REREAD_MS;
    return { detail: read || checksDue, activity: read };
  }
  const activity =
    last.remarks !== fingerprint.remarks ||
    !last.remarksComplete ||
    now - last.at >= FINGERPRINT_REREAD_MS;
  return {
    detail:
      activity ||
      checksDue ||
      last.status !== fingerprint.status ||
      (last.inFlight && fingerprint.coversDetail !== true),
    activity,
  };
}

export interface WatchGroupSpec<
  Target extends {
    readonly thread: { readonly projectId: ProjectId };
    readonly link: ThreadPullRequestLink;
  },
> {
  readonly key: string;
  readonly detailKey: PullRequestSharedReadKey;
  readonly activityKey: PullRequestSharedReadKey;
  readonly targets: ReadonlyArray<Target>;
  readonly observers: ReadonlyArray<RegisteredWatchObserver>;
  readonly fingerprint: string;
}

export function collectWatchGroups<
  Target extends {
    readonly thread: { readonly projectId: ProjectId };
    readonly link: ThreadPullRequestLink;
  },
  EndReason extends string,
>(input: {
  readonly targets: ReadonlyArray<Target>;
  readonly observers: ReadonlyArray<RegisteredWatchObserver>;
  readonly changed: string | undefined;
  readonly endsWithoutRead: (target: Target) => EndReason | undefined;
}): {
  readonly groups: ReadonlyArray<WatchGroupSpec<Target>>;
  readonly groupKeys: ReadonlySet<string>;
  readonly ending: ReadonlyArray<readonly [Target, EndReason]>;
} {
  const buckets = new Map<
    string,
    {
      detailKey: PullRequestSharedReadKey;
      targets: Array<Target>;
      observers: Array<RegisteredWatchObserver>;
    }
  >();
  const ending: Array<readonly [Target, EndReason]> = [];
  for (const target of input.targets) {
    const reason = input.endsWithoutRead(target);
    if (reason !== undefined) {
      ending.push([target, reason]);
      continue;
    }
    const detailKey = pullRequestSharedReadKey({
      target: target.link,
      scope: { projectId: target.thread.projectId },
      filter: { operation: "detail" },
    });
    const bucket = buckets.get(detailKey.key) ?? { detailKey, targets: [], observers: [] };
    bucket.targets.push(target);
    buckets.set(detailKey.key, bucket);
  }
  for (const observer of input.observers) {
    if (!observer.active) continue;
    if (input.changed !== undefined && observer.detailKey.targetKey !== input.changed) continue;
    const bucket = buckets.get(observer.detailKey.key) ?? {
      detailKey: observer.detailKey,
      targets: [],
      observers: [],
    };
    bucket.observers.push(observer);
    buckets.set(observer.detailKey.key, bucket);
  }
  const groups = [...buckets].map(([key, bucket]): WatchGroupSpec<Target> => {
    const firstScope =
      bucket.targets[0] !== undefined
        ? { projectId: bucket.targets[0].thread.projectId }
        : bucket.observers[0]!.scope;
    return {
      key,
      detailKey: bucket.detailKey,
      activityKey: pullRequestSharedReadKey({
        target: bucket.detailKey.target,
        scope: firstScope,
        filter: { operation: "activity", ...bucket.observers[0]?.filter },
      }),
      targets: bucket.targets,
      observers: bucket.observers,
      fingerprint: [...new Set(bucket.targets.map((t) => snapshotFingerprint(t.link)))]
        .toSorted()
        .join("\n"),
    };
  });
  return { groups, groupKeys: new Set(buckets.keys()), ending };
}

export interface WatchLife {
  readonly threadId: string;
  readonly pullRequest: string;
  readonly startedAt: number;
  readonly headSha: string | null;
  readonly pushedAt: number;
  readonly longestQuietMs: number;
  readonly wakes: number;
  readonly reads: number;
}

export type WatchEndReason =
  | "merged"
  | "closed"
  | "unreadable"
  | "comment-limit"
  | "settled"
  | "subagent"
  | "stopped";

export interface WatchLifeTarget {
  readonly thread: { readonly id: string };
  readonly link: ThreadPullRequestLink;
  readonly watch: ThreadPullRequestWatch;
}

export const watchLifeKeyOf = (
  threadId: string,
  link: ThreadPullRequestLink,
  watch: ThreadPullRequestWatch,
): string => `${threadId} ${threadPullRequestKeyOf(link)} ${watch.startedAt}`;

export const watchLifeKey = (target: WatchLifeTarget): string =>
  watchLifeKeyOf(target.thread.id, target.link, target.watch);

export function watchBaselinesEqual(
  left: ThreadPullRequestWatch,
  right: ThreadPullRequestWatch,
): boolean {
  return (
    left.startedAt === right.startedAt &&
    left.headSha === right.headSha &&
    left.failedChecks.join("\n") === right.failedChecks.join("\n") &&
    left.passed === right.passed &&
    left.passedChecks.join("\n") === right.passedChecks.join("\n") &&
    (left.owedChecks ?? []).join("\n") === (right.owedChecks ?? []).join("\n") &&
    (left.awaitingApproval ?? []).join("\n") === (right.awaitingApproval ?? []).join("\n") &&
    (left.approvalAnnounced ?? false) === (right.approvalAnnounced ?? false) &&
    left.remarksThrough === right.remarksThrough &&
    left.remarkIds.join("\n") === right.remarkIds.join("\n") &&
    left.conflicting === right.conflicting &&
    left.rebaseRequired === right.rebaseRequired &&
    left.mergeQueueRemovalId === right.mergeQueueRemovalId &&
    left.wakes === right.wakes &&
    left.awaitingBaseline === right.awaitingBaseline &&
    left.checksAwaitedSince === right.checksAwaitedSince &&
    left.checksPending === right.checksPending &&
    left.until === right.until
  );
}

const EMPTY_WATCH_ACTIVITY: PullRequestActivity = {
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreadsTruncated: false,
  reviewThreads: [],
  commits: [],
};

export function readSharedWatchPayloads(input: {
  readonly observation: PullRequestSharedObservationShape;
  readonly group: Pick<WatchGroupSpec<never>, "detailKey" | "activityKey" | "observers">;
  readonly reference: PullRequestRef | null;
  readonly hostDetail: (ref: PullRequestRef) => Effect.Effect<PullRequestDetail, PullRequestError>;
  readonly hostActivity: (
    ref: PullRequestRef,
  ) => Effect.Effect<PullRequestActivity, PullRequestError>;
  readonly includeActivity: boolean;
  readonly bypassCache: boolean;
  readonly staleBeforeMs?: number | undefined;
}): Effect.Effect<
  readonly [
    Exit.Exit<PullRequestDetail, PullRequestError>,
    Exit.Exit<Option.Option<PullRequestActivity>, PullRequestError>,
  ]
> {
  const customDetail = input.group.observers.find(
    (obs) => obs.readDetail !== undefined,
  )?.readDetail;
  const customActivity = input.group.observers.find(
    (obs) => obs.readActivity !== undefined,
  )?.readActivity;
  const detailLookup =
    input.reference !== null
      ? input.hostDetail(input.reference)
      : customDetail !== undefined
        ? customDetail(input.group.detailKey.target)
        : Effect.fail(
            new PullRequestOperationError({
              operation: "detail",
              detail: "Watch observer requires projectId or readDetail callback",
            }),
          );
  const activityLookup =
    input.reference !== null
      ? input.hostActivity(input.reference)
      : customActivity !== undefined
        ? customActivity(input.group.detailKey.target)
        : Effect.succeed(EMPTY_WATCH_ACTIVITY);
  return Effect.all(
    [
      Effect.exit(
        input.observation.readCache.getOrFetch(input.group.detailKey, detailLookup, {
          bypassCache: input.bypassCache,
          staleBeforeMs: input.staleBeforeMs,
        }),
      ),
      Effect.exit(
        input.includeActivity
          ? input.observation.readCache
              .getOrFetch(input.group.activityKey, activityLookup, {
                bypassCache: input.bypassCache,
                staleBeforeMs: input.staleBeforeMs,
              })
              .pipe(Effect.asSome)
          : Effect.succeed(Option.none<PullRequestActivity>()),
      ),
    ],
    { concurrency: 2 },
  );
}

export const evaluateGroupWatchObservers = Effect.fn(
  "PullRequestWatchPlanner.evaluateWatchObservers",
)(function* (input: {
  readonly observation: PullRequestSharedObservationShape;
  readonly observers: ReadonlyArray<RegisteredWatchObserver>;
  readonly detail: PullRequestDetail;
  readonly remarks: ReadonlyArray<PullRequestComment> | null;
  readonly observedAtMs: number;
  readonly observedAtIso: string;
}) {
  if (input.observers.length === 0) return;
  yield* Effect.forEach(
    input.observers,
    (observer) =>
      input.observation.evaluateWatchObserver({
        observer,
        detail: input.detail,
        remarks: input.remarks,
        observedAtMs: input.observedAtMs,
        observedAtIso: input.observedAtIso,
      }),
    { discard: true },
  );
});

export const commitTerminalWatchObservation = Effect.fn(
  "PullRequestWatchPlanner.commitTerminalWatch",
)(function* (input: {
  readonly observation: PullRequestSharedObservationShape;
  readonly detailKey: PullRequestSharedReadKey;
  readonly observers: ReadonlyArray<RegisteredWatchObserver>;
  readonly detail: PullRequestDetail;
  readonly observedAtMs: number;
  readonly observedAtIso: string;
  readonly hasTargets: boolean;
}) {
  yield* evaluateGroupWatchObservers({
    observation: input.observation,
    observers: input.observers,
    detail: input.detail,
    remarks: null,
    observedAtMs: input.observedAtMs,
    observedAtIso: input.observedAtIso,
  });
  if (!input.hasTargets) return;
  yield* input.observation.commitWatchFact({
    detailKey: input.detailKey,
    detail: input.detail,
    observedAtIso: input.observedAtIso,
    changes: [{ kind: "state-changed", previousState: "open", state: input.detail.state }],
    watchBaseline: null,
    terminalReason: input.detail.state === "merged" ? "merged" : "closed",
    observers: [],
  });
});

export function buildLastWatchRead(input: {
  readonly group: WatchPlanGroup;
  readonly detail: PullRequestDetail;
  readonly remarks: ReadonlyArray<PullRequestComment> | null;
  readonly fetchedAt: number | undefined;
  readonly last: LastWatchRead | undefined;
  readonly fingerprint: ProviderChangeRequestWatchFingerprint | null;
  readonly plan: WatchReadPlan;
  readonly now: number;
}): LastWatchRead {
  return {
    at:
      input.plan.activity || input.last === undefined
        ? (input.fetchedAt ?? input.now)
        : input.last.at,
    recordedAtMs: input.now,
    fingerprint: input.group.fingerprint,
    inFlight:
      input.detail.mergeability === "unknown" ||
      input.detail.checks.some((check) => check.status === "pending"),
    remarksComplete: input.plan.activity
      ? input.remarks !== null
      : (input.last?.remarksComplete ?? false),
    watches: new Set(groupWatchKeys(input.group)),
    status: input.fingerprint?.status ?? null,
    remarks: input.fingerprint?.remarks ?? null,
  };
}
