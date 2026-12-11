/**
 * Minimal Effect Schema definitions and GraphQL documents for the Linear tracker operations.
 */
import * as Schema from "effect/Schema";

export interface IssueFilter {
  readonly assignee?: unknown;
  readonly creator?: unknown;
  readonly subscribers?: unknown;
  readonly state?: unknown;
  readonly team?: unknown;
  readonly number?: unknown;
  readonly searchableContent?: unknown;
  readonly and?: ReadonlyArray<IssueFilter>;
  readonly [key: string]: unknown;
}

export interface IssueCreateInput {
  readonly teamId: string;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly labelIds?: ReadonlyArray<string> | undefined;
  readonly assigneeId?: string | null | undefined;
}

export interface IssueUpdateInput {
  readonly title?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly labelIds?: ReadonlyArray<string> | undefined;
  readonly assigneeId?: string | null | undefined;
  readonly stateId?: string | null | undefined;
}

export interface CommentCreateInput {
  readonly issueId: string;
  readonly body: string;
}

export const LinearUser = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  displayName: Schema.String,
  email: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
});
export type LinearUser = typeof LinearUser.Type;

export const LinearBot = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  userDisplayName: Schema.NullOr(Schema.String),
  avatarUrl: Schema.NullOr(Schema.String),
});

export const LinearWorkflowState = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.String,
  position: Schema.Number,
});
export type LinearWorkflowState = typeof LinearWorkflowState.Type;

export const LinearLabel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.String,
});

export const LinearTeamLabel = Schema.Struct({
  ...LinearLabel.fields,
  description: Schema.NullOr(Schema.String),
});
export type LinearTeamLabel = typeof LinearTeamLabel.Type;

export const LinearReaction = Schema.Struct({
  id: Schema.String,
  emoji: Schema.String,
  user: LinearUser,
});
export type LinearReaction = typeof LinearReaction.Type;

export const LinearComment = Schema.Struct({
  id: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  url: Schema.String,
  user: Schema.NullOr(LinearUser),
  botActor: Schema.NullOr(LinearBot),
  reactions: Schema.Array(LinearReaction),
});
export type LinearComment = typeof LinearComment.Type;

const LinearIssueCommonFields = {
  id: Schema.String,
  identifier: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  completedAt: Schema.NullOr(Schema.String),
  canceledAt: Schema.NullOr(Schema.String),
  state: LinearWorkflowState,
  creator: Schema.NullOr(LinearUser),
  botActor: Schema.NullOr(LinearBot),
  assignee: Schema.NullOr(LinearUser),
  labels: Schema.Struct({ nodes: Schema.Array(LinearLabel) }),
};

export const LinearIssue = Schema.Struct({
  ...LinearIssueCommonFields,
  team: Schema.Struct({ key: Schema.String }),
});
export type LinearIssue = typeof LinearIssue.Type;

const LinearPageInfo = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: Schema.NullOr(Schema.String),
});

export const LinearAttachment = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
  sourceType: Schema.NullOr(Schema.String),
  metadata: Schema.Unknown,
});
export type LinearAttachment = typeof LinearAttachment.Type;

export const LinearHistoryEntry = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
  actor: Schema.NullOr(LinearUser),
  botActor: Schema.NullOr(LinearBot),
  fromState: Schema.NullOr(LinearWorkflowState),
  toState: Schema.NullOr(LinearWorkflowState),
  fromAssignee: Schema.NullOr(LinearUser),
  toAssignee: Schema.NullOr(LinearUser),
  addedLabels: Schema.NullOr(Schema.Array(LinearLabel)),
  removedLabels: Schema.NullOr(Schema.Array(LinearLabel)),
  fromTitle: Schema.NullOr(Schema.String),
  toTitle: Schema.NullOr(Schema.String),
});
export type LinearHistoryEntry = typeof LinearHistoryEntry.Type;

export const LinearTemplateData = Schema.Struct({
  title: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.Unknown),
  descriptionData: Schema.optional(Schema.Unknown),
  labelIds: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  assigneeId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type LinearTemplateData = typeof LinearTemplateData.Type;
export const decodeTemplateData = Schema.decodeUnknownOption(
  Schema.Union([Schema.fromJsonString(LinearTemplateData), LinearTemplateData]),
);

const RawTemplate = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  content: Schema.NullOr(Schema.String),
  type: Schema.String,
  hasFormFields: Schema.Boolean,
  templateData: Schema.Unknown,
});

/** A template with its data read: Linear sends it as a JSON string, and has sent an object. */
export interface LinearTemplate extends Omit<typeof RawTemplate.Type, "templateData"> {
  readonly templateData: LinearTemplateData;
}

const LinearTeamDetail = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  name: Schema.String,
  states: Schema.Struct({ nodes: Schema.Array(LinearWorkflowState), pageInfo: LinearPageInfo }),
  labels: Schema.Struct({ nodes: Schema.Array(LinearTeamLabel), pageInfo: LinearPageInfo }),
  members: Schema.Struct({ nodes: Schema.Array(LinearUser), pageInfo: LinearPageInfo }),
  templates: Schema.Struct({ nodes: Schema.Array(RawTemplate) }),
});

export const LinearIssueDetail = Schema.Struct({
  ...LinearIssueCommonFields,
  description: Schema.NullOr(Schema.String),
  team: Schema.Struct({
    key: Schema.String,
    states: Schema.Struct({ nodes: Schema.Array(LinearWorkflowState) }),
  }),
  comments: Schema.Struct({ nodes: Schema.Array(LinearComment), pageInfo: LinearPageInfo }),
  reactions: Schema.Array(LinearReaction),
  attachments: Schema.Struct({ nodes: Schema.Array(LinearAttachment) }),
  history: Schema.Struct({ nodes: Schema.Array(LinearHistoryEntry) }),
});
export type LinearIssueDetail = typeof LinearIssueDetail.Type;

/** The team with the workspace-wide labels that any of its issues may also carry. */
export interface LinearTeamScope {
  readonly team: Omit<typeof LinearTeamDetail.Type, "templates"> & {
    readonly templates: { readonly nodes: ReadonlyArray<LinearTemplate> };
  };
  readonly workspaceLabels: ReadonlyArray<LinearTeamLabel>;
  /** Linear had more than one page of something; a missing label or member may still exist. */
  readonly truncated: boolean;
}

export const T3ViewerResult = Schema.Struct({
  viewer: LinearUser,
  organization: Schema.Struct({ urlKey: Schema.String }),
  teams: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({ id: Schema.String, key: Schema.String, name: Schema.String }),
    ),
  }),
});

export const T3IssuesResult = Schema.Struct({
  issues: Schema.Struct({ nodes: Schema.Array(LinearIssue), pageInfo: LinearPageInfo }),
});

export const T3IssueResult = Schema.Struct({
  issue: Schema.NullOr(LinearIssueDetail),
});

export const T3CommentsResult = Schema.Struct({
  issue: Schema.NullOr(
    Schema.Struct({
      comments: Schema.Struct({ nodes: Schema.Array(LinearComment), pageInfo: LinearPageInfo }),
    }),
  ),
});

export const T3TeamResult = Schema.Struct({
  teams: Schema.Struct({ nodes: Schema.Array(LinearTeamDetail) }),
  issueLabels: Schema.Struct({ nodes: Schema.Array(LinearTeamLabel), pageInfo: LinearPageInfo }),
});

export const T3IssueCreateResult = Schema.Struct({
  issueCreate: Schema.Struct({
    success: Schema.Boolean,
    issue: Schema.NullOr(Schema.Struct({ identifier: Schema.String, url: Schema.String })),
  }),
});

const SuccessPayload = Schema.Struct({ success: Schema.Boolean });
export const T3IssueUpdateResult = Schema.Struct({ issueUpdate: SuccessPayload });
export const T3CommentCreateResult = Schema.Struct({ commentCreate: SuccessPayload });
export const T3ReactionCreateResult = Schema.Struct({ reactionCreate: SuccessPayload });
export const T3ReactionDeleteResult = Schema.Struct({ reactionDelete: SuccessPayload });

export const T3IssueReactionsResult = Schema.Struct({
  issue: Schema.Struct({ reactions: Schema.Array(LinearReaction) }),
});

export const T3CommentReactionsResult = Schema.Struct({
  comment: Schema.Struct({
    issue: Schema.NullOr(Schema.Struct({ id: Schema.String })),
    reactions: Schema.Array(LinearReaction),
  }),
});

const FRAG_USER = "id name displayName email avatarUrl";
const FRAG_BOT = "name userDisplayName avatarUrl";
const FRAG_STATE = "id name type position";
const FRAG_LABEL = "id name color";
const FRAG_TEAM_LABEL = `${FRAG_LABEL} description`;
const FRAG_REACTION = `id emoji user{${FRAG_USER}}`;
const FRAG_COMMENT = `id body createdAt url user{${FRAG_USER}} botActor{${FRAG_BOT}} reactions{${FRAG_REACTION}}`;
const FRAG_PAGE_INFO = "hasNextPage endCursor";
const FRAG_ISSUE_SUMMARY_NO_TEAM = `id identifier number title url createdAt updatedAt completedAt canceledAt state{${FRAG_STATE}} creator{${FRAG_USER}} botActor{${FRAG_BOT}} assignee{${FRAG_USER}} labels{nodes{${FRAG_LABEL}}}`;

export const T3_VIEWER_QUERY = `query T3Viewer{viewer{${FRAG_USER}}organization{urlKey}teams(first:250){nodes{id key name}}}`;
export const T3_ISSUES_QUERY = `query T3Issues($first:Int! $after:String $filter:IssueFilter! $orderBy:PaginationOrderBy!){issues(first:$first after:$after filter:$filter orderBy:$orderBy){nodes{${FRAG_ISSUE_SUMMARY_NO_TEAM} team{key}}pageInfo{${FRAG_PAGE_INFO}}}}`;
export const T3_ISSUE_QUERY = `query T3Issue($id:String! $comments:Int!){issue(id:$id){${FRAG_ISSUE_SUMMARY_NO_TEAM} description team{key states(first:100){nodes{${FRAG_STATE}}}}comments(first:$comments orderBy:createdAt){nodes{${FRAG_COMMENT}}pageInfo{${FRAG_PAGE_INFO}}}reactions{${FRAG_REACTION}}attachments(first:50){nodes{url title sourceType metadata}}history(first:100 orderBy:createdAt){nodes{id createdAt actor{${FRAG_USER}}botActor{${FRAG_BOT}}fromState{${FRAG_STATE}}toState{${FRAG_STATE}}fromAssignee{${FRAG_USER}}toAssignee{${FRAG_USER}}addedLabels{${FRAG_LABEL}}removedLabels{${FRAG_LABEL}}fromTitle toTitle}}}}`;
export const T3_COMMENTS_QUERY = `query T3Comments($id:String! $first:Int! $after:String){issue(id:$id){comments(first:$first after:$after orderBy:createdAt){nodes{${FRAG_COMMENT}}pageInfo{${FRAG_PAGE_INFO}}}}}`;
export const T3_TEAM_QUERY = `query T3Team($key:String!){teams(first:1 filter:{key:{eq:$key}}){nodes{id key name states(first:100){nodes{${FRAG_STATE}}pageInfo{${FRAG_PAGE_INFO}}}labels(first:250){nodes{${FRAG_TEAM_LABEL}}pageInfo{${FRAG_PAGE_INFO}}}members(first:250){nodes{${FRAG_USER}}pageInfo{${FRAG_PAGE_INFO}}}templates{nodes{id name description content type hasFormFields templateData}}}}issueLabels(first:250 filter:{team:{null:true}}){nodes{${FRAG_TEAM_LABEL}}pageInfo{${FRAG_PAGE_INFO}}}}`;
export const T3_ISSUE_CREATE_MUTATION = `mutation T3IssueCreate($input:IssueCreateInput!){issueCreate(input:$input){success issue{identifier url}}}`;
export const T3_ISSUE_UPDATE_MUTATION = `mutation T3IssueUpdate($id:String! $input:IssueUpdateInput!){issueUpdate(id:$id input:$input){success}}`;
export const T3_COMMENT_CREATE_MUTATION = `mutation T3CommentCreate($input:CommentCreateInput!){commentCreate(input:$input){success}}`;
export const T3_REACTION_CREATE_MUTATION = `mutation T3ReactionCreate($input:ReactionCreateInput!){reactionCreate(input:$input){success}}`;
export const T3_REACTION_DELETE_MUTATION = `mutation T3ReactionDelete($id:String!){reactionDelete(id:$id){success}}`;
export const T3_ISSUE_REACTIONS_QUERY = `query T3IssueReactions($id:String!){issue(id:$id){reactions{${FRAG_REACTION}}}}`;
export const T3_COMMENT_REACTIONS_QUERY = `query T3CommentReactions($id:String!){comment(id:$id){issue{id}reactions{${FRAG_REACTION}}}}`;
