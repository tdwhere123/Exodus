/**
 * Azure DevOps work items as an issue tracker, over `az`. Work items belong to a project, so the
 * scope is `organization/project` and every call names the organization. Listing is a WIQL
 * query paged by a `(changedDate, id)` keyset cursor, because WIQL has no offset.
 */
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import {
  IssueTrackerKind,
  type IssueCapabilities,
  type IssueLinkedPullRequest,
  type IssueViewerPermissions,
} from "@exodus/contracts/workspace";
import {
  IssueTrackerError,
  type IssueTrackerApi,
} from "@exodus/source-control-core/server/IssueTracker";

import * as AzureDevOpsCli from "../cli/AzureDevOpsCli.ts";
import {
  closedStateNames,
  decodeCommentsJson,
  decodeMembersJson,
  decodeTagsJson,
  decodeTeamsJson,
  decodeUpdatesJson,
  decodeWiqlJson,
  decodeWorkItemJson,
  decodeWorkItemsJson,
  decodeWorkItemTypesJson,
  ISSUE_LIST_FIELDS,
  parseIssueListCursor,
  parseScope,
  parseWorkItemNumber,
  pullRequestNumberOf,
  toAssigneeCandidates,
  wiqlInvolvementClause,
  wiqlQuoted,
  wiqlStateClause,
  witInvokeArgs,
  workItemStates,
  type AzureDevOpsWorkItem,
  type ClosedStates,
} from "./azureDevOpsIssueJson.ts";
import { makeAzureDevOpsIssueMutations } from "./azureDevOpsIssueMutations.ts";
import { decodePullRequestJson } from "../pull-request/azureDevOpsPullRequestJson.ts";

const KIND = IssueTrackerKind.make("azure-devops");

const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  labels: true,
  assignees: true,
  // On comments only; a work item itself takes none, and `setReaction` says so.
  reactions: true,
  // Azure has no issue templates. Its work item types are picked here, not by the reader.
  templates: false,
  linkedPullRequests: true,
  events: true,
  search: true,
};

/**
 * Everything granted. Azure states no permission anywhere `az boards` reaches: the answer lives
 * in the security namespaces, behind identity descriptors that would be several calls per work
 * item to resolve. Controls stay live and a viewer who may not use one is told so by Azure.
 */
const VIEWER_PERMISSIONS: IssueViewerPermissions = {
  setState: true,
  comment: true,
  edit: true,
  labels: true,
  assignees: true,
};

const PAGE_SIZE = 100;
const CLOSED_STATES_TTL = Duration.minutes(10);
/** Updates are read a page per `az` process, oldest first, so a long history is bounded. */
const UPDATE_PAGE_LIMIT = 5;
/** Linked pull requests are read one `az` process each, so a work item's links are bounded. */
const LINKED_PULL_REQUEST_LIMIT = 10;

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function reasonFor(error: AzureDevOpsCli.AzureDevOpsCliError): IssueTrackerError["reason"] {
  switch (error._tag) {
    case "AzureDevOpsCliUnavailableError":
      return "missing-tool";
    case "AzureDevOpsCliAuthenticationError":
      return "unauthenticated";
    case "AzureDevOpsCliRateLimitError":
      return "rate-limited";
    case "AzureDevOpsPullRequestNotFoundError":
      return "not-found";
    default:
      return "failed";
  }
}

export const make: Effect.Effect<
  IssueTrackerApi,
  never,
  AzureDevOpsCli.AzureDevOpsCli | FileSystem.FileSystem
> = Effect.gen(function* () {
  const azure = yield* AzureDevOpsCli.AzureDevOpsCli;
  const fs = yield* FileSystem.FileSystem;

  const fail = (operation: string) => (error: AzureDevOpsCli.AzureDevOpsCliError) =>
    new IssueTrackerError({
      tracker: KIND,
      operation,
      reason: reasonFor(error),
      detail: error.detail,
      cause: error,
    });

  const refused = (operation: string, detail: string, cause?: unknown) =>
    new IssueTrackerError({
      tracker: KIND,
      operation,
      reason: "failed",
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const unreadable = (operation: string, cause: unknown) =>
    refused(operation, `Azure DevOps returned an unreadable ${operation} response.`, cause);

  const notFound = (operation: string) =>
    new IssueTrackerError({
      tracker: KIND,
      operation,
      reason: "not-found",
      detail: "Azure DevOps could not find the requested work item.",
    });

  const scoped = (
    operation: string,
    input: { readonly host: string; readonly scope: string },
  ): Effect.Effect<
    { readonly organization: string; readonly project: string },
    IssueTrackerError
  > => {
    const parsed = parseScope(input.host, input.scope);
    return parsed === null
      ? Effect.fail(refused(operation, "An Azure DevOps scope is named `organization/project`."))
      : Effect.succeed(parsed);
  };

  const run = (input: {
    readonly cwd: string;
    readonly operation: string;
    readonly args: ReadonlyArray<string>;
    readonly stdin?: string | undefined;
  }) =>
    azure
      .execute({
        cwd: input.cwd,
        args: [...input.args, "--only-show-errors", "--output", "json"],
        ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
      })
      .pipe(
        Effect.map((result) => result.stdout.trim()),
        Effect.mapError(fail(input.operation)),
      );

  const read = <A>(input: {
    readonly cwd: string;
    readonly operation: string;
    readonly args: ReadonlyArray<string>;
    readonly stdin?: string | undefined;
    readonly decode: (raw: string) => Result.Result<A, unknown>;
  }): Effect.Effect<A, IssueTrackerError> =>
    run(input).pipe(
      Effect.flatMap((raw) => {
        const decoded = input.decode(raw);
        return Result.isSuccess(decoded)
          ? Effect.succeed(decoded.success)
          : Effect.fail(unreadable(input.operation, decoded.failure));
      }),
    );

  /** A request with a body, which `az devops invoke` only takes from a file. */
  const invokeWithBody = Effect.fn("AzureDevOpsIssueTracker.invokeWithBody")(function* (input: {
    readonly cwd: string;
    readonly operation: string;
    readonly args: ReadonlyArray<string>;
    readonly body: unknown;
  }) {
    const unwritable = (cause: unknown) =>
      refused(input.operation, "Could not write the Azure DevOps request body.", cause);
    const file = yield* fs
      .makeTempFileScoped({ prefix: "t3-azure-issue-" })
      .pipe(Effect.mapError(unwritable));
    yield* fs.writeFileString(file, encodeJson(input.body)).pipe(Effect.mapError(unwritable));
    return yield* run({
      cwd: input.cwd,
      operation: input.operation,
      args: [...input.args, "--in-file", file, "--media-type", "application/json"],
    });
  }, Effect.scoped);

  const workItemTypes = (input: {
    readonly cwd: string;
    readonly operation: string;
    readonly organization: string;
    readonly project: string;
  }) =>
    read({
      cwd: input.cwd,
      operation: input.operation,
      // Form layouts can exceed the CLI output cap; only workflow metadata is needed.
      args: [
        ...witInvokeArgs({ ...input, resource: "workitemtypes" }),
        "--query",
        "{value: value[].{name: name, isDisabled: isDisabled || `false`, states: (states || `[]`)[].{name: name, category: category}}}",
      ],
      decode: decodeWorkItemTypesJson,
    }).pipe(Effect.map((types) => types.value));

  // Shares one in-flight workflow read per project; only a success replaces the cached states.
  const workflowReads = yield* Cache.makeWith(
    (key: string) => {
      const [cwd, organization, project] = JSON.parse(key) as [string, string, string];
      return workItemTypes({ cwd, organization, project, operation: "listIssues" }).pipe(
        Effect.map(closedStateNames),
        Effect.tap((closed) => Cache.set(listClosedStates, key, closed)),
      );
    },
    { capacity: Infinity, timeToLive: () => Duration.zero },
  );
  // Each `az` call costs seconds of startup, and a project's states rarely change.
  const listClosedStates: Cache.Cache<string, ClosedStates, IssueTrackerError> =
    yield* Cache.makeWith((key: string) => Cache.get(workflowReads, key), {
      capacity: 256,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? CLOSED_STATES_TTL : Duration.zero),
    });

  const workItem = (input: {
    readonly cwd: string;
    readonly operation: string;
    readonly organization: string;
    readonly project: string;
    readonly number: number;
    readonly closed: ClosedStates;
  }): Effect.Effect<AzureDevOpsWorkItem, IssueTrackerError> =>
    read({
      cwd: input.cwd,
      operation: input.operation,
      args: [
        "boards",
        "work-item",
        "show",
        "--detect",
        "false",
        "--organization",
        input.organization,
        "--id",
        String(input.number),
        "--expand",
        "relations",
      ],
      decode: (raw) => decodeWorkItemJson(raw, input.closed),
    }).pipe(
      Effect.filterOrFail(
        (item) => item !== null,
        () => notFound(input.operation),
      ),
      // `az` addresses a work item by organization and id alone, so one from another project
      // answers too; the scope names a project, and an item outside it is not this scope's.
      Effect.filterOrFail(
        (item) => item.project?.toLowerCase() === input.project.toLowerCase(),
        () => notFound(input.operation),
      ),
    );

  /** The work item as `az` addresses it, or a not-found for a key that names no id. */
  const target = (
    operation: string,
    input: { readonly host: string; readonly scope: string; readonly key: string },
  ) =>
    scoped(operation, input).pipe(
      Effect.flatMap((scope) => {
        const number = parseWorkItemNumber(input.key);
        return number === null
          ? Effect.fail(notFound(operation))
          : Effect.succeed({ ...scope, number });
      }),
    );

  /** Newest first, so the first page is the current discussion and a cursor leads to older ones. */
  const comments = (input: {
    readonly cwd: string;
    readonly operation: string;
    readonly organization: string;
    readonly project: string;
    readonly number: number;
    readonly cursor?: string | undefined;
  }) =>
    read({
      cwd: input.cwd,
      operation: input.operation,
      args: witInvokeArgs({
        ...input,
        resource: "comments",
        route: [`workItemId=${input.number}`],
        apiVersion: "7.1-preview",
        query: [
          `$top=${PAGE_SIZE}`,
          "order=desc",
          "$expand=reactions",
          "api-version=7.1-preview.4",
          ...(input.cursor === undefined ? [] : [`continuationToken=${input.cursor}`]),
        ],
      }),
      decode: decodeCommentsJson,
    }).pipe(Effect.map((page) => ({ ...page, comments: page.comments.toReversed() })));

  const updates = Effect.fn("AzureDevOpsIssueTracker.updates")(function* (input: {
    readonly cwd: string;
    readonly organization: string;
    readonly project: string;
    readonly number: number;
    readonly closed: ClosedStates;
  }) {
    const paged = yield* forgeHttp.paginatePageNumber({
      initialPage: 0,
      maxPages: UPDATE_PAGE_LIMIT,
      fetchPage: (pageIndex) =>
        read({
          cwd: input.cwd,
          operation: "getIssue",
          args: witInvokeArgs({
            ...input,
            resource: "updates",
            route: [`id=${input.number}`],
            query: [
              `$top=${PAGE_SIZE}`,
              ...(pageIndex === 0 ? [] : [`$skip=${pageIndex * PAGE_SIZE}`]),
            ],
          }),
          decode: (raw) => decodeUpdatesJson(raw, input.closed),
        }),
      extract: (answer, pageIndex) => ({
        items: answer.events,
        nextPage: answer.count < PAGE_SIZE ? null : pageIndex + 1,
      }),
    });
    return paged.items;
  });

  const linkedPullRequests = (input: {
    readonly cwd: string;
    readonly organization: string;
    readonly item: AzureDevOpsWorkItem;
  }): Effect.Effect<ReadonlyArray<IssueLinkedPullRequest>, IssueTrackerError> => {
    const numbers = [
      ...new Set(input.item.relations.flatMap((relation) => pullRequestNumberOf(relation) ?? [])),
    ].slice(0, LINKED_PULL_REQUEST_LIMIT);
    return Effect.forEach(
      numbers,
      (number) =>
        read({
          cwd: input.cwd,
          operation: "getIssue",
          args: [
            "repos",
            "pr",
            "show",
            "--detect",
            "false",
            "--organization",
            input.organization,
            "--id",
            String(number),
          ],
          decode: decodePullRequestJson,
        }).pipe(
          Effect.map((pullRequest) =>
            pullRequest === null || pullRequest.location === null
              ? []
              : [
                  {
                    repository: `${pullRequest.location.project}/${pullRequest.location.repository}`,
                    number: pullRequest.number,
                    title: pullRequest.title,
                    url: pullRequest.url,
                    state: pullRequest.state,
                    isDraft: pullRequest.isDraft,
                    // Azure links a pull request to a work item but never says whether completing
                    // it resolves the item; that lives in a completion option nothing reports.
                    closesIssue: false,
                  },
                ],
          ),
          // A link to a pull request this account cannot see is left out, not a failed detail.
          Effect.catchIf(
            (error) => error.reason === "not-found",
            () => Effect.succeed([]),
          ),
        ),
      { concurrency: 2 },
    ).pipe(Effect.map((links) => links.flat()));
  };

  return {
    kind: KIND,
    capabilities: CAPABILITIES,

    // Listing filters with WIQL's `@Me`, so nothing compares against a name. Looking one up
    // needs a profile host that a PAT saved for one organization cannot reach.
    getViewer: () => Effect.succeed("@Me"),

    listIssues: Effect.fn("AzureDevOpsIssueTracker.listIssues")(function* (input) {
      const cursor = input.cursor === undefined ? undefined : parseIssueListCursor(input.cursor);
      if (cursor === null) {
        return yield* refused("listIssues", "The cursor was not one Azure DevOps handed out.");
      }
      const limit = Math.min(Math.max(input.limit, 1), PAGE_SIZE);
      const text = input.query?.trim() ?? "";
      const created = input.sort === "created";
      const dateField = created ? "[System.CreatedDate]" : "[System.ChangedDate]";
      return yield* scoped("listIssues", input).pipe(
        Effect.flatMap((scope) => {
          const key = JSON.stringify([input.cwd, scope.organization, scope.project]);
          const refresh = cursor === undefined && input.refresh === true;
          const closed = refresh ? Cache.get(workflowReads, key) : Cache.get(listClosedStates, key);
          return closed.pipe(Effect.map((closed) => ({ scope, closed })));
        }),
        Effect.flatMap(({ scope, closed }) =>
          invokeWithBody({
            cwd: input.cwd,
            operation: "listIssues",
            args: witInvokeArgs({
              ...scope,
              resource: "wiql",
              method: "POST",
              // One more than the page, which is how a next page reveals itself.
              query: ["timePrecision=true", `$top=${limit + 1}`],
            }),
            body: {
              query:
                `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = ${wiqlQuoted(scope.project)}` +
                wiqlStateClause(input.state, closed) +
                wiqlInvolvementClause(input.involvement) +
                (text.length === 0 ? "" : ` AND [System.Title] CONTAINS ${wiqlQuoted(text)}`) +
                (input.labels ?? [])
                  .map((label) => ` AND [System.Tags] CONTAINS ${wiqlQuoted(label)}`)
                  .join("") +
                (input.assignee === undefined
                  ? ""
                  : ` AND [System.AssignedTo] = ${wiqlQuoted(input.assignee)}`) +
                (cursor === undefined
                  ? ""
                  : ` AND (${dateField} < ${wiqlQuoted(cursor.date)} OR (${dateField} = ${wiqlQuoted(cursor.date)} AND [System.Id] < ${cursor.id}))`) +
                ` ORDER BY ${dateField} DESC, [System.Id] DESC`,
            },
          }).pipe(
            Effect.flatMap((raw) => {
              const decoded = decodeWiqlJson(raw);
              return Result.isSuccess(decoded)
                ? Effect.succeed(decoded.success.workItems ?? [])
                : Effect.fail(unreadable("listIssues", decoded.failure));
            }),
            Effect.flatMap((ids) =>
              ids.length === 0
                ? Effect.succeed({ items: [], nextCursor: null })
                : invokeWithBody({
                    cwd: input.cwd,
                    operation: "listIssues",
                    // az resolves `wit/workitems` to the create route (`workitems/${type}`)
                    // and fails before sending; `workitemsbatch` has a single route.
                    args: witInvokeArgs({ ...scope, resource: "workitemsbatch", method: "POST" }),
                    body: {
                      ids: ids.slice(0, limit).map((row) => row.id),
                      fields: ISSUE_LIST_FIELDS,
                    },
                  }).pipe(
                    Effect.flatMap((raw) => {
                      const decoded = decodeWorkItemsJson(raw, closed);
                      return Result.isSuccess(decoded)
                        ? Effect.succeed(decoded.success)
                        : Effect.fail(unreadable("listIssues", decoded.failure));
                    }),
                    Effect.map((hydrated) => {
                      // The cursor is the last row WIQL sorted, so its order is restored.
                      const position = new Map(ids.map((row, index) => [String(row.id), index]));
                      const items = hydrated.toSorted(
                        (left, right) =>
                          (position.get(left.key) ?? 0) - (position.get(right.key) ?? 0),
                      );
                      const last = items.at(-1);
                      return {
                        items,
                        nextCursor:
                          ids.length > limit && last !== undefined
                            ? `${created ? last.createdAt : last.updatedAt}|${last.key}`
                            : null,
                      };
                    }),
                  ),
            ),
          ),
        ),
      );
    }),

    getIssue: (input) =>
      target("getIssue", input).pipe(
        Effect.flatMap((scope) =>
          workItemTypes({ ...scope, cwd: input.cwd, operation: "getIssue" }).pipe(
            Effect.flatMap((types) => {
              const closed = closedStateNames(types);
              return workItem({ ...scope, cwd: input.cwd, operation: "getIssue", closed }).pipe(
                Effect.map((item) => ({ item, closed, states: workItemStates(types, item) })),
              );
            }),
            Effect.flatMap(({ item, closed, states }) =>
              Effect.all(
                [
                  comments({ ...scope, cwd: input.cwd, operation: "getIssue" }),
                  updates({ ...scope, cwd: input.cwd, closed }),
                  linkedPullRequests({ cwd: input.cwd, organization: scope.organization, item }),
                ],
                { concurrency: 3 },
              ).pipe(
                Effect.map(([conversation, events, links]) => ({
                  ...item,
                  // Its type's own entry, so the category is the one that type gives the name.
                  state: states.find((state) => state.name === item.state.name) ?? item.state,
                  states,
                  // Nothing cheap names the viewer here; the service already read it per host.
                  viewer: null,
                  viewerPermissions: VIEWER_PERMISSIONS,
                  comments: conversation.comments,
                  commentsCursor: conversation.nextCursor,
                  events,
                  linkedPullRequests: links,
                })),
              ),
            ),
          ),
        ),
      ),

    getComments: (input) =>
      target("getComments", input).pipe(
        // `az` would read a `continuationToken=@path` as that local file.
        Effect.filterOrFail(
          () => !input.cursor.startsWith("@"),
          () => refused("getComments", "The cursor was not one Azure DevOps handed out."),
        ),
        Effect.flatMap((scope) =>
          comments({ ...scope, cwd: input.cwd, operation: "getComments", cursor: input.cursor }),
        ),
      ),

    ...makeAzureDevOpsIssueMutations({
      run,
      read,
      invokeWithBody,
      scoped,
      target,
      workItem,
      workItemTypes,
      refused,
      unreadable,
    }),

    listCandidates: (input) =>
      scoped("listCandidates", input).pipe(
        Effect.flatMap((scope) =>
          Effect.all(
            [
              read({
                cwd: input.cwd,
                operation: "listCandidates",
                args: witInvokeArgs({ ...scope, resource: "tags" }),
                decode: decodeTagsJson,
              }).pipe(
                Effect.map((tags) =>
                  tags.value.map((tag) => ({ name: tag.name, color: null, description: null })),
                ),
              ),
              // Nothing in `az boards` lists who a work item may go to; the project's teams are
              // the nearest thing, read a handful at a time.
              read({
                cwd: input.cwd,
                operation: "listCandidates",
                args: [
                  "devops",
                  "team",
                  "list",
                  "--detect",
                  "false",
                  "--organization",
                  scope.organization,
                  "--project",
                  scope.project,
                  "--top",
                  "10",
                ],
                decode: decodeTeamsJson,
              }).pipe(
                Effect.flatMap((teams) =>
                  Effect.forEach(
                    teams,
                    (team) =>
                      read({
                        cwd: input.cwd,
                        operation: "listCandidates",
                        args: [
                          "devops",
                          "team",
                          "list-member",
                          "--detect",
                          "false",
                          "--organization",
                          scope.organization,
                          "--project",
                          scope.project,
                          "--team",
                          team.id,
                          "--top",
                          String(PAGE_SIZE),
                        ],
                        decode: decodeMembersJson,
                      }),
                    { concurrency: 3 },
                  ),
                ),
                Effect.map(toAssigneeCandidates),
              ),
            ],
            { concurrency: 2 },
          ),
        ),
        // Teams are a sample of who can be assigned, so somebody missing is not ineligible.
        Effect.map(([labels, assignees]) => ({ labels, assignees, truncated: true })),
      ),
  };
});
