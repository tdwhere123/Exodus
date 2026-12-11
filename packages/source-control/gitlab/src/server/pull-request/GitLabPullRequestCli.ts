import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type {
  PullRequestAction,
  PullRequestActor,
  PullRequestComment,
  PullRequestCommit,
  PullRequestInvolvement,
  PullRequestLabel,
  PullRequestLabelCandidateList,
  PullRequestListFilters,
  PullRequestListState,
  PullRequestMergeCapabilities,
  PullRequestMergeMethod,
  PullRequestReaction,
  PullRequestReactionContent,
  PullRequestReferenceCandidate,
  PullRequestReferenceSigil,
  PullRequestReviewCommentDraft,
  PullRequestReviewVerdict,
  PullRequestReviewerCandidateList,
} from "@exodus/contracts/workspace";
import type {
  ProviderChangeRequestSummary,
  ProviderChangeRequestWatchFingerprint,
  ProviderFileStats,
  ProviderListCursor,
} from "@exodus/source-control-core/server/PullRequestProvider";

import * as GitLabCli from "../cli/GitLabCli.ts";
import { createGlabTransport } from "../cli/gitLabTransport.ts";
import {
  fileRevisions,
  getDiffRefs,
  getMergeRequestDiffFileContentsHandler,
  getMergeRequestDiffHandler,
  getMergeRequestFileStatsHandler,
  listCommitsHandler,
} from "./gitLabMergeRequestDiffs.ts";
import {
  GitLabBranchDeletionRefusedError,
  GitLabDiffCommitError,
  GitLabDiffCommitParentUnavailableError,
  GitLabDiffCursorError,
  GitLabDiffFileContentsUnavailableError,
  GitLabDiffRefsUnavailableError,
  GitLabMergeRequestReadError,
  GitLabMutationRefusedError,
  GitLabRevertUnavailableError,
  GitLabUnknownLabelError,
  GitLabViewerUnavailableError,
  readError,
  type GitLabDiscussionThreads,
  type GitLabMergeRequestDiffSlice,
  type GitLabMergeRequestListBatch,
  type GitLabPullRequestCliError,
} from "./gitLabMergeRequestErrors.ts";
import { referenceSearches } from "./gitLabMergeRequestFilters.ts";
import type { GitLabMergeRequestDetail } from "./gitLabMergeRequestJson.ts";
import type { GitLabMergeRequestListState } from "./gitLabMergeRequestListGraphQl.ts";
import {
  getListStatesHandler,
  getMergeRequestWatchFingerprintHandler,
  listMergeRequestStatsHandler,
  listMergeRequestsHandler,
  supportsGraphqlListHandler,
} from "./gitLabMergeRequestListing.ts";
import {
  getMergeRequestDetailHandler,
  getProjectMergeCapabilitiesHandler,
  listDiscussionsHandler,
  listLabelCandidatesHandler,
  listNotesHandler,
  listProjectLabelsHandler,
  listProjectUsersHandler,
  listReactionsHandler,
  listReviewerCandidatesHandler,
  mergeRequestDetail,
  searchProjectReferencesHandler,
  viewerUsername,
} from "./gitLabMergeRequestReads.ts";
import {
  commentOnMergeRequestHandler,
  replyToDiscussionHandler,
  runMergeRequestActionHandler,
  setDiscussionResolutionHandler,
  setLabelsHandler,
  setReactionHandler,
  setReviewerRequestHandler,
  submitReviewHandler,
  updateMergeRequestHandler,
  updateNoteHandler,
} from "./gitLabMergeRequestWrites.ts";

export {
  GitLabBranchDeletionRefusedError,
  GitLabDiffCommitError,
  GitLabDiffCommitParentUnavailableError,
  GitLabDiffCursorError,
  GitLabDiffFileContentsUnavailableError,
  GitLabDiffRefsUnavailableError,
  GitLabMergeRequestReadError,
  GitLabMutationRefusedError,
  GitLabRevertUnavailableError,
  GitLabUnknownLabelError,
  GitLabViewerUnavailableError,
  referenceSearches,
  type GitLabDiscussionThreads,
  type GitLabMergeRequestDiffSlice,
  type GitLabMergeRequestListBatch,
  type GitLabPullRequestCliError,
};

export class GitLabPullRequestCli extends Context.Service<
  GitLabPullRequestCli,
  {
    readonly getViewerUsername: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
    }) => Effect.Effect<string, GitLabPullRequestCliError>;

    readonly listMergeRequests: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly state: PullRequestListState;
      readonly involvement: PullRequestInvolvement;
      readonly viewer: string;
      readonly limit: number;
      readonly query?: string | undefined;
      readonly cursor?: ProviderListCursor | undefined;
      readonly filters?: PullRequestListFilters | undefined;
      /**
       * Read a first page through GraphQL, which narrows more filters; see `supportsGraphqlList`.
       * A cursor keeps the API that handed it out.
       */
      readonly graphql?: boolean;
    }) => Effect.Effect<GitLabMergeRequestListBatch, GitLabPullRequestCliError>;

    /** Whether this host's GraphQL list takes every filter the REST list does. */
    readonly supportsGraphqlList: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
    }) => Effect.Effect<boolean, GitLabPullRequestCliError>;

    readonly getMergeRequestDetail: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      /** `false` skips the stage and trigger job reads, as write permission checks do. */
      readonly downstreamChecks?: boolean;
      /** `false` skips a fork's maintainer edits permission read, for views that never show it. */
      readonly maintainerEdits?: boolean;
    }) => Effect.Effect<GitLabMergeRequestDetail, GitLabPullRequestCliError>;

    /** Approval and head pipeline state, read in one GraphQL request per 100 merge requests. */
    readonly getListStates: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly numbers: ReadonlyArray<number>;
    }) => Effect.Effect<
      ReadonlyMap<number, GitLabMergeRequestListState>,
      GitLabPullRequestCliError
    >;

    /** Line counts for the given merge requests; one with no answer is left out. */
    readonly listMergeRequestStats: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly changeRequests: ReadonlyArray<{
        readonly repository: string;
        readonly number: number;
      }>;
    }) => Effect.Effect<
      ReadonlyArray<{
        readonly repository: string;
        readonly number: number;
        readonly additions: number;
        readonly deletions: number;
      }>,
      GitLabPullRequestCliError
    >;

    readonly getMergeRequestFileStats: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) => Effect.Effect<ProviderFileStats, GitLabPullRequestCliError>;

    readonly getMergeRequestWatchFingerprint: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) => Effect.Effect<ProviderChangeRequestWatchFingerprint | null, GitLabPullRequestCliError>;

    readonly listNotes: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) => Effect.Effect<
      { readonly comments: ReadonlyArray<PullRequestComment>; readonly truncated: boolean },
      GitLabPullRequestCliError
    >;

    readonly listCommits: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) => Effect.Effect<ReadonlyArray<PullRequestCommit>, GitLabPullRequestCliError>;

    readonly getMergeRequestDiff: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly cursor?: string | undefined;
      readonly commit?: string | undefined;
      /** Reads one file a page withheld as too large; ignores `cursor`. */
      readonly path?: string | undefined;
    }) => Effect.Effect<GitLabMergeRequestDiffSlice, GitLabPullRequestCliError>;

    readonly getMergeRequestDiffFileContents: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly commit?: string | undefined;
      readonly changeType: "change" | "rename-pure" | "rename-changed" | "new" | "deleted";
      readonly oldPath: string;
      readonly newPath: string;
    }) => Effect.Effect<
      { readonly oldContents: string; readonly newContents: string },
      GitLabPullRequestCliError
    >;

    readonly getProjectMergeCapabilities: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
    }) => Effect.Effect<PullRequestMergeCapabilities, GitLabPullRequestCliError>;

    readonly getFileRevisions: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly paths: ReadonlyArray<string>;
    }) => Effect.Effect<ReadonlyMap<string, string>, GitLabPullRequestCliError>;

    readonly listReviewerCandidates: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly query?: string | undefined;
    }) => Effect.Effect<PullRequestReviewerCandidateList, GitLabPullRequestCliError>;

    readonly listProjectLabels: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly search?: string | undefined;
    }) => Effect.Effect<
      { readonly items: ReadonlyArray<PullRequestLabel>; readonly truncated: boolean },
      GitLabPullRequestCliError
    >;

    readonly listLabelCandidates: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) => Effect.Effect<PullRequestLabelCandidateList, GitLabPullRequestCliError>;

    readonly setLabels: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly labels: ReadonlyArray<string>;
      readonly applied: boolean;
    }) => Effect.Effect<void, GitLabPullRequestCliError>;

    readonly listProjectUsers: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly search?: string | undefined;
    }) => Effect.Effect<
      { readonly items: ReadonlyArray<PullRequestActor>; readonly truncated: boolean },
      GitLabPullRequestCliError
    >;

    readonly searchProjectReferences: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly search?: string | undefined;
      readonly sigil?: PullRequestReferenceSigil | undefined;
    }) => Effect.Effect<
      {
        readonly items: ReadonlyArray<PullRequestReferenceCandidate>;
        readonly truncated: boolean;
      },
      GitLabPullRequestCliError
    >;

    readonly setReviewerRequest: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly reviewers: ReadonlyArray<{ readonly id: string }>;
      readonly requested: boolean;
    }) => Effect.Effect<void, GitLabPullRequestCliError>;

    readonly runMergeRequestAction: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly action: PullRequestAction;
      readonly mergeMethod?: PullRequestMergeMethod;
      readonly removeAgentCreditsOnMerge?: boolean;
      /** The head the caller reviewed; a merge refuses any other. */
      readonly expectedHeadSha?: string;
    }) => Effect.Effect<ProviderChangeRequestSummary | void, GitLabPullRequestCliError>;

    readonly updateMergeRequest: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly title?: string | undefined;
      readonly description?: string | undefined;
      readonly allowCollaboration?: boolean | undefined;
    }) => Effect.Effect<void, GitLabPullRequestCliError>;

    readonly commentOnMergeRequest: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly body: string;
    }) => Effect.Effect<void, GitLabPullRequestCliError>;

    readonly updateNote: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly noteId: string;
      readonly body: string;
    }) => Effect.Effect<void, GitLabPullRequestCliError>;

    readonly listDiscussions: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) => Effect.Effect<GitLabDiscussionThreads, GitLabPullRequestCliError>;

    readonly submitReview: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly verdict: PullRequestReviewVerdict;
      readonly body: string;
      readonly comments: ReadonlyArray<PullRequestReviewCommentDraft>;
    }) => Effect.Effect<void, GitLabPullRequestCliError>;

    readonly replyToDiscussion: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly discussionId: string;
      readonly body: string;
    }) => Effect.Effect<void, GitLabPullRequestCliError>;

    readonly setDiscussionResolution: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly discussionId: string;
      readonly resolved: boolean;
    }) => Effect.Effect<void, GitLabPullRequestCliError>;

    readonly listReactions: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) => Effect.Effect<
      {
        readonly reactions: ReadonlyArray<PullRequestReaction>;
        readonly reactionsByNoteId: ReadonlyMap<string, ReadonlyArray<PullRequestReaction>>;
        readonly editedAtByNoteId: ReadonlyMap<string, string>;
        readonly botLogins: ReadonlySet<string>;
      },
      GitLabPullRequestCliError
    >;

    readonly setReaction: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly noteId?: string | undefined;
      readonly content: PullRequestReactionContent;
      readonly reacted: boolean;
    }) => Effect.Effect<void, GitLabPullRequestCliError>;
  }
>()("@exodus/source-control-gitlab/server/pull-request/GitLabPullRequestCli") {}

/** @public */
export const make = Effect.gen(function* () {
  const gitlab = yield* GitLabCli.GitLabCli;
  const transport = createGlabTransport<GitLabPullRequestCliError>({
    execute: gitlab.execute,
    mapCliError: (_operation, error) => error,
    mapDecodeError: (operation, cause, cwd) => readError(cwd, operation, cause),
  });

  const detail = (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  }) => mergeRequestDetail(transport, input);

  const viewer = (input: { readonly cwd: string; readonly host?: string | undefined }) =>
    viewerUsername(transport, input);

  const writeDeps = {
    gitlab,
    transport,
    getDiffRefs: (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) => getDiffRefs(transport, input),
    mergeRequestDetail: detail,
    viewerUsername: viewer,
  };

  return GitLabPullRequestCli.of({
    getViewerUsername: viewer,
    listMergeRequests: listMergeRequestsHandler(transport),
    supportsGraphqlList: supportsGraphqlListHandler(transport),
    getMergeRequestDetail: getMergeRequestDetailHandler(transport),
    getListStates: getListStatesHandler(transport),
    listMergeRequestStats: Effect.fn("GitLabPullRequestCli.listMergeRequestStats")((input) =>
      listMergeRequestStatsHandler(transport, input),
    ),
    getMergeRequestFileStats: getMergeRequestFileStatsHandler(transport),
    getMergeRequestWatchFingerprint: getMergeRequestWatchFingerprintHandler(transport),
    listNotes: listNotesHandler(transport),
    listReactions: listReactionsHandler(transport),
    getFileRevisions: Effect.fn("GitLabPullRequestCli.getFileRevisions")((input) =>
      fileRevisions(transport, input),
    ),
    setReaction: setReactionHandler(writeDeps),
    listCommits: listCommitsHandler(transport),
    getMergeRequestDiff: getMergeRequestDiffHandler({ gitlab, transport }),
    getMergeRequestDiffFileContents: getMergeRequestDiffFileContentsHandler({ gitlab, transport }),
    getProjectMergeCapabilities: getProjectMergeCapabilitiesHandler(transport),
    listProjectLabels: listProjectLabelsHandler(transport),
    listLabelCandidates: listLabelCandidatesHandler(transport),
    setLabels: setLabelsHandler(transport),
    listProjectUsers: listProjectUsersHandler(transport),
    searchProjectReferences: searchProjectReferencesHandler(transport),
    listReviewerCandidates: listReviewerCandidatesHandler(transport),
    setReviewerRequest: setReviewerRequestHandler(writeDeps),
    runMergeRequestAction: runMergeRequestActionHandler(writeDeps),
    updateMergeRequest: updateMergeRequestHandler(transport),
    commentOnMergeRequest: commentOnMergeRequestHandler(transport),
    updateNote: updateNoteHandler(transport),
    listDiscussions: listDiscussionsHandler(transport),
    submitReview: submitReviewHandler(writeDeps),
    replyToDiscussion: replyToDiscussionHandler(transport),
    setDiscussionResolution: setDiscussionResolutionHandler(transport),
  });
});

export const layer = Layer.effect(GitLabPullRequestCli, make);
