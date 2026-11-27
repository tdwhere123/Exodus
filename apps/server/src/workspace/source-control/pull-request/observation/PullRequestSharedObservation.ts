import {
  PullRequestOperationError,
  type PullRequestActivity,
  type PullRequestChecksState,
  type PullRequestComment,
  type PullRequestDetail,
  type PullRequestMergeability,
  type PullRequestRef,
  type PullRequestReviewDecision,
  type PullRequestState,
  type PullRequestSummary,
  type ThreadPullRequestKey,
  type ThreadPullRequestSnapshot,
  type ThreadPullRequestWatch,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { PullRequestProviderError } from "@exodus/source-control-core/server/PullRequestProvider";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import {
  evaluatePullRequestWatch,
  type PullRequestWatchChange,
} from "../../../../legacy-ade/pull-request-watch/pullRequestWatch.ts";
import {
  pullRequestSharedReadKey,
  type PullRequestReadFilterInput,
  type PullRequestReadScopeInput,
  type PullRequestSharedReadKey,
} from "../core/pullRequestSyncKey.ts";
import type { PullRequestError } from "../core/pullRequestTypes.ts";
import {
  makePullRequestSharedReadCache,
  pruneMapByAge,
  setBoundedMap,
  type PullRequestSharedReadCache,
  type PullRequestSharedReadCacheOptions,
} from "./PullRequestSharedReadCache.ts";
import type { PullRequestWakeSuppression } from "../../../../legacy-ade/pull-request-watch/PullRequestWakeAuthorization.ts";

const DEFAULT_MAX_OBSERVATION_SUBSCRIBERS = 1_024;
const DEFAULT_MAX_BASELINE_ENTRIES = 1_024;
const DEFAULT_BASELINE_TTL_MS = 60 * 60_000;
const DEFAULT_OBSERVATION_PUBSUB_CAPACITY = 256;

export type PullRequestObservationChange =
  | PullRequestWatchChange
  | {
      readonly kind: "state-changed";
      readonly previousState: PullRequestState | null;
      readonly state: PullRequestState;
    }
  | { readonly kind: "draft-changed"; readonly isDraft: boolean }
  | {
      readonly kind: "head-updated";
      readonly previousHeadSha: string | null;
      readonly headSha: string;
    }
  | { readonly kind: "snapshot-synced" };

export interface PullRequestObservationFact {
  readonly target: ThreadPullRequestKey;
  readonly targetKey: string;
  readonly scopeKey: string;
  readonly filterKey: string;
  readonly observedAt: string;
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  readonly headSha: string | null;
  readonly baseBranch: string;
  readonly updatedAt: string | null;
  readonly mergedAt: string | null;
  readonly closedAt: string | null;
  readonly checksState?: PullRequestChecksState | null | undefined;
  readonly mergeability?: PullRequestMergeability | undefined;
  readonly rebaseRequired?: boolean | undefined;
  readonly reviewDecision?: PullRequestReviewDecision | null | undefined;
  readonly changes: ReadonlyArray<PullRequestObservationChange>;
  readonly terminalReason?: "merged" | "closed" | "comment-limit" | "unreadable" | undefined;
  readonly watchBaseline?: ThreadPullRequestWatch | null | undefined;
  readonly summary?: PullRequestSummary | undefined;
  readonly detail?: PullRequestDetail | undefined;
}

export interface PullRequestSummaryObserverInput {
  readonly subscriberId: string;
  readonly target: ThreadPullRequestKey & { readonly url?: string | undefined };
  readonly projectId?: ProjectId | null | undefined;
  readonly credentialFingerprint?: string | null | undefined;
  readonly expectedAccountId?: string | null | undefined;
  readonly credentialOrProjectScope?: string | null | undefined;
  readonly filter?: Partial<Omit<PullRequestReadFilterInput, "operation">> | undefined;
  readonly includeStack?: boolean | undefined;
  readonly readSummary?: (
    target: ThreadPullRequestKey,
  ) => Effect.Effect<PullRequestSummary, PullRequestError>;
  readonly onFact?: (fact: PullRequestObservationFact) => Effect.Effect<void> | void;
}

export interface PullRequestWatchObserverInput {
  readonly subscriberId: string;
  readonly target: ThreadPullRequestKey & { readonly url?: string | undefined };
  readonly projectId?: ProjectId | null | undefined;
  readonly credentialFingerprint?: string | null | undefined;
  readonly expectedAccountId?: string | null | undefined;
  readonly credentialOrProjectScope?: string | null | undefined;
  readonly filter?: Partial<Omit<PullRequestReadFilterInput, "operation">> | undefined;
  readonly initialBaseline?: ThreadPullRequestWatch | undefined;
  readonly readDetail?: (
    target: ThreadPullRequestKey,
  ) => Effect.Effect<PullRequestDetail, PullRequestError>;
  readonly readActivity?: (
    target: ThreadPullRequestKey,
  ) => Effect.Effect<PullRequestActivity, PullRequestError>;
  readonly onFact?: (fact: PullRequestObservationFact) => Effect.Effect<void> | void;
}

export interface RegisteredSummaryObserver extends PullRequestSummaryObserverInput {
  readonly sharedKey: PullRequestSharedReadKey;
  readonly scope: PullRequestReadScopeInput;
  readonly normalizedFilter: PullRequestReadFilterInput;
}

export interface RegisteredWatchObserver extends PullRequestWatchObserverInput {
  readonly groupKey: string;
  readonly detailKey: PullRequestSharedReadKey;
  readonly scope: PullRequestReadScopeInput;
  baseline: ThreadPullRequestWatch;
  active: boolean;
}

interface SummaryBaselineEntry {
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  readonly headSha: string | null;
  readonly updatedAt: string | null;
  readonly checksState: PullRequestChecksState | null;
  readonly mergeability: PullRequestMergeability | null;
  readonly rebaseRequired: boolean | null;
  readonly recordedAtMs: number;
}

function createInitialObservationWatchBaseline(startedAtIso: string): ThreadPullRequestWatch {
  return {
    startedAt: startedAtIso,
    headSha: null,
    failedChecks: [],
    passed: false,
    passedChecks: [],
    conflicting: false,
    awaitingBaseline: "all",
    remarksThrough: startedAtIso,
    remarkIds: [],
    wakes: 0,
  };
}

function summarizeChangesAgainstBaseline(
  previous: SummaryBaselineEntry | undefined,
  summary: PullRequestSummary,
): Array<PullRequestObservationChange> {
  const changes: Array<PullRequestObservationChange> = [];
  const headSha = summary.headSha ?? null;
  if (previous === undefined || previous.state !== summary.state) {
    changes.push({
      kind: "state-changed",
      previousState: previous?.state ?? null,
      state: summary.state,
    });
  }
  const isDraft = summary.isDraft ?? false;
  if (previous !== undefined && previous.isDraft !== isDraft) {
    changes.push({ kind: "draft-changed", isDraft });
  }
  if (previous !== undefined && headSha !== null && previous.headSha !== headSha) {
    changes.push({
      kind: "head-updated",
      previousHeadSha: previous.headSha,
      headSha,
    });
  }
  const changedOther =
    previous !== undefined &&
    (previous.updatedAt !== summary.updatedAt ||
      previous.checksState !== (summary.checksState ?? null) ||
      previous.mergeability !== (summary.mergeability ?? null) ||
      previous.rebaseRequired !== (summary.rebaseRequired ?? null));
  if (changes.length === 0 && (previous === undefined || changedOther)) {
    changes.push({ kind: "snapshot-synced" });
  }
  return changes;
}

function notifySubscriber(
  onFact: ((fact: PullRequestObservationFact) => Effect.Effect<void> | void) | undefined,
  fact: PullRequestObservationFact,
): Effect.Effect<void> {
  if (onFact === undefined) return Effect.void;
  return Effect.suspend(() => {
    try {
      const result = onFact(fact);
      return Effect.isEffect(result) ? result : Effect.void;
    } catch (error) {
      return Effect.logWarning("pull request observation subscriber threw", {
        target: fact.targetKey,
        error,
      });
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("pull request observation subscriber failed", {
            target: fact.targetKey,
            cause,
          }),
    ),
  );
}

const toScope = (observer: {
  readonly subscriberId: string;
  readonly projectId?: ProjectId | null | undefined;
  readonly credentialFingerprint?: string | null | undefined;
  readonly expectedAccountId?: string | null | undefined;
  readonly credentialOrProjectScope?: string | null | undefined;
}): PullRequestReadScopeInput => ({
  projectId: observer.projectId,
  credentialFingerprint: observer.credentialFingerprint,
  expectedAccountId: observer.expectedAccountId,
  credentialOrProjectScope: observer.credentialOrProjectScope,
  fallbackIsolationId: observer.subscriberId,
});

export interface PullRequestSharedObservationShape {
  readonly readCache: PullRequestSharedReadCache;
  readonly streamFacts: Stream.Stream<PullRequestObservationFact>;
  readonly subscribeFacts: Effect.Effect<
    Stream.Stream<PullRequestObservationFact>,
    never,
    Scope.Scope
  >;
  readonly registerSummaryObserver: (
    observer: PullRequestSummaryObserverInput,
  ) => Effect.Effect<() => Effect.Effect<void>>;
  readonly listSummaryObservers: () => Effect.Effect<ReadonlyArray<RegisteredSummaryObserver>>;
  readonly registerWatchObserver: (
    observer: PullRequestWatchObserverInput,
  ) => Effect.Effect<() => Effect.Effect<void>>;
  readonly listWatchObservers: () => Effect.Effect<ReadonlyArray<RegisteredWatchObserver>>;
  readonly commitSummaryFact: (input: {
    readonly sharedKey: PullRequestSharedReadKey;
    readonly summary: PullRequestSummary;
    readonly observedAtIso: string;
    readonly observers?: ReadonlyArray<RegisteredSummaryObserver>;
  }) => Effect.Effect<PullRequestObservationFact>;
  readonly commitWatchFact: (input: {
    readonly detailKey: PullRequestSharedReadKey;
    readonly detail: PullRequestDetail;
    readonly observedAtIso: string;
    readonly changes: ReadonlyArray<PullRequestObservationChange>;
    readonly watchBaseline?: ThreadPullRequestWatch | null | undefined;
    readonly terminalReason?: PullRequestObservationFact["terminalReason"];
    readonly observers?: ReadonlyArray<RegisteredWatchObserver>;
  }) => Effect.Effect<PullRequestObservationFact>;
  readonly evaluateWatchObserver: (input: {
    readonly observer: RegisteredWatchObserver;
    readonly detail: PullRequestDetail;
    readonly remarks: ReadonlyArray<PullRequestComment> | null;
    readonly observedAtMs: number;
    readonly observedAtIso: string;
  }) => Effect.Effect<PullRequestObservationFact | null>;
  readonly recordWakeSuppression: (suppression: PullRequestWakeSuppression) => Effect.Effect<void>;
  readonly wakeSuppressions: () => Effect.Effect<ReadonlyArray<PullRequestWakeSuppression>>;
}

export class PullRequestSharedObservation extends Context.Service<
  PullRequestSharedObservation,
  PullRequestSharedObservationShape
>()("@exodus/server/workspace/source-control/pull-request/observation/PullRequestSharedObservation") {}

interface ObservationHubState {
  readonly factsPubSub: PubSub.PubSub<PullRequestObservationFact>;
  readonly summaryObservers: Map<string, RegisteredSummaryObserver>;
  readonly watchObservers: Map<string, RegisteredWatchObserver>;
  readonly summaryBaselines: Map<string, SummaryBaselineEntry>;
  readonly suppressions: Array<PullRequestWakeSuppression>;
}

const commitSummaryObservationFact = Effect.fn("PullRequestSharedObservation.commitSummaryFact")(
  function* (
    hub: ObservationHubState,
    input: Parameters<PullRequestSharedObservationShape["commitSummaryFact"]>[0],
  ): Effect.fn.Return<PullRequestObservationFact> {
    const nowMs = yield* Clock.currentTimeMillis;
    pruneMapByAge(
      hub.summaryBaselines,
      (entry) => entry.recordedAtMs,
      DEFAULT_BASELINE_TTL_MS,
      nowMs,
    );
    const previous = hub.summaryBaselines.get(input.sharedKey.key);
    const changes = summarizeChangesAgainstBaseline(previous, input.summary);
    setBoundedMap(
      hub.summaryBaselines,
      input.sharedKey.key,
      {
        state: input.summary.state,
        isDraft: input.summary.isDraft ?? false,
        headSha: input.summary.headSha ?? null,
        updatedAt: input.summary.updatedAt,
        checksState: input.summary.checksState ?? null,
        mergeability: input.summary.mergeability ?? null,
        rebaseRequired: input.summary.rebaseRequired ?? null,
        recordedAtMs: nowMs,
      },
      DEFAULT_MAX_BASELINE_ENTRIES,
    );
    const fact: PullRequestObservationFact = {
      target: input.sharedKey.target,
      targetKey: input.sharedKey.targetKey,
      scopeKey: input.sharedKey.scopeKey,
      filterKey: input.sharedKey.filterKey,
      observedAt: input.observedAtIso,
      state: input.summary.state,
      isDraft: input.summary.isDraft ?? false,
      headSha: input.summary.headSha ?? null,
      baseBranch: input.summary.baseBranch,
      updatedAt: input.summary.updatedAt,
      mergedAt: input.summary.mergedAt ?? null,
      closedAt: input.summary.closedAt ?? null,
      checksState: input.summary.checksState,
      mergeability: input.summary.mergeability,
      rebaseRequired: input.summary.rebaseRequired,
      reviewDecision: input.summary.reviewDecision,
      changes,
      summary: input.summary,
    };
    yield* PubSub.publish(hub.factsPubSub, fact);
    const targets =
      input.observers ??
      Array.from(hub.summaryObservers.values()).filter(
        (sub) => sub.sharedKey.key === input.sharedKey.key,
      );
    yield* Effect.forEach(targets, (sub) => notifySubscriber(sub.onFact, fact), { discard: true });
    return fact;
  },
);

const commitWatchObservationFact = Effect.fn("PullRequestSharedObservation.commitWatchFact")(
  function* (
    hub: ObservationHubState,
    input: Parameters<PullRequestSharedObservationShape["commitWatchFact"]>[0],
  ): Effect.fn.Return<PullRequestObservationFact> {
    const fact: PullRequestObservationFact = {
      target: input.detailKey.target,
      targetKey: input.detailKey.targetKey,
      scopeKey: input.detailKey.scopeKey,
      filterKey: input.detailKey.filterKey,
      observedAt: input.observedAtIso,
      state: input.detail.state,
      isDraft: input.detail.isDraft,
      headSha: input.detail.headSha ?? null,
      baseBranch: input.detail.baseBranch,
      updatedAt: input.detail.updatedAt,
      mergedAt: input.detail.mergedAt,
      closedAt: input.detail.closedAt,
      mergeability: input.detail.mergeability,
      rebaseRequired: input.detail.rebaseRequired,
      changes: input.changes,
      ...(input.terminalReason === undefined ? {} : { terminalReason: input.terminalReason }),
      ...(input.watchBaseline === undefined ? {} : { watchBaseline: input.watchBaseline }),
      detail: input.detail,
    };
    yield* PubSub.publish(hub.factsPubSub, fact);
    const targets =
      input.observers ??
      Array.from(hub.watchObservers.values()).filter(
        (sub) => sub.detailKey.key === input.detailKey.key,
      );
    yield* Effect.forEach(targets, (sub) => notifySubscriber(sub.onFact, fact), { discard: true });
    return fact;
  },
);

function registerSummaryObserverEntry(
  hub: ObservationHubState,
  observer: PullRequestSummaryObserverInput,
): Effect.Effect<() => Effect.Effect<void>> {
  return Effect.sync(() => {
    const scope = toScope(observer);
    const normalizedFilter: PullRequestReadFilterInput = {
      operation: "summary",
      ...observer.filter,
    };
    const sharedKey = pullRequestSharedReadKey({
      target: observer.target,
      scope,
      filter: normalizedFilter,
    });
    const entry: RegisteredSummaryObserver = {
      ...observer,
      sharedKey,
      scope,
      normalizedFilter,
    };
    setBoundedMap(
      hub.summaryObservers,
      observer.subscriberId,
      entry,
      DEFAULT_MAX_OBSERVATION_SUBSCRIBERS,
    );
    return () =>
      Effect.sync(() => {
        if (hub.summaryObservers.get(observer.subscriberId) === entry) {
          hub.summaryObservers.delete(observer.subscriberId);
        }
      });
  });
}

function registerWatchObserverEntry(
  hub: ObservationHubState,
  observer: PullRequestWatchObserverInput,
): Effect.Effect<() => Effect.Effect<void>> {
  return Effect.map(Clock.currentTimeMillis, (nowMs) => {
    const scope = toScope(observer);
    const detailKey = pullRequestSharedReadKey({
      target: observer.target,
      scope,
      filter: { operation: "detail", ...observer.filter },
    });
    const entry: RegisteredWatchObserver = {
      ...observer,
      groupKey: detailKey.key,
      detailKey,
      scope,
      baseline:
        observer.initialBaseline ??
        createInitialObservationWatchBaseline(DateTime.formatIso(DateTime.makeUnsafe(nowMs))),
      active: true,
    };
    setBoundedMap(
      hub.watchObservers,
      observer.subscriberId,
      entry,
      DEFAULT_MAX_OBSERVATION_SUBSCRIBERS,
    );
    return () =>
      Effect.sync(() => {
        if (hub.watchObservers.get(observer.subscriberId) === entry) {
          hub.watchObservers.delete(observer.subscriberId);
        }
      });
  });
}

export const makePullRequestSharedObservation = Effect.fn("PullRequestSharedObservation.make")(
  function* (
    options: PullRequestSharedReadCacheOptions = {},
  ): Effect.fn.Return<PullRequestSharedObservationShape> {
    const readCache = makePullRequestSharedReadCache(options);
    const hub: ObservationHubState = {
      factsPubSub: yield* PubSub.sliding<PullRequestObservationFact>(
        DEFAULT_OBSERVATION_PUBSUB_CAPACITY,
      ),
      summaryObservers: new Map(),
      watchObservers: new Map(),
      summaryBaselines: new Map(),
      suppressions: [],
    };

    const evaluateWatchObserver = Effect.fn("PullRequestSharedObservation.evaluateWatchObserver")(
      function* ({
        observer,
        detail,
        remarks,
        observedAtMs,
        observedAtIso,
      }: Parameters<PullRequestSharedObservationShape["evaluateWatchObserver"]>[0]) {
        if (!observer.active) return null;
        if (detail.state !== "open") {
          observer.active = false;
          return yield* commitWatchObservationFact(hub, {
            detailKey: observer.detailKey,
            detail,
            observedAtIso,
            changes: [{ kind: "state-changed", previousState: "open", state: detail.state }],
            watchBaseline: null,
            terminalReason: detail.state === "merged" ? "merged" : "closed",
            observers: [observer],
          });
        }
        const report = evaluatePullRequestWatch(observer.baseline, detail, remarks, observedAtMs);
        observer.baseline = report.next;
        if (report.changes.length === 0) return null;
        return yield* commitWatchObservationFact(hub, {
          detailKey: observer.detailKey,
          detail,
          observedAtIso,
          changes: report.changes,
          watchBaseline: observer.baseline,
          observers: [observer],
        });
      },
    );

    return {
      readCache,
      streamFacts: Stream.fromPubSub(hub.factsPubSub),
      subscribeFacts: PubSub.subscribe(hub.factsPubSub).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      ),
      registerSummaryObserver: (observer) => registerSummaryObserverEntry(hub, observer),
      listSummaryObservers: () => Effect.sync(() => Array.from(hub.summaryObservers.values())),
      registerWatchObserver: (observer) => registerWatchObserverEntry(hub, observer),
      listWatchObservers: () => Effect.sync(() => Array.from(hub.watchObservers.values())),
      commitSummaryFact: (input) => commitSummaryObservationFact(hub, input),
      commitWatchFact: (input) => commitWatchObservationFact(hub, input),
      evaluateWatchObserver,
      recordWakeSuppression: (suppression) =>
        Effect.sync(() => {
          hub.suppressions.push(suppression);
          if (hub.suppressions.length > DEFAULT_MAX_BASELINE_ENTRIES) {
            hub.suppressions.splice(0, hub.suppressions.length - DEFAULT_MAX_BASELINE_ENTRIES);
          }
        }),
      wakeSuppressions: () => Effect.sync(() => [...hub.suppressions]),
    };
  },
);

export const layer = Layer.effect(PullRequestSharedObservation, makePullRequestSharedObservation());

export function buildSummarySnapshotFields(
  summary: PullRequestSummary,
): Omit<ThreadPullRequestSnapshot, "syncedAt"> {
  return {
    state: summary.state,
    title: summary.title,
    headBranch: summary.headBranch,
    baseBranch: summary.baseBranch,
    isDraft: summary.isDraft ?? false,
    updatedAt: summary.updatedAt,
    closedAt: summary.closedAt ?? null,
    mergedAt: summary.mergedAt ?? null,
    ...(summary.author === undefined ? {} : { author: summary.author }),
    ...(summary.additions === undefined ? {} : { additions: summary.additions }),
    ...(summary.deletions === undefined ? {} : { deletions: summary.deletions }),
    ...(summary.changedFiles === undefined ? {} : { changedFiles: summary.changedFiles }),
    ...(summary.reviewDecision === undefined ? {} : { reviewDecision: summary.reviewDecision }),
    ...(summary.checksState === undefined ? {} : { checksState: summary.checksState }),
    ...(summary.mergeability === undefined ? {} : { mergeability: summary.mergeability }),
    ...(summary.rebaseRequired === undefined ? {} : { rebaseRequired: summary.rebaseRequired }),
  };
}

const isProviderRateLimitSchemaError = Schema.is(PullRequestProviderError);

export function rateLimitRetryAtFromCause(cause: Cause.Cause<unknown>): number | undefined {
  let error: unknown = Cause.squash(cause);
  while (error instanceof Error) {
    if (isProviderRateLimitSchemaError(error) && error.reason === "rate-limited") {
      return error.retryAt;
    }
    error = error.cause;
  }
  return undefined;
}

export interface SharedSummaryReadRequest {
  readonly target: ThreadPullRequestKey & { readonly url?: string | undefined };
  readonly scope?: PullRequestReadScopeInput | undefined;
  readonly filter?: Partial<Omit<PullRequestReadFilterInput, "operation">> | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly credentialFingerprint?: string | undefined;
  readonly expectedAccountId?: string | undefined;
  readonly credentialOrProjectScope?: string | undefined;
  readonly bypassCache?: boolean | undefined;
  readonly ttlMs?: number | undefined;
  readonly readSummary?: (
    target: ThreadPullRequestKey,
  ) => Effect.Effect<PullRequestSummary, PullRequestError>;
}

function resolveSummaryReadKey(request: SharedSummaryReadRequest): {
  readonly sharedKey: PullRequestSharedReadKey;
  readonly scope: PullRequestReadScopeInput;
} {
  const scope: PullRequestReadScopeInput = {
    projectId: request.scope?.projectId ?? request.projectId,
    credentialFingerprint: request.scope?.credentialFingerprint ?? request.credentialFingerprint,
    expectedAccountId: request.scope?.expectedAccountId ?? request.expectedAccountId,
    credentialOrProjectScope:
      request.scope?.credentialOrProjectScope ?? request.credentialOrProjectScope,
    fallbackIsolationId: request.scope?.fallbackIsolationId,
  };
  const sharedKey = pullRequestSharedReadKey({
    target: request.target,
    scope,
    filter: { operation: "summary", ...request.filter },
  });
  return { sharedKey, scope };
}

function buildObserverSummaryLookup(input: {
  readonly target: ThreadPullRequestKey;
  readonly scope: PullRequestReadScopeInput;
  readonly customReader?:
    | ((target: ThreadPullRequestKey) => Effect.Effect<PullRequestSummary, PullRequestError>)
    | undefined;
  readonly readServiceSummary: (
    ref: PullRequestRef,
  ) => Effect.Effect<PullRequestSummary, PullRequestError>;
}): Effect.Effect<PullRequestSummary, PullRequestError> {
  if (input.customReader !== undefined) return input.customReader(input.target);
  if (input.scope.projectId !== undefined && input.scope.projectId !== null) {
    return input.readServiceSummary({
      projectId: input.scope.projectId,
      ...input.target,
      ...(input.scope.expectedAccountId
        ? { expectedAccountId: input.scope.expectedAccountId }
        : {}),
    });
  }
  return Effect.fail(
    new PullRequestOperationError({
      operation: "summary",
      detail: "Shared PR observation requires projectId or readSummary callback",
    }),
  );
}

export const readSharedSummaryWithObservation = Effect.fn(
  "PullRequestSharedObservation.readSharedSummary",
)(function* (input: {
  readonly observation: PullRequestSharedObservationShape;
  readonly request: SharedSummaryReadRequest;
  readonly readServiceSummary: (
    ref: PullRequestRef,
  ) => Effect.Effect<PullRequestSummary, PullRequestError>;
}): Effect.fn.Return<PullRequestSummary, PullRequestError> {
  const { sharedKey, scope } = resolveSummaryReadKey(input.request);
  const lookup = buildObserverSummaryLookup({
    target: sharedKey.target,
    scope,
    customReader: input.request.readSummary,
    readServiceSummary: input.readServiceSummary,
  });
  const summary = yield* input.observation.readCache.getOrFetch(sharedKey, lookup, {
    bypassCache: input.request.bypassCache,
    ttlMs: input.request.ttlMs,
  });
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  yield* input.observation.commitSummaryFact({ sharedKey, summary, observedAtIso: nowIso });
  return summary;
});

export const syncUnmatchedSummaryObservers = Effect.fn(
  "PullRequestSharedObservation.syncSummaryObservers",
)(function* (input: {
  readonly observation: PullRequestSharedObservationShape;
  readonly syncedKeys: ReadonlySet<string>;
  readonly scope: "all" | "requested";
  readonly pendingTargetKeys: ReadonlySet<string>;
  readonly readServiceSummary: (
    ref: PullRequestRef,
  ) => Effect.Effect<PullRequestSummary, PullRequestError>;
  readonly nowMs: number;
  readonly nowIso: string;
  readonly isPaused: (pauseKey: string, atMs: number) => boolean;
  readonly onRateLimit: (pauseKey: string, retryAt: number) => void;
}) {
  const observers = yield* input.observation.listSummaryObservers();
  if (observers.length === 0) return;
  const grouped = new Map<string, Array<RegisteredSummaryObserver>>();
  for (const observer of observers) {
    if (input.syncedKeys.has(observer.sharedKey.key)) continue;
    const bucket = grouped.get(observer.sharedKey.key) ?? [];
    bucket.push(observer);
    grouped.set(observer.sharedKey.key, bucket);
  }
  for (const group of grouped.values()) {
    const first = group[0]!;
    const requested = input.pendingTargetKeys.has(first.sharedKey.targetKey);
    if (input.scope === "requested" && !requested) continue;
    const pauseKey =
      first.projectId !== undefined && first.projectId !== null
        ? `${first.projectId}\0${first.sharedKey.target.host}`
        : `${first.sharedKey.scopeKey}\0${first.sharedKey.target.host}`;
    if (input.isPaused(pauseKey, input.nowMs)) continue;
    const lookup = buildObserverSummaryLookup({
      target: first.sharedKey.target,
      scope: first.scope,
      customReader: group.find((obs) => obs.readSummary !== undefined)?.readSummary,
      readServiceSummary: input.readServiceSummary,
    });
    const exit = yield* Effect.exit(
      input.observation.readCache.getOrFetch(first.sharedKey, lookup, { bypassCache: requested }),
    );
    if (Exit.isFailure(exit)) {
      if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.failCause(exit.cause);
      const retryAt = rateLimitRetryAtFromCause(exit.cause);
      if (retryAt !== undefined) input.onRateLimit(pauseKey, retryAt);
      else {
        yield* Effect.logWarning("pull request observation subscriber read failed", {
          key: first.sharedKey.key,
          cause: exit.cause,
        });
      }
      continue;
    }
    yield* input.observation.commitSummaryFact({
      sharedKey: first.sharedKey,
      summary: exit.value,
      observedAtIso: input.nowIso,
      observers: group,
    });
  }
});
