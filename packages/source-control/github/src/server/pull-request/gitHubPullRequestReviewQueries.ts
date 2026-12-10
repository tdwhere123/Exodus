/**
 * Review conversation, changed-file stats/viewed, merge-state, and repository candidate queries.
 */
import * as Schema from "effect/Schema";
import { defineGraphQlQuery, otherTypename } from "../api/gitHubGraphQlClient.ts";
import {
  ActorSchema,
  FRAG_REACTIONS,
  FRAG_REVIEW_THREAD_PAGE,
  FRAG_THREAD_COMMENT,
  HasNextPageOnlySchema,
  LatestReviewsSchema,
  LoginNameAvatarSchema,
  PageInfoSchema,
  ReactionGroupSchema,
  RequestedReviewerSchema,
  ReviewThreadPageSchema,
  ThreadCommentSchema,
  type PullRequestMergeMethodGql,
} from "./gitHubPullRequestSchemas.ts";
import type { PullRequestLookupVars } from "./gitHubPullRequestBatches.ts";
import { SubjectPullRequestIdSchema, type RepoVars } from "./gitHubPullRequestQueries.ts";

export const ReviewerCandidatesSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      assignableUsers: Schema.Struct({
        pageInfo: HasNextPageOnlySchema,
        nodes: Schema.NullOr(Schema.Array(Schema.NullOr(LoginNameAvatarSchema))),
      }),
      pullRequest: Schema.NullOr(
        Schema.Struct({
          author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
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
        }),
      ),
    }),
  ),
});
export type ReviewerCandidatesResult = typeof ReviewerCandidatesSchema.Type;

export const ReviewerCandidates = defineGraphQlQuery<
  PullRequestLookupVars & { readonly query?: string | null | undefined }
>()({
  operationName: "ReviewerCandidates",
  document:
    "query ReviewerCandidates($owner:String! $name:String! $number:Int! $query:String){repository(owner:$owner name:$name){assignableUsers(first:100 query:$query){pageInfo{hasNextPage}nodes{login name avatarUrl}}pullRequest(number:$number){author{login}reviewRequests(first:100){nodes{requestedReviewer{__typename...on User{login name avatarUrl}...on Team{slug combinedSlug teamName:name teamAvatarUrl:avatarUrl}...on Bot{login avatarUrl}}}}}}}",
  schema: ReviewerCandidatesSchema,
});

export const LabelCandidatesSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      labels: Schema.NullOr(
        Schema.Struct({
          pageInfo: HasNextPageOnlySchema,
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
      pullRequest: Schema.NullOr(
        Schema.Struct({
          labels: Schema.NullOr(
            Schema.Struct({
              nodes: Schema.NullOr(
                Schema.Array(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
});
export type LabelCandidatesResult = typeof LabelCandidatesSchema.Type;

export const LabelCandidates = defineGraphQlQuery<PullRequestLookupVars>()({
  operationName: "LabelCandidates",
  document:
    "query LabelCandidates($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){labels(first:100 orderBy:{field:NAME direction:ASC}){pageInfo{hasNextPage}nodes{name color description}}pullRequest(number:$number){labels(first:100){nodes{name}}}}}",
  schema: LabelCandidatesSchema,
});

export const RepositoryLabelsSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      labels: Schema.NullOr(
        Schema.Struct({
          pageInfo: HasNextPageOnlySchema,
          nodes: Schema.NullOr(
            Schema.Array(
              Schema.NullOr(Schema.Struct({ name: Schema.String, color: Schema.String })),
            ),
          ),
        }),
      ),
    }),
  ),
});
export type RepositoryLabelsResult = typeof RepositoryLabelsSchema.Type;

export const RepositoryLabels = defineGraphQlQuery<
  RepoVars & { readonly query?: string | null | undefined }
>()({
  operationName: "RepositoryLabels",
  document:
    "query RepositoryLabels($owner:String! $name:String! $query:String){repository(owner:$owner name:$name){labels(first:100 query:$query orderBy:{field:NAME direction:ASC}){pageInfo{hasNextPage}nodes{name color}}}}",
  schema: RepositoryLabelsSchema,
});

export const ReferenceCandidateSchema = Schema.Union([
  Schema.Struct({
    __typename: Schema.Literal("Issue"),
    number: Schema.Number,
    title: Schema.String,
    issueState: Schema.String,
  }),
  Schema.Struct({
    __typename: Schema.Literal("PullRequest"),
    number: Schema.Number,
    title: Schema.String,
    pullRequestState: Schema.String,
  }),
  Schema.Struct({ __typename: otherTypename("Issue", "PullRequest") }),
]);
export type ReferenceCandidate = typeof ReferenceCandidateSchema.Type;

export const RepositoryReferencesSchema = Schema.Struct({
  search: Schema.Struct({
    pageInfo: HasNextPageOnlySchema,
    nodes: Schema.NullOr(Schema.Array(Schema.NullOr(ReferenceCandidateSchema))),
  }),
  repository: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ issueOrPullRequest: Schema.NullOr(ReferenceCandidateSchema) })),
  ),
});
export type RepositoryReferencesResult = typeof RepositoryReferencesSchema.Type;

export const RepositoryReferences = defineGraphQlQuery<
  PullRequestLookupVars & { readonly q: string; readonly exact: boolean }
>()({
  operationName: "RepositoryReferences",
  document:
    "query RepositoryReferences($owner:String! $name:String! $q:String! $number:Int! $exact:Boolean!){search(query:$q type:ISSUE first:20){pageInfo{hasNextPage}nodes{...ReferenceCandidate}}repository(owner:$owner name:$name)@include(if:$exact){issueOrPullRequest(number:$number){...ReferenceCandidate}}} fragment ReferenceCandidate on IssueOrPullRequest{__typename...on Issue{number title issueState:state}...on PullRequest{number title pullRequestState:state}}",
  schema: RepositoryReferencesSchema,
});

export const RepositoryAuthorsSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      mentionableUsers: Schema.Struct({
        pageInfo: HasNextPageOnlySchema,
        nodes: Schema.NullOr(Schema.Array(Schema.NullOr(LoginNameAvatarSchema))),
      }),
    }),
  ),
});
export type RepositoryAuthorsResult = typeof RepositoryAuthorsSchema.Type;

export const RepositoryAuthors = defineGraphQlQuery<
  RepoVars & { readonly query?: string | null | undefined }
>()({
  operationName: "RepositoryAuthors",
  document:
    "query RepositoryAuthors($owner:String! $name:String! $query:String){repository(owner:$owner name:$name){mentionableUsers(first:50 query:$query){pageInfo{hasNextPage}nodes{login name avatarUrl}}}}",
  schema: RepositoryAuthorsSchema,
});

const pullRequestFilesSchema = <A, E>(nodeSchema: Schema.Codec<A, E, never, never>) =>
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            files: Schema.NullOr(
              Schema.Struct({
                pageInfo: PageInfoSchema,
                nodes: Schema.NullOr(Schema.Array(Schema.NullOr(nodeSchema))),
              }),
            ),
          }),
        ),
      }),
    ),
  });

export const PullRequestFilesViewedSchema = pullRequestFilesSchema(
  Schema.Struct({ path: Schema.String, viewerViewedState: Schema.String }),
);
export type PullRequestFilesViewedResult = typeof PullRequestFilesViewedSchema.Type;

export const PullRequestFilesViewed = defineGraphQlQuery<
  PullRequestLookupVars & { readonly after?: string | null | undefined }
>()({
  operationName: "PullRequestFilesViewed",
  document:
    "query PullRequestFilesViewed($owner:String! $name:String! $number:Int! $after:String){repository(owner:$owner name:$name){pullRequest(number:$number){files(first:100 after:$after){pageInfo{hasNextPage endCursor}nodes{path viewerViewedState}}}}}",
  schema: PullRequestFilesViewedSchema,
});

export const PullRequestFileStatsSchema = pullRequestFilesSchema(
  Schema.Struct({ path: Schema.String, additions: Schema.Number, deletions: Schema.Number }),
);
export type PullRequestFileStatsResult = typeof PullRequestFileStatsSchema.Type;

export const PullRequestFileStats = defineGraphQlQuery<
  PullRequestLookupVars & { readonly after?: string | null | undefined }
>()({
  operationName: "PullRequestFileStats",
  document:
    "query PullRequestFileStats($owner:String! $name:String! $number:Int! $after:String){repository(owner:$owner name:$name){pullRequest(number:$number){files(first:100 after:$after){pageInfo{hasNextPage endCursor}nodes{path additions deletions}}}}}",
  schema: PullRequestFileStatsSchema,
});

export const PullRequestMergeMessage = defineGraphQlQuery<
  PullRequestLookupVars & { readonly method: PullRequestMergeMethodGql }
>()({
  operationName: "PullRequestMergeMessage",
  document:
    "query PullRequestMergeMessage($owner:String! $name:String! $number:Int! $method:PullRequestMergeMethod!){repository(owner:$owner name:$name){pullRequest(number:$number){isMergeQueueEnabled headRefOid viewerMergeBodyText(mergeType:$method)}}}",
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            isMergeQueueEnabled: Schema.Boolean,
            headRefOid: Schema.String,
            viewerMergeBodyText: Schema.String,
          }),
        ),
      }),
    ),
  }),
});

export const PullRequestActionStateSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      pullRequest: Schema.NullOr(
        Schema.Struct({
          id: Schema.String,
          headRefOid: Schema.String,
          isMergeQueueEnabled: Schema.Boolean,
          mergeStateStatus: Schema.String,
          baseRef: Schema.NullOr(
            Schema.Struct({
              compare: Schema.NullOr(Schema.Struct({ behindBy: Schema.Number })),
            }),
          ),
        }),
      ),
    }),
  ),
});

export const PullRequestActionState = defineGraphQlQuery<
  PullRequestLookupVars & { readonly headRef: string }
>()({
  operationName: "PullRequestActionState",
  document:
    "query PullRequestActionState($owner:String! $name:String! $number:Int! $headRef:String!){repository(owner:$owner name:$name){pullRequest(number:$number){id headRefOid isMergeQueueEnabled mergeStateStatus baseRef{compare(headRef:$headRef){behindBy}}}}}",
  schema: PullRequestActionStateSchema,
});

export const PullRequestBranchToDelete = defineGraphQlQuery<PullRequestLookupVars>()({
  operationName: "PullRequestBranchToDelete",
  document:
    "query PullRequestBranchToDelete($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){pullRequest(number:$number){state headRefName baseRefName headRefOid headRepository{id}}}}",
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            state: Schema.String,
            headRefName: Schema.String,
            baseRefName: Schema.String,
            headRefOid: Schema.String,
            headRepository: Schema.NullOr(Schema.Struct({ id: Schema.String })),
          }),
        ),
      }),
    ),
  }),
});

export const PullRequestSourceBranch = defineGraphQlQuery<{
  readonly repositoryId: string;
  readonly ref: string;
}>()({
  operationName: "PullRequestSourceBranch",
  document:
    "query PullRequestSourceBranch($repositoryId:ID! $ref:String!){node(id:$repositoryId){__typename...on Repository{defaultBranchRef{name}ref(qualifiedName:$ref){target{oid}}}}}",
  schema: Schema.Struct({
    node: Schema.NullOr(
      Schema.Union([
        Schema.Struct({
          __typename: Schema.Literal("Repository"),
          defaultBranchRef: Schema.NullOr(Schema.Struct({ name: Schema.String })),
          ref: Schema.NullOr(
            Schema.Struct({ target: Schema.NullOr(Schema.Struct({ oid: Schema.String })) }),
          ),
        }),
        Schema.Struct({ __typename: otherTypename("Repository") }),
      ]),
    ),
  }),
});

const ReviewDismissalsConnectionSchema = Schema.Struct({
  pageInfo: PageInfoSchema,
  nodes: Schema.NullOr(
    Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          __typename: Schema.optionalKey(Schema.String),
          dismissalMessage: Schema.optionalKey(Schema.NullOr(Schema.String)),
          review: Schema.optionalKey(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
        }),
      ),
    ),
  ),
});

export const ReviewThreadsSchema = Schema.Struct({
  viewer: Schema.Struct({ login: Schema.String }),
  repository: Schema.NullOr(
    Schema.Struct({
      pullRequest: Schema.NullOr(
        Schema.Struct({
          reviewThreads: ReviewThreadPageSchema,
          viewerCanUpdate: Schema.Boolean,
          viewerDidAuthor: Schema.Boolean,
          author: Schema.NullOr(ActorSchema),
          reactionGroups: Schema.NullOr(Schema.Array(ReactionGroupSchema)),
          comments: Schema.Struct({
            nodes: Schema.NullOr(
              Schema.Array(
                Schema.NullOr(
                  Schema.Struct({
                    id: Schema.String,
                    lastEditedAt: Schema.NullOr(Schema.String),
                    author: Schema.NullOr(ActorSchema),
                    reactionGroups: Schema.NullOr(Schema.Array(ReactionGroupSchema)),
                  }),
                ),
              ),
            ),
          }),
          reviews: Schema.NullOr(
            Schema.Struct({
              nodes: Schema.NullOr(
                Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      id: Schema.String,
                      lastEditedAt: Schema.NullOr(Schema.String),
                      author: Schema.NullOr(ActorSchema),
                      reactionGroups: Schema.NullOr(Schema.Array(ReactionGroupSchema)),
                    }),
                  ),
                ),
              ),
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
          latestReviews: Schema.NullOr(LatestReviewsSchema),
          reviewDismissals: ReviewDismissalsConnectionSchema,
          commits: Schema.Struct({
            nodes: Schema.NullOr(
              Schema.Array(
                Schema.NullOr(
                  Schema.Struct({
                    commit: Schema.Struct({
                      oid: Schema.String,
                      messageHeadline: Schema.String,
                      committedDate: Schema.String,
                      authors: Schema.Struct({
                        nodes: Schema.NullOr(
                          Schema.Array(
                            Schema.NullOr(
                              Schema.Struct({
                                name: Schema.NullOr(Schema.String),
                                avatarUrl: Schema.String,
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
        }),
      ),
    }),
  ),
});
export type ReviewThreadsResult = typeof ReviewThreadsSchema.Type;

export const ReviewThreads = defineGraphQlQuery<
  PullRequestLookupVars & { readonly requestedReviewers: number }
>()({
  operationName: "ReviewThreads",
  document: `query ReviewThreads($owner:String! $name:String! $number:Int! $requestedReviewers:Int!){viewer{login}repository(owner:$owner name:$name){pullRequest(number:$number){reviewThreads(first:100){...ReviewThreadPage}viewerCanUpdate viewerDidAuthor author{__typename login avatarUrl}${FRAG_REACTIONS}comments(first:100){nodes{id lastEditedAt author{__typename login avatarUrl}${FRAG_REACTIONS}}}reviews(first:100){nodes{id lastEditedAt author{__typename login avatarUrl}${FRAG_REACTIONS}}}reviewRequests(first:$requestedReviewers){nodes{requestedReviewer{__typename...on User{login name avatarUrl}...on Bot{login avatarUrl}...on Team{combinedSlug teamName:name teamAvatarUrl:avatarUrl}}}}latestReviews(first:50){nodes{state isMinimized author{__typename login avatarUrl}}}reviewDismissals:timelineItems(itemTypes:[REVIEW_DISMISSED_EVENT] first:100){pageInfo{hasNextPage endCursor}nodes{__typename...on ReviewDismissedEvent{dismissalMessage review{id}}}}commits(last:100){nodes{commit{oid messageHeadline committedDate authors(first:3){nodes{name avatarUrl user{login}}}}}}}}} fragment ReviewThreadPage on PullRequestReviewThreadConnection{${FRAG_REVIEW_THREAD_PAGE}} fragment ThreadComment on PullRequestReviewComment{${FRAG_THREAD_COMMENT}}`,
  schema: ReviewThreadsSchema,
});

export const ReviewThreadPagesSchema = Schema.Struct({
  viewer: Schema.Struct({ login: Schema.String }),
  repository: Schema.NullOr(
    Schema.Struct({
      pullRequest: Schema.NullOr(Schema.Struct({ reviewThreads: ReviewThreadPageSchema })),
    }),
  ),
});
export type ReviewThreadPagesResult = typeof ReviewThreadPagesSchema.Type;

export const ReviewThreadPages = defineGraphQlQuery<
  PullRequestLookupVars & { readonly after: string }
>()({
  operationName: "ReviewThreadPages",
  document: `query ReviewThreadPages($owner:String! $name:String! $number:Int! $after:String!){viewer{login}repository(owner:$owner name:$name){pullRequest(number:$number){reviewThreads(first:100 after:$after){...ReviewThreadPage}}}} fragment ReviewThreadPage on PullRequestReviewThreadConnection{${FRAG_REVIEW_THREAD_PAGE}} fragment ThreadComment on PullRequestReviewComment{${FRAG_THREAD_COMMENT}}`,
  schema: ReviewThreadPagesSchema,
});

export const ReviewThreadCommentsSchema = Schema.Struct({
  viewer: Schema.Struct({ login: Schema.String }),
  repository: Schema.NullOr(
    Schema.Struct({ pullRequest: Schema.NullOr(SubjectPullRequestIdSchema) }),
  ),
  node: Schema.NullOr(
    Schema.Union([
      Schema.Struct({
        __typename: Schema.Literal("PullRequestReviewThread"),
        pullRequest: SubjectPullRequestIdSchema,
        comments: Schema.Struct({
          pageInfo: PageInfoSchema,
          nodes: Schema.NullOr(Schema.Array(Schema.NullOr(ThreadCommentSchema))),
        }),
      }),
      Schema.Struct({ __typename: otherTypename("PullRequestReviewThread") }),
    ]),
  ),
});
export type ReviewThreadCommentsResult = typeof ReviewThreadCommentsSchema.Type;

export const ReviewThreadComments = defineGraphQlQuery<
  PullRequestLookupVars & { readonly threadId: string; readonly after?: string | null | undefined }
>()({
  operationName: "ReviewThreadComments",
  document: `query ReviewThreadComments($owner:String! $name:String! $number:Int! $threadId:ID! $after:String){viewer{login}repository(owner:$owner name:$name){pullRequest(number:$number){id}}node(id:$threadId){__typename...on PullRequestReviewThread{pullRequest{id}comments(first:100 after:$after){pageInfo{hasNextPage endCursor}nodes{${FRAG_THREAD_COMMENT}}}}}}`,
  schema: ReviewThreadCommentsSchema,
});

export const ReviewDismissalsSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      pullRequest: Schema.NullOr(
        Schema.Struct({ timelineItems: ReviewDismissalsConnectionSchema }),
      ),
    }),
  ),
});
export type ReviewDismissalsResult = typeof ReviewDismissalsSchema.Type;

export const ReviewDismissals = defineGraphQlQuery<
  PullRequestLookupVars & { readonly after?: string | null | undefined }
>()({
  operationName: "ReviewDismissals",
  document:
    "query ReviewDismissals($owner:String! $name:String! $number:Int! $after:String){repository(owner:$owner name:$name){pullRequest(number:$number){timelineItems(itemTypes:[REVIEW_DISMISSED_EVENT] first:100 after:$after){pageInfo{hasNextPage endCursor}nodes{__typename...on ReviewDismissedEvent{dismissalMessage review{id}}}}}}}",
  schema: ReviewDismissalsSchema,
});
