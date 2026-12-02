import {
  PullRequestOperationError,
  PullRequestUnavailableError,
  type PullRequestRef,
  type PullRequestRoutingIdentityInput,
  type PullRequestRoutingResult,
  SourceControlProviderKind,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import {
  PullRequestProviderError,
  type PullRequestProviderApi,
} from "@exodus/source-control-core/server/PullRequestProvider";
import * as PullRequestProviderRegistry from "../PullRequestProviderRegistry.ts";
import { REPOSITORY_CONCURRENCY, toPullRequestErrorWith } from "./PullRequestServiceShared.ts";
import {
  routingCredential,
  type PullRequestError,
  type SupportedProject,
  type UnavailableRequirementOf,
  type WorkspaceProjects,
} from "../pullRequestTypes.ts";

const VIEWER_CACHE_TTL = Duration.minutes(10);
const VIEWER_CACHE_CAPACITY = 32;

type WrapFn = <Args extends ReadonlyArray<unknown>, A>(
  operation: string,
  call: (...args: Args) => Effect.Effect<A, PullRequestProviderError>,
  alwaysInteractive?: boolean,
) => (...args: Args) => Effect.Effect<A, PullRequestProviderError>;

const makeRateLimitWrappers = (
  api: PullRequestProviderApi,
  host: string,
  limits: SourceControlRateLimit.SourceControlRateLimit["Service"],
) => {
  const key = { provider: api.kind, host };
  const protect = <A>(
    operation: string,
    effect: Effect.Effect<A, PullRequestProviderError>,
    alwaysInteractive: boolean,
  ) =>
    SourceControlRateLimit.Interactive.pipe(
      Effect.map((callerInteractive) => alwaysInteractive || callerInteractive),
      Effect.flatMap((allowPaused) =>
        limits.check(key, allowPaused ? { allowPaused: true } : undefined).pipe(
          Effect.mapError(
            (error) =>
              new PullRequestProviderError({
                provider: api.kind,
                operation,
                reason: "rate-limited",
                detail: error.detail,
                retryAt: error.retryAt,
                cause: error,
              }),
          ),
          Effect.flatMap((lease) =>
            effect.pipe(
              Effect.provideService(SourceControlRateLimit.Interactive, allowPaused),
              Effect.tap(() => limits.recordSuccess({ ...key, lease })),
              Effect.tapError((error) =>
                error.reason === "rate-limited"
                  ? limits.recordRateLimit({
                      ...key,
                      lease,
                      ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
                    })
                  : Effect.void,
              ),
            ),
          ),
        ),
      ),
    );
  const wrap: WrapFn =
    (operation, call, alwaysInteractive = false) =>
    (...args) =>
      protect(operation, call(...args), alwaysInteractive);
  const interactive: WrapFn = (operation, call) => wrap(operation, call, true);
  return { wrap, interactive };
};

const wrapProviderReads = (
  api: PullRequestProviderApi,
  wrap: WrapFn,
  interactive: WrapFn,
  viewerAllowsPause: boolean,
): Pick<
  PullRequestProviderApi,
  | "getViewer"
  | "listChangeRequests"
  | "getChangeRequest"
  | "getChangeRequestActivity"
  | "getViewerPermissions"
  | "getDiff"
> &
  Partial<PullRequestProviderApi> => ({
  getViewer:
    viewerAllowsPause === true
      ? interactive("getViewer", api.getViewer)
      : wrap("getViewer", api.getViewer),
  ...(api.getRoutingIdentity === undefined ? {} : { getRoutingIdentity: api.getRoutingIdentity }),
  ...(api.withVerifiedCredential === undefined
    ? {}
    : { withVerifiedCredential: api.withVerifiedCredential }),
  listChangeRequests: wrap("listChangeRequests", api.listChangeRequests),
  ...(api.listChangeRequestsAcross === undefined
    ? {}
    : {
        listChangeRequestsAcross: wrap("listChangeRequestsAcross", api.listChangeRequestsAcross),
      }),
  ...(api.listChangeRequestStats === undefined
    ? {}
    : {
        listChangeRequestStats: wrap("listChangeRequestStats", api.listChangeRequestStats),
      }),
  getChangeRequest: wrap("getChangeRequest", api.getChangeRequest),
  ...(api.forgetChangeRequestReads === undefined
    ? {}
    : { forgetChangeRequestReads: api.forgetChangeRequestReads }),
  ...(api.getChangeRequestPreview === undefined
    ? {}
    : { getChangeRequestPreview: wrap("getChangeRequestPreview", api.getChangeRequestPreview) }),
  ...(api.getChangeRequestChecks === undefined
    ? {}
    : { getChangeRequestChecks: wrap("getChangeRequestChecks", api.getChangeRequestChecks) }),
  ...(api.getChangeRequestSummary === undefined
    ? {}
    : {
        getChangeRequestSummary: wrap("getChangeRequestSummary", api.getChangeRequestSummary),
      }),
  ...(api.getChangeRequestStack === undefined
    ? {}
    : { getChangeRequestStack: wrap("getChangeRequestStack", api.getChangeRequestStack) }),
  ...(api.getChangeRequestWatchFingerprint === undefined
    ? {}
    : {
        getChangeRequestWatchFingerprint: wrap(
          "getChangeRequestWatchFingerprint",
          api.getChangeRequestWatchFingerprint,
        ),
      }),
  ...(api.changeRequestEvents === undefined
    ? {}
    : { changeRequestEvents: api.changeRequestEvents }),
  getChangeRequestActivity: wrap("getChangeRequestActivity", api.getChangeRequestActivity),
  ...(api.getReviewThreadComments === undefined
    ? {}
    : {
        getReviewThreadComments: wrap("getReviewThreadComments", api.getReviewThreadComments),
      }),
  getViewerPermissions: interactive("getViewerPermissions", api.getViewerPermissions),
  getDiff: wrap("getDiff", api.getDiff),
});

const wrapProviderWrites = (
  api: PullRequestProviderApi,
  wrap: WrapFn,
  interactive: WrapFn,
): Partial<PullRequestProviderApi> => ({
  ...(api.getDiffFilePaths === undefined
    ? {}
    : { getDiffFilePaths: wrap("getDiffFilePaths", api.getDiffFilePaths) }),
  ...(api.getDiffFileContents === undefined
    ? {}
    : { getDiffFileContents: wrap("getDiffFileContents", api.getDiffFileContents) }),
  ...(api.getFilesViewed === undefined
    ? {}
    : { getFilesViewed: wrap("getFilesViewed", api.getFilesViewed) }),
  ...(api.getFileStats === undefined ? {} : { getFileStats: wrap("getFileStats", api.getFileStats) }),
  ...(api.setFilesViewed === undefined
    ? {}
    : { setFilesViewed: interactive("setFilesViewed", api.setFilesViewed) }),
  ...(api.getFileRevisions === undefined
    ? {}
    : { getFileRevisions: wrap("getFileRevisions", api.getFileRevisions) }),
  runAction: interactive("runAction", api.runAction),
  ...(api.getCheckLogs === undefined
    ? {}
    : { getCheckLogs: interactive("getCheckLogs", api.getCheckLogs) }),
  ...(api.rerunChecks === undefined
    ? {}
    : { rerunChecks: interactive("rerunChecks", api.rerunChecks) }),
  ...(api.updateChangeRequest === undefined
    ? {}
    : {
        updateChangeRequest: interactive("updateChangeRequest", api.updateChangeRequest),
      }),
  comment: interactive("comment", api.comment),
  ...(api.updateComment === undefined
    ? {}
    : { updateComment: interactive("updateComment", api.updateComment) }),
  submitReview: interactive("submitReview", api.submitReview),
  listReviewerCandidates: interactive("listReviewerCandidates", api.listReviewerCandidates),
  setReviewerRequest: interactive("setReviewerRequest", api.setReviewerRequest),
  ...(api.listLabelCandidates === undefined
    ? {}
    : { listLabelCandidates: interactive("listLabelCandidates", api.listLabelCandidates) }),
  ...(api.setLabels === undefined ? {} : { setLabels: interactive("setLabels", api.setLabels) }),
  ...(api.listRepositoryLabels === undefined
    ? {}
    : { listRepositoryLabels: interactive("listRepositoryLabels", api.listRepositoryLabels) }),
  ...(api.searchRepositoryAuthors === undefined
    ? {}
    : {
        searchRepositoryAuthors: interactive(
          "searchRepositoryAuthors",
          api.searchRepositoryAuthors,
        ),
      }),
  ...(api.searchRepositoryReferences === undefined
    ? {}
    : {
        searchRepositoryReferences: interactive(
          "searchRepositoryReferences",
          api.searchRepositoryReferences,
        ),
      }),
  replyToThread: interactive("replyToThread", api.replyToThread),
  setReaction: interactive("setReaction", api.setReaction),
  setThreadResolution: interactive("setThreadResolution", api.setThreadResolution),
});

export const withRateLimitBackoff = (
  api: PullRequestProviderApi,
  host: string,
  limits: SourceControlRateLimit.SourceControlRateLimit["Service"],
  options?: { readonly viewerAllowsPause: boolean },
): PullRequestProviderApi => {
  const { wrap, interactive } = makeRateLimitWrappers(api, host, limits);
  const wrapped = {
    kind: api.kind,
    capabilities: api.capabilities,
    ...(api.mergeMessageRewrite === undefined
      ? {}
      : { mergeMessageRewrite: api.mergeMessageRewrite }),
    ...(api.unavailableRequirement === undefined
      ? {}
      : { unavailableRequirement: api.unavailableRequirement }),
    ...(api.repositoryKey === undefined ? {} : { repositoryKey: api.repositoryKey }),
    ...(api.servesHost === undefined ? {} : { servesHost: api.servesHost }),
    ...(api.readsPublicHostWithoutCheckout === undefined
      ? {}
      : { readsPublicHostWithoutCheckout: api.readsPublicHostWithoutCheckout }),
    ...(api.batchesReads === undefined ? {} : { batchesReads: api.batchesReads }),
    ...wrapProviderReads(api, wrap, interactive, options?.viewerAllowsPause === true),
    ...wrapProviderWrites(api, wrap, interactive),
  };
  return wrapped as PullRequestProviderApi;
};

export type ResolvedViewer = {
  readonly host: string;
  readonly kind: SourceControlProviderKind;
  readonly viewer: string | null;
  readonly error: PullRequestProviderError | null;
};

export type PullRequestViewerInput = {
  readonly registry: PullRequestProviderRegistry.PullRequestProviderRegistry["Service"];
  readonly rateLimits: SourceControlRateLimit.SourceControlRateLimit["Service"];
  readonly listWorkspaceProjects: (
    filter: { readonly projectId?: ProjectId; readonly host?: string },
  ) => Effect.Effect<WorkspaceProjects, PullRequestError>;
  readonly requireProject: (ref: PullRequestRef) => Effect.Effect<SupportedProject, PullRequestError>;
};

export const pullRequestViewerInput = Context.Reference<PullRequestViewerInput>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestViewer/input",
  {
    defaultValue: () => {
      throw new Error("PullRequestViewer input missing");
    },
  },
);

export const makePullRequestViewer = Effect.gen(function* () {
    const { registry, rateLimits, listWorkspaceProjects, requireProject } =
      yield* pullRequestViewerInput;
    const requirementOf: UnavailableRequirementOf = (kind) =>
      registry.get(kind)?.unavailableRequirement;
    const toPullRequestError = toPullRequestErrorWith(requirementOf);
    const viewersByHost = new Map<string, { readonly at: number; readonly result: ResolvedViewer }>();
    const viewerFlights = yield* Cache.makeWith(
      (key: string): Effect.Effect<ResolvedViewer> => {
        const [host, kind, roots] = JSON.parse(key) as [
          string,
          SourceControlProviderKind,
          ReadonlyArray<string>,
        ];
        const registered = registry.get(kind);
        if (registered === null) {
          return Effect.die(new Error(`Missing pull request provider: ${kind}`));
        }
        const api = withRateLimitBackoff(registered, host, rateLimits, { viewerAllowsPause: true });
        return Effect.firstSuccessOf(roots.map((cwd) => api.getViewer({ cwd, host }))).pipe(
          Effect.map((viewer) => ({
            host,
            kind,
            viewer: viewer as string | null,
            error: null as PullRequestProviderError | null,
          })),
          Effect.tap((result) =>
            Effect.map(Clock.currentTimeMillis, (at) => viewersByHost.set(host, { at, result })),
          ),
          Effect.catch((error) =>
            Effect.succeed({
              host,
              kind,
              viewer: null,
              error,
            }),
          ),
        );
      },
      {
        capacity: VIEWER_CACHE_CAPACITY,
        timeToLive: (exit) =>
          Exit.isSuccess(exit) && exit.value.error === null ? Duration.seconds(1) : Duration.zero,
      },
    );

    const resolveViewers = (
      projects: ReadonlyArray<SupportedProject>,
      viewerRoots: WorkspaceProjects["viewerRoots"],
      options?: { readonly allowPaused: boolean },
    ) =>
      Effect.forEach(
        [...new Set(projects.map(({ host }) => host))],
        (host) =>
          Effect.flatMap(Clock.currentTimeMillis, (now): Effect.Effect<ResolvedViewer> => {
            const held = viewersByHost.get(host);
            if (held !== undefined && now - held.at <= Duration.toMillis(VIEWER_CACHE_TTL)) {
              return Effect.succeed(held.result);
            }
            const forHost = projects.filter((project) => project.host === host);
            const api = forHost[0]!.api;
            const roots =
              viewerRoots.get(host) ?? forHost.map(({ project }) => project.workspaceRoot);
            const key = JSON.stringify([host, api.kind, [...new Set(roots)].sort()]);
            if (options?.allowPaused === true) return Cache.get(viewerFlights, key);
            return rateLimits.check({ provider: api.kind, host }).pipe(
              Effect.flatMap(() => Cache.get(viewerFlights, key)),
              Effect.catch((error) =>
                Effect.succeed<ResolvedViewer>({
                  host,
                  kind: api.kind,
                  viewer: null,
                  error: new PullRequestProviderError({
                    provider: api.kind,
                    operation: "getViewer",
                    reason: "rate-limited",
                    detail: error.detail,
                    retryAt: error.retryAt,
                    cause: error,
                  }),
                }),
              ),
            );
          }),
        { concurrency: REPOSITORY_CONCURRENCY },
      );

    const viewerOf = (project: SupportedProject): Effect.Effect<string | null> =>
      routingCredential.pipe(
        Effect.flatMap((credential) =>
          credential !== null
            ? Effect.succeed(credential.viewer)
            : resolveViewers([project], new Map()).pipe(
                Effect.map(([resolved]) => resolved?.viewer ?? null),
              ),
        ),
      );

    const requiredViewerOf = (
      project: SupportedProject,
      operation: string,
    ): Effect.Effect<string | null, PullRequestError> =>
      resolveViewers([project], new Map(), { allowPaused: true }).pipe(
        Effect.flatMap(([resolved]) => {
          const error = resolved?.error ?? null;
          return error === null
            ? Effect.succeed(resolved?.viewer ?? null)
            : Effect.fail(toPullRequestError(operation)(error));
        }),
      );

    const viewerPermissionsOf = (
      project: SupportedProject,
      ref: PullRequestRef,
      operation: string,
      includeUpdateBranch = false,
    ) =>
      project.api
        .getViewerPermissions({
          cwd: project.project.workspaceRoot,
          repository: project.repository,
          host: project.host,
          number: ref.number,
          includeUpdateBranch,
        })
        .pipe(Effect.mapError(toPullRequestError(operation)));

    const routingIdentity = Effect.fn("PullRequestService.routingIdentity")(function* (
      input: PullRequestRoutingIdentityInput,
    ) {
      const host = input.host.toLowerCase();
      const { supported } = yield* listWorkspaceProjects({ host });
      const project = supported.find(
        (candidate) => registry.get(candidate.api.kind)?.getRoutingIdentity !== undefined,
      );
      const api = project === undefined ? null : registry.get(project.api.kind);
      if (project === undefined || api?.getRoutingIdentity === undefined) {
        return yield* new PullRequestUnavailableError({ reason: "provider-unsupported" });
      }
      const identity = yield* api
        .getRoutingIdentity({
          cwd: project.project.workspaceRoot,
          host,
        })
        .pipe(Effect.mapError(toPullRequestError("routeIdentity")));
      return { ...identity, host, provider: api.kind };
    });

    const withRoutingCredential = Effect.fn("PullRequestService.withRoutingCredential")(function* <
      A,
      E,
      R,
    >(input: PullRequestRef, operation: Effect.Effect<A, E, R>) {
      if (input.expectedAccountId === undefined) return yield* operation;
      const rejected = () =>
        new PullRequestOperationError({
          operation: "routeIdentity",
          detail: "The signed-in account could not be verified before starting the operation.",
        });
      const project = yield* requireProject(input).pipe(Effect.mapError(rejected));
      const api = registry.get(project.api.kind);
      if (
        api?.withVerifiedCredential === undefined ||
        input.host?.toLowerCase() !== project.host.toLowerCase()
      ) {
        return yield* rejected();
      }
      const result = yield* api
        .withVerifiedCredential(
          { cwd: project.project.workspaceRoot, host: project.host, repository: project.repository },
          (identity) =>
            identity.accountId === input.expectedAccountId
              ? operation.pipe(Effect.provideService(routingCredential, identity), Effect.result)
              : Effect.fail(rejected()),
        )
        .pipe(Effect.catchTags({ PullRequestProviderError: () => Effect.fail(rejected()) }));
      return yield* Effect.fromResult(result);
    });

    const routing = Effect.fn("PullRequestService.routing")(function* (input: PullRequestRef) {
      const project = yield* requireProject(input);
      const api = registry.get(project.api.kind);
      if (api?.getRoutingIdentity === undefined) {
        return yield* new PullRequestUnavailableError({ reason: "provider-unsupported" });
      }
      const identity = yield* api
        .getRoutingIdentity({
          cwd: project.project.workspaceRoot,
          host: project.host,
        })
        .pipe(Effect.mapError(toPullRequestError("routeIdentity")));
      if (!identity.viewer.trim() || !identity.accountId.trim()) {
        return yield* new PullRequestOperationError({
          operation: "routeIdentity",
          detail: "The signed-in account could not be verified.",
        });
      }
      return {
        host: project.host,
        provider: project.api.kind,
        ...identity,
        projectTitle: project.project.title,
        workspaceRoot: project.project.workspaceRoot,
      } satisfies PullRequestRoutingResult;
    });

    return {
      viewersByHost,
      viewerFlights,
      resolveViewers,
      viewerOf,
      requiredViewerOf,
      viewerPermissionsOf,
      routingIdentity,
      withRoutingCredential,
      routing,
      toPullRequestError,
      requirementOf,
    };
  });
