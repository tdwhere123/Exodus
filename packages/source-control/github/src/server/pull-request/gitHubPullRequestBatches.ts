/**
 * Batched and listing GraphQL queries and minimal Effect Schemas for GitHub pull requests.
 */
import * as Schema from "effect/Schema";
import { defineAliasedOperation, defineGraphQlQuery } from "../api/gitHubGraphQlClient.ts";
import {
  ActorSchema,
  HasNextPageOnlySchema,
  LatestReviewsSchema,
  PageInfoSchema,
  PullRequestStackFieldsSchema,
  type PullRequestStateGql,
} from "./gitHubPullRequestSchemas.ts";

export interface PullRequestLookupVars extends Readonly<Record<string, unknown>> {
  readonly owner: string;
  readonly name: string;
  readonly number: number;
}

const StatusRollupCommitsSchema = Schema.Struct({
  nodes: Schema.NullOr(
    Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          commit: Schema.Struct({
            statusCheckRollup: Schema.NullOr(Schema.Struct({ state: Schema.String })),
          }),
        }),
      ),
    ),
  ),
});

export const PullRequestSummaryPrSchema = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  mergeable: Schema.String,
  reviewDecision: Schema.NullOr(Schema.String),
  additions: Schema.Number,
  deletions: Schema.Number,
  changedFiles: Schema.Number,
  updatedAt: Schema.String,
  mergedAt: Schema.NullOr(Schema.String),
  closedAt: Schema.NullOr(Schema.String),
  headRefName: Schema.String,
  baseRefName: Schema.String,
  author: Schema.NullOr(ActorSchema),
  latestReviews: Schema.NullOr(LatestReviewsSchema),
  commits: StatusRollupCommitsSchema,
  ...PullRequestStackFieldsSchema,
});
export type SummarizedPullRequest = typeof PullRequestSummaryPrSchema.Type;

export const PullRequestSummary = defineAliasedOperation<
  PullRequestLookupVars & { readonly stacks: boolean }
>()({
  operationName: "PullRequestSummary",
  document:
    "query PullRequestSummary($owner:String! $name:String! $number:Int! $stacks:Boolean!){repository(owner:$owner name:$name){pullRequest(number:$number){number title url state isDraft mergeable reviewDecision additions deletions changedFiles updatedAt mergedAt closedAt headRefName baseRefName author{__typename login avatarUrl...on User{name}}latestReviews(first:20){nodes{state isMinimized author{login}}}commits(last:1){nodes{commit{statusCheckRollup{state}}}}stack@include(if:$stacks){number size baseRefName}stackEntry@include(if:$stacks){position}}}}",
  rootField: "repository",
  variableTypes: { owner: "String!", name: "String!", number: "Int!", stacks: "Boolean!" },
  renderSelection: (v) =>
    `repository(owner:${v("owner")} name:${v("name")}){pullRequest(number:${v("number")}){number title url state isDraft mergeable reviewDecision additions deletions changedFiles updatedAt mergedAt closedAt headRefName baseRefName author{__typename login avatarUrl...on User{name}}latestReviews(first:20){nodes{state isMinimized author{login}}}commits(last:1){nodes{commit{statusCheckRollup{state}}}}stack@include(if:${v("stacks")}){number size baseRefName}stackEntry@include(if:${v("stacks")}){position}}}`,
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({ pullRequest: Schema.NullOr(PullRequestSummaryPrSchema) }),
    ),
  }),
});

export const PullRequestStats = defineAliasedOperation<PullRequestLookupVars>()({
  operationName: "PullRequestStats",
  document:
    "query PullRequestStats($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){pullRequest(number:$number){additions deletions}}}",
  rootField: "repository",
  variableTypes: { owner: "String!", name: "String!", number: "Int!" },
  renderSelection: (v) =>
    `repository(owner:${v("owner")} name:${v("name")}){pullRequest(number:${v("number")}){additions deletions}}`,
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({ additions: Schema.Number, deletions: Schema.Number }),
        ),
      }),
    ),
  }),
});

export const PullRequestStackMembership = defineAliasedOperation<PullRequestLookupVars>()({
  operationName: "PullRequestStackMembership",
  document:
    "query PullRequestStackMembership($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){pullRequest(number:$number){stack{number size baseRefName}stackEntry{position}}}}",
  rootField: "repository",
  variableTypes: { owner: "String!", name: "String!", number: "Int!" },
  renderSelection: (v) =>
    `repository(owner:${v("owner")} name:${v("name")}){pullRequest(number:${v("number")}){stack{number size baseRefName}stackEntry{position}}}`,
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(Schema.Struct(PullRequestStackFieldsSchema)),
      }),
    ),
  }),
});

const EditedNodesConnectionSchema = Schema.Struct({
  totalCount: Schema.Number,
  nodes: Schema.NullOr(
    Schema.Array(Schema.NullOr(Schema.Struct({ lastEditedAt: Schema.NullOr(Schema.String) }))),
  ),
});

const RollupCountEntrySchema = Schema.Struct({ state: Schema.String, count: Schema.Number });

export const PullRequestWatchFingerprintPrSchema = Schema.Struct({
  state: Schema.String,
  mergeable: Schema.String,
  headRefOid: Schema.String,
  comments: EditedNodesConnectionSchema,
  reviews: Schema.NullOr(EditedNodesConnectionSchema),
  reviewThreads: Schema.Struct({ totalCount: Schema.Number }),
  mergeQueueRemovals: Schema.optionalKey(Schema.Struct({ filteredCount: Schema.Number })),
  commits: Schema.Struct({
    nodes: Schema.NullOr(
      Schema.Array(
        Schema.NullOr(
          Schema.Struct({
            commit: Schema.Struct({
              statusCheckRollup: Schema.NullOr(
                Schema.Struct({
                  contexts: Schema.Struct({
                    checkRunCountsByState: Schema.NullOr(Schema.Array(RollupCountEntrySchema)),
                    statusContextCountsByState: Schema.NullOr(Schema.Array(RollupCountEntrySchema)),
                  }),
                }),
              ),
            }),
          }),
        ),
      ),
    ),
  }),
});
export type WatchedPullRequest = typeof PullRequestWatchFingerprintPrSchema.Type;

export const PullRequestWatchFingerprint = defineAliasedOperation<
  PullRequestLookupVars & { readonly mergeQueue: boolean }
>()({
  operationName: "PullRequestWatchFingerprint",
  document:
    "query PullRequestWatchFingerprint($owner:String! $name:String! $number:Int! $mergeQueue:Boolean!){repository(owner:$owner name:$name){pullRequest(number:$number){state mergeable headRefOid comments(first:100 orderBy:{field:UPDATED_AT direction:DESC}){totalCount nodes{lastEditedAt}}reviews(last:100){totalCount nodes{lastEditedAt}}reviewThreads{totalCount}mergeQueueRemovals:timelineItems(itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT])@include(if:$mergeQueue){filteredCount}commits(last:1){nodes{commit{statusCheckRollup{contexts{checkRunCountsByState{state count}statusContextCountsByState{state count}}}}}}}}}",
  rootField: "repository",
  variableTypes: { owner: "String!", name: "String!", number: "Int!", mergeQueue: "Boolean!" },
  renderSelection: (v) =>
    `repository(owner:${v("owner")} name:${v("name")}){pullRequest(number:${v("number")}){state mergeable headRefOid comments(first:100 orderBy:{field:UPDATED_AT direction:DESC}){totalCount nodes{lastEditedAt}}reviews(last:100){totalCount nodes{lastEditedAt}}reviewThreads{totalCount}mergeQueueRemovals:timelineItems(itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT])@include(if:${v("mergeQueue")}){filteredCount}commits(last:1){nodes{commit{statusCheckRollup{contexts{checkRunCountsByState{state count}statusContextCountsByState{state count}}}}}}}}`,
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({ pullRequest: Schema.NullOr(PullRequestWatchFingerprintPrSchema) }),
    ),
  }),
});

export const PullRequestRowSchema = Schema.Struct({
  ...PullRequestStackFieldsSchema,
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  author: Schema.NullOr(ActorSchema),
  headRefName: Schema.String,
  baseRefName: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  mergeable: Schema.String,
  reviewDecision: Schema.NullOr(Schema.String),
  latestReviews: Schema.NullOr(LatestReviewsSchema),
  additions: Schema.optionalKey(Schema.Number),
  deletions: Schema.optionalKey(Schema.Number),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  mergedAt: Schema.NullOr(Schema.String),
  repository: Schema.Struct({ nameWithOwner: Schema.String }),
  reviewRequests: Schema.NullOr(
    Schema.Struct({
      nodes: Schema.NullOr(
        Schema.Array(
          Schema.NullOr(
            Schema.Struct({
              requestedReviewer: Schema.NullOr(
                Schema.Struct({
                  __typename: Schema.optionalKey(Schema.String),
                  login: Schema.optionalKey(Schema.String),
                  slug: Schema.optionalKey(Schema.String),
                }),
              ),
            }),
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
  commits: StatusRollupCommitsSchema,
});

export const LenientRowsSchema = Schema.Struct({
  pageInfo: PageInfoSchema,
  nodes: Schema.NullOr(Schema.Array(Schema.Unknown)),
});

const PULL_REQUEST_ROW_FIELDS =
  "stack@include(if:$stacks){number size baseRefName}stackEntry@include(if:$stacks){position}number title url author{__typename login avatarUrl...on User{name}}headRefName baseRefName state isDraft mergeable reviewDecision latestReviews(first:20){nodes{state isMinimized author{login}}}additions@include(if:$stats) deletions@include(if:$stats) createdAt updatedAt mergedAt repository{nameWithOwner}reviewRequests(first:20){nodes{requestedReviewer{__typename...on User{login}...on Team{slug}}}}labels(first:20){nodes{name color description}}commits(last:1){nodes{commit{statusCheckRollup{state}}}}";

export const LenientPullRequestSearch = defineGraphQlQuery<{
  readonly q: string;
  readonly first: number;
  readonly after?: string | null | undefined;
  readonly stacks: boolean;
  readonly stats: boolean;
}>()({
  operationName: "PullRequestSearch",
  document: `query PullRequestSearch($q:String! $first:Int! $after:String $stacks:Boolean! $stats:Boolean!){search(query:$q type:ISSUE first:$first after:$after){pageInfo{hasNextPage endCursor}nodes{...on PullRequest{${PULL_REQUEST_ROW_FIELDS}}}}}`,
  schema: Schema.Struct({ search: LenientRowsSchema }),
});

export const LenientPullRequestList = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
  readonly states?: ReadonlyArray<PullRequestStateGql> | null | undefined;
  readonly first: number;
  readonly after?: string | null | undefined;
  readonly stacks: boolean;
  readonly stats: boolean;
}>()({
  operationName: "PullRequestList",
  document: `query PullRequestList($owner:String! $name:String! $states:[PullRequestState!] $first:Int! $after:String $stacks:Boolean! $stats:Boolean!){repository(owner:$owner name:$name){pullRequests(first:$first after:$after states:$states orderBy:{field:CREATED_AT direction:DESC}){pageInfo{hasNextPage endCursor}nodes{...on PullRequest{${PULL_REQUEST_ROW_FIELDS}}}}}}`,
  schema: Schema.Struct({
    repository: Schema.NullOr(Schema.Struct({ pullRequests: LenientRowsSchema })),
  }),
});

export const PullRequestBranchAccess = defineAliasedOperation<PullRequestLookupVars>()({
  operationName: "PullRequestBranchAccess",
  document:
    "query PullRequestBranchAccess($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){pullRequest(number:$number){headRepository{viewerPermission}maintainerCanModify}}}",
  rootField: "repository",
  variableTypes: { owner: "String!", name: "String!", number: "Int!" },
  renderSelection: (v) =>
    `repository(owner:${v("owner")} name:${v("name")}){pullRequest(number:${v("number")}){headRepository{viewerPermission}maintainerCanModify}}`,
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            headRepository: Schema.NullOr(
              Schema.Struct({ viewerPermission: Schema.NullOr(Schema.String) }),
            ),
            maintainerCanModify: Schema.Boolean,
          }),
        ),
      }),
    ),
  }),
});

export const RepositoryLabelSchema = Schema.Struct({
  name: Schema.String,
  color: Schema.String,
  description: Schema.NullOr(Schema.String),
});

export const OptionalDescriptionLabelConnectionSchema = Schema.Struct({
  pageInfo: HasNextPageOnlySchema,
  nodes: Schema.NullOr(
    Schema.Array(Schema.NullOr(Schema.Struct({ name: Schema.String, color: Schema.String }))),
  ),
});

export const PullRequestNode = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  baseRefName: Schema.String,
  headRefName: Schema.String,
  headRefOid: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  mergedAt: Schema.NullOr(Schema.String),
  closedAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  isCrossRepository: Schema.Boolean,
  headRepository: Schema.NullOr(
    Schema.Struct({ name: Schema.String, nameWithOwner: Schema.String }),
  ),
  headRepositoryOwner: Schema.NullOr(
    Schema.Struct({ __typename: Schema.optionalKey(Schema.String), login: Schema.String }),
  ),
});
export type PullRequestNode = typeof PullRequestNode.Type;

const PULL_REQUEST_NODE_FIELDS =
  "number title url baseRefName headRefName headRefOid state isDraft mergedAt closedAt updatedAt isCrossRepository headRepository{name nameWithOwner}headRepositoryOwner{__typename login}";

export const decodePullRequestNode = Schema.decodeUnknownOption(PullRequestNode);

// Decode rows separately to isolate malformed PRs within shared documents.
export const LenientPullRequestsByHead = defineAliasedOperation<{
  readonly owner: string;
  readonly name: string;
  readonly head: string;
  readonly states?: ReadonlyArray<PullRequestStateGql> | null | undefined;
  readonly first: number;
}>()({
  operationName: "PullRequestsByHead",
  document: `query PullRequestsByHead($owner:String! $name:String! $head:String! $states:[PullRequestState!] $first:Int!){repository(owner:$owner name:$name){pullRequests(headRefName:$head states:$states first:$first orderBy:{field:CREATED_AT direction:DESC}){nodes{${PULL_REQUEST_NODE_FIELDS}}}}}`,
  rootField: "repository",
  variableTypes: {
    owner: "String!",
    name: "String!",
    head: "String!",
    states: "[PullRequestState!]",
    first: "Int!",
  },
  renderSelection: (v) =>
    `repository(owner:${v("owner")} name:${v("name")}){pullRequests(headRefName:${v("head")} states:${v("states")} first:${v("first")} orderBy:{field:CREATED_AT direction:DESC}){nodes{${PULL_REQUEST_NODE_FIELDS}}}}`,
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequests: Schema.Struct({ nodes: Schema.NullOr(Schema.Array(Schema.Unknown)) }),
      }),
    ),
  }),
});

export const PullRequestByNumber = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
  readonly number: number;
}>()({
  operationName: "PullRequestByNumber",
  document: `query PullRequestByNumber($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){pullRequest(number:$number){${PULL_REQUEST_NODE_FIELDS}}}}`,
  schema: Schema.Struct({
    repository: Schema.NullOr(Schema.Struct({ pullRequest: Schema.NullOr(PullRequestNode) })),
  }),
});
