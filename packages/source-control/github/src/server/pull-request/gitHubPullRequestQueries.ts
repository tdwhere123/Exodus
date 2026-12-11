/**
 * Single-pull-request detail, commit, check context, activity, and permission GraphQL queries.
 */
import * as Schema from "effect/Schema";
import { defineGraphQlQuery, otherTypename } from "../api/gitHubGraphQlClient.ts";
import {
  ActorSchema,
  CheckContextSchema,
  PageInfoSchema,
  RequestedReviewerSchema,
} from "./gitHubPullRequestSchemas.ts";
import type { PullRequestLookupVars } from "./gitHubPullRequestBatches.ts";

export interface RepoVars extends Readonly<Record<string, unknown>> {
  readonly owner: string;
  readonly name: string;
}

export const RoutingIdentityViewer = defineGraphQlQuery<Readonly<Record<string, never>>>()({
  operationName: "RoutingIdentityViewer",
  document: "query RoutingIdentityViewer{viewer{databaseId login}}",
  schema: Schema.Struct({
    viewer: Schema.Struct({ databaseId: Schema.NullOr(Schema.Number), login: Schema.String }),
  }),
});

const CommitCheckContextsConnectionSchema = Schema.Struct({
  nodes: Schema.NullOr(Schema.Array(Schema.NullOr(CheckContextSchema))),
  pageInfo: PageInfoSchema,
});

const PullRequestCommitsStatusRollupSchema = Schema.Struct({
  nodes: Schema.NullOr(
    Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          commit: Schema.Struct({
            statusCheckRollup: Schema.NullOr(
              Schema.Struct({ contexts: CommitCheckContextsConnectionSchema }),
            ),
          }),
        }),
      ),
    ),
  ),
});

export const PullRequestCoreSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      mergeCommitAllowed: Schema.Boolean,
      squashMergeAllowed: Schema.Boolean,
      rebaseMergeAllowed: Schema.Boolean,
      autoMergeAllowed: Schema.Boolean,
      viewerPermission: Schema.NullOr(Schema.String),
      pullRequest: Schema.NullOr(
        Schema.Struct({
          number: Schema.Number,
          title: Schema.String,
          url: Schema.String,
          body: Schema.String,
          state: Schema.String,
          isDraft: Schema.Boolean,
          mergeable: Schema.String,
          mergeStateStatus: Schema.String,
          reviewDecision: Schema.NullOr(Schema.String),
          additions: Schema.Number,
          deletions: Schema.Number,
          changedFiles: Schema.Number,
          createdAt: Schema.String,
          updatedAt: Schema.String,
          mergedAt: Schema.NullOr(Schema.String),
          mergeCommit: Schema.NullOr(Schema.Struct({ oid: Schema.String })),
          mergedBy: Schema.NullOr(ActorSchema),
          closedAt: Schema.NullOr(Schema.String),
          headRefName: Schema.String,
          baseRefName: Schema.String,
          headRefOid: Schema.String,
          isCrossRepository: Schema.Boolean,
          maintainerCanModify: Schema.Boolean,
          headRepositoryOwner: Schema.NullOr(
            Schema.Struct({ __typename: Schema.optionalKey(Schema.String), login: Schema.String }),
          ),
          headRepository: Schema.NullOr(
            Schema.Struct({
              nameWithOwner: Schema.String,
              viewerPermission: Schema.NullOr(Schema.String),
            }),
          ),
          headRef: Schema.NullOr(Schema.Struct({ id: Schema.String })),
          author: Schema.NullOr(
            Schema.Struct({
              __typename: Schema.optionalKey(Schema.String),
              id: Schema.optionalKey(Schema.String),
              login: Schema.String,
              name: Schema.optionalKey(Schema.NullOr(Schema.String)),
              avatarUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
            }),
          ),
          autoMergeRequest: Schema.NullOr(Schema.Struct({ mergeMethod: Schema.String })),
          mergeQueueRemovals: Schema.optionalKey(
            Schema.Struct({
              nodes: Schema.NullOr(
                Schema.Array(
                  Schema.NullOr(
                    Schema.Union([
                      Schema.Struct({
                        __typename: Schema.Literal("RemovedFromMergeQueueEvent"),
                        id: Schema.String,
                        createdAt: Schema.String,
                        reason: Schema.NullOr(Schema.String),
                      }),
                      Schema.Struct({ __typename: otherTypename("RemovedFromMergeQueueEvent") }),
                    ]),
                  ),
                ),
              ),
            }),
          ),
          viewerCanUpdate: Schema.Boolean,
          viewerDidAuthor: Schema.Boolean,
          viewerCanUpdateBranch: Schema.Boolean,
          baseRef: Schema.NullOr(
            Schema.Struct({
              compare: Schema.NullOr(Schema.Struct({ behindBy: Schema.Number })),
            }),
          ),
          reviewRequests: Schema.NullOr(
            Schema.Struct({
              nodes: Schema.NullOr(
                Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({ requestedReviewer: Schema.NullOr(RequestedReviewerSchema) }),
                  ),
                ),
              ),
            }),
          ),
          labels: Schema.NullOr(
            Schema.Struct({
              nodes: Schema.NullOr(
                Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      name: Schema.String,
                      color: Schema.String,
                      description: Schema.NullOr(Schema.String),
                    }),
                  ),
                ),
              ),
            }),
          ),
          commits: PullRequestCommitsStatusRollupSchema,
        }),
      ),
    }),
  ),
});
export type PullRequestCoreResult = typeof PullRequestCoreSchema.Type;

const FRAG_CHECK_CONTEXT =
  "fragment CheckContext on StatusCheckRollupContext{__typename...on StatusContext{context state targetUrl createdAt description isRequired(pullRequestNumber:$number)@include(if:$required)}...on CheckRun{name status conclusion startedAt completedAt detailsUrl isRequired(pullRequestNumber:$number)@include(if:$required)checkSuite{workflowRun{event runNumber workflow{id name}}}}}";

export const PullRequestCore = defineGraphQlQuery<
  PullRequestLookupVars & {
    readonly headRef: string;
    readonly required: boolean;
    readonly requestedReviewers: number;
    readonly mergeQueue: boolean;
  }
>()({
  operationName: "PullRequestCore",
  document: `query PullRequestCore($owner:String! $name:String! $number:Int! $headRef:String! $required:Boolean! $requestedReviewers:Int! $mergeQueue:Boolean!){repository(owner:$owner name:$name){mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed autoMergeAllowed viewerPermission pullRequest(number:$number){number title url body state isDraft mergeable mergeStateStatus reviewDecision additions deletions changedFiles createdAt updatedAt mergedAt mergeCommit{oid}mergedBy{__typename login avatarUrl...on User{name}}closedAt headRefName baseRefName headRefOid isCrossRepository maintainerCanModify headRepositoryOwner{__typename login}headRepository{nameWithOwner viewerPermission}headRef{id}author{__typename login avatarUrl...on User{id name}}autoMergeRequest{mergeMethod}mergeQueueRemovals:timelineItems(last:1 itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT])@include(if:$mergeQueue){nodes{__typename...on RemovedFromMergeQueueEvent{id createdAt reason}}}viewerCanUpdate viewerDidAuthor viewerCanUpdateBranch baseRef{compare(headRef:$headRef){behindBy}}reviewRequests(first:$requestedReviewers){nodes{requestedReviewer{__typename...on User{login name}...on Bot{login}...on Team{slug combinedSlug teamName:name teamAvatarUrl:avatarUrl}}}}labels(first:100){nodes{name color description}}commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{...CheckContext}pageInfo{hasNextPage endCursor}}}}}}}}} ${FRAG_CHECK_CONTEXT}`,
  schema: PullRequestCoreSchema,
});

export const PullRequestCheckContextsSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      pullRequest: Schema.NullOr(
        Schema.Struct({
          headRefOid: Schema.String,
          commits: PullRequestCommitsStatusRollupSchema,
        }),
      ),
    }),
  ),
});
export type PullRequestCheckContextsResult = typeof PullRequestCheckContextsSchema.Type;

export const PullRequestCheckContexts = defineGraphQlQuery<
  PullRequestLookupVars & { readonly required: boolean; readonly after?: string | null | undefined }
>()({
  operationName: "PullRequestCheckContexts",
  document: `query PullRequestCheckContexts($owner:String! $name:String! $number:Int! $required:Boolean! $after:String){repository(owner:$owner name:$name){pullRequest(number:$number){headRefOid commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100 after:$after){nodes{...CheckContext}pageInfo{hasNextPage endCursor}}}}}}}}} ${FRAG_CHECK_CONTEXT}`,
  schema: PullRequestCheckContextsSchema,
});

export const PullRequestPreviewSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      pullRequest: Schema.NullOr(
        Schema.Struct({
          number: Schema.Number,
          title: Schema.String,
          url: Schema.String,
          state: Schema.String,
          isDraft: Schema.Boolean,
          createdAt: Schema.String,
          author: Schema.NullOr(ActorSchema),
        }),
      ),
    }),
  ),
});
export type PullRequestPreviewResult = typeof PullRequestPreviewSchema.Type;

export const PullRequestPreview = defineGraphQlQuery<PullRequestLookupVars>()({
  operationName: "PullRequestPreview",
  document:
    "query PullRequestPreview($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){pullRequest(number:$number){number title url state isDraft createdAt author{__typename login avatarUrl...on User{name}}}}}",
  schema: PullRequestPreviewSchema,
});

export const PullRequestActivitySchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      pullRequest: Schema.NullOr(
        Schema.Struct({
          author: Schema.optionalKey(Schema.NullOr(ActorSchema)),
          commits: Schema.optionalKey(
            Schema.Struct({
              nodes: Schema.NullOr(
                Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      commit: Schema.Struct({
                        id: Schema.String,
                        oid: Schema.String,
                        messageHeadline: Schema.String,
                        committedDate: Schema.String,
                        parents: Schema.Struct({ totalCount: Schema.Number }),
                        authors: Schema.Struct({
                          nodes: Schema.NullOr(
                            Schema.Array(
                              Schema.NullOr(
                                Schema.Struct({
                                  name: Schema.NullOr(Schema.String),
                                  email: Schema.NullOr(Schema.String),
                                  user: Schema.NullOr(Schema.Struct({ login: Schema.String })),
                                }),
                              ),
                            ),
                          ),
                        }),
                      }),
                    }),
                  ),
                ),
              ),
            }),
          ),
          comments: Schema.optionalKey(
            Schema.Struct({
              pageInfo: PageInfoSchema,
              nodes: Schema.NullOr(
                Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      id: Schema.String,
                      body: Schema.String,
                      createdAt: Schema.String,
                      lastEditedAt: Schema.NullOr(Schema.String),
                      url: Schema.String,
                      isMinimized: Schema.Boolean,
                      author: Schema.NullOr(ActorSchema),
                    }),
                  ),
                ),
              ),
            }),
          ),
          reviews: Schema.optionalKey(
            Schema.Struct({
              pageInfo: PageInfoSchema,
              nodes: Schema.NullOr(
                Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      id: Schema.String,
                      body: Schema.String,
                      state: Schema.String,
                      submittedAt: Schema.NullOr(Schema.String),
                      lastEditedAt: Schema.NullOr(Schema.String),
                      url: Schema.String,
                      isMinimized: Schema.Boolean,
                      author: Schema.NullOr(ActorSchema),
                    }),
                  ),
                ),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
});
export type PullRequestActivityResult = typeof PullRequestActivitySchema.Type;

export const PullRequestActivity = defineGraphQlQuery<
  PullRequestLookupVars & {
    readonly head: boolean;
    readonly withComments: boolean;
    readonly commentsAfter?: string | null | undefined;
    readonly withReviews: boolean;
    readonly reviewsAfter?: string | null | undefined;
  }
>()({
  operationName: "PullRequestActivity",
  document:
    "query PullRequestActivity($owner:String! $name:String! $number:Int! $head:Boolean! $withComments:Boolean! $commentsAfter:String $withReviews:Boolean! $reviewsAfter:String){repository(owner:$owner name:$name){pullRequest(number:$number){author@include(if:$head){__typename login avatarUrl...on User{name}}commits(last:100)@include(if:$head){nodes{commit{id oid messageHeadline committedDate parents(first:1){totalCount}authors(first:10){nodes{name email user{login}}}}}}comments(first:100 after:$commentsAfter)@include(if:$withComments){pageInfo{hasNextPage endCursor}nodes{id body createdAt lastEditedAt url isMinimized author{__typename login avatarUrl...on User{name}}}}reviews(first:100 after:$reviewsAfter)@include(if:$withReviews){pageInfo{hasNextPage endCursor}nodes{id body state submittedAt lastEditedAt url isMinimized author{__typename login avatarUrl...on User{name}}}}}}}",
  schema: PullRequestActivitySchema,
});

export const PullRequestCommitStatsSchema = Schema.Struct({
  nodes: Schema.Array(
    Schema.NullOr(
      Schema.Union([
        Schema.Struct({
          __typename: Schema.Literal("Commit"),
          oid: Schema.String,
          additions: Schema.Number,
          deletions: Schema.Number,
        }),
        Schema.Struct({ __typename: otherTypename("Commit") }),
      ]),
    ),
  ),
});
export type PullRequestCommitStatsResult = typeof PullRequestCommitStatsSchema.Type;

export const PullRequestCommitStats = defineGraphQlQuery<{ readonly ids: ReadonlyArray<string> }>()(
  {
    operationName: "PullRequestCommitStats",
    document:
      "query PullRequestCommitStats($ids:[ID!]!){nodes(ids:$ids){__typename...on Commit{oid additions deletions}}}",
    schema: PullRequestCommitStatsSchema,
  },
);

export const PullRequestHeadsSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      pullRequests: Schema.Struct({
        pageInfo: PageInfoSchema,
        nodes: Schema.NullOr(
          Schema.Array(
            Schema.NullOr(
              Schema.Struct({
                number: Schema.Number,
                headRefOid: Schema.String,
                isCrossRepository: Schema.Boolean,
                headRepositoryOwner: Schema.NullOr(Schema.Struct({ login: Schema.String })),
              }),
            ),
          ),
        ),
      }),
    }),
  ),
});
export type PullRequestHeadsResult = typeof PullRequestHeadsSchema.Type;

export const PullRequestHeads = defineGraphQlQuery<
  RepoVars & { readonly head: string; readonly after?: string | null | undefined }
>()({
  operationName: "PullRequestHeads",
  document:
    "query PullRequestHeads($owner:String! $name:String! $head:String! $after:String){repository(owner:$owner name:$name){pullRequests(first:100 after:$after states:[OPEN] headRefName:$head){pageInfo{hasNextPage endCursor}nodes{number headRefOid isCrossRepository headRepositoryOwner{login}}}}}",
  schema: PullRequestHeadsSchema,
});

export const PullRequestNodeId = defineGraphQlQuery<PullRequestLookupVars>()({
  operationName: "PullRequestNodeId",
  document:
    "query PullRequestNodeId($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){pullRequest(number:$number){id}}}",
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({ pullRequest: Schema.NullOr(Schema.Struct({ id: Schema.String })) }),
    ),
  }),
});

export const SubjectPullRequestIdSchema = Schema.Struct({ id: Schema.String });

export const PullRequestSubjectSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({ pullRequest: Schema.NullOr(SubjectPullRequestIdSchema) }),
  ),
  node: Schema.NullOr(
    Schema.Union([
      Schema.Struct({
        __typename: Schema.Literal("IssueComment"),
        id: Schema.String,
        pullRequest: Schema.NullOr(SubjectPullRequestIdSchema),
      }),
      Schema.Struct({
        __typename: Schema.Literal("PullRequestReviewComment"),
        id: Schema.String,
        reviewCommentPullRequest: SubjectPullRequestIdSchema,
      }),
      Schema.Struct({
        __typename: Schema.Literal("PullRequestReview"),
        id: Schema.String,
        reviewPullRequest: SubjectPullRequestIdSchema,
      }),
      Schema.Struct({
        __typename: otherTypename("IssueComment", "PullRequestReviewComment", "PullRequestReview"),
        id: Schema.String,
      }),
    ]),
  ),
});
export type PullRequestSubjectResult = typeof PullRequestSubjectSchema.Type;

export const PullRequestSubject = defineGraphQlQuery<
  PullRequestLookupVars & { readonly subjectId: string }
>()({
  operationName: "PullRequestSubject",
  document:
    "query PullRequestSubject($owner:String! $name:String! $number:Int! $subjectId:ID!){repository(owner:$owner name:$name){pullRequest(number:$number){id}}node(id:$subjectId){__typename id...on IssueComment{pullRequest{id}}...on PullRequestReviewComment{reviewCommentPullRequest:pullRequest{id}}...on PullRequestReview{reviewPullRequest:pullRequest{id}}}}",
  schema: PullRequestSubjectSchema,
});

export const ViewerPermissionsSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      mergeCommitAllowed: Schema.Boolean,
      squashMergeAllowed: Schema.Boolean,
      rebaseMergeAllowed: Schema.Boolean,
      autoMergeAllowed: Schema.Boolean,
      viewerPermission: Schema.NullOr(Schema.String),
      pullRequest: Schema.NullOr(
        Schema.Struct({
          viewerCanUpdate: Schema.Boolean,
          viewerDidAuthor: Schema.Boolean,
          headRepository: Schema.NullOr(
            Schema.Struct({ viewerPermission: Schema.NullOr(Schema.String) }),
          ),
        }),
      ),
    }),
  ),
});
export type ViewerPermissionsResult = typeof ViewerPermissionsSchema.Type;

export const ViewerPermissions = defineGraphQlQuery<PullRequestLookupVars>()({
  operationName: "ViewerPermissions",
  document:
    "query ViewerPermissions($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed autoMergeAllowed viewerPermission pullRequest(number:$number){viewerCanUpdate viewerDidAuthor headRepository{viewerPermission}}}}",
  schema: ViewerPermissionsSchema,
});
