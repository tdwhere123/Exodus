import { toListEntry } from "./service/PullRequestListRead.ts";
import {
  PullRequestOperationError,
  type PullRequestActionInput,
  type PullRequestActivity,
  type PullRequestCommentInput,
  type PullRequestCommentUpdateInput,
  type PullRequestDetail,
  type PullRequestPreview,
  type PullRequestChecks,
  type PullRequestDiffFileContentsInput,
  type PullRequestDiffFileContentsResult,
  type PullRequestDiffInput,
  type PullRequestChangeBreakdown,
  type PullRequestFilesViewedResult,
  type PullRequestDiffResult,
  type PullRequestInvalidateInput,
  type PullRequestReportStateInput,
  type PullRequestListInput,
  type PullRequestListStatsInput,
  type PullRequestFilterOptionsInput,
  type PullRequestReactionInput,
  type PullRequestRef,
  type PullRequestReviewerCandidatesInput,
  type PullRequestReviewerRequestInput,
  type PullRequestLabelChangeInput,
  type PullRequestSetFilesViewedInput,
  type PullRequestSubmitReviewInput,
  type PullRequestThreadReplyInput,
  type PullRequestThreadResolutionInput,
  type PullRequestThreadCommentsInput,
  type PullRequestUpdateInput,
  type ThreadPullRequestKey,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ProjectService from "../../../project/store/ProjectService.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import * as PullRequestFilesViewed from "../review/PullRequestFilesViewed.ts";
import * as RepositoryIdentityResolver from "../../../project/store/RepositoryIdentityResolver.ts";
import * as SourceControlProviderRegistry from "../../forge/SourceControlProviderRegistry.ts";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import type {
  ProviderCheckLog,
  ProviderCheckRerun,
  ProviderChangeRequestWatchFingerprint,
} from "@exodus/source-control-core/server/PullRequestProvider";
import * as PullRequestReadCache from "./PullRequestReadCache.ts";
import * as PullRequestProviderRegistry from "./PullRequestProviderRegistry.ts";
import { type PullRequestError, type PullRequestMergeEvent } from "./pullRequestTypes.ts";
import { isHeadSha, toPullRequestErrorWith } from "./service/PullRequestServiceShared.ts";
import {
  makePullRequestListWorkspace,
  pullRequestListWorkspaceInput,
} from "./service/PullRequestListWorkspace.ts";
import { makePullRequestViewer, pullRequestViewerInput } from "./service/PullRequestViewer.ts";
import {
  makePullRequestListFilter,
  pullRequestListFilterInput,
} from "./service/PullRequestListFilter.ts";
import { makeUncachedReads, pullRequestReadsInput } from "./service/PullRequestReads.ts";
import {
  makePullRequestServiceCache,
  pullRequestServiceCacheInput,
} from "./service/PullRequestServiceCache.ts";
import {
  makePullRequestCachedReads,
  pullRequestCachedReadsInput,
} from "./service/PullRequestServiceCachedReads.ts";
import {
  makePullRequestDiffSweep,
  pullRequestDiffSweepInput,
} from "./service/PullRequestDiffSweep.ts";
import { makePullRequestMerge, pullRequestMergeInput } from "./service/PullRequestMerge.ts";
import { makePullRequestConversation } from "./service/PullRequestConversation.ts";

export type { PullRequestError } from "./pullRequestTypes.ts";
export type { PullRequestMergeEvent } from "./pullRequestTypes.ts";
export { isHeadSha };

export class PullRequestService extends Context.Service<
  PullRequestService,
  {
    readonly list: PullRequestServiceMethod<
      PullRequestListInput,
      import("@exodus/contracts/workspace").PullRequestListResult
    >;
    readonly openedPage: PullRequestServiceMethod<
      { readonly projectId: ProjectId; readonly after: string | null; readonly limit: number },
      {
        readonly entries: ReadonlyArray<import("@exodus/contracts/workspace").PullRequestListEntry>;
        readonly after: string | null;
      } | null
    >;
    readonly listStats: PullRequestServiceMethod<
      PullRequestListStatsInput,
      import("@exodus/contracts/workspace").PullRequestListStatsResult
    >;
    readonly filterOptions: PullRequestServiceMethod<
      PullRequestFilterOptionsInput,
      import("@exodus/contracts/workspace").PullRequestFilterOptions
    >;
    readonly routing: PullRequestServiceMethod<
      PullRequestRef,
      import("@exodus/contracts/workspace").PullRequestRoutingResult
    >;
    readonly routingIdentity: PullRequestServiceMethod<
      import("@exodus/contracts/workspace").PullRequestRoutingIdentityInput,
      import("@exodus/contracts/workspace").PullRequestRoutingIdentityResult
    >;
    readonly withRoutingCredential: <A, E, R>(
      input: PullRequestRef,
      operation: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | PullRequestError, R>;
    readonly summary: (
      input: PullRequestRef,
      options?: { readonly recoverTransientFailure?: boolean; readonly bypassCache?: boolean },
    ) => Effect.Effect<import("@exodus/contracts/workspace").PullRequestSummary, PullRequestError>;
    readonly batchesReads: (input: PullRequestRef) => Effect.Effect<boolean>;
    readonly stack: (
      input: PullRequestRef,
      options?: { readonly includeDetails?: boolean; readonly bypassCache?: boolean },
    ) => Effect.Effect<
      import("@exodus/contracts/workspace").PullRequestStack | null,
      PullRequestError
    >;
    readonly subscribeMerges: Effect.Effect<
      Stream.Stream<PullRequestMergeEvent>,
      never,
      Scope.Scope
    >;
    readonly subscribeStateChanges: Effect.Effect<
      Stream.Stream<ThreadPullRequestKey>,
      never,
      Scope.Scope
    >;
    readonly reportState: (
      input: PullRequestReportStateInput,
    ) => Effect.Effect<void, PullRequestError>;
    readonly subscribeRefreshes: Stream.Stream<number>;
    readonly subscribeLinkedThreadRefreshes: Stream.Stream<number>;
    readonly notifyLinkedThreadsChanged: Effect.Effect<void>;
    readonly refreshAfterTurn: (
      projectId: ProjectId,
      options?: { readonly pushed?: boolean },
    ) => Effect.Effect<void>;
    readonly withSharedProjectReads: <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly detail: (input: PullRequestRef) => Effect.Effect<PullRequestDetail, PullRequestError>;
    readonly preview: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestPreview, PullRequestError>;
    readonly checks: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestChecks | null, PullRequestError>;
    readonly watchFingerprint: (
      input: PullRequestRef,
    ) => Effect.Effect<ProviderChangeRequestWatchFingerprint | null, PullRequestError>;
    readonly activity: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestActivity, PullRequestError>;
    readonly changes: (input: PullRequestRef) => Stream.Stream<void>;
    readonly servesProject: (projectId: ProjectId) => Effect.Effect<boolean>;
    readonly threadComments: PullRequestServiceMethod<
      PullRequestThreadCommentsInput,
      import("@exodus/contracts/workspace").PullRequestThreadCommentsResult
    >;
    readonly diff: (
      input: PullRequestDiffInput,
    ) => Effect.Effect<PullRequestDiffResult, PullRequestError>;
    readonly diffFileContents: (
      input: PullRequestDiffFileContentsInput,
    ) => Effect.Effect<PullRequestDiffFileContentsResult, PullRequestError>;
    readonly filesViewed: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestFilesViewedResult, PullRequestError>;
    readonly setFilesViewed: (
      input: PullRequestSetFilesViewedInput,
    ) => Effect.Effect<void, PullRequestError>;
    readonly changeBreakdown: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestChangeBreakdown | null, PullRequestError>;
    readonly runAction: (
      input: PullRequestActionInput,
    ) => Effect.Effect<
      import("@exodus/contracts/workspace").PullRequestSummary | undefined,
      PullRequestError
    >;
    readonly checkLogs: (
      input: PullRequestRef & { readonly check?: string; readonly tailLines: number },
    ) => Effect.Effect<ReadonlyArray<ProviderCheckLog>, PullRequestError>;
    readonly rerunChecks: (
      input: PullRequestRef & { readonly check?: string },
    ) => Effect.Effect<ReadonlyArray<ProviderCheckRerun>, PullRequestError>;
    readonly update: (input: PullRequestUpdateInput) => Effect.Effect<void, PullRequestError>;
    readonly comment: (input: PullRequestCommentInput) => Effect.Effect<void, PullRequestError>;
    readonly updateComment: (
      input: PullRequestCommentUpdateInput,
    ) => Effect.Effect<void, PullRequestError>;
    readonly submitReview: (
      input: PullRequestSubmitReviewInput,
    ) => Effect.Effect<void, PullRequestError>;
    readonly replyToThread: (
      input: PullRequestThreadReplyInput,
    ) => Effect.Effect<void, PullRequestError>;
    readonly setThreadResolution: (
      input: PullRequestThreadResolutionInput,
    ) => Effect.Effect<void, PullRequestError>;
    readonly setReaction: (
      input: PullRequestReactionInput,
    ) => Effect.Effect<void, PullRequestError>;
    readonly reviewerCandidates: PullRequestServiceMethod<
      PullRequestReviewerCandidatesInput,
      import("@exodus/contracts/workspace").PullRequestReviewerCandidateList
    >;
    readonly requestReviewers: (
      input: PullRequestReviewerRequestInput,
    ) => Effect.Effect<void, PullRequestError>;
    readonly labelCandidates: PullRequestServiceMethod<
      PullRequestRef,
      import("@exodus/contracts/workspace").PullRequestLabelCandidateList
    >;
    readonly setLabels: (
      input: PullRequestLabelChangeInput,
    ) => Effect.Effect<void, PullRequestError>;
    readonly invalidate: (
      input: PullRequestInvalidateInput,
      options?: { readonly notifyReaders?: boolean },
    ) => Effect.Effect<void>;
  }
>()("@exodus/server/workspace/source-control/pull-request/core/PullRequestService") {}

type PullRequestServiceMethod<I, A> = (input: I) => Effect.Effect<A, PullRequestError>;

export const make = Effect.gen(function* () {
  const mergedPullRequests = yield* PubSub.sliding<PullRequestMergeEvent>(64);
  const stateChanges = yield* PubSub.sliding<ThreadPullRequestKey>(64);
  const pullRequestRefreshes = yield* SubscriptionRef.make(0);
  const linkedThreadRefreshes = yield* SubscriptionRef.make(0);
  const registry = yield* PullRequestProviderRegistry.PullRequestProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectService.ProjectService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const sourceControlProviders = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const rateLimits = yield* SourceControlRateLimit.SourceControlRateLimit;
  const filesViewedStore = yield* PullRequestFilesViewed.PullRequestFilesViewedRepository;
  const readCache = yield* PullRequestReadCache.PullRequestReadCache;
  const clock = yield* Clock.Clock;
  const context = yield* Effect.context<never>();
  const scope = yield* Effect.scope;
  const runFork = Effect.runForkWith(context);

  const previewSeeder = {
    seed: (_entries: ReadonlyArray<import("@exodus/contracts/workspace").PullRequestListEntry>) =>
      Effect.void as Effect.Effect<void>,
  };
  const listingsEpoch = { current: () => 0 };
  const workspace = yield* makePullRequestListWorkspace.pipe(
    Effect.provideService(pullRequestListWorkspaceInput, {
      registry,
      projects,
      repositoryIdentities,
      sourceControlProviders,
      rateLimits,
    }),
  );
  const viewer = yield* makePullRequestViewer.pipe(
    Effect.provideService(pullRequestViewerInput, {
      registry,
      rateLimits,
      listWorkspaceProjects: workspace.listWorkspaceProjects,
      requireProject: workspace.requireProject,
    }),
  );
  const reads = yield* makeUncachedReads.pipe(
    Effect.provideService(pullRequestReadsInput, {
      requireProject: workspace.requireProject,
      viewerOf: viewer.viewerOf,
      toPullRequestError: viewer.toPullRequestError,
    }),
  );
  const listFilter = yield* makePullRequestListFilter.pipe(
    Effect.provideService(pullRequestListFilterInput, {
      listWorkspaceProjects: workspace.listWorkspaceProjects,
      resolveViewers: viewer.resolveViewers,
      requirementOf: viewer.requirementOf,
      toPullRequestError: viewer.toPullRequestError,
      getEpoch: () => listingsEpoch.current(),
      seedListPreviews: (entries) => previewSeeder.seed(entries),
    }),
  );
  const cache = yield* makePullRequestServiceCache.pipe(
    Effect.provideService(pullRequestServiceCacheInput, {
      requireProject: workspace.requireProject,
      canonicalRef: workspace.canonicalRef,
      toPullRequestError: viewer.toPullRequestError,
      requiredViewerOf: viewer.requiredViewerOf,
      listUncached: listFilter.listUncached,
      listStatsUncached: listFilter.listStatsUncached,
      detailUncached: reads.detailUncached,
      previewUncached: reads.previewUncached,
      activityUncached: reads.activityUncached,
      filesViewedStore,
      readCache,
      clock,
      runFork,
    }),
  );
  listingsEpoch.current = () => cache.getListingsEpoch();
  const filesViewedCache = yield* Cache.makeWith(
    (key: string) => {
      const [referenceKey] = JSON.parse(key) as [string, number];
      return cache.viewedFiles.filesViewed(cache.refOfCacheKey(referenceKey));
    },
    {
      capacity: 128,
      timeToLive: (exit) => (exit._tag === "Success" ? Duration.seconds(15) : Duration.zero),
    },
  );
  const cached = yield* makePullRequestCachedReads.pipe(
    Effect.provideService(pullRequestCachedReadsInput, {
      ...cache,
      filesViewedCache,
      summaryUncached: reads.summaryUncached,
      stackUncached: reads.stackUncached,
      persistedRead: cache.persistedRead,
      requireProject: workspace.requireProject,
      canonicalRef: workspace.canonicalRef,
      viewersByHost: viewer.viewersByHost,
      viewerFlights: viewer.viewerFlights,
      pullRequestRefreshes,
      linkedThreadRefreshes,
      stateChanges,
      readCache,
      registry,
    }),
  );
  previewSeeder.seed = cached.seedListPreviews;
  const diff = yield* makePullRequestDiffSweep.pipe(
    Effect.provideService(pullRequestDiffSweepInput, {
      requireProject: workspace.requireProject,
      toPullRequestError: viewer.toPullRequestError,
      refCacheKey: cache.refCacheKey,
      refOfCacheKey: cache.refOfCacheKey,
      lastGoodSummaryPeek: (key) => cache.lastGoodSummary.peek(key),
      credentialCached: cache.credentialCached,
      clock,
      runFork,
      scope,
    }),
  );
  const mergeInput = {
    requireProject: workspace.requireProject,
    viewerPermissionsOf: viewer.viewerPermissionsOf,
    toPullRequestError: viewer.toPullRequestError,
    toSummary: reads.toSummary,
    serverSettings,
    refreshAfterTurn: cached.refreshAfterTurn,
    canonicalRef: workspace.canonicalRef,
    readCache,
    refScope: cache.refScope,
    bumpRefEpoch: cache.bumpRefEpoch,
    bumpListingsEpoch: cache.bumpListingsEpoch,
    pullRequestRefreshes,
    mergedPullRequests,
    summaryUncached: reads.summaryUncached,
  };
  const merge = yield* makePullRequestMerge.pipe(
    Effect.provideService(pullRequestMergeInput, mergeInput),
  );
  const conversation = makePullRequestConversation(mergeInput);
  const checkLogs = makeCheckLogs(workspace.requireProject, viewer.toPullRequestError);
  const rerunChecks = makeRerunChecks({
    requireProject: workspace.requireProject,
    canonicalRef: workspace.canonicalRef,
    toPullRequestError: viewer.toPullRequestError,
    readCache,
    refScope: cache.refScope,
    bumpRefEpoch: cache.bumpRefEpoch,
    bumpListingsEpoch: cache.bumpListingsEpoch,
    pullRequestRefreshes,
  });

  return PullRequestService.of({
    withSharedProjectReads: workspace.withSharedProjectReads,
    routing: viewer.routing,
    routingIdentity: viewer.routingIdentity,
    withRoutingCredential: viewer.withRoutingCredential,
    openedPage: Effect.fn("PullRequestService.openedPage")(function* (input) {
      const result = yield* workspace.listWorkspaceProjects({ projectId: input.projectId });
      const project = result.supported[0];
      if (
        !project ||
        result.supported.length !== 1 ||
        project.api.listOpenedChangeRequests === undefined
      )
        return null;
      const scope = [project.host, project.repository, project.remote]
        .map(encodeURIComponent)
        .join("/");
      let after = input.after;
      if (after !== null) {
        const separator = after.indexOf("\n");
        after =
          separator < 0 || after.slice(0, separator) !== scope ? null : after.slice(separator + 1);
      }
      const viewerLogin = (yield* viewer.requiredViewerOf(project, "openedPage")) ?? "";
      const observedAt = yield* Clock.currentTimeMillis;
      const page = yield* project.api
        .listOpenedChangeRequests({
          cwd: project.project.workspaceRoot,
          host: project.host,
          repository: project.repository,
          limit: input.limit,
          after,
        })
        .pipe(Effect.mapError(viewer.toPullRequestError("openedPage")));
      return {
        entries: page.items.map((item) =>
          toListEntry({ project, item, viewer: viewerLogin, observedAt }),
        ),
        after: page.after === null ? null : scope + "\n" + page.after,
      };
    }),
    list: cached.list,
    filterOptions: listFilter.filterOptions,
    listStats: Effect.fnUntraced(function* (input) {
      const refs = yield* Effect.forEach(input.refs, (ref) =>
        workspace.canonicalRef(ref).pipe(Effect.option),
      );
      return yield* cached.listStats({ ...input, refs: refs.flatMap(Option.toArray) });
    }),
    summary: cache.credentialCached(cached.summary),
    batchesReads: cached.batchesReads,
    stack: cache.credentialCached(cached.stack),
    subscribeMerges: PubSub.subscribe(mergedPullRequests).pipe(
      Effect.map((subscription) => Stream.fromSubscription(subscription)),
    ),
    subscribeStateChanges: PubSub.subscribe(stateChanges).pipe(
      Effect.map((subscription) => Stream.fromSubscription(subscription)),
    ),
    reportState: cached.reportState,
    subscribeRefreshes: SubscriptionRef.changes(pullRequestRefreshes).pipe(
      Stream.filter((revision) => revision > 0),
    ),
    subscribeLinkedThreadRefreshes: SubscriptionRef.changes(linkedThreadRefreshes).pipe(
      Stream.filter((revision) => revision > 0),
    ),
    notifyLinkedThreadsChanged: cached.notifyLinkedThreadsChanged,
    refreshAfterTurn: cached.refreshAfterTurn,
    detail: cache.credentialCached(cached.detail),
    checks: cache.credentialCached((input) =>
      Cache.get(cache.checksCache, cache.refCacheKey(input)),
    ),
    watchFingerprint: cache.credentialCached((input) =>
      Cache.get(cache.watchFingerprintCache, cache.refCacheKey(input)),
    ),
    activity: cache.credentialCached(cached.activity),
    changes: workspace.changes,
    servesProject: workspace.servesProject,
    preview: cache.credentialCached(cached.preview),
    threadComments: reads.threadComments,
    diff: diff.diff,
    diffFileContents: diff.diffFileContents,
    filesViewed: cache.credentialCached(cached.filesViewed),
    setFilesViewed: cached.setFilesViewed,
    changeBreakdown: cache.credentialCached(cached.changeBreakdown),
    runAction: merge.runAction,
    checkLogs,
    rerunChecks,
    update: cached.invalidatedByMutation(conversation.update),
    comment: cached.invalidatedByMutation(conversation.comment),
    updateComment: cached.invalidatedByMutation(conversation.updateComment),
    submitReview: cached.invalidatedByMutation(conversation.submitReview),
    replyToThread: cached.invalidatedByMutation(conversation.replyToThread),
    setThreadResolution: cached.invalidatedByMutation(conversation.setThreadResolution),
    setReaction: cached.invalidatedByMutation(conversation.setReaction),
    reviewerCandidates: conversation.reviewerCandidates,
    requestReviewers: cached.invalidatedByMutation(conversation.requestReviewers),
    labelCandidates: conversation.labelCandidates,
    setLabels: cached.invalidatedByMutation(conversation.setLabels),
    invalidate: cached.invalidate,
  });
});

type ToPullRequestError = ReturnType<typeof toPullRequestErrorWith>;

const selectChecks = Effect.fn("PullRequestService.selectChecks")(function* (
  project: import("./pullRequestTypes.ts").SupportedProject,
  input: PullRequestRef & { readonly check?: string },
  operation: string,
  toPullRequestError: ToPullRequestError,
) {
  const ref = {
    cwd: project.project.workspaceRoot,
    repository: project.repository,
    host: project.host,
    number: input.number,
  };
  const { checks } = yield* (
    project.api.getChangeRequestChecks === undefined
      ? project.api.getChangeRequest(ref)
      : project.api.getChangeRequestChecks(ref)
  ).pipe(Effect.mapError(toPullRequestError(operation)));
  const named = input.check?.trim().toLowerCase();
  if (named === undefined) {
    return checks
      .filter((check) => check.status === "failure" || check.status === "cancelled")
      .map(({ name, url }) => ({ name, url }));
  }
  const matches = checks.filter((check) => check.name.toLowerCase() === named);
  if (matches.length === 0) {
    return yield* new PullRequestOperationError({
      operation,
      detail: `No check is named ${input.check}. Checks: ${checks.map((check) => check.name).join(", ") || "none"}.`,
    });
  }
  return matches.map(({ name, url }) => ({ name, url }));
});

const makeCheckLogs = (
  requireProject: (
    ref: PullRequestRef,
  ) => Effect.Effect<import("./pullRequestTypes.ts").SupportedProject, PullRequestError>,
  toPullRequestError: ToPullRequestError,
) =>
  Effect.fn("PullRequestService.checkLogs")(function* (
    input: PullRequestRef & { readonly check?: string; readonly tailLines: number },
  ) {
    const project = yield* requireProject(input);
    const read = project.api.getCheckLogs;
    if (read === undefined) {
      return yield* new PullRequestOperationError({
        operation: "checkLogs",
        detail: "This host cannot read check logs.",
      });
    }
    const checks = yield* selectChecks(project, input, "checkLogs", toPullRequestError);
    if (checks.length === 0) return [];
    const [shown, rest] =
      input.check === undefined ? [checks.slice(0, 5), checks.slice(5)] : [checks, []];
    const logs = yield* read({
      cwd: project.project.workspaceRoot,
      repository: project.repository,
      host: project.host,
      checks: shown,
      tailLines: input.tailLines,
    }).pipe(Effect.mapError(toPullRequestError("checkLogs")));
    return [
      ...logs,
      ...rest.map((check) => ({
        ...check,
        log: null,
        truncated: false,
        detail: "Not read, to keep the reply short. Ask for this check by name.",
      })),
    ];
  });

const makeRerunChecks = (input: {
  readonly requireProject: (
    ref: PullRequestRef,
  ) => Effect.Effect<import("./pullRequestTypes.ts").SupportedProject, PullRequestError>;
  readonly canonicalRef: <I extends PullRequestRef>(value: I) => Effect.Effect<I, PullRequestError>;
  readonly toPullRequestError: ToPullRequestError;
  readonly readCache: PullRequestReadCache.PullRequestReadCache["Service"];
  readonly refScope: (ref: PullRequestRef) => string;
  readonly bumpRefEpoch: (ref: PullRequestRef) => void;
  readonly bumpListingsEpoch: () => number;
  readonly pullRequestRefreshes: SubscriptionRef.SubscriptionRef<number>;
}) =>
  Effect.fn("PullRequestService.rerunChecks")(function* (
    rerunInput: PullRequestRef & { readonly check?: string },
  ) {
    const project = yield* input.requireProject(rerunInput);
    const rerun = project.api.rerunChecks;
    if (rerun === undefined) {
      return yield* new PullRequestOperationError({
        operation: "rerunChecks",
        detail: "This host cannot re-run checks.",
      });
    }
    const checks = yield* selectChecks(
      project,
      rerunInput,
      "rerunChecks",
      input.toPullRequestError,
    );
    if (checks.length === 0) return [];
    const ref = yield* input.canonicalRef(rerunInput);
    return yield* rerun({
      cwd: project.project.workspaceRoot,
      repository: project.repository,
      host: project.host,
      checks,
    }).pipe(
      Effect.mapError(input.toPullRequestError("rerunChecks")),
      Effect.ensuring(
        input.readCache.invalidate(input.refScope(ref)).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              input.bumpRefEpoch(ref);
              const listingsEpoch = input.bumpListingsEpoch();
              return SubscriptionRef.set(input.pullRequestRefreshes, listingsEpoch);
            }),
          ),
        ),
      ),
    );
  });

export const layer = Layer.effect(PullRequestService, make);
