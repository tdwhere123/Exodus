/**
 * Shared Effect Schemas and GraphQL mutations for GitHub pull requests and reactions.
 */
import * as Schema from "effect/Schema";
import {
  defineGraphQlMutation,
  defineAliasedOperation,
  otherTypename,
} from "../api/gitHubGraphQlClient.ts";

export const ReactionContent = Schema.Literals([
  "THUMBS_UP",
  "THUMBS_DOWN",
  "LAUGH",
  "HOORAY",
  "CONFUSED",
  "HEART",
  "ROCKET",
  "EYES",
]);
export type ReactionContent = typeof ReactionContent.Type;

export type PullRequestStateGql = "OPEN" | "CLOSED" | "MERGED";
export type PullRequestMergeMethodGql = "MERGE" | "SQUASH" | "REBASE";
export type PullRequestBranchUpdateMethodGql = "MERGE" | "REBASE";

export const PageInfoSchema = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: Schema.NullOr(Schema.String),
});

export const HasNextPageOnlySchema = Schema.Struct({
  hasNextPage: Schema.Boolean,
});

export const PreviousPageInfoSchema = Schema.Struct({
  hasPreviousPage: Schema.Boolean,
  startCursor: Schema.NullOr(Schema.String),
});

export const ActorSchema = Schema.Struct({
  __typename: Schema.optionalKey(Schema.String),
  login: Schema.String,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  avatarUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const LoginNameAvatarSchema = Schema.Struct({
  login: Schema.String,
  name: Schema.NullOr(Schema.String),
  avatarUrl: Schema.String,
});

export const ReactionGroupSchema = Schema.Struct({
  content: Schema.String,
  viewerHasReacted: Schema.Boolean,
  reactors: Schema.Struct({
    totalCount: Schema.Number,
    nodes: Schema.NullOr(
      Schema.Array(
        Schema.NullOr(
          Schema.Struct({
            __typename: Schema.optionalKey(Schema.String),
            login: Schema.optionalKey(Schema.String),
          }),
        ),
      ),
    ),
  }),
});
export type ReactionGroup = typeof ReactionGroupSchema.Type;

export const PullRequestStackFieldsSchema = {
  stack: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        number: Schema.Number,
        size: Schema.Number,
        baseRefName: Schema.String,
      }),
    ),
  ),
  stackEntry: Schema.optionalKey(Schema.NullOr(Schema.Struct({ position: Schema.Number }))),
};

export const LatestReviewsSchema = Schema.Struct({
  nodes: Schema.NullOr(
    Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          state: Schema.String,
          isMinimized: Schema.Boolean,
          author: Schema.NullOr(ActorSchema),
        }),
      ),
    ),
  ),
});

export const RequestedReviewerSchema = Schema.Struct({
  __typename: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  avatarUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  slug: Schema.optionalKey(Schema.String),
  combinedSlug: Schema.optionalKey(Schema.String),
  teamName: Schema.optionalKey(Schema.String),
  teamAvatarUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const CheckStatusContextSchema = Schema.Struct({
  __typename: Schema.Literal("StatusContext"),
  context: Schema.String,
  state: Schema.String,
  targetUrl: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  description: Schema.NullOr(Schema.String),
  isRequired: Schema.optionalKey(Schema.Boolean),
});

export const CheckRunSchema = Schema.Struct({
  __typename: Schema.Literal("CheckRun"),
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  detailsUrl: Schema.NullOr(Schema.String),
  isRequired: Schema.optionalKey(Schema.Boolean),
  checkSuite: Schema.Struct({
    workflowRun: Schema.NullOr(
      Schema.Struct({
        event: Schema.String,
        runNumber: Schema.Number,
        workflow: Schema.Struct({
          id: Schema.String,
          name: Schema.String,
        }),
      }),
    ),
  }),
});

export const CheckContextSchema = Schema.Union([
  CheckStatusContextSchema,
  CheckRunSchema,
  Schema.Struct({ __typename: otherTypename("StatusContext", "CheckRun") }),
]);
export type CheckContext = typeof CheckContextSchema.Type;

export const ThreadCommentSchema = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(ActorSchema),
  body: Schema.String,
  createdAt: Schema.String,
  lastEditedAt: Schema.NullOr(Schema.String),
  url: Schema.String,
  isMinimized: Schema.Boolean,
  pullRequestReview: Schema.NullOr(Schema.Struct({ url: Schema.String })),
  reactionGroups: Schema.NullOr(Schema.Array(ReactionGroupSchema)),
});
export type ThreadComment = typeof ThreadCommentSchema.Type;

export const ReviewThreadNodeSchema = Schema.Struct({
  id: Schema.String,
  isResolved: Schema.Boolean,
  isOutdated: Schema.Boolean,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  diffSide: Schema.String,
  comments: Schema.Struct({
    totalCount: Schema.Number,
    pageInfo: PageInfoSchema,
    nodes: Schema.NullOr(Schema.Array(Schema.NullOr(ThreadCommentSchema))),
  }),
});

export const ReviewThreadPageSchema = Schema.Struct({
  totalCount: Schema.Number,
  pageInfo: PageInfoSchema,
  nodes: Schema.NullOr(Schema.Array(Schema.NullOr(ReviewThreadNodeSchema))),
});
export type ReviewThreadPage = typeof ReviewThreadPageSchema.Type;

export const PullRequestActionSummarySchema = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  updatedAt: Schema.String,
  mergedAt: Schema.NullOr(Schema.String),
  closedAt: Schema.NullOr(Schema.String),
  headRefOid: Schema.String,
  author: Schema.NullOr(ActorSchema),
  autoMergeRequest: Schema.NullOr(Schema.Struct({ mergeMethod: Schema.String })),
});
export type PullRequestActionSummary = typeof PullRequestActionSummarySchema.Type;

const ActionSummaryPayloadSchema = Schema.NullOr(
  Schema.Struct({ pullRequest: Schema.NullOr(PullRequestActionSummarySchema) }),
);
const ClientMutationPayloadSchema = Schema.NullOr(
  Schema.Struct({ clientMutationId: Schema.optional(Schema.NullOr(Schema.String)) }),
);
const ReactionPayloadSchema = Schema.NullOr(
  Schema.Struct({ reaction: Schema.NullOr(Schema.Struct({ content: ReactionContent })) }),
);
const ThreadResolvedPayloadSchema = Schema.NullOr(
  Schema.Struct({ thread: Schema.NullOr(Schema.Struct({ isResolved: Schema.Boolean })) }),
);

const ACTION_SUMMARY_FIELDS =
  "number title url headRefName baseRefName state isDraft updatedAt mergedAt closedAt headRefOid author{__typename login avatarUrl...on User{name}}autoMergeRequest{mergeMethod}";

export const FRAG_REACTIONS =
  "reactionGroups{content viewerHasReacted reactors(first:10){totalCount nodes{__typename...on User{login}...on Bot{login}...on Organization{login}...on Mannequin{login}}}}";

export const FRAG_THREAD_COMMENT = `id author{__typename login avatarUrl}body createdAt lastEditedAt url isMinimized pullRequestReview{url}${FRAG_REACTIONS}`;

export const FRAG_REVIEW_THREAD_PAGE = `totalCount pageInfo{hasNextPage endCursor}nodes{id isResolved isOutdated path line diffSide comments(first:10){totalCount pageInfo{hasNextPage endCursor}nodes{...ThreadComment}}}`;

export const AddReviewThreadReply = defineGraphQlMutation<{
  readonly threadId: string;
  readonly body: string;
}>()({
  operationName: "AddReviewThreadReply",
  document:
    "mutation AddReviewThreadReply($threadId:ID! $body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$threadId body:$body}){comment{id}}}",
  schema: Schema.Struct({
    addPullRequestReviewThreadReply: Schema.NullOr(
      Schema.Struct({ comment: Schema.NullOr(Schema.Struct({ id: Schema.String })) }),
    ),
  }),
});

export const AddReaction = defineGraphQlMutation<{
  readonly subjectId: string;
  readonly content: ReactionContent;
}>()({
  operationName: "AddReaction",
  document:
    "mutation AddReaction($subjectId:ID! $content:ReactionContent!){addReaction(input:{subjectId:$subjectId content:$content}){reaction{content}}}",
  schema: Schema.Struct({ addReaction: ReactionPayloadSchema }),
});

export const RemoveReaction = defineGraphQlMutation<{
  readonly subjectId: string;
  readonly content: ReactionContent;
}>()({
  operationName: "RemoveReaction",
  document:
    "mutation RemoveReaction($subjectId:ID! $content:ReactionContent!){removeReaction(input:{subjectId:$subjectId content:$content}){reaction{content}}}",
  schema: Schema.Struct({ removeReaction: ReactionPayloadSchema }),
});

export const ResolveReviewThread = defineGraphQlMutation<{ readonly threadId: string }>()({
  operationName: "ResolveReviewThread",
  document:
    "mutation ResolveReviewThread($threadId:ID!){resolveReviewThread(input:{threadId:$threadId}){thread{isResolved}}}",
  schema: Schema.Struct({ resolveReviewThread: ThreadResolvedPayloadSchema }),
});

export const UnresolveReviewThread = defineGraphQlMutation<{ readonly threadId: string }>()({
  operationName: "UnresolveReviewThread",
  document:
    "mutation UnresolveReviewThread($threadId:ID!){unresolveReviewThread(input:{threadId:$threadId}){thread{isResolved}}}",
  schema: Schema.Struct({ unresolveReviewThread: ThreadResolvedPayloadSchema }),
});

export const UpdatePullRequest = defineGraphQlMutation<{
  readonly pullRequestId: string;
  readonly title?: string | null | undefined;
  readonly body?: string | null | undefined;
  readonly maintainerCanModify?: boolean | null | undefined;
}>()({
  operationName: "UpdatePullRequest",
  document:
    "mutation UpdatePullRequest($pullRequestId:ID! $title:String $body:String $maintainerCanModify:Boolean){updatePullRequest(input:{pullRequestId:$pullRequestId title:$title body:$body maintainerCanModify:$maintainerCanModify}){pullRequest{id}}}",
  schema: Schema.Struct({
    updatePullRequest: Schema.NullOr(
      Schema.Struct({ pullRequest: Schema.NullOr(Schema.Struct({ id: Schema.String })) }),
    ),
  }),
});

export const RevertPullRequest = defineGraphQlMutation<{ readonly pullRequestId: string }>()({
  operationName: "RevertPullRequest",
  document:
    "mutation RevertPullRequest($pullRequestId:ID!){revertPullRequest(input:{pullRequestId:$pullRequestId}){revertPullRequest{id}}}",
  schema: Schema.Struct({
    revertPullRequest: Schema.NullOr(
      Schema.Struct({ revertPullRequest: Schema.NullOr(Schema.Struct({ id: Schema.String })) }),
    ),
  }),
});

export const UpdateIssueComment = defineGraphQlMutation<{
  readonly commentId: string;
  readonly body: string;
}>()({
  operationName: "UpdateIssueComment",
  document:
    "mutation UpdateIssueComment($commentId:ID! $body:String!){updateIssueComment(input:{id:$commentId body:$body}){issueComment{id}}}",
  schema: Schema.Struct({
    updateIssueComment: Schema.NullOr(
      Schema.Struct({ issueComment: Schema.NullOr(Schema.Struct({ id: Schema.String })) }),
    ),
  }),
});

export const UpdateReviewComment = defineGraphQlMutation<{
  readonly commentId: string;
  readonly body: string;
}>()({
  operationName: "UpdateReviewComment",
  document:
    "mutation UpdateReviewComment($commentId:ID! $body:String!){updatePullRequestReviewComment(input:{pullRequestReviewCommentId:$commentId body:$body}){pullRequestReviewComment{id}}}",
  schema: Schema.Struct({
    updatePullRequestReviewComment: Schema.NullOr(
      Schema.Struct({
        pullRequestReviewComment: Schema.NullOr(Schema.Struct({ id: Schema.String })),
      }),
    ),
  }),
});

export const SetFileViewed = defineAliasedOperation<{
  readonly pullRequestId: string;
  readonly path: string;
  readonly viewed: boolean;
}>()({
  kind: "mutation",
  operationName: "SetFileViewed",
  document:
    "mutation SetFileViewed($pullRequestId:ID! $path:String! $viewed:Boolean!){markFileAsViewed(input:{pullRequestId:$pullRequestId path:$path})@include(if:$viewed){clientMutationId}unmarkFileAsViewed(input:{pullRequestId:$pullRequestId path:$path})@skip(if:$viewed){clientMutationId}}",
  rootField: "markFileAsViewed",
  rootFields: ["markFileAsViewed", "unmarkFileAsViewed"],
  variableTypes: { pullRequestId: "ID!", path: "String!", viewed: "Boolean!" },
  renderSelection: (v, alias) =>
    `${alias("markFileAsViewed")}:markFileAsViewed(input:{pullRequestId:${v("pullRequestId")} path:${v("path")}})@include(if:${v("viewed")}){clientMutationId} ${alias("unmarkFileAsViewed")}:unmarkFileAsViewed(input:{pullRequestId:${v("pullRequestId")} path:${v("path")}})@skip(if:${v("viewed")}){clientMutationId}`,
  schema: Schema.Struct({
    markFileAsViewed: Schema.optional(ClientMutationPayloadSchema),
    unmarkFileAsViewed: Schema.optional(ClientMutationPayloadSchema),
  }),
  allowEmptyData: true,
});

export interface MergePullRequestInputGql {
  readonly pullRequestId: string;
  readonly mergeMethod?: PullRequestMergeMethodGql | undefined;
  readonly expectedHeadOid?: string | undefined;
  readonly commitHeadline?: string | undefined;
  readonly commitBody?: string | undefined;
  readonly authorEmail?: string | undefined;
}

export interface EnablePullRequestAutoMergeInputGql {
  readonly pullRequestId: string;
  readonly mergeMethod?: PullRequestMergeMethodGql | undefined;
  readonly expectedHeadOid?: string | undefined;
  readonly commitHeadline?: string | undefined;
  readonly commitBody?: string | undefined;
  readonly authorEmail?: string | undefined;
}

export const MergePullRequest = defineGraphQlMutation<{
  readonly input: MergePullRequestInputGql;
}>()({
  operationName: "MergePullRequest",
  document: `mutation MergePullRequest($input:MergePullRequestInput!){mergePullRequest(input:$input){pullRequest{${ACTION_SUMMARY_FIELDS}}}}`,
  schema: Schema.Struct({ mergePullRequest: ActionSummaryPayloadSchema }),
});

export const EnablePullRequestAutoMerge = defineGraphQlMutation<{
  readonly input: EnablePullRequestAutoMergeInputGql;
}>()({
  operationName: "EnablePullRequestAutoMerge",
  document: `mutation EnablePullRequestAutoMerge($input:EnablePullRequestAutoMergeInput!){enablePullRequestAutoMerge(input:$input){pullRequest{${ACTION_SUMMARY_FIELDS}}}}`,
  schema: Schema.Struct({ enablePullRequestAutoMerge: ActionSummaryPayloadSchema }),
});

export const DisablePullRequestAutoMerge = defineGraphQlMutation<{
  readonly pullRequestId: string;
}>()({
  operationName: "DisablePullRequestAutoMerge",
  document: `mutation DisablePullRequestAutoMerge($pullRequestId:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$pullRequestId}){pullRequest{${ACTION_SUMMARY_FIELDS}}}}`,
  schema: Schema.Struct({ disablePullRequestAutoMerge: ActionSummaryPayloadSchema }),
});

export const UpdatePullRequestBranch = defineGraphQlMutation<{
  readonly pullRequestId: string;
  readonly expectedHeadOid: string;
  readonly updateMethod: PullRequestBranchUpdateMethodGql;
}>()({
  operationName: "UpdatePullRequestBranch",
  document: `mutation UpdatePullRequestBranch($pullRequestId:ID! $expectedHeadOid:GitObjectID! $updateMethod:PullRequestBranchUpdateMethod!){updatePullRequestBranch(input:{pullRequestId:$pullRequestId expectedHeadOid:$expectedHeadOid updateMethod:$updateMethod}){pullRequest{${ACTION_SUMMARY_FIELDS}}}}`,
  schema: Schema.Struct({ updatePullRequestBranch: ActionSummaryPayloadSchema }),
});

export const MarkPullRequestReadyForReview = defineGraphQlMutation<{
  readonly pullRequestId: string;
}>()({
  operationName: "MarkPullRequestReadyForReview",
  document: `mutation MarkPullRequestReadyForReview($pullRequestId:ID!){markPullRequestReadyForReview(input:{pullRequestId:$pullRequestId}){pullRequest{${ACTION_SUMMARY_FIELDS}}}}`,
  schema: Schema.Struct({ markPullRequestReadyForReview: ActionSummaryPayloadSchema }),
});

export const ConvertPullRequestToDraft = defineGraphQlMutation<{
  readonly pullRequestId: string;
}>()({
  operationName: "ConvertPullRequestToDraft",
  document: `mutation ConvertPullRequestToDraft($pullRequestId:ID!){convertPullRequestToDraft(input:{pullRequestId:$pullRequestId}){pullRequest{${ACTION_SUMMARY_FIELDS}}}}`,
  schema: Schema.Struct({ convertPullRequestToDraft: ActionSummaryPayloadSchema }),
});

export const ClosePullRequest = defineGraphQlMutation<{ readonly pullRequestId: string }>()({
  operationName: "ClosePullRequest",
  document: `mutation ClosePullRequest($pullRequestId:ID!){closePullRequest(input:{pullRequestId:$pullRequestId}){pullRequest{${ACTION_SUMMARY_FIELDS}}}}`,
  schema: Schema.Struct({ closePullRequest: ActionSummaryPayloadSchema }),
});

export const ReopenPullRequest = defineGraphQlMutation<{ readonly pullRequestId: string }>()({
  operationName: "ReopenPullRequest",
  document: `mutation ReopenPullRequest($pullRequestId:ID!){reopenPullRequest(input:{pullRequestId:$pullRequestId}){pullRequest{${ACTION_SUMMARY_FIELDS}}}}`,
  schema: Schema.Struct({ reopenPullRequest: ActionSummaryPayloadSchema }),
});

export const AddComment = defineGraphQlMutation<{
  readonly subjectId: string;
  readonly body: string;
}>()({
  operationName: "AddComment",
  document:
    "mutation AddComment($subjectId:ID! $body:String!){addComment(input:{subjectId:$subjectId body:$body}){clientMutationId}}",
  schema: Schema.Struct({ addComment: ClientMutationPayloadSchema }),
});

export interface UpdateRefsInputGql {
  readonly repositoryId: string;
  readonly refUpdates: ReadonlyArray<{
    readonly name: string;
    readonly beforeOid?: string | null | undefined;
    readonly afterOid: string;
    readonly force?: boolean | undefined;
  }>;
}

export const DeletePullRequestBranch = defineGraphQlMutation<{
  readonly input: UpdateRefsInputGql;
}>()({
  operationName: "DeletePullRequestBranch",
  document:
    "mutation DeletePullRequestBranch($input:UpdateRefsInput!){updateRefs(input:$input){clientMutationId}}",
  schema: Schema.Struct({ updateRefs: ClientMutationPayloadSchema }),
});

export const decodeActionsJob = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ run_id: Schema.Number })),
);
export const decodeRunJobs = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      total_count: Schema.Number,
      jobs: Schema.Array(
        Schema.Struct({ id: Schema.Number, conclusion: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
);
export const decodeCheckRun = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      conclusion: Schema.optional(Schema.NullOr(Schema.String)),
      output: Schema.optional(
        Schema.Struct({
          title: Schema.optional(Schema.NullOr(Schema.String)),
          summary: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    }),
  ),
);
export const decodeCheckRunAnnotations = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        annotation_level: Schema.optional(Schema.NullOr(Schema.String)),
        message: Schema.String,
      }),
    ),
  ),
);
export const decodeRevisionRefs = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      sha: Schema.optional(Schema.String),
      parents: Schema.optional(Schema.Array(Schema.Struct({ sha: Schema.String }))),
      base: Schema.optional(Schema.Struct({ sha: Schema.String })),
      head: Schema.optional(Schema.Struct({ sha: Schema.String })),
    }),
  ),
);
export const decodeMergeBase = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ merge_base_commit: Schema.Struct({ sha: Schema.String }) }),
  ),
);
