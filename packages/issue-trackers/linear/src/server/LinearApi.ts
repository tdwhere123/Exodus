/**
 * Linear's GraphQL API, signed with the API key saved in Settings. A rate-limit refusal
 * arrives as HTTP 429 or as a `RATELIMITED` GraphQL error on a 400; both map to `rate-limited`.
 */
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";
import { LINEAR_KIND } from "../shared/issueUrl.ts";
import { IssueTrackerError } from "@exodus/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@exodus/source-control-core/server/IssueTrackerHost";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";

import {
  decodeTemplateData,
  T3_COMMENT_CREATE_MUTATION,
  T3_COMMENT_REACTIONS_QUERY,
  T3_COMMENTS_QUERY,
  T3_ISSUE_CREATE_MUTATION,
  T3_ISSUE_QUERY,
  T3_ISSUE_REACTIONS_QUERY,
  T3_ISSUE_UPDATE_MUTATION,
  T3_ISSUES_QUERY,
  T3_REACTION_CREATE_MUTATION,
  T3_REACTION_DELETE_MUTATION,
  T3_TEAM_QUERY,
  T3_VIEWER_QUERY,
  T3CommentCreateResult,
  T3CommentReactionsResult,
  T3CommentsResult,
  T3IssueCreateResult,
  T3IssueReactionsResult,
  T3IssueResult,
  T3IssuesResult,
  T3IssueUpdateResult,
  T3ReactionCreateResult,
  T3ReactionDeleteResult,
  T3TeamResult,
  T3ViewerResult,
  type CommentCreateInput,
  type IssueCreateInput,
  type IssueFilter,
  type IssueUpdateInput,
  type LinearComment,
  type LinearIssue,
  type LinearIssueDetail,
  type LinearReaction,
  type LinearTeamScope,
  type LinearTemplateData,
  type LinearUser,
} from "./linearSchema.ts";

export type {
  CommentCreateInput,
  IssueCreateInput,
  IssueFilter,
  IssueUpdateInput,
  LinearAttachment,
  LinearComment,
  LinearHistoryEntry,
  LinearIssue,
  LinearIssueDetail,
  LinearReaction,
  LinearTeamLabel,
  LinearTeamScope,
  LinearTemplate,
  LinearUser,
  LinearWorkflowState,
} from "./linearSchema.ts";

export const KIND = LINEAR_KIND;
const DEFAULT_API_URL = "https://api.linear.app/graphql";
const LINEAR_RESET_HEADERS = [
  "x-ratelimit-requests-reset",
  "x-ratelimit-complexity-reset",
] as const;

const LinearApiConfig = Config.all({
  apiUrl: Config.String("EXODUS_LINEAR_API_URL").pipe(Config.withDefault(DEFAULT_API_URL)),
});

export class LinearApi extends Context.Service<
  LinearApi,
  {
    /** Who a credential is, and the teams it reaches. Takes the token so it can vet a new one. */
    readonly viewer: (token?: string) => Effect.Effect<
      {
        readonly viewer: LinearUser;
        /** The workspace's URL key, the first path segment of its issue links. */
        readonly workspace: string;
        readonly teams: ReadonlyArray<{
          readonly id: string;
          readonly key: string;
          readonly name: string;
        }>;
      },
      IssueTrackerError
    >;
    readonly listIssues: (input: {
      readonly filter: IssueFilter;
      readonly first: number;
      readonly after?: string | undefined;
      readonly orderBy: "updatedAt" | "createdAt";
    }) => Effect.Effect<
      { readonly nodes: ReadonlyArray<LinearIssue>; readonly nextCursor: string | null },
      IssueTrackerError
    >;
    /** Null when Linear has no issue by that identifier, or the credential cannot see it. */
    readonly getIssue: (
      identifier: string,
      comments: number,
    ) => Effect.Effect<LinearIssueDetail | null, IssueTrackerError>;
    readonly getComments: (input: {
      readonly identifier: string;
      readonly first: number;
      readonly after: string;
    }) => Effect.Effect<
      { readonly nodes: ReadonlyArray<LinearComment>; readonly nextCursor: string | null },
      IssueTrackerError
    >;
    readonly getTeam: (key: string) => Effect.Effect<LinearTeamScope | null, IssueTrackerError>;
    readonly createIssue: (
      input: IssueCreateInput,
    ) => Effect.Effect<{ readonly identifier: string; readonly url: string }, IssueTrackerError>;
    readonly updateIssue: (
      identifier: string,
      input: IssueUpdateInput,
    ) => Effect.Effect<void, IssueTrackerError>;
    readonly createComment: (input: CommentCreateInput) => Effect.Effect<void, IssueTrackerError>;
    readonly createReaction: (input: {
      readonly issueId?: string | undefined;
      readonly commentId?: string | undefined;
      readonly emoji: string;
    }) => Effect.Effect<void, IssueTrackerError>;
    readonly deleteReaction: (id: string) => Effect.Effect<void, IssueTrackerError>;
    /** Reactions on an issue (by identifier) or a comment (by id), to find the viewer's own. */
    readonly listReactions: (input: {
      readonly issueId?: string | undefined;
      readonly commentId?: string | undefined;
    }) => Effect.Effect<
      {
        /** The issue the reactions hang off: the one asked for, or the comment's own. */
        readonly issueId: string | null;
        readonly reactions: ReadonlyArray<LinearReaction>;
      },
      IssueTrackerError
    >;
  }
>()("@exodus/issue-tracker-linear/server/LinearApi") {}

const fail = (
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  extra: { readonly retryAt?: number; readonly cause?: unknown } = {},
) =>
  new IssueTrackerError({
    tracker: KIND,
    operation,
    reason,
    detail,
    ...(extra.retryAt === undefined ? {} : { retryAt: extra.retryAt }),
    ...(extra.cause === undefined ? {} : { cause: extra.cause }),
  });

/** Linear's answer as the tracker's error. Linear writes its messages for people. */
const toTrackerError = (
  operation: string,
  error: forgeHttp.ForgeGraphQlExecutionError,
): IssueTrackerError => {
  switch (error._tag) {
    case "ForgeHttpDecodeError":
      return fail(operation, "failed", "Linear returned an unexpected body.", { cause: error });
    case "ForgeHttpTransportError":
      return fail(operation, "failed", "Linear could not be reached.", { cause: error });
    case "ForgeHttpStatusError":
      if (error.rateLimited) {
        return fail(
          operation,
          "rate-limited",
          "Linear's rate limit was reached.",
          error.retryAt === undefined ? {} : { retryAt: error.retryAt },
        );
      }
      if (error.status === 401 || error.status === 403) {
        return fail(operation, "unauthenticated", "Linear rejected the API key.");
      }
      return fail(
        operation,
        "failed",
        `Linear returned HTTP ${error.status} with an unexpected body.`,
      );
    case "ForgeGraphQlError": {
      if (error.rateLimited) {
        return fail(
          operation,
          "rate-limited",
          "Linear's rate limit was reached.",
          error.retryAt === undefined ? {} : { retryAt: error.retryAt },
        );
      }
      const hasAuthError = error.errors.some(
        (entry) => entry.extensions?.["code"] === "AUTHENTICATION_ERROR",
      );
      if (error.status === 401 || error.status === 403 || hasAuthError) {
        return fail(operation, "unauthenticated", "Linear rejected the API key.");
      }
      return fail(
        operation,
        "failed",
        error.errors[0]?.message.trim() || "Linear refused the request.",
      );
    }
  }
};

const nextCursor = (pageInfo: {
  readonly hasNextPage: boolean;
  readonly endCursor: string | null;
}) => (pageInfo.hasNextPage ? pageInfo.endCursor : null);

export const make = Effect.gen(function* () {
  // Only a default-carrying string: nothing in the environment can make it fail.
  const config = yield* LinearApiConfig.pipe(Effect.orDie);
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;

  const storedToken = (operation: string) =>
    host.credentials
      .get(KIND)
      .pipe(
        Effect.flatMap(
          Effect.fromOption(() =>
            fail(operation, "unauthenticated", "Linear is not connected on this server."),
          ),
        ),
      );

  const execute = Effect.fn("LinearApi.execute")(function* <A, E>(
    operation: string,
    operationName: string,
    query: string,
    variables: Readonly<Record<string, unknown>> | undefined,
    schema: Schema.Codec<A, E, never, never>,
    token?: string,
  ): Effect.fn.Return<A, IssueTrackerError> {
    yield* Effect.annotateCurrentSpan({ "linear.operation": operation });
    const key = token ?? (yield* storedToken(operation));
    return yield* forgeHttp
      .executeGraphQl({
        url: config.apiUrl,
        client: httpClient,
        operationName,
        query,
        ...(variables === undefined ? {} : { variables }),
        // A personal API key goes in as-is; `Bearer` is for OAuth tokens, which this is not.
        headers: { authorization: key },
        resetEpochMsHeaders: LINEAR_RESET_HEADERS,
        schema,
      })
      .pipe(Effect.mapError((error) => toTrackerError(operation, error)));
  });

  const applied = (operation: string, result: { readonly success: boolean }) =>
    result.success
      ? Effect.void
      : Effect.fail(fail(operation, "failed", "Linear did not apply the change."));

  const viewer: LinearApi["Service"]["viewer"] = (token) =>
    execute("viewer", "T3Viewer", T3_VIEWER_QUERY, undefined, T3ViewerResult, token).pipe(
      Effect.map((data) => ({
        viewer: data.viewer,
        workspace: data.organization.urlKey,
        teams: data.teams.nodes,
      })),
    );

  const listIssues: LinearApi["Service"]["listIssues"] = (input) =>
    execute(
      "listIssues",
      "T3Issues",
      T3_ISSUES_QUERY,
      {
        first: input.first,
        after: input.after ?? null,
        filter: input.filter,
        orderBy: input.orderBy,
      },
      T3IssuesResult,
    ).pipe(
      Effect.map((data) => ({
        nodes: data.issues.nodes,
        nextCursor: nextCursor(data.issues.pageInfo),
      })),
    );

  const getIssue: LinearApi["Service"]["getIssue"] = (identifier, comments) =>
    execute(
      "getIssue",
      "T3Issue",
      T3_ISSUE_QUERY,
      { id: identifier, comments },
      T3IssueResult,
    ).pipe(
      Effect.map((data) => data.issue),
      // Linear answers an unknown identifier with an error and no data, not with null.
      Effect.catchIf(
        (error) => error.reason === "failed" && /not found/i.test(error.detail),
        () => Effect.succeed(null),
      ),
    );

  const getComments: LinearApi["Service"]["getComments"] = (input) =>
    execute(
      "getComments",
      "T3Comments",
      T3_COMMENTS_QUERY,
      { id: input.identifier, first: input.first, after: input.after },
      T3CommentsResult,
    ).pipe(
      Effect.flatMap((data) =>
        data.issue === null
          ? Effect.fail(fail("getComments", "not-found", "This issue no longer exists."))
          : Effect.succeed({
              nodes: data.issue.comments.nodes,
              nextCursor: nextCursor(data.issue.comments.pageInfo),
            }),
      ),
    );

  const getTeam: LinearApi["Service"]["getTeam"] = (key) =>
    execute("getTeam", "T3Team", T3_TEAM_QUERY, { key }, T3TeamResult).pipe(
      Effect.map((data) => {
        const team = data.teams.nodes[0];
        if (team === undefined) return null;
        return {
          team: {
            ...team,
            templates: {
              nodes: team.templates.nodes.map((template) => ({
                ...template,
                templateData: Option.getOrElse(
                  decodeTemplateData(template.templateData),
                  (): LinearTemplateData => ({}),
                ),
              })),
            },
          },
          workspaceLabels: data.issueLabels.nodes,
          truncated:
            team.states.pageInfo.hasNextPage ||
            team.labels.pageInfo.hasNextPage ||
            team.members.pageInfo.hasNextPage ||
            data.issueLabels.pageInfo.hasNextPage,
        };
      }),
    );

  const createIssue: LinearApi["Service"]["createIssue"] = (input) =>
    execute(
      "createIssue",
      "T3IssueCreate",
      T3_ISSUE_CREATE_MUTATION,
      { input },
      T3IssueCreateResult,
    ).pipe(
      Effect.flatMap(({ issueCreate }) =>
        issueCreate.success && issueCreate.issue !== null
          ? Effect.succeed(issueCreate.issue)
          : Effect.fail(fail("createIssue", "failed", "Linear did not create the issue.")),
      ),
    );

  const updateIssue: LinearApi["Service"]["updateIssue"] = (identifier, input) =>
    execute(
      "updateIssue",
      "T3IssueUpdate",
      T3_ISSUE_UPDATE_MUTATION,
      { id: identifier, input },
      T3IssueUpdateResult,
    ).pipe(Effect.flatMap(({ issueUpdate }) => applied("updateIssue", issueUpdate)));

  const createComment: LinearApi["Service"]["createComment"] = (input) =>
    execute(
      "createComment",
      "T3CommentCreate",
      T3_COMMENT_CREATE_MUTATION,
      { input },
      T3CommentCreateResult,
    ).pipe(Effect.flatMap(({ commentCreate }) => applied("createComment", commentCreate)));

  const createReaction: LinearApi["Service"]["createReaction"] = (input) =>
    execute(
      "createReaction",
      "T3ReactionCreate",
      T3_REACTION_CREATE_MUTATION,
      {
        input:
          input.commentId === undefined
            ? { issueId: input.issueId ?? null, emoji: input.emoji }
            : { commentId: input.commentId, emoji: input.emoji },
      },
      T3ReactionCreateResult,
    ).pipe(Effect.flatMap(({ reactionCreate }) => applied("createReaction", reactionCreate)));

  const deleteReaction: LinearApi["Service"]["deleteReaction"] = (id) =>
    execute(
      "deleteReaction",
      "T3ReactionDelete",
      T3_REACTION_DELETE_MUTATION,
      { id },
      T3ReactionDeleteResult,
    ).pipe(Effect.flatMap(({ reactionDelete }) => applied("deleteReaction", reactionDelete)));

  const listReactions: LinearApi["Service"]["listReactions"] = (input) =>
    input.commentId === undefined
      ? execute(
          "listReactions",
          "T3IssueReactions",
          T3_ISSUE_REACTIONS_QUERY,
          { id: input.issueId ?? "" },
          T3IssueReactionsResult,
        ).pipe(
          Effect.map((data) => ({
            issueId: input.issueId ?? null,
            reactions: data.issue.reactions,
          })),
        )
      : execute(
          "listReactions",
          "T3CommentReactions",
          T3_COMMENT_REACTIONS_QUERY,
          { id: input.commentId ?? "" },
          T3CommentReactionsResult,
        ).pipe(
          Effect.map((data) => ({
            issueId: data.comment.issue?.id ?? null,
            reactions: data.comment.reactions,
          })),
        );

  return LinearApi.of({
    viewer,
    listIssues,
    getIssue,
    getComments,
    getTeam,
    createIssue,
    updateIssue,
    createComment,
    createReaction,
    deleteReaction,
    listReactions,
  });
});

export const layer = Layer.effect(LinearApi, make);
