import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import {
  PullRequestStack,
  PullRequestDiffResult,
  PullRequestChangeBreakdown,
  PullRequestFilesViewedResult,
  PullRequestLinkedThreadsResult,
  PullRequestSummary,
  type PullRequestActor,
  type PullRequestDetail,
  type PullRequestDiffInput,
  type PullRequestRef,
  type VcsStatusResult,
} from "@exodus/contracts/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { persistPullRequestStats } from "./pullRequestStatsPersistence.ts";
import { persistQuery } from "../../../../transport/rpc/queryPersistence.ts";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentQueryAtomFamily,
  type QueryAnswerHandler,
} from "../../../../transport/rpc/runtime.ts";
import { pullRequestReference } from "./pullRequestMutationPreparation.ts";
import { createPullRequestRouter } from "./pullRequestRouting.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import type { EnvironmentRegistry } from "../../../../host/connection/supervisor/registry.ts";
import { isStalePullRequestReply } from "../core/pullRequestReply.ts";
import {
  createPullRequestRefreshAtomFamily,
  createChecks,
  type PullRequestAnswerHandlers,
  createQuerySession,
  createDetails,
  createPreviews,
  createReviewQueries,
} from "./pullRequestQueries.ts";
import {
  actionPatchedQuery,
  LINKED_PULL_REQUEST_IDLE_TTL_MS,
  samePullRequest,
  withEdit,
  patchListWithReply,
  editPullRequestListEntries,
  actionEdit,
  updateEdit,
  updateCached,
} from "./pullRequestEdits.ts";

export {
  EnvironmentHttpConnectionNotReadyError,
  type PullRequestPendingEdit,
  pullRequestPendingEditsAtom,
  pullRequestPendingEditsFor,
  pullRequestHostAnswer,
  applyPullRequestSummaryEdits,
  patchPullRequestListEntries,
  editHeldPullRequestListEntries,
  heldPullRequestListEntriesAtom,
} from "./pullRequestEdits.ts";

export { type PullRequestAnswerHandlers } from "./pullRequestQueries.ts";

export function createLinkedPullRequestSummaryAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  refreshes = createPullRequestRefreshAtomFamily(runtime),
  onAnswer?: QueryAnswerHandler<PullRequestRef, PullRequestSummary>,
) {
  const routedRequest = createPullRequestRouter();
  const label = "environment-data:pull-requests:linked-summary";
  const persistence = persistQuery(PullRequestSummary);
  return actionPatchedQuery(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label,
      persistence,
      tag: WS_METHODS.pullRequestsSummary,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSummary, input),
      staleTimeMs: 60_000,
      refreshIntervalMs: 60_000,
      idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
      refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
      isFinal: (summary) => summary.state === "merged",
      ...(onAnswer === undefined ? {} : { onAnswer }),
    }),
    {
      label,
      persistence,
      onAnswer,
      idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
      concerns: samePullRequest,
      // A routed action replies with the destination's project and repository names.
      patch: (_input, value, _reference, reply) =>
        isStalePullRequestReply(value, reply)
          ? value
          : {
              ...value,
              ...reply,
              projectId: value.projectId,
              repository: value.repository,
              number: value.number,
              ...(value.observedAt === undefined ? {} : { observedAt: value.observedAt }),
            },
      edit: (_input, value, edits) =>
        edits.reduce(
          (current, edit) =>
            withEdit(current, edit, ["state", "isDraft", "autoMergeEnabled", "title"]),
          value,
        ),
    },
  );
}

/** Lets a client record what each answer says where it lands, rather than watching the data. */

export function createPullRequestStackAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  refreshes = createPullRequestRefreshAtomFamily(runtime),
) {
  const routedRequest = createPullRequestRouter();
  const hostAnswers = Atom.family((_key: string) =>
    Atom.make(false).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  const answeredKey = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestRef;
  }) => JSON.stringify([target.environmentId, target.input]);
  const stack = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pull-requests:stack",
    // A saved answer paints at once; `answered` stays false until the host answers.
    persistence: persistQuery(Schema.NullOr(PullRequestStack)),
    tag: WS_METHODS.pullRequestsStack,
    execute: (input) => routedRequest(WS_METHODS.pullRequestsStack, input),
    staleTimeMs: 60_000,
    idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
    refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
    onAnswer: (target, _value, registry) =>
      Effect.sync(() => registry.set(hostAnswers(answeredKey(target)), true)),
  });
  /** Whether this session has the host's own answer, which is what merging one layer alone needs. */
  const answered = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestRef;
  }) => hostAnswers(answeredKey(target));
  return Object.assign(stack, { answered });
}

export function pullRequestDetailToVcsStatus(
  detail: PullRequestDetail | PullRequestSummary,
): NonNullable<VcsStatusResult["pr"]> {
  return {
    number: detail.number,
    title: detail.title,
    url: detail.url,
    baseRef: detail.baseBranch,
    headRef: detail.headBranch,
    state: detail.state,
    ...(detail.isDraft === true ? { isDraft: true } : {}),
    updatedAt: detail.updatedAt,
  };
}

function createListQueries<R, E>(ctx: ReturnType<typeof createChecks<R, E>>) {
  const {
    runtime,
    onAnswer,
    refreshes,
    linkedThreadsRefreshes,
    activity,
    detail,
    detailReadVersion,
    preview,
    previewCard,
    checks,
    listLabel,
    listPersistence,
  } = ctx;
  return {
    refreshes,
    linkedThreads: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:linked-threads",
      persistence: persistQuery(PullRequestLinkedThreadsResult),
      tag: WS_METHODS.pullRequestsLinkedThreads,
      staleTimeMs: 0,
      refreshTrigger: ({ environmentId }) => linkedThreadsRefreshes(environmentId),
    }),
    // For callers that open a thread from the answer: a persisted one reads as final before
    // the connection is known, and a kept one can predate the thread.
    linkedThreadsUncached: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:linked-threads-uncached",
      tag: WS_METHODS.pullRequestsLinkedThreads,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    list: actionPatchedQuery(
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: listLabel,
        persistence: listPersistence,
        tag: WS_METHODS.pullRequestsList,
        staleTimeMs: 30_000,
        refreshTrigger: ({ environmentId, input }) =>
          input.cursors === undefined ? refreshes({ environmentId, input: {} }) : undefined,
        ...(onAnswer.list === undefined ? {} : { onAnswer: onAnswer.list }),
      }),
      {
        label: listLabel,
        persistence: listPersistence,
        onAnswer: onAnswer.list,
        // Rows carry no account scope, so a reply read through another account leaves them alone.
        concerns: (input, reference) =>
          reference.expectedAccountId === undefined &&
          (input.projectId === undefined || input.projectId === reference.projectId) &&
          (input.projectIds === undefined || input.projectIds.includes(reference.projectId)) &&
          (input.host === undefined ||
            reference.host === undefined ||
            input.host.toLowerCase() === reference.host.toLowerCase()),
        refreshedByServer: (input) => input.cursors === undefined,
        patch: patchListWithReply,
        edit: (input, value, edits, pending) => {
          const entries = editPullRequestListEntries(input, value.entries, edits, pending);
          return entries === value.entries ? value : { ...value, entries };
        },
      },
    ),
    /**
     * Its own query because the listing is quicker without them — measured over twelve
     * repositories, ~4.0s against ~7.1s — so the rows arrive first and their stats a moment
     * later.
     */
    listStats: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:list-stats",
      persistence: persistPullRequestStats(),
      tag: WS_METHODS.pullRequestsListStats,
      staleTimeMs: 60_000,
      refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
      ...(onAnswer.listStats === undefined ? {} : { onAnswer: onAnswer.listStats }),
    }),
    filterOptions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:filter-options",
      tag: WS_METHODS.pullRequestsFilterOptions,
      staleTimeMs: 5 * 60_000,
    }),
    detail,
    detailReadVersion,
    preview,
    previewCard,
    checks,
    activity,
  };
}

function createDiffQueries<R, E>(ctx: ReturnType<typeof createChecks<R, E>>) {
  const { runtime, onAnswer, refreshes, commandScheduler, routedRequest, loadDiff } = ctx;
  return {
    threadComments: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:thread-comments",
      tag: WS_METHODS.pullRequestsThreadComments,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsThreadComments, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            pullRequestReference(input),
            input.threadId,
            input.cursor,
          ]),
      },
    }),
    diff: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:diff",
      persistence: persistQuery(PullRequestDiffResult),
      staleTimeMs: 60_000,
      // A guide tied to a commit must not reuse another push's cached pages.
      execute: ({
        cacheHeadSha: _cacheHeadSha,
        ...input
      }: PullRequestDiffInput & {
        readonly cacheHeadSha?: string;
      }) => loadDiff(input),
    }),
    diffFileContents: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:diff-file-contents",
      tag: WS_METHODS.pullRequestsDiffFileContents,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsDiffFileContents, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            input.projectId,
            input.host?.toLowerCase() ?? null,
            input.repository,
            input.number,
            input.commit ?? null,
            input.changeType,
            input.oldPath,
            input.newPath,
          ]),
      },
    }),
    filesViewed: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:files-viewed",
      ...(onAnswer.filesViewed === undefined ? {} : { onAnswer: onAnswer.filesViewed }),
      persistence: persistQuery(PullRequestFilesViewedResult),
      tag: WS_METHODS.pullRequestsFilesViewed,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsFilesViewed, input),
      staleTimeMs: 15_000,
    }),
    changeBreakdown: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:change-breakdown",
      persistence: persistQuery(PullRequestChangeBreakdown),
      tag: WS_METHODS.pullRequestsChangeBreakdown,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsChangeBreakdown, input),
      staleTimeMs: 60_000,
      refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
    }),
    /**
     * One write in flight per change request: the host applies these in order, and a reader
     * ticking down a file list faster than the round trip would otherwise race their own presses.
     */
    setFilesViewed: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-files-viewed",
      tag: WS_METHODS.pullRequestsSetFilesViewed,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetFilesViewed, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.projectId, input.repository, input.number]),
      },
    }),
  };
}

function createReviewCommands<R, E>(ctx: ReturnType<typeof createChecks<R, E>>) {
  const {
    runtime,
    presentEdit,
    commandScheduler,
    routedRequest,
    serialPerEnvironment,
    activity,
    reviewerCandidates,
    reviewerSearch,
    runAction,
    submitReview,
    readsInFlight,
    applyActionReply,
    acceptEdit,
  } = ctx;
  return {
    runAction: presentEdit(
      createEnvironmentRpcCommand(runtime, {
        tag: WS_METHODS.pullRequestsRunAction,
        label: "environment-data:pull-requests:run-action",
        // Preparation belongs to the write's lane. Refreshable queries would restart it after
        // every preceding action, and preparing outside the lane could reorder the clicks.
        execute: runAction,
        onStart: (_target, registry) => readsInFlight(registry),
        // Loaded readers show the reply, or re-read when the host's reply lacked the pull request.
        onSuccess: ({ environmentId, input }, registry, reply, readsBeforeSend) =>
          applyActionReply(
            registry,
            environmentId,
            pullRequestReference(input),
            reply,
            readsBeforeSend ?? new Set(),
          ).pipe(
            // The re-read a bare reply starts would otherwise show the old state until it answers.
            Effect.andThen(
              reply === undefined
                ? acceptEdit(registry, environmentId, actionEdit(input), true)
                : Effect.void,
            ),
          ),
        scheduler: commandScheduler,
        concurrency: serialPerEnvironment,
      }),
      (_registry, { input }) => actionEdit(input),
    ),
    update: presentEdit(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:pull-requests:update",
        tag: WS_METHODS.pullRequestsUpdate,
        execute: (input) => routedRequest(WS_METHODS.pullRequestsUpdate, input),
        onSuccess: (target, registry) =>
          acceptEdit(registry, target.environmentId, updateEdit(target.input)),
        scheduler: commandScheduler,
        concurrency: serialPerEnvironment,
      }),
      (_registry, { input }) => updateEdit(input),
    ),
    comment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:comment",
      tag: WS_METHODS.pullRequestsComment,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsComment, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    updateComment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:update-comment",
      tag: WS_METHODS.pullRequestsUpdateComment,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsUpdateComment, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input: { projectId, host, repository, number } }, registry) =>
        Effect.sync(() =>
          registry.refresh(
            activity({
              environmentId,
              input: { projectId, ...(host === undefined ? {} : { host }), repository, number },
            }),
          ),
        ),
    }),
    submitReview: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:submit-review",
      tag: WS_METHODS.pullRequestsSubmitReview,
      execute: submitReview,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    replyToThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:reply-to-thread",
      tag: WS_METHODS.pullRequestsReplyToThread,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsReplyToThread, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    reviewerCandidates,
    /** The host's search for reviewers past the first page, keyed by what was typed. */
    reviewerSearch,
  };
}

function createReviewerCommands<R, E>(ctx: ReturnType<typeof createChecks<R, E>>) {
  const {
    runtime,
    commandScheduler,
    routedRequest,
    serialPerEnvironment,
    activity,
    loadedDetails,
    reviewerCandidates,
  } = ctx;
  return {
    requestReviewers: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:request-reviewers",
      tag: WS_METHODS.pullRequestsRequestReviewers,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsRequestReviewers, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: (target, registry) =>
        Effect.sync(() => {
          const { reviewers, requested } = target.input;
          const candidatesAtom = reviewerCandidates(target);
          const candidates = AsyncResult.getOrElse(registry.get(candidatesAtom), () => null);
          const selected =
            candidates?.candidates.filter((candidate) =>
              reviewers.some(
                (reviewer) => reviewer.id === candidate.id && reviewer.kind === candidate.kind,
              ),
            ) ?? [];
          const missingIdentities = selected.length < reviewers.length;
          // Somebody found only by the host's search is not in the loaded list yet; the host
          // puts requested reviewers first, so reading it again brings them in.
          updateCached(
            registry,
            candidatesAtom,
            (value) => ({
              ...value,
              candidates: value.candidates.map((candidate) =>
                selected.includes(candidate) ? { ...candidate, isRequested: requested } : candidate,
              ),
            }),
            missingIdentities,
          );
          const selectedLogins = new Set(
            selected.map((candidate) => candidate.login.toLowerCase()),
          );
          const updateReviewers = (
            actors: ReadonlyArray<PullRequestActor>,
            keep = (_actor: PullRequestActor) => false,
          ) =>
            requested
              ? [
                  ...actors,
                  ...selected
                    .filter(
                      (candidate) =>
                        !actors.some(
                          (actor) => actor.login.toLowerCase() === candidate.login.toLowerCase(),
                        ),
                    )
                    .map(({ login, name, avatarUrl }) => ({ login, name, avatarUrl })),
                ]
              : actors.filter(
                  (actor) => !selectedLogins.has(actor.login.toLowerCase()) || keep(actor),
                );
          for (const atom of loadedDetails(registry, target)) {
            updateCached(
              registry,
              atom,
              (value) => ({
                ...value,
                reviewers: updateReviewers(value.reviewers),
              }),
              missingIdentities,
            );
          }
          updateCached(
            registry,
            activity(target),
            (value) => ({
              ...value,
              reviewers:
                value.reviewers === undefined
                  ? undefined
                  : updateReviewers(value.reviewers, (actor) =>
                      value.comments.some(
                        (comment) =>
                          (comment.kind === "review" || comment.kind === "review-comment") &&
                          comment.author?.login.toLowerCase() === actor.login.toLowerCase(),
                      ),
                    ),
            }),
            missingIdentities,
          );
        }),
    }),
  };
}

function createEditCommands<R, E>(ctx: ReturnType<typeof createChecks<R, E>>) {
  const {
    runtime,
    presentEdit,
    commandScheduler,
    routedRequest,
    serialPerEnvironment,
    preview,
    previewCard,
    labelCandidates,
    labelEdit,
    reviewGuide,
    acceptEdit,
  } = ctx;
  return {
    reviewGuide,
    generateReviewGuide: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:generate-review-guide",
      tag: WS_METHODS.pullRequestsGenerateReviewGuide,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsGenerateReviewGuide, input),
      onSuccess: (target, registry, result) =>
        Effect.sync(() => {
          updateCached(registry, reviewGuide(target), () => result, true);
        }),
    }),
    labelCandidates,
    setLabels: presentEdit(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:pull-requests:set-labels",
        tag: WS_METHODS.pullRequestsSetLabels,
        execute: (input) => routedRequest(WS_METHODS.pullRequestsSetLabels, input),
        scheduler: commandScheduler,
        concurrency: serialPerEnvironment,
        onSuccess: (target, registry) =>
          acceptEdit(registry, target.environmentId, labelEdit(registry, target)),
      }),
      labelEdit,
    ),
    setThreadResolution: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-thread-resolution",
      tag: WS_METHODS.pullRequestsSetThreadResolution,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetThreadResolution, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    setReaction: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-reaction",
      tag: WS_METHODS.pullRequestsSetReaction,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetReaction, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    /**
     * A separate request rather than a flag on a read, so only a person's refresh spends
     * host requests while every silent re-read shares the cache.
     */
    invalidate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:invalidate",
      tag: WS_METHODS.pullRequestsInvalidate,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsInvalidate, input),
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => {
          if (input.reference !== undefined) {
            registry.refresh(preview({ environmentId, input: input.reference }));
            registry.refresh(previewCard({ environmentId, input: input.reference }));
          }
        }),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
  };
}

export function createPullRequestEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry | PullRequestDiffLoader.PullRequestDiffLoader | R,
    E
  >,
  onAnswer: PullRequestAnswerHandlers = {},
  { showPendingEdits = true }: { readonly showPendingEdits?: boolean } = {},
) {
  const querySessionContext = createQuerySession(runtime, onAnswer, { showPendingEdits });
  const detailsContext = createDetails(querySessionContext);
  const previewsContext = createPreviews(detailsContext);
  const reviewQueriesContext = createReviewQueries(previewsContext);
  const checksContext = createChecks(reviewQueriesContext);
  return {
    ...createListQueries(checksContext),
    ...createDiffQueries(checksContext),
    ...createReviewCommands(checksContext),
    ...createReviewerCommands(checksContext),
    ...createEditCommands(checksContext),
  };
}
