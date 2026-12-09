import type {
  PullRequestActionInput,
  PullRequestInvalidateInput,
  PullRequestLinkedThreadsResult,
  PullRequestOperationError,
  PullRequestRef,
} from "@exodus/contracts/workspace";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import type { ThreadPullRequestKey } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectService from "../../../project/store/ProjectService.ts";
import { listLinkedPullRequestThreads } from "./linkedThreads.ts";
import * as PullRequestReviewGuideService from "../review/PullRequestReviewGuideService.ts";
import * as PullRequestService from "./PullRequestService.ts";
import * as PullRequestSharedObservation from "../observation/PullRequestSharedObservation.ts";
import { pullRequestSyncKey } from "./pullRequestSyncKey.ts";
import { threadPullRequestKeyOf } from "../../forge/threadPullRequests.ts";

type PullRequests = PullRequestService.PullRequestService["Service"];
type ReviewGuides = PullRequestReviewGuideService.PullRequestReviewGuideService["Service"];

export class PullRequestMutationCoordinator extends Context.Service<
  PullRequestMutationCoordinator,
  Pick<
    PullRequests,
    | "list"
    | "listStats"
    | "filterOptions"
    | "routingIdentity"
    | "routing"
    | "summary"
    | "stack"
    | "detail"
    | "preview"
    | "checks"
    | "activity"
    | "threadComments"
    | "diffFileContents"
    | "filesViewed"
    | "changeBreakdown"
    | "setFilesViewed"
    | "runAction"
    | "update"
    | "comment"
    | "updateComment"
    | "submitReview"
    | "replyToThread"
    | "setThreadResolution"
    | "setReaction"
    | "reportState"
    | "subscribeRefreshes"
    | "subscribeLinkedThreadRefreshes"
    | "reviewerCandidates"
    | "requestReviewers"
    | "labelCandidates"
    | "setLabels"
  > & {
    readonly linkedThreads: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestLinkedThreadsResult, PullRequestOperationError>;
    readonly reviewGuide: ReviewGuides["get"];
    readonly generateReviewGuide: ReviewGuides["generate"];
    readonly invalidate: (input: PullRequestInvalidateInput) => Effect.Effect<void>;
  }
>()("@exodus/server/workspace/source-control/pull-request/core/PullRequestMutationCoordinator") {}

export class PullRequestMutationSync extends Context.Service<
  PullRequestMutationSync,
  { readonly requestSync: (key: ThreadPullRequestKey) => Effect.Effect<void> }
>()(
  "@exodus/server/workspace/source-control/pull-request/core/PullRequestMutationCoordinator/PullRequestMutationSync",
) {}

const make = Effect.gen(function* () {
  const pullRequests = yield* PullRequestService.PullRequestService;
  const pullRequestSync = yield* PullRequestMutationSync;
  const reviewGuides = yield* PullRequestReviewGuideService.PullRequestReviewGuideService;
  const projects = yield* ProjectService.ProjectService;
  const sql = yield* SqlClient.SqlClient;
  const sharedObservationOption = yield* Effect.serviceOption(
    PullRequestSharedObservation.PullRequestSharedObservation,
  );

  const resolveSyncKey = Effect.fn("PullRequestMutationCoordinator.resolveSyncKey")(function* (
    reference: PullRequestRef,
  ) {
    if (reference.host !== undefined && reference.repository.includes("/")) {
      return pullRequestSyncKey(reference);
    }
    return yield* projects.getShell(reference.projectId).pipe(
      Effect.map((project) =>
        pullRequestSyncKey(reference, Option.getOrUndefined(project)?.repositoryIdentity),
      ),
      Effect.orElseSucceed(() => null),
    );
  });

  const requestSync = Effect.fn("PullRequestMutationCoordinator.requestSync")(function* (
    reference: PullRequestRef,
  ) {
    const key = yield* resolveSyncKey(reference);
    if (key !== null) yield* pullRequestSync.requestSync(key);
  });

  const withViewer = <I extends PullRequestRef, Args extends ReadonlyArray<unknown>, A, E>(
    name: string,
    operation: (input: I, ...args: Args) => Effect.Effect<A, E>,
  ) =>
    Effect.fn(`PullRequestMutationCoordinator.${name}`)((input: I, ...args: Args) =>
      pullRequests.withRoutingCredential(input, operation(input, ...args)),
    );

  // Reads for the open panel can proceed during a rate-limit pause.
  const openedPullRequestRead = Effect.provideService(SourceControlRateLimit.Interactive, true);

  return PullRequestMutationCoordinator.of({
    list: pullRequests.list,
    listStats: pullRequests.listStats,
    filterOptions: pullRequests.filterOptions,
    routingIdentity: pullRequests.routingIdentity,
    routing: pullRequests.routing,
    summary: withViewer("summary", pullRequests.summary),
    stack: withViewer("stack", pullRequests.stack),
    linkedThreads: Effect.fn("PullRequestMutationCoordinator.linkedThreads")(function* (input) {
      const key = yield* resolveSyncKey(input);
      return key === null
        ? { threads: [] }
        : yield* listLinkedPullRequestThreads(key).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          );
    }),
    detail: withViewer("detail", (input: PullRequestRef) =>
      openedPullRequestRead(pullRequests.detail(input)),
    ),
    preview: withViewer("preview", pullRequests.preview),
    checks: withViewer("checks", pullRequests.checks),
    activity: withViewer("activity", (input: PullRequestRef) =>
      openedPullRequestRead(pullRequests.activity(input)),
    ),
    reviewGuide: withViewer("reviewGuide", reviewGuides.get),
    generateReviewGuide: withViewer("generateReviewGuide", reviewGuides.generate),
    threadComments: withViewer("threadComments", pullRequests.threadComments),
    diffFileContents: withViewer("diffFileContents", pullRequests.diffFileContents),
    filesViewed: withViewer("filesViewed", pullRequests.filesViewed),
    changeBreakdown: withViewer("changeBreakdown", pullRequests.changeBreakdown),
    setFilesViewed: withViewer("setFilesViewed", pullRequests.setFilesViewed),
    runAction: Effect.fn("PullRequestMutationCoordinator.runAction")(
      (input: PullRequestActionInput) =>
        pullRequests
          .withRoutingCredential(input, pullRequests.runAction(input))
          .pipe(Effect.tap(() => requestSync(input))),
    ),
    update: withViewer("update", pullRequests.update),
    comment: withViewer("comment", pullRequests.comment),
    updateComment: withViewer("updateComment", pullRequests.updateComment),
    submitReview: withViewer("submitReview", pullRequests.submitReview),
    replyToThread: withViewer("replyToThread", pullRequests.replyToThread),
    setThreadResolution: withViewer("setThreadResolution", pullRequests.setThreadResolution),
    setReaction: withViewer("setReaction", pullRequests.setReaction),
    reportState: pullRequests.reportState,
    invalidate: Effect.fn("PullRequestMutationCoordinator.invalidate")(function* (
      input: PullRequestInvalidateInput,
    ) {
      yield* pullRequests.invalidate(input, { notifyReaders: true });
      if (Option.isSome(sharedObservationOption) && input.filesViewedOnly !== true) {
        const cache = sharedObservationOption.value.readCache;
        if (input.reference === undefined) {
          yield* cache.invalidateAll();
        } else {
          const syncKey = yield* resolveSyncKey(input.reference);
          if (syncKey !== null) yield* cache.invalidateTarget(threadPullRequestKeyOf(syncKey));
          else yield* cache.invalidateAll();
        }
      }
      if (input.reference !== undefined && input.filesViewedOnly !== true) {
        yield* requestSync(input.reference);
      }
    }),
    subscribeRefreshes: pullRequests.subscribeRefreshes,
    subscribeLinkedThreadRefreshes: pullRequests.subscribeLinkedThreadRefreshes,
    reviewerCandidates: withViewer("reviewerCandidates", pullRequests.reviewerCandidates),
    requestReviewers: withViewer("requestReviewers", pullRequests.requestReviewers),
    labelCandidates: withViewer("labelCandidates", pullRequests.labelCandidates),
    setLabels: withViewer("setLabels", pullRequests.setLabels),
  });
});

export const layer = Layer.effect(PullRequestMutationCoordinator, make);
