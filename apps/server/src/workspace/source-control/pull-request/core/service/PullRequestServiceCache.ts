import {
  PullRequestOperationError,
  PullRequestSummary,
  type PullRequestDetail,
  type PullRequestListFilters,
  type PullRequestListInput,
  type PullRequestListStatsInput,
  type PullRequestPreview,
  type PullRequestRef,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { toChangeBreakdown } from "../pullRequestChangeBreakdown.ts";
import * as PullRequestFilesViewed from "../../review/PullRequestFilesViewed.ts";
import * as PullRequestReadCache from "../PullRequestReadCache.ts";
import * as ViewedFiles from "../../review/pullRequestViewedFiles.ts";
import {
  CHECKS_CACHE_TTL,
  DETAIL_CACHE_CAPACITY,
  LIST_CACHE_TTL,
  STALE_DETAIL_WINDOW,
  detailTimeToLive,
  isPullRequestProviderError,
  observeRead,
} from "./PullRequestServiceShared.ts";
import {
  credentialNamespace,
  routingCredential,
  type CredentialRef,
  type PullRequestError,
  type SupportedProject,
} from "../pullRequestTypes.ts";
import type { PullRequestProviderError } from "@exodus/source-control-core/server/PullRequestProvider";

const LIST_CACHE_CAPACITY = 64;
const LIST_STATS_CACHE_CAPACITY = 32;
const FILES_VIEWED_CACHE_CAPACITY = 128;
const FILES_VIEWED_CACHE_TTL = Duration.seconds(15);
const LIST_STATS_CACHE_TTL = Duration.seconds(60);
const REPORTED_STATE_DEDUPE_MS = 5 * 60 * 1_000;
const REF_EPOCH_CAPACITY = 2_048;

type PullRequestReading = Pick<
  PullRequestSummary,
  "state" | "isDraft" | "updatedAt" | "observedAt"
>;

const supersedesReading = (current: PullRequestReading | undefined, next: PullRequestReading) => {
  if (current === undefined) return true;
  if (current.state === "merged" && next.state !== "merged") return false;
  if (next.updatedAt !== current.updatedAt) return next.updatedAt > current.updatedAt;
  return (next.observedAt ?? -Infinity) >= (current.observedAt ?? -Infinity);
};

const makeLastGoodRead = <A>(capacity: number, runFork: (effect: Effect.Effect<void>) => unknown) => {
  const held = new Map<string, { readonly at: number; readonly value: A }>();
  const record = (key: string, value: A) =>
    Effect.map(Clock.currentTimeMillis, (at) => {
      held.delete(key);
      if (held.size >= capacity) {
        const oldest = held.keys().next().value;
        if (oldest !== undefined) held.delete(oldest);
      }
      held.set(key, { at, value });
    });
  const revalidate = <E>(read: Effect.Effect<A, E>) =>
    Effect.context<never>().pipe(
      Effect.flatMap((caller) =>
        Effect.sync(() => runFork(Effect.ignore(read).pipe(Effect.provideContext(caller)))),
      ),
    );
  const read = (key: string, effect: Effect.Effect<A, PullRequestError>) =>
    effect.pipe(
      Effect.tap((value) => record(key, value)),
      Effect.catchTags({
        PullRequestOperationError: (error) => recoverLastGood(held, key, error),
      }),
    );
  const serveHeld = (key: string, effect: Effect.Effect<A, PullRequestError>) => {
    const snapshot = held.get(key);
    if (snapshot === undefined) return read(key, effect);
    return revalidate(read(key, effect)).pipe(Effect.as(snapshot.value));
  };
  return { peek: (key: string) => held.get(key)?.value, read, record, serveHeld };
};

const recoverLastGood = <A>(
  held: Map<string, { readonly at: number; readonly value: A }>,
  key: string,
  error: PullRequestOperationError,
): Effect.Effect<A, PullRequestError> => {
  if (!isPullRequestProviderError(error.cause)) return Effect.fail(error);
  const provider = error.cause;
  if (provider.reason !== "failed" && provider.reason !== "rate-limited") return Effect.fail(error);
  return Effect.flatMap(Clock.currentTimeMillis, (now) => {
    const snapshot = held.get(key);
    if (snapshot === undefined || now - snapshot.at > Duration.toMillis(STALE_DETAIL_WINDOW)) {
      return Effect.fail(error);
    }
    return Effect.logWarning("using recent pull request data after a failed refresh", {
      operation: error.operation,
      reason: provider.reason,
    }).pipe(Effect.as(snapshot.value));
  });
};

const filtersOfKey = (
  slots: ReadonlyArray<
    string | ReadonlyArray<string> | ReadonlyArray<ReadonlyArray<string>> | null
  >,
): PullRequestListFilters => {
  const [draft, review, checks, author, labels, excludedLabels] = slots;
  return {
    ...(typeof draft === "string" ? { draft: draft as "only" | "hide" } : {}),
    ...(typeof review === "string" ? { review: review as PullRequestListFilters["review"] } : {}),
    ...(typeof checks === "string" ? { checks: checks as PullRequestListFilters["checks"] } : {}),
    ...(typeof author === "string" ? { author } : {}),
    ...(Array.isArray(labels) ? { labels: labels as ReadonlyArray<ReadonlyArray<string>> } : {}),
    ...(Array.isArray(excludedLabels) ? { excludedLabels } : {}),
  };
};

export type PullRequestServiceCacheInput = {
  readonly requireProject: (ref: PullRequestRef) => Effect.Effect<SupportedProject, PullRequestError>;
  readonly canonicalRef: <I extends PullRequestRef>(input: I) => Effect.Effect<I, PullRequestError>;
  readonly toPullRequestError: (
    operation: string,
  ) => (error: PullRequestProviderError) => PullRequestError;
  readonly requiredViewerOf: (
    project: SupportedProject,
    operation: string,
  ) => Effect.Effect<string | null, PullRequestError>;
  readonly listUncached: (
    input: PullRequestListInput,
  ) => Effect.Effect<import("@exodus/contracts/workspace").PullRequestListResult, PullRequestError>;
  readonly listStatsUncached: (
    input: PullRequestListStatsInput,
  ) => Effect.Effect<
    import("@exodus/contracts/workspace").PullRequestListStatsResult,
    PullRequestError
  >;
  readonly detailUncached: (input: PullRequestRef) => Effect.Effect<PullRequestDetail, PullRequestError>;
  readonly previewUncached: (input: PullRequestRef) => Effect.Effect<PullRequestPreview, PullRequestError>;
  readonly activityUncached: (
    input: PullRequestRef,
  ) => Effect.Effect<import("@exodus/contracts/workspace").PullRequestActivity, PullRequestError>;
  readonly filesViewedStore: PullRequestFilesViewed.PullRequestFilesViewedRepository["Service"];
  readonly readCache: PullRequestReadCache.PullRequestReadCache["Service"];
  readonly clock: Clock.Clock;
  readonly runFork: (effect: Effect.Effect<void>) => unknown;
};

export const pullRequestServiceCacheInput = Context.Reference<PullRequestServiceCacheInput>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestServiceCache/input",
  {
    defaultValue: () => {
      throw new Error("PullRequestServiceCache input missing");
    },
  },
);

export const makePullRequestServiceCache = Effect.gen(function* () {
    const {
      requireProject,
      canonicalRef,
      toPullRequestError,
      requiredViewerOf,
      listUncached,
      listStatsUncached,
      detailUncached,
      previewUncached,
      activityUncached,
      filesViewedStore,
      readCache,
      clock,
      runFork,
    } = yield* pullRequestServiceCacheInput;
    const lastGoodSummary = makeLastGoodRead<PullRequestSummary>(DETAIL_CACHE_CAPACITY, runFork);
    const lastGoodDetail = makeLastGoodRead<PullRequestDetail>(DETAIL_CACHE_CAPACITY, runFork);
    let epochCounter = 0;
    let listingsEpoch = 0;
    const refEpochs = new Map<string, number>();
    const projectEpochs = new Map<ProjectId, number>();
    let projectEpochFloor = 0;
    const mergedEpochs = new Map<string, number>();
    const filesViewedEpochs = new Map<string, number>();
    const fileRevisionEpochs = new Map<string, number>();
    let everyFileRevisionEpoch = 0;
    const epochs = {
      getEpoch: () => epochCounter,
      refScope: (ref: PullRequestRef) =>
        JSON.stringify([
          ref.projectId,
          ref.host?.toLowerCase() ?? "",
          ref.repository.toLowerCase(),
          ref.number,
        ]),
      bumpListingsEpoch: () => {
        listingsEpoch = ++epochCounter;
        return listingsEpoch;
      },
    };
    const refEpoch = (ref: PullRequestRef) => {
      const scope = epochs.refScope(ref);
      return Math.max(
        mergedEpochs.get(scope) ?? projectEpochs.get(ref.projectId) ?? projectEpochFloor,
        refEpochs.get(scope) ?? 0,
      );
    };
    const bumpEpoch = (held: Map<string, number>, ref: PullRequestRef) => {
      const scope = epochs.refScope(ref);
      if (!held.has(scope) && held.size >= REF_EPOCH_CAPACITY) {
        const oldest = held.keys().next().value;
        if (oldest !== undefined) held.delete(oldest);
      }
      held.set(scope, ++epochCounter);
    };
    const bumpRefEpoch = (ref: PullRequestRef) => bumpEpoch(refEpochs, ref);
    const bumpFilesViewedEpoch = (ref: PullRequestRef) => bumpEpoch(filesViewedEpochs, ref);
    const noteMerged = (ref: PullRequestRef) => {
      const scope = epochs.refScope(ref);
      if (mergedEpochs.has(scope)) return;
      if (mergedEpochs.size >= REF_EPOCH_CAPACITY) {
        const oldest = mergedEpochs.keys().next().value;
        if (oldest !== undefined) mergedEpochs.delete(oldest);
      }
      mergedEpochs.set(scope, projectEpochs.get(ref.projectId) ?? projectEpochFloor);
    };
    const refCacheKey = (ref: CredentialRef) =>
      JSON.stringify([
        refEpoch(ref),
        ref.projectId,
        ref.host?.toLowerCase() ?? null,
        ref.repository.toLowerCase(),
        ref.number,
        ref.expectedAccountId ?? null,
        ref[credentialNamespace] ?? null,
      ]);
    const refOfCacheKey = (key: string): PullRequestRef => {
      const [, projectId, host, repository, number, expectedAccountId, fingerprint] = JSON.parse(
        key,
      ) as [number, string, string | null, string, number, string | null, string | null];
      return {
        projectId,
        ...(host === null ? {} : { host }),
        ...(expectedAccountId === null ? {} : { expectedAccountId }),
        ...(fingerprint === null ? {} : { [credentialNamespace]: fingerprint }),
        repository,
        number,
      } as PullRequestRef;
    };
    const viewedFiles = ViewedFiles.make({
      filesViewedStore,
      requireProject,
      requiredViewerOf,
      toPullRequestError,
      runFork,
      refEpoch,
      fileRevisionsEpoch: (ref) =>
        `${everyFileRevisionEpoch}:${fileRevisionEpochs.get(epochs.refScope(ref)) ?? 0}`,
    });
    const caches = yield* makeReadCaches.pipe(
      Effect.provideService(pullRequestReadCachesInput, {
        listUncached,
        listStatsUncached,
        detailUncached,
        previewUncached,
        activityUncached,
        requireProject,
        toPullRequestError,
        refOfCacheKey,
        refCacheKey,
        lastGoodSummary,
        clock,
        getListingsEpoch: () => listingsEpoch,
      }),
    );
    return {
      ...caches,
      ...epochs,
      lastGoodSummary,
      lastGoodDetail,
      viewedFiles,
      refCacheKey,
      refOfCacheKey,
      refEpoch,
      bumpRefEpoch,
      bumpFilesViewedEpoch,
      bumpEpoch,
      noteMerged,
      fileRevisionEpochs,
      filesViewedEpochs,
      projectEpochs,
      getListingsEpoch: () => listingsEpoch,
      setListingsEpoch: (value: number) => {
        listingsEpoch = value;
      },
      getEpochCounter: () => epochCounter,
      bumpEpochCounter: () => ++epochCounter,
      setEveryFileRevisionEpoch: (value: number) => {
        everyFileRevisionEpoch = value;
      },
      getProjectEpochFloor: () => projectEpochFloor,
      setProjectEpochFloor: (value: number) => {
        projectEpochFloor = value;
      },
      persistedRead: makePersistedRead(requireProject, readCache, epochs.refScope),
      credentialCached: makeCredentialCached(canonicalRef),
    };
  });

type PullRequestReadCachesInput = {
  readonly listUncached: PullRequestServiceCacheInput["listUncached"];
  readonly listStatsUncached: PullRequestServiceCacheInput["listStatsUncached"];
  readonly detailUncached: PullRequestServiceCacheInput["detailUncached"];
  readonly previewUncached: PullRequestServiceCacheInput["previewUncached"];
  readonly activityUncached: PullRequestServiceCacheInput["activityUncached"];
  readonly requireProject: PullRequestServiceCacheInput["requireProject"];
  readonly toPullRequestError: PullRequestServiceCacheInput["toPullRequestError"];
  readonly refOfCacheKey: (key: string) => PullRequestRef;
  readonly refCacheKey: (ref: CredentialRef) => string;
  readonly lastGoodSummary: ReturnType<typeof makeLastGoodRead<PullRequestSummary>>;
  readonly clock: Clock.Clock;
  readonly getListingsEpoch: () => number;
};

const pullRequestReadCachesInput = Context.Reference<PullRequestReadCachesInput>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestServiceCache/readCaches",
  {
    defaultValue: () => {
      throw new Error("PullRequest read caches input missing");
    },
  },
);

const makeReadCaches = Effect.gen(function* () {
  const input = yield* pullRequestReadCachesInput;
  const listCache = yield* Cache.makeWith(
    (key: string) => {
      const [
        ,
        state,
        involvement,
        filters,
        projectId,
        projectIds,
        host,
        limit,
        query,
        cursorEntries,
      ] = JSON.parse(key) as [
        number,
        string,
        string | null,
        ReadonlyArray<string | ReadonlyArray<string> | null> | null,
        string | null,
        ReadonlyArray<string> | null,
        string | null,
        number | null,
        string | null,
        ReadonlyArray<[string, string]> | null,
      ];
      return input.listUncached({
        state,
        ...(involvement === null ? {} : { involvement }),
        ...(filters === null ? {} : { filters: filtersOfKey(filters) }),
        ...(projectId === null ? {} : { projectId }),
        ...(projectIds === null ? {} : { projectIds }),
        ...(host === null ? {} : { host }),
        ...(limit === null ? {} : { limit }),
        ...(query === null ? {} : { query }),
        ...(cursorEntries === null ? {} : { cursors: Object.fromEntries(cursorEntries) }),
      } as PullRequestListInput);
    },
    {
      capacity: LIST_CACHE_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? LIST_CACHE_TTL : Duration.zero),
    },
  );
  const checksCache = yield* Cache.makeWith(
    (key: string) => {
      const ref = input.refOfCacheKey(key);
      return input.requireProject(ref).pipe(
        Effect.flatMap((project) =>
          project.api.getChangeRequestChecks === undefined
            ? Effect.succeed(null)
            : project.api
                .getChangeRequestChecks({
                  cwd: project.project.workspaceRoot,
                  repository: project.repository,
                  host: project.host,
                  number: ref.number,
                })
                .pipe(
                  Effect.mapError(input.toPullRequestError("checks")),
                  observeRead,
                  Effect.map(({ value, observedAt }) => ({ ...value, observedAt })),
                ),
        ),
      );
    },
    {
      capacity: DETAIL_CACHE_CAPACITY,
      timeToLive: (exit) =>
        !Exit.isSuccess(exit)
          ? Duration.zero
          : exit.value === null
            ? CHECKS_CACHE_TTL
            : Duration.millis(
                Math.max(
                  0,
                  exit.value.observedAt +
                    Duration.toMillis(CHECKS_CACHE_TTL) -
                    input.clock.currentTimeMillisUnsafe(),
                ),
              ),
    },
  );
  const watchFingerprintCache = yield* Cache.makeWith(
    (key: string) => {
      const ref = input.refOfCacheKey(key);
      return input.requireProject(ref).pipe(
        Effect.flatMap((project) =>
          project.api.getChangeRequestWatchFingerprint === undefined
            ? Effect.succeed(null)
            : project.api
                .getChangeRequestWatchFingerprint({
                  cwd: project.project.workspaceRoot,
                  repository: project.repository,
                  host: project.host,
                  number: ref.number,
                })
                .pipe(Effect.mapError(input.toPullRequestError("watchFingerprint"))),
        ),
      );
    },
    {
      capacity: DETAIL_CACHE_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? CHECKS_CACHE_TTL : Duration.zero),
    },
  );
  const detailCache = yield* Cache.makeWith(
    (key: string) =>
      input.detailUncached(input.refOfCacheKey(key)).pipe(
        Effect.tap(
          Effect.fn("PullRequestService.recordDetailStats")(function* (value: PullRequestDetail) {
            // GitHub and Azure detail include the same checks; the checks TTL counts from their observation.
            // Azure detail answers a failed policy read with no checks, which must not be cached.
            if (
              (value.provider === "github" ||
                (value.provider === "azure-devops" && value.checks.length > 0)) &&
              value.observedAt !== undefined &&
              !(yield* Cache.has(checksCache, key))
            ) {
              yield* Cache.set(checksCache, key, {
                state: value.state,
                checks: value.checks,
                observedAt: value.observedAt,
              });
            }
          }),
        ),
      ),
    {
      capacity: DETAIL_CACHE_CAPACITY,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) ? detailTimeToLive(exit.value.state) : Duration.zero,
    },
  );
  const activityCache = yield* Cache.makeWith(
    (key: string) => input.activityUncached(input.refOfCacheKey(key)),
    {
      capacity: DETAIL_CACHE_CAPACITY,
      timeToLive: (exit, key) =>
        Exit.isSuccess(exit)
          ? detailTimeToLive(input.lastGoodSummary.peek(key)?.state)
          : Duration.zero,
    },
  );
  const changeBreakdownCache = yield* Cache.makeWith(
    (key: string) => {
      const ref = input.refOfCacheKey(key);
      return input.requireProject(ref).pipe(
        Effect.flatMap((project) => {
          const read = project.api.getFileStats;
          if (read === undefined) return Effect.succeed(null);
          return read({
            cwd: project.project.workspaceRoot,
            repository: project.repository,
            host: project.host,
            number: ref.number,
          }).pipe(
            Effect.map(toChangeBreakdown),
            Effect.mapError(input.toPullRequestError("changeBreakdown")),
          );
        }),
      );
    },
    {
      capacity: DETAIL_CACHE_CAPACITY,
      timeToLive: (exit, key) =>
        Exit.isSuccess(exit)
          ? detailTimeToLive(input.lastGoodSummary.peek(key)?.state)
          : Duration.zero,
    },
  );
  const previewCache = yield* Cache.makeWith(
    (key: string) => input.previewUncached(input.refOfCacheKey(key)),
    {
      capacity: DETAIL_CACHE_CAPACITY,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) ? detailTimeToLive(exit.value.state) : Duration.zero,
    },
  );
  const filesViewedCache = yield* Cache.makeWith(
    (_key: string) => Effect.die("bound later"),
    {
      capacity: FILES_VIEWED_CACHE_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? FILES_VIEWED_CACHE_TTL : Duration.zero),
    },
  );
  const listStatsCache = yield* Cache.makeWith(
    (key: string) => {
      const [, refs] = JSON.parse(key) as [number, ReadonlyArray<[string, string, number, number]>];
      return input
        .listStatsUncached({
          refs: refs.map(([projectId, repository, number]) => ({ projectId, repository, number })),
        } as unknown as PullRequestListStatsInput)
        .pipe(Effect.flatMap((result) => Clock.currentTimeMillis.pipe(Effect.map((at) => ({ result, at })))));
    },
    {
      capacity: LIST_STATS_CACHE_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? LIST_STATS_CACHE_TTL : Duration.zero),
    },
  );
  return {
    listCache,
    checksCache,
    watchFingerprintCache,
    detailCache,
    activityCache,
    changeBreakdownCache,
    previewCache,
    filesViewedCache,
    listStatsCache,
  };
});

type MakeCacheInput = PullRequestServiceCacheInput;

const makePersistedRead = (
  requireProject: MakeCacheInput["requireProject"],
  readCache: PullRequestReadCache.PullRequestReadCache["Service"],
  refScope: (ref: PullRequestRef) => string,
) =>
  Effect.fn("PullRequestService.persistedRead")(function* <A>(
    input: CredentialRef,
    operation: string,
    codec: Schema.Codec<A, string>,
    read: Effect.Effect<A, PullRequestError>,
  ) {
    const project = yield* requireProject(input);
    const key = [
      operation,
      project.api.kind,
      project.host.toLowerCase(),
      project.repository.toLowerCase(),
      project.project.id,
      project.project.workspaceRoot,
      String(input.number),
      input.expectedAccountId ?? "",
      input[credentialNamespace] ?? "",
    ]
      .map(encodeURIComponent)
      .join(":");
    const lookup = yield* Effect.cached(read);
    const encodedRead = lookup.pipe(
      Effect.flatMap((value) =>
        Schema.encodeEffect(codec)(value).pipe(
          Effect.mapError(
            (cause) =>
              new PullRequestOperationError({
                operation: "cache",
                detail: "Could not encode PR cache data.",
                cause,
              }),
          ),
        ),
      ),
    );
    const payload = yield* readCache.get(key, encodedRead, [
      `project:${input.projectId}`,
      refScope(input),
    ]);
    const decoded = yield* Schema.decodeEffect(codec)(payload).pipe(Effect.option);
    return Option.isSome(decoded) ? decoded.value : yield* lookup;
  });

const makeCredentialCached =
  (canonicalRef: MakeCacheInput["canonicalRef"]) =>
  <I extends PullRequestRef, Args extends ReadonlyArray<unknown>, A, E>(
    read: (input: I, ...args: Args) => Effect.Effect<A, E>,
  ) =>
  (input: I, ...args: Args) =>
    Effect.gen(function* () {
      const ref = yield* canonicalRef(input);
      const credential = yield* routingCredential;
      return yield* read(
        credential === null
          ? ref
          : { ...ref, [credentialNamespace]: credential.credentialFingerprint },
        ...args,
      );
    });
