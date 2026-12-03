import {
  PullRequestStack,
  PullRequestSummary,
  type PullRequestActivity,
  type PullRequestChangeBreakdown,
  type PullRequestChecks,
  type PullRequestDetail,
  type PullRequestDiffStat,
  type PullRequestFilesViewedResult,
  type PullRequestInvalidateInput,
  type PullRequestListInput,
  type PullRequestListResult,
  type PullRequestListStatsInput,
  type PullRequestListStatsResult,
  type PullRequestPreview,
  type PullRequestRef,
  type PullRequestReportStateInput,
  type PullRequestSetFilesViewedInput,
  type PullRequestState,
  type ThreadPullRequestKey,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { ProviderChangeRequestWatchFingerprint } from "@exodus/source-control-core/server/PullRequestProvider";
import * as PullRequestReadCache from "../PullRequestReadCache.ts";
import * as PullRequestProviderRegistry from "../PullRequestProviderRegistry.ts";
import type * as ViewedFiles from "../../review/pullRequestViewedFiles.ts";
import { DETAIL_CACHE_CAPACITY, previewFields } from "./PullRequestServiceShared.ts";
import type { ResolvedViewer } from "./PullRequestViewer.ts";
import {
  type CredentialRef,
  type PullRequestError,
  type SupportedProject,
} from "../pullRequestTypes.ts";

const LIST_STATS_CACHE_TTL = Duration.seconds(60);
const REPORTED_STATE_DEDUPE_MS = 5 * 60 * 1_000;
const REF_EPOCH_CAPACITY = 2_048;

type Reading = Pick<PullRequestSummary, "state" | "isDraft" | "updatedAt" | "observedAt">;

const supersedesReading = (current: Reading | undefined, next: Reading) => {
  if (current === undefined) return true;
  if (current.state === "merged" && next.state !== "merged") return false;
  if (next.updatedAt !== current.updatedAt) return next.updatedAt > current.updatedAt;
  return (next.observedAt ?? -Infinity) >= (current.observedAt ?? -Infinity);
};

const summaryFromDetail = (
  detail: PullRequestDetail,
  previous: PullRequestSummary | undefined,
): PullRequestSummary => ({
  ...previous,
  provider: detail.provider,
  projectId: detail.projectId,
  repository: detail.repository,
  number: detail.number,
  title: detail.title,
  url: detail.url,
  state: detail.state,
  isDraft: detail.isDraft,
  author: detail.author,
  additions: detail.additions,
  deletions: detail.deletions,
  changedFiles: detail.changedFiles,
  mergeability: detail.mergeability,
  ...(detail.rebaseRequired === undefined ? {} : { rebaseRequired: detail.rebaseRequired }),
  headBranch: detail.headBranch,
  baseBranch: detail.baseBranch,
  closedAt: detail.closedAt,
  mergedAt: detail.mergedAt,
  updatedAt: detail.updatedAt,
  observedAt: detail.observedAt,
});

export const pullRequestCachedReadsInput = Context.Reference<CachedReadsInput>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestServiceCachedReads/input",
  {
    defaultValue: () => {
      throw new Error("PullRequestCachedReads input missing");
    },
  },
);

export const makePullRequestCachedReads = Effect.gen(function* () {
  const input = yield* pullRequestCachedReadsInput;
  const list: (
    listInput: PullRequestListInput,
  ) => Effect.Effect<PullRequestListResult, PullRequestError> = (listInput) => {
    const key = JSON.stringify([
      input.getListingsEpoch(),
      listInput.state,
      listInput.involvement ?? null,
      listInput.filters === undefined
        ? null
        : [
            listInput.filters.draft ?? null,
            listInput.filters.review ?? null,
            listInput.filters.checks ?? null,
            listInput.filters.author ?? null,
            listInput.filters.labels ?? null,
            listInput.filters.excludedLabels ?? null,
          ],
      listInput.projectId ?? null,
      listInput.projectIds === undefined ? null : [...listInput.projectIds].sort(),
      listInput.host ?? null,
      listInput.limit ?? null,
      listInput.query ?? null,
      listInput.cursors === undefined
        ? null
        : Object.entries(listInput.cursors).toSorted(([left], [right]) =>
            left.localeCompare(right),
          ),
    ]);
    return Cache.get(input.listCache, key).pipe(
      Effect.catchCauseIf(
        (cause) => Cause.hasInterruptsOnly(cause),
        (_cause) => Cache.get(input.listCache, key),
      ),
    );
  };

  const summaryCodec = Schema.fromJsonString(PullRequestSummary);
  const stackCodec = Schema.fromJsonString(Schema.NullOr(PullRequestStack));
  const shouldReplaceHeldSummary = (key: string, next: PullRequestSummary) =>
    supersedesReading(input.lastGoodSummary.peek(key), next);

  const summary = (
    ref: PullRequestRef,
    options?: { readonly recoverTransientFailure?: boolean; readonly bypassCache?: boolean },
  ) => {
    const key = input.refCacheKey(ref);
    const read =
      options?.bypassCache === true
        ? input.summaryUncached(ref)
        : input.persistedRead(ref, "summary", summaryCodec, input.summaryUncached(ref));
    const held = input.lastGoodSummary.peek(key);
    return options?.bypassCache !== true &&
      held !== undefined &&
      ref.allowStale !== false &&
      (options?.recoverTransientFailure !== false || held.state === "merged")
      ? Effect.succeed(held)
      : read.pipe(
          Effect.tap((value) =>
            shouldReplaceHeldSummary(key, value)
              ? input.lastGoodSummary.record(key, value)
              : Effect.void,
          ),
        );
  };

  const stack = (
    ref: PullRequestRef,
    options?: { readonly includeDetails?: boolean; readonly bypassCache?: boolean },
  ) =>
    options?.bypassCache === true
      ? input.stackUncached(ref, options)
      : input.persistedRead(
          ref,
          `stack:${options?.includeDetails !== false}`,
          stackCodec,
          input.stackUncached(ref, options),
        );

  const detailStates = new Map<string, Reading>();
  const noteDetailReading = noteDetailState(input, detailStates);
  const reportedStates = new Map<
    string,
    {
      readonly state: PullRequestState;
      readonly isDraft: boolean | undefined;
      readonly atMs: number;
    }
  >();

  const detail = (ref: PullRequestRef) => {
    const key = input.refCacheKey(ref);
    const read = Cache.get(input.detailCache, key).pipe(
      Effect.tap((value) => {
        if (value.state === "merged") input.noteMerged(ref);
        const next = summaryFromDetail(value, input.lastGoodSummary.peek(key));
        return noteDetailReading(ref, next).pipe(
          Effect.andThen(
            shouldReplaceHeldSummary(key, next)
              ? input.lastGoodSummary.record(key, next)
              : Effect.void,
          ),
        );
      }),
    );
    return ref.allowStale === false
      ? read.pipe(Effect.tap((value) => input.lastGoodDetail.record(key, value)))
      : input.lastGoodDetail.serveHeld(key, read);
  };

  const preview = (ref: PullRequestRef) => {
    const key = input.refCacheKey(ref);
    return Cache.getSuccess(input.detailCache, key).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Cache.get(input.previewCache, key),
          onSome: (held) => Effect.succeed(previewFields(held)),
        }),
      ),
    );
  };

  const recentStats = new Map<
    string,
    { readonly at: number; readonly value: PullRequestDiffStat }
  >();
  const recordStats = (key: string, value: PullRequestDiffStat, at: number) => {
    recentStats.delete(key);
    recentStats.set(key, { at, value });
    if (recentStats.size > REF_EPOCH_CAPACITY) {
      const oldest = recentStats.keys().next().value;
      if (oldest !== undefined) recentStats.delete(oldest);
    }
  };

  return {
    list,
    summary,
    stack,
    detail,
    preview,
    activity: (ref: PullRequestRef) => Cache.get(input.activityCache, input.refCacheKey(ref)),
    checks: (ref: PullRequestRef) => Cache.get(input.checksCache, input.refCacheKey(ref)),
    watchFingerprint: (ref: PullRequestRef) =>
      Cache.get(input.watchFingerprintCache, input.refCacheKey(ref)),
    changeBreakdown: (ref: PullRequestRef) =>
      Cache.get(input.changeBreakdownCache, input.refCacheKey(ref)),
    batchesReads: Effect.fn("PullRequestService.batchesReads")(
      function* (ref: PullRequestRef) {
        const project = yield* input.requireProject(ref);
        return project.api.batchesReads === true;
      },
      Effect.orElseSucceed(() => false),
    ),
    filesViewed: makeFilesViewed(input),
    setFilesViewed: makeSetFilesViewed(input),
    listStats: makeListStats(input, recentStats, recordStats),
    reportState: makeReportState(input, reportedStates),
    invalidate: makeInvalidate(input),
    refreshAfterTurn: makeRefreshAfterTurn(input),
    notifyLinkedThreadsChanged: SubscriptionRef.update(
      input.linkedThreadRefreshes,
      (revision) => revision + 1,
    ),
    seedListPreviews: makeSeedListPreviews(input),
    invalidatedByMutation: makeInvalidatedByMutation(input),
    forgetProviderReads: makeForgetProviderReads(input.registry),
  };
});

type CachedReadsInput = {
  readonly listCache: Cache.Cache<string, PullRequestListResult, PullRequestError>;
  readonly checksCache: Cache.Cache<
    string,
    (PullRequestChecks & { readonly observedAt: number }) | null,
    PullRequestError
  >;
  readonly watchFingerprintCache: Cache.Cache<
    string,
    ProviderChangeRequestWatchFingerprint | null,
    PullRequestError
  >;
  readonly detailCache: Cache.Cache<string, PullRequestDetail, PullRequestError>;
  readonly activityCache: Cache.Cache<string, PullRequestActivity, PullRequestError>;
  readonly changeBreakdownCache: Cache.Cache<
    string,
    PullRequestChangeBreakdown | null,
    PullRequestError
  >;
  readonly previewCache: Cache.Cache<string, PullRequestPreview, PullRequestError>;
  readonly filesViewedCache: Cache.Cache<string, PullRequestFilesViewedResult, PullRequestError>;
  readonly listStatsCache: Cache.Cache<
    string,
    { readonly result: PullRequestListStatsResult; readonly at: number },
    PullRequestError
  >;
  readonly lastGoodSummary: {
    peek: (key: string) => PullRequestSummary | undefined;
    record: (key: string, value: PullRequestSummary) => Effect.Effect<unknown>;
    serveHeld: (
      key: string,
      effect: Effect.Effect<PullRequestSummary, PullRequestError>,
    ) => Effect.Effect<PullRequestSummary, PullRequestError>;
  };
  readonly lastGoodDetail: {
    record: (key: string, value: PullRequestDetail) => Effect.Effect<unknown>;
    serveHeld: (
      key: string,
      effect: Effect.Effect<PullRequestDetail, PullRequestError>,
    ) => Effect.Effect<PullRequestDetail, PullRequestError>;
  };
  readonly summaryUncached: (
    ref: PullRequestRef,
  ) => Effect.Effect<PullRequestSummary, PullRequestError>;
  readonly stackUncached: (
    ref: PullRequestRef,
    options?: { readonly includeDetails?: boolean; readonly bypassCache?: boolean },
  ) => Effect.Effect<PullRequestStack | null, PullRequestError>;
  readonly persistedRead: <A>(
    input: CredentialRef,
    operation: string,
    codec: Schema.Codec<A, string>,
    read: Effect.Effect<A, PullRequestError>,
  ) => Effect.Effect<A, PullRequestError>;
  readonly requireProject: (
    ref: PullRequestRef,
  ) => Effect.Effect<SupportedProject, PullRequestError>;
  readonly canonicalRef: <I extends PullRequestRef>(input: I) => Effect.Effect<I, PullRequestError>;
  readonly viewedFiles: ReturnType<typeof ViewedFiles.make>;
  readonly refCacheKey: (ref: CredentialRef) => string;
  readonly refScope: (ref: PullRequestRef) => string;
  readonly refEpoch: (ref: PullRequestRef) => number;
  readonly bumpRefEpoch: (ref: PullRequestRef) => void;
  readonly bumpFilesViewedEpoch: (ref: PullRequestRef) => void;
  readonly bumpEpoch: (held: Map<string, number>, ref: PullRequestRef) => void;
  readonly noteMerged: (ref: PullRequestRef) => void;
  readonly fileRevisionEpochs: Map<string, number>;
  readonly filesViewedEpochs: Map<string, number>;
  readonly projectEpochs: Map<ProjectId, number>;
  readonly viewersByHost: Map<string, { readonly at: number; readonly result: ResolvedViewer }>;
  readonly viewerFlights: Cache.Cache<string, ResolvedViewer>;
  readonly pullRequestRefreshes: SubscriptionRef.SubscriptionRef<number>;
  readonly linkedThreadRefreshes: SubscriptionRef.SubscriptionRef<number>;
  readonly stateChanges: PubSub.PubSub<ThreadPullRequestKey>;
  readonly getListingsEpoch: () => number;
  readonly setListingsEpoch: (value: number) => void;
  readonly bumpListingsEpoch: () => number;
  readonly bumpEpochCounter: () => number;
  readonly setEveryFileRevisionEpoch: (value: number) => void;
  readonly getProjectEpochFloor: () => number;
  readonly setProjectEpochFloor: (value: number) => void;
  readonly readCache: PullRequestReadCache.PullRequestReadCache["Service"];
  readonly registry: PullRequestProviderRegistry.PullRequestProviderRegistry["Service"];
};

const noteDetailState =
  (
    input: Pick<CachedReadsInput, "refScope" | "stateChanges">,
    detailStates: Map<string, Reading>,
  ) =>
  (ref: PullRequestRef, next: PullRequestSummary) =>
    Effect.suspend(() => {
      const scope = input.refScope(ref);
      const current = detailStates.get(scope);
      if (!supersedesReading(current, next)) return Effect.void;
      detailStates.delete(scope);
      if (detailStates.size >= REF_EPOCH_CAPACITY) {
        const oldest = detailStates.keys().next().value;
        if (oldest !== undefined) detailStates.delete(oldest);
      }
      detailStates.set(scope, {
        state: next.state,
        isDraft: next.isDraft,
        updatedAt: next.updatedAt,
        observedAt: next.observedAt,
      });
      return (current?.state !== next.state || current?.isDraft !== next.isDraft) &&
        ref.host !== undefined
        ? PubSub.publish(input.stateChanges, {
            host: ref.host,
            repository: ref.repository,
            number: ref.number,
          })
        : Effect.void;
    });

const makeFilesViewed = (input: CachedReadsInput) => (ref: PullRequestRef) =>
  input
    .canonicalRef(ref)
    .pipe(
      Effect.flatMap((canonical) =>
        Cache.get(
          input.filesViewedCache,
          JSON.stringify([
            input.refCacheKey(canonical),
            input.filesViewedEpochs.get(input.refScope(canonical)) ?? 0,
          ]),
        ),
      ),
    );

const makeSetFilesViewed =
  (input: CachedReadsInput) => (setInput: PullRequestSetFilesViewedInput) =>
    input.canonicalRef(setInput).pipe(
      Effect.flatMap((ref) =>
        input.viewedFiles.setFilesViewed(setInput).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              input.bumpFilesViewedEpoch(ref);
              if (setInput.files.some((file) => file.viewed && file.revision !== undefined)) {
                input.bumpEpoch(input.fileRevisionEpochs, ref);
              }
            }),
          ),
        ),
      ),
    );

const listStatsCacheKey = (
  epoch: number,
  refs: string | ReadonlyArray<readonly [ProjectId, string, number, number]>,
) => JSON.stringify([epoch, refs]);

const makeListStats = (
  input: CachedReadsInput,
  recentStats: Map<string, { readonly at: number; readonly value: PullRequestDiffStat }>,
  recordStats: (key: string, value: PullRequestDiffStat, at: number) => void,
) =>
  Effect.fn("PullRequestService.listStats")(function* (statsInput: PullRequestListStatsInput) {
    if (statsInput.refs.length === 0) return { stats: [] };
    const now = yield* Clock.currentTimeMillis;
    const held: PullRequestDiffStat[] = [];
    const missing = new Map<string, PullRequestRef>();
    for (const ref of statsInput.refs) {
      const key = listStatsCacheKey(input.getListingsEpoch(), input.refCacheKey(ref));
      const cached = recentStats.get(key);
      if (cached !== undefined && now - cached.at < Duration.toMillis(LIST_STATS_CACHE_TTL)) {
        held.push(cached.value);
      } else {
        missing.set(key, ref);
      }
    }
    if (missing.size === 0) return { stats: held };
    const batchKey = listStatsCacheKey(
      input.getListingsEpoch(),
      [...missing.values()]
        .map((ref) => [ref.projectId, ref.repository, ref.number, input.refEpoch(ref)] as const)
        .toSorted((left, right) =>
          `${left[0]} ${left[1]} ${left[2]}`.localeCompare(`${right[0]} ${right[1]} ${right[2]}`),
        ),
    );
    const { result, at } = yield* Cache.get(input.listStatsCache, batchKey).pipe(
      Effect.catchCauseIf(
        (cause) => Cause.hasInterruptsOnly(cause),
        (_cause) => Cache.get(input.listStatsCache, batchKey),
      ),
    );
    for (const [key, ref] of missing) {
      const stat = result.stats.find(
        (candidate) =>
          candidate.projectId === ref.projectId &&
          candidate.repository.toLowerCase() === ref.repository.toLowerCase() &&
          candidate.number === ref.number,
      );
      if (stat !== undefined) recordStats(key, stat, at);
    }
    return { stats: [...held, ...result.stats] };
  });

const makeReportState =
  (
    input: CachedReadsInput,
    reportedStates: Map<
      string,
      {
        readonly state: PullRequestState;
        readonly isDraft: boolean | undefined;
        readonly atMs: number;
      }
    >,
  ) =>
  ({ reference, state, isDraft }: PullRequestReportStateInput) =>
    Effect.all([input.canonicalRef(reference), Clock.currentTimeMillis]).pipe(
      Effect.flatMap(([ref, nowMs]) =>
        Effect.suspend(() => {
          const scope = input.refScope(ref);
          const reported = reportedStates.get(scope);
          if (
            reported?.state === state &&
            reported.isDraft === isDraft &&
            nowMs - reported.atMs < REPORTED_STATE_DEDUPE_MS
          )
            return Effect.void;
          reportedStates.delete(scope);
          if (reportedStates.size >= REF_EPOCH_CAPACITY) {
            const oldest = reportedStates.keys().next().value;
            if (oldest !== undefined) reportedStates.delete(oldest);
          }
          reportedStates.set(scope, { state, isDraft, atMs: nowMs });
          return ref.host === undefined
            ? Effect.void
            : PubSub.publish(input.stateChanges, {
                host: ref.host,
                repository: ref.repository,
                number: ref.number,
              });
        }),
      ),
    );

const makeForgetProviderReads =
  (registry: PullRequestProviderRegistry.PullRequestProviderRegistry["Service"]) =>
  (scope?: { readonly repository: string; readonly number?: number }) =>
    Effect.forEach(
      registry.kinds,
      (kind) => registry.peek(kind)?.forgetChangeRequestReads?.(scope) ?? Effect.void,
      { discard: true },
    );

const makeInvalidate = (input: CachedReadsInput) =>
  Effect.fn("PullRequestService.invalidate")(function* (
    invalidateInput: PullRequestInvalidateInput,
    options?: { readonly notifyReaders?: boolean },
  ) {
    const reference = invalidateInput.reference;
    if (invalidateInput.filesViewedOnly === true) {
      return yield* reference === undefined
        ? Cache.invalidateAll(input.filesViewedCache)
        : input.canonicalRef(reference).pipe(
            Effect.flatMap((ref) => Effect.sync(() => input.bumpFilesViewedEpoch(ref))),
            Effect.ignore,
          );
    }
    if (reference !== undefined) {
      yield* input.canonicalRef(reference).pipe(
        Effect.flatMap((ref) =>
          makeForgetProviderReads(input.registry)({
            repository: ref.repository,
            number: ref.number,
          }).pipe(
            Effect.andThen(input.readCache.invalidate(input.refScope(ref))),
            Effect.andThen(Effect.sync(() => input.bumpRefEpoch(ref))),
          ),
        ),
        Effect.ignore,
      );
    } else {
      yield* makeForgetProviderReads(input.registry)();
      input.setListingsEpoch(input.bumpEpochCounter());
      input.setEveryFileRevisionEpoch(input.bumpEpochCounter());
      input.viewersByHost.clear();
      yield* Cache.invalidateAll(input.viewerFlights);
    }
    if (options?.notifyReaders) {
      yield* SubscriptionRef.set(input.pullRequestRefreshes, input.bumpEpochCounter());
    }
  });

const makeRefreshAfterTurn = (input: CachedReadsInput) =>
  Effect.fn("PullRequestService.refreshAfterTurn")(function* (
    projectId: ProjectId,
    options?: { readonly pushed?: boolean },
  ) {
    yield* makeForgetProviderReads(input.registry)();
    const epoch = input.bumpEpochCounter();
    if (options?.pushed === true) input.setListingsEpoch(epoch);
    input.projectEpochs.delete(projectId);
    if (input.projectEpochs.size >= REF_EPOCH_CAPACITY) {
      const oldest = input.projectEpochs.keys().next().value;
      if (oldest !== undefined) {
        input.setProjectEpochFloor(input.projectEpochs.get(oldest)!);
        input.projectEpochs.delete(oldest);
      }
    }
    input.projectEpochs.set(projectId, epoch);
    yield* input.readCache.invalidate(`project:${projectId}`);
    yield* SubscriptionRef.set(input.pullRequestRefreshes, epoch);
  });

const makeSeedListPreviews =
  (input: CachedReadsInput) =>
  (entries: ReadonlyArray<import("@exodus/contracts/workspace").PullRequestListEntry>) =>
    Effect.gen(function* () {
      const seeds = entries
        .slice(0, DETAIL_CACHE_CAPACITY / 2)
        .map((entry) => [input.refCacheKey(entry), previewFields(entry)] as const)
        .toReversed();
      for (const [key, value] of seeds) {
        if (!(yield* Cache.has(input.previewCache, key)))
          yield* Cache.set(input.previewCache, key, value);
      }
    });

const makeInvalidatedByMutation =
  (input: CachedReadsInput) =>
  <I extends PullRequestRef>(method: (value: I) => Effect.Effect<void, PullRequestError>) =>
  (value: I) =>
    Effect.gen(function* () {
      const ref = yield* input.canonicalRef(value);
      yield* input.readCache.invalidate(input.refScope(ref)).pipe(
        Effect.andThen(method(value)),
        Effect.ensuring(input.readCache.invalidate(input.refScope(ref))),
        Effect.tap(() =>
          Effect.sync(() => {
            input.bumpRefEpoch(ref);
            input.bumpListingsEpoch();
          }),
        ),
      );
      yield* SubscriptionRef.set(input.pullRequestRefreshes, input.getListingsEpoch());
    });
