/**
 * Inline GraphQL operations and minimal Effect Schemas for GitHub issue tracking.
 */
import * as Schema from "effect/Schema";
import { defineGraphQlQuery, otherTypename } from "../api/gitHubGraphQlClient.ts";
import {
  ActorSchema,
  FRAG_REACTIONS,
  HasNextPageOnlySchema,
  LoginNameAvatarSchema,
  PageInfoSchema,
  PreviousPageInfoSchema,
  ReactionGroupSchema,
} from "../pull-request/gitHubPullRequestSchemas.ts";

const IssueLabelSchema = Schema.Struct({
  name: Schema.String,
  color: Schema.String,
});

const TeamOrIssueLabelSchema = Schema.Struct({
  name: Schema.String,
  color: Schema.String,
  description: Schema.NullOr(Schema.String),
});

const IssueCommentNodeSchema = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(ActorSchema),
  body: Schema.String,
  createdAt: Schema.String,
  url: Schema.String,
  reactionGroups: Schema.NullOr(Schema.Array(ReactionGroupSchema)),
});

const LinkedPullRequestNodeSchema = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  repository: Schema.Struct({ nameWithOwner: Schema.String }),
});

const TimelineEventActorField = {
  id: Schema.String,
  createdAt: Schema.String,
  actor: Schema.NullOr(ActorSchema),
};

const TimelineAssigneeSchema = Schema.NullOr(
  Schema.Struct({
    __typename: Schema.optionalKey(Schema.String),
    login: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);

const IssueTimelineItemSchema = Schema.Union([
  Schema.Struct({ __typename: Schema.Literal("ClosedEvent"), ...TimelineEventActorField }),
  Schema.Struct({ __typename: Schema.Literal("ReopenedEvent"), ...TimelineEventActorField }),
  Schema.Struct({
    __typename: Schema.Literal("LabeledEvent"),
    ...TimelineEventActorField,
    label: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  }),
  Schema.Struct({
    __typename: Schema.Literal("UnlabeledEvent"),
    ...TimelineEventActorField,
    label: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  }),
  Schema.Struct({
    __typename: Schema.Literal("AssignedEvent"),
    ...TimelineEventActorField,
    assignee: TimelineAssigneeSchema,
  }),
  Schema.Struct({
    __typename: Schema.Literal("UnassignedEvent"),
    ...TimelineEventActorField,
    assignee: TimelineAssigneeSchema,
  }),
  Schema.Struct({
    __typename: Schema.Literal("RenamedTitleEvent"),
    ...TimelineEventActorField,
    currentTitle: Schema.String,
  }),
  Schema.Struct({
    __typename: Schema.Literal("CrossReferencedEvent"),
    ...TimelineEventActorField,
    source: Schema.Union([
      Schema.Struct({
        __typename: Schema.Literal("PullRequest"),
        ...LinkedPullRequestNodeSchema.fields,
      }),
      Schema.Struct({
        __typename: Schema.Literal("Issue"),
        number: Schema.Number,
        url: Schema.String,
        repository: Schema.Struct({ nameWithOwner: Schema.String }),
      }),
      Schema.Struct({ __typename: otherTypename("PullRequest", "Issue") }),
    ]),
  }),
  Schema.Struct({
    __typename: otherTypename(
      "ClosedEvent",
      "ReopenedEvent",
      "LabeledEvent",
      "UnlabeledEvent",
      "AssignedEvent",
      "UnassignedEvent",
      "RenamedTitleEvent",
      "CrossReferencedEvent",
    ),
  }),
]);

const IssueRowFields = {
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  state: Schema.String,
  stateReason: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
  author: Schema.NullOr(ActorSchema),
};

export const IssueSearchNodeSchema = Schema.Struct({
  __typename: Schema.Literal("Issue"),
  ...IssueRowFields,
  assignees: Schema.Struct({
    nodes: Schema.NullOr(Schema.Array(Schema.NullOr(LoginNameAvatarSchema))),
  }),
  labels: Schema.NullOr(
    Schema.Struct({ nodes: Schema.NullOr(Schema.Array(Schema.NullOr(IssueLabelSchema))) }),
  ),
  comments: Schema.Struct({ totalCount: Schema.Number }),
});
export type NodesIssue = typeof IssueSearchNodeSchema.Type;

export const IssueSearchSchema = Schema.Struct({
  search: Schema.Struct({
    pageInfo: PageInfoSchema,
    nodes: Schema.NullOr(
      Schema.Array(
        Schema.NullOr(
          Schema.Union([
            IssueSearchNodeSchema,
            Schema.Struct({ __typename: otherTypename("Issue") }),
          ]),
        ),
      ),
    ),
  }),
});
export type IssueSearchResult = typeof IssueSearchSchema.Type;

export const IssueDetailSchema = Schema.Struct({
  viewer: Schema.Struct({ login: Schema.String }),
  repository: Schema.NullOr(
    Schema.Struct({
      viewerPermission: Schema.NullOr(Schema.String),
      issue: Schema.NullOr(
        Schema.Struct({
          ...IssueRowFields,
          assignees: Schema.Struct({
            pageInfo: PageInfoSchema,
            nodes: Schema.NullOr(Schema.Array(Schema.NullOr(LoginNameAvatarSchema))),
          }),
          labels: Schema.NullOr(
            Schema.Struct({
              pageInfo: PageInfoSchema,
              nodes: Schema.NullOr(Schema.Array(Schema.NullOr(IssueLabelSchema))),
            }),
          ),
          body: Schema.String,
          viewerCanUpdate: Schema.Boolean,
          viewerCanClose: Schema.Boolean,
          viewerCanReopen: Schema.Boolean,
          reactionGroups: Schema.NullOr(Schema.Array(ReactionGroupSchema)),
          comments: Schema.Struct({
            totalCount: Schema.Number,
            pageInfo: PreviousPageInfoSchema,
            nodes: Schema.NullOr(Schema.Array(Schema.NullOr(IssueCommentNodeSchema))),
          }),
          closedByPullRequestsReferences: Schema.NullOr(
            Schema.Struct({
              pageInfo: PageInfoSchema,
              nodes: Schema.NullOr(Schema.Array(Schema.NullOr(LinkedPullRequestNodeSchema))),
            }),
          ),
          timelineItems: Schema.Struct({
            nodes: Schema.NullOr(Schema.Array(Schema.NullOr(IssueTimelineItemSchema))),
          }),
        }),
      ),
    }),
  ),
});
export type IssueDetailResult = typeof IssueDetailSchema.Type;

export const IssueCommentsSchema = Schema.Struct({
  viewer: Schema.Struct({ login: Schema.String }),
  repository: Schema.NullOr(
    Schema.Struct({
      issue: Schema.NullOr(
        Schema.Struct({
          comments: Schema.Struct({
            pageInfo: PreviousPageInfoSchema,
            nodes: Schema.NullOr(Schema.Array(Schema.NullOr(IssueCommentNodeSchema))),
          }),
        }),
      ),
    }),
  ),
});
export type IssueCommentsResult = typeof IssueCommentsSchema.Type;

export const IssueCandidatesSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      labels: Schema.NullOr(
        Schema.Struct({
          pageInfo: HasNextPageOnlySchema,
          nodes: Schema.NullOr(Schema.Array(Schema.NullOr(TeamOrIssueLabelSchema))),
        }),
      ),
      assignableUsers: Schema.Struct({
        pageInfo: HasNextPageOnlySchema,
        nodes: Schema.NullOr(Schema.Array(Schema.NullOr(LoginNameAvatarSchema))),
      }),
    }),
  ),
});
export type IssueCandidatesResult = typeof IssueCandidatesSchema.Type;

export const IssueTemplatesSchema = Schema.Struct({
  repository: Schema.NullOr(
    Schema.Struct({
      templateDirectory: Schema.NullOr(
        Schema.Union([
          Schema.Struct({
            __typename: Schema.Literal("Tree"),
            entries: Schema.NullOr(
              Schema.Array(
                Schema.Struct({
                  name: Schema.String,
                  object: Schema.NullOr(
                    Schema.Union([
                      Schema.Struct({
                        __typename: Schema.Literal("Blob"),
                        text: Schema.NullOr(Schema.String),
                        isTruncated: Schema.Boolean,
                      }),
                      Schema.Struct({ __typename: otherTypename("Blob") }),
                    ]),
                  ),
                }),
              ),
            ),
          }),
          Schema.Struct({ __typename: otherTypename("Tree") }),
        ]),
      ),
      issueTemplates: Schema.NullOr(
        Schema.Array(
          Schema.NullOr(
            Schema.Struct({
              filename: Schema.String,
              name: Schema.String,
              about: Schema.NullOr(Schema.String),
              title: Schema.NullOr(Schema.String),
              body: Schema.NullOr(Schema.String),
              assignees: Schema.Struct({
                nodes: Schema.NullOr(
                  Schema.Array(Schema.NullOr(Schema.Struct({ login: Schema.String }))),
                ),
              }),
              labels: Schema.NullOr(
                Schema.Struct({
                  nodes: Schema.NullOr(
                    Schema.Array(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
                  ),
                }),
              ),
            }),
          ),
        ),
      ),
    }),
  ),
});
export type IssueTemplatesResult = typeof IssueTemplatesSchema.Type;

const FRAG_ISSUE_ROW =
  "number title url state stateReason createdAt updatedAt closedAt author{__typename login avatarUrl...on User{name}}";

export const IssueSearch = defineGraphQlQuery<{
  readonly q: string;
  readonly cursor?: string | null | undefined;
  readonly rows: number;
}>()({
  operationName: "IssueSearch",
  document: `query IssueSearch($q:String! $cursor:String $rows:Int!){search(query:$q type:ISSUE first:$rows after:$cursor){pageInfo{hasNextPage endCursor}nodes{__typename...on Issue{${FRAG_ISSUE_ROW} assignees(first:20){nodes{login name avatarUrl}}labels(first:20){nodes{name color}}comments{totalCount}}}}}`,
  schema: IssueSearchSchema,
});

export const IssueDetail = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
  readonly number: number;
}>()({
  operationName: "IssueDetail",
  document: `query IssueDetail($owner:String! $name:String! $number:Int!){viewer{login}repository(owner:$owner name:$name){viewerPermission issue(number:$number){${FRAG_ISSUE_ROW} assignees(first:100){pageInfo{hasNextPage endCursor}nodes{login name avatarUrl}}labels(first:100){pageInfo{hasNextPage endCursor}nodes{name color}}body viewerCanUpdate viewerCanClose viewerCanReopen ${FRAG_REACTIONS} comments(last:100){totalCount pageInfo{hasPreviousPage startCursor}nodes{id author{__typename login avatarUrl}body createdAt url ${FRAG_REACTIONS}}}closedByPullRequestsReferences(first:20 includeClosedPrs:true){pageInfo{hasNextPage endCursor}nodes{number title url state isDraft repository{nameWithOwner}}}timelineItems(last:100 itemTypes:[CLOSED_EVENT REOPENED_EVENT LABELED_EVENT UNLABELED_EVENT ASSIGNED_EVENT UNASSIGNED_EVENT RENAMED_TITLE_EVENT CROSS_REFERENCED_EVENT]){nodes{__typename...on ClosedEvent{id createdAt actor{__typename login avatarUrl}}...on ReopenedEvent{id createdAt actor{__typename login avatarUrl}}...on LabeledEvent{id createdAt actor{__typename login avatarUrl}label{name}}...on UnlabeledEvent{id createdAt actor{__typename login avatarUrl}label{name}}...on AssignedEvent{id createdAt actor{__typename login avatarUrl}assignee{__typename...on User{login name}...on Bot{login}}}...on UnassignedEvent{id createdAt actor{__typename login avatarUrl}assignee{__typename...on User{login name}...on Bot{login}}}...on RenamedTitleEvent{id createdAt actor{__typename login avatarUrl}currentTitle}...on CrossReferencedEvent{id createdAt actor{__typename login avatarUrl}source{__typename...on PullRequest{number title url state isDraft repository{nameWithOwner}}...on Issue{number url repository{nameWithOwner}}}}}}}}}`,
  schema: IssueDetailSchema,
});

export const IssueComments = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
  readonly number: number;
  readonly cursor: string;
}>()({
  operationName: "IssueComments",
  document: `query IssueComments($owner:String! $name:String! $number:Int! $cursor:String!){viewer{login}repository(owner:$owner name:$name){issue(number:$number){comments(last:100 before:$cursor){pageInfo{hasPreviousPage startCursor}nodes{id author{__typename login avatarUrl}body createdAt url ${FRAG_REACTIONS}}}}}}`,
  schema: IssueCommentsSchema,
});

export const IssueLinkMetadata = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
  readonly number: number;
}>()({
  operationName: "IssueLinkMetadata",
  document:
    "query IssueLinkMetadata($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){issue(number:$number){number title url}}}",
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        issue: Schema.NullOr(
          Schema.Struct({ number: Schema.Number, title: Schema.String, url: Schema.String }),
        ),
      }),
    ),
  }),
});

export const IssueNodeId = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
  readonly number: number;
}>()({
  operationName: "IssueNodeId",
  document:
    "query IssueNodeId($owner:String! $name:String! $number:Int!){repository(owner:$owner name:$name){issue(number:$number){id state stateReason}}}",
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        issue: Schema.NullOr(
          Schema.Struct({
            id: Schema.String,
            state: Schema.String,
            stateReason: Schema.NullOr(Schema.String),
          }),
        ),
      }),
    ),
  }),
});

export const IssueCommentScope = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
  readonly number: number;
  readonly commentId: string;
}>()({
  operationName: "IssueCommentScope",
  document:
    "query IssueCommentScope($owner:String! $name:String! $number:Int! $commentId:ID!){repository(owner:$owner name:$name){issue(number:$number){id}}node(id:$commentId){__typename...on IssueComment{issue{id}}}}",
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({ issue: Schema.NullOr(Schema.Struct({ id: Schema.String })) }),
    ),
    node: Schema.NullOr(
      Schema.Union([
        Schema.Struct({
          __typename: Schema.Literal("IssueComment"),
          issue: Schema.Struct({ id: Schema.String }),
        }),
        Schema.Struct({ __typename: otherTypename("IssueComment") }),
      ]),
    ),
  }),
});

export const IssueCandidates = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
}>()({
  operationName: "IssueCandidates",
  document:
    "query IssueCandidates($owner:String! $name:String!){repository(owner:$owner name:$name){labels(first:100){pageInfo{hasNextPage}nodes{name color description}}assignableUsers(first:100){pageInfo{hasNextPage}nodes{login name avatarUrl}}}}",
  schema: IssueCandidatesSchema,
});

export const IssueTemplates = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
}>()({
  operationName: "IssueTemplates",
  document:
    'query IssueTemplates($owner:String! $name:String!){repository(owner:$owner name:$name){templateDirectory:object(expression:"HEAD:.github/ISSUE_TEMPLATE"){__typename...on Tree{entries{name object{__typename...on Blob{text isTruncated}}}}}issueTemplates{filename name about title body assignees(first:25){nodes{login}}labels(first:50){nodes{name}}}}}',
  schema: IssueTemplatesSchema,
});

export const IssueViewer = defineGraphQlQuery<Readonly<Record<string, never>>>()({
  operationName: "IssueViewer",
  document: "query IssueViewer{viewer{login}}",
  schema: Schema.Struct({ viewer: Schema.Struct({ login: Schema.String }) }),
});

export const IssueCollections = defineGraphQlQuery<{
  readonly owner: string;
  readonly name: string;
  readonly number: number;
  readonly labelsCursor?: string | null | undefined;
  readonly assigneesCursor?: string | null | undefined;
  readonly closingPullRequestsCursor?: string | null | undefined;
  readonly withLabels: boolean;
  readonly withAssignees: boolean;
  readonly withClosingPullRequests: boolean;
}>()({
  operationName: "IssueCollections",
  document:
    "query IssueCollections($owner:String! $name:String! $number:Int! $labelsCursor:String $assigneesCursor:String $closingPullRequestsCursor:String $withLabels:Boolean! $withAssignees:Boolean! $withClosingPullRequests:Boolean!){repository(owner:$owner name:$name){issue(number:$number){labels(first:100 after:$labelsCursor)@include(if:$withLabels){pageInfo{hasNextPage endCursor}nodes{name color}}assignees(first:100 after:$assigneesCursor)@include(if:$withAssignees){pageInfo{hasNextPage endCursor}nodes{login name avatarUrl}}closedByPullRequestsReferences(first:100 after:$closingPullRequestsCursor includeClosedPrs:true)@include(if:$withClosingPullRequests){pageInfo{hasNextPage endCursor}nodes{number title url state isDraft repository{nameWithOwner}}}}}}",
  schema: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        issue: Schema.NullOr(
          Schema.Struct({
            labels: Schema.optionalKey(
              Schema.NullOr(
                Schema.Struct({
                  pageInfo: PageInfoSchema,
                  nodes: Schema.NullOr(Schema.Array(Schema.NullOr(IssueLabelSchema))),
                }),
              ),
            ),
            assignees: Schema.optionalKey(
              Schema.Struct({
                pageInfo: PageInfoSchema,
                nodes: Schema.NullOr(Schema.Array(Schema.NullOr(LoginNameAvatarSchema))),
              }),
            ),
            closedByPullRequestsReferences: Schema.optionalKey(
              Schema.NullOr(
                Schema.Struct({
                  pageInfo: PageInfoSchema,
                  nodes: Schema.NullOr(Schema.Array(Schema.NullOr(LinkedPullRequestNodeSchema))),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  }),
});
