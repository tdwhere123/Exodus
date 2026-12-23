// Issues and pull requests for workflows: the same trackers and hosts the app's own Issues and
// Pull requests pages read, through the project's credentials. A step names a project the way
// an agent step does, by id or by folder.
import {
  IssueDetail,
  IssueListEntry,
  PullRequestListEntry,
  type IssueCreateResult,
  type IssueListState,
  type IssueRef,
  type PullRequestAction,
  type PullRequestDetail,
  type PullRequestListState,
  type PullRequestListCursors,
  type PullRequestListResult,
  type PullRequestMergeMethod,
  type PullRequestRef,
} from "@exodus/contracts/workspace";
import { ProjectId, type BotId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as IssueService from "../../workspace/source-control/issue/IssueService.ts";
import * as ProjectService from "../../workspace/project/store/ProjectService.ts";
import * as PullRequestService from "../../workspace/source-control/pull-request/core/PullRequestService.ts";
import { builtInSourceControlDefinitions as sourceControlDefinitions } from "@exodus/source-control-definitions/registry";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestsOf,
} from "../../workspace/source-control/forge/threadPullRequests.ts";
import { isProjectPath } from "../definition/options.ts";
import { checkWorkflowBot } from "../step/WorkflowAgents.ts";
import {
  type IssueAddress,
  issueReference,
  noteReference,
  pullRequestReference,
} from "../step/runReferences.ts";

export class WorkflowForgeError extends Schema.TaggedError<WorkflowForgeError>()(
  "WorkflowForgeError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface WorkflowWriteScope {
  readonly responsibleBotId?: BotId;
  readonly ancestorBotIds?: ReadonlyArray<BotId>;
  readonly allowedProjectIds?: ReadonlyArray<ProjectId>;
}

export const WorkflowForgeWriteScope = Context.Reference<Effect.Effect<WorkflowWriteScope>>(
  "@exodus/server/workflow/observation/WorkflowForge/WorkflowForgeWriteScope",
  { defaultValue: () => Effect.succeed({}) },
);

/** What an issue trigger gives its run, and what `issues.list` returns rows of. */
export const Issue = IssueListEntry;
export type Issue = typeof Issue.Type;
/** What a pull request trigger gives its run, and what `pullRequests.list` returns rows of. */
export const PullRequest = PullRequestListEntry;
export type PullRequest = typeof PullRequest.Type;
export { IssueDetail };
export type { IssueAddress };
/** A pull request by its web address, or as a trigger or a listing gave it. */
export type PullRequestAddress =
  | { readonly project: string; readonly url: string }
  | Pick<PullRequest, "projectId" | "host" | "repository" | "number">;

/** Where a pull request stands, as a wait on it gives it. */
export const PullRequestStanding = Schema.Struct({
  state: Schema.Literals(["open", "closed", "merged"]),
  /** `none` when the host lists no checks for it. */
  checks: Schema.Literals(["passing", "failing", "pending", "none"]),
  mergeability: Schema.Literals(["mergeable", "conflicting", "unknown"]),
  url: Schema.String,
});
export type PullRequestStanding = typeof PullRequestStanding.Type;
export type PullRequestUntil = "checks" | "merged" | "closed";
/** What a wait on a pull request keeps for the engine to look at. */
export interface PullRequestWatch {
  readonly kind: "pullRequest";
  readonly until: PullRequestUntil;
  readonly pullRequest:
    | { readonly project: string; readonly url: string }
    | {
        readonly projectId: string;
        readonly host: string;
        readonly repository: string;
        readonly number: number;
      };
}

// Checks take a moment to be listed after a push, so "none" only counts once it has stayed none.
const NO_CHECKS_AFTER_MS = 2 * 60_000;

/** Required checks decide when the host marks any as required; otherwise all of them do. */
export const standingOf = (
  detail: Pick<PullRequestDetail, "state" | "checks" | "mergeability" | "url">,
): PullRequestStanding => {
  const listed = detail.checks.filter((check) => check.placeholder !== true);
  const counted = listed.some((check) => check.required === true)
    ? listed.filter((check) => check.required === true)
    : listed;
  const failing = counted.some(
    (check) =>
      check.status === "failure" ||
      check.status === "cancelled" ||
      // Nothing moves it but a person, so a run waiting for it would wait for good.
      check.status === "action-required",
  );
  const pending = counted.some((check) => check.status === "pending");
  return {
    state: detail.state,
    // Pending first: the wait is for none of them still running, even once one has failed.
    checks: counted.length === 0 ? "none" : pending ? "pending" : failing ? "failing" : "passing",
    mergeability: detail.mergeability,
    url: detail.url,
  };
};

/** Whether a wait `until` this is over, the host having listed no checks for `withoutChecksMs`. */
export const isSettled = (
  until: PullRequestUntil,
  standing: PullRequestStanding,
  withoutChecksMs: number,
): boolean => {
  if (standing.state !== "open") return true;
  if (until !== "checks") return false;
  if (standing.checks === "none") return withoutChecksMs >= NO_CHECKS_AFTER_MS;
  return standing.checks !== "pending";
};

export interface IssueQuery {
  readonly project: string;
  /** Defaults to open. */
  readonly state?: IssueListState | undefined;
  /** Label names an issue must carry, every one of them. */
  readonly labels?: ReadonlyArray<string> | undefined;
  /** Free text the tracker matches itself. */
  readonly query?: string | undefined;
  readonly assignee?: string | undefined;
  readonly sort?: "updated" | "created" | undefined;
  readonly limit?: number | undefined;
}
export interface PullRequestQuery {
  readonly project: string;
  /** Defaults to open. */
  readonly state?: PullRequestListState | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
}

type PullRequestSeen = Parameters<typeof pullRequestReference>[1];
/** A pull request as a run's reference, under the key every way of naming it shares. */
export const pullRequestReferenceOf = (
  ref: Pick<PullRequestRef, "projectId" | "host" | "repository" | "number">,
  seen?: PullRequestSeen,
) =>
  pullRequestReference(
    {
      projectId: ref.projectId,
      ...normalizeThreadPullRequestKey({
        host: ref.host ?? "",
        repository: ref.repository,
        number: ref.number,
        ...(seen?.url === undefined ? {} : { url: seen.url }),
      }),
    },
    seen,
  );

/** The pull requests linked to a thread from `sinceMillis` on, as references of its step. */
export const linkedPullRequestReferences = (
  thread: Parameters<typeof threadPullRequestsOf>[0] & { readonly projectId: ProjectId | null },
  sinceMillis: number | undefined,
) => {
  const { projectId } = thread;
  if (projectId === null) return [];
  return threadPullRequestsOf(thread)
    .filter(
      (link) =>
        link.source !== "stack-dismissed" &&
        (sinceMillis === undefined || Date.parse(link.linkedAt) >= sinceMillis),
    )
    .map((link) =>
      pullRequestReferenceOf(
        {
          projectId,
          host: link.host,
          repository: link.repository,
          number: link.number,
        },
        link.snapshot === null
          ? { url: link.url }
          : { url: link.url, title: link.snapshot.title, state: link.snapshot.state },
      ),
    );
};

export class WorkflowForge extends Context.Service<
  WorkflowForge,
  {
    readonly issues: {
      readonly list: (query: IssueQuery) => Effect.Effect<ReadonlyArray<Issue>, WorkflowForgeError>;
      readonly read: (issue: IssueAddress) => Effect.Effect<IssueDetail, WorkflowForgeError>;
      readonly comment: (
        issue: IssueAddress,
        body: string,
      ) => Effect.Effect<void, WorkflowForgeError>;
      readonly setState: (
        issue: IssueAddress,
        state: string,
      ) => Effect.Effect<void, WorkflowForgeError>;
      readonly create: (input: {
        readonly project: string;
        readonly title: string;
        readonly body?: string | undefined;
        readonly labels?: ReadonlyArray<string> | undefined;
        readonly assignees?: ReadonlyArray<string> | undefined;
      }) => Effect.Effect<IssueCreateResult, WorkflowForgeError>;
    };
    readonly pullRequests: {
      readonly list: (
        query: PullRequestQuery,
      ) => Effect.Effect<ReadonlyArray<PullRequest>, WorkflowForgeError>;
      readonly openedPage: (
        project: string,
        after: string | null,
        limit: number,
      ) => Effect.Effect<
        { readonly entries: ReadonlyArray<PullRequest>; readonly after: string | null } | null,
        WorkflowForgeError
      >;
      readonly listPage: (
        query: PullRequestQuery,
        cursors?: PullRequestListCursors,
      ) => Effect.Effect<
        Pick<PullRequestListResult, "entries" | "errors" | "nextCursors" | "truncated">,
        WorkflowForgeError
      >;
      readonly read: (
        pullRequest: PullRequestAddress,
      ) => Effect.Effect<PullRequestDetail, WorkflowForgeError>;
      readonly comment: (
        pullRequest: PullRequestAddress,
        body: string,
      ) => Effect.Effect<void, WorkflowForgeError>;
      readonly act: (
        pullRequest: PullRequestAddress,
        action: PullRequestAction,
        options?: { readonly mergeMethod?: PullRequestMergeMethod | undefined },
      ) => Effect.Effect<void, WorkflowForgeError>;
    };
  }
>()("@exodus/server/workflow/observation/WorkflowForge") {}

const failed =
  (what: string) =>
  (cause: unknown): WorkflowForgeError =>
    new WorkflowForgeError({
      reason: `${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
    });

const missing = (what: string) => () =>
  Effect.fail(
    new WorkflowForgeError({
      reason: `${what} are not available to workflows on this server.`,
    }),
  );
/** For an engine with no trackers behind it: every call says so. */
export const unavailable = WorkflowForge.of({
  issues: {
    list: missing("Issues"),
    read: missing("Issues"),
    comment: missing("Issues"),
    setState: missing("Issues"),
    create: missing("Issues"),
  },
  pullRequests: {
    list: missing("Pull requests"),
    listPage: missing("Pull requests"),
    openedPage: missing("Pull requests"),
    read: missing("Pull requests"),
    comment: missing("Pull requests"),
    act: missing("Pull requests"),
  },
});

/** Continue the repository-native creation scan with a fixed upper bound. */
export const readOpenedPullRequests = Effect.fn("WorkflowForge.readOpenedPullRequests")(function* (
  forge: WorkflowForge["Service"]["pullRequests"],
  project: string,
  query: string | undefined,
  since: number,
  through: number,
  initialAfter: string | null,
  limit: number,
) {
  const entries = new Map<string, PullRequest>();
  const wanted = (query ?? "").trim().toLowerCase();
  let after = initialAfter;
  for (let i = 0; i < 4; i++) {
    const page = yield* forge.openedPage(project, after, limit);
    if (page === null) {
      // Hosts without a creation-order contract can discover events, never prove coverage.
      // Always revisit the fixed lower bound; edits cannot cause the watermark to skip a PR.
      const discovery = yield* forge.listPage({ project, state: "all", limit });
      return {
        entries: discovery.entries.filter(
          (entry) =>
            Date.parse(entry.createdAt) <= through && entry.title.toLowerCase().includes(wanted),
        ),
        incomplete: true,
        after: null,
      };
    }
    let reachedStart = false;
    for (const entry of page.entries) {
      const openedAt = Date.parse(entry.createdAt);
      if (!Number.isFinite(openedAt))
        return yield* new WorkflowForgeError({
          reason: "A created pull request has no valid creation time.",
        });
      if (openedAt < since) reachedStart = true;
      else if (openedAt <= through && entry.title.toLowerCase().includes(wanted))
        entries.set(entry.url, entry);
    }
    if (reachedStart || page.after === null)
      return { entries: [...entries.values()], incomplete: false, after: null };
    if (page.after === after)
      return yield* new WorkflowForgeError({ reason: "The creation scan did not advance." });
    after = page.after;
  }
  return { entries: [...entries.values()], incomplete: true, after };
});

export const layer = Layer.effect(
  WorkflowForge,
  Effect.gen(function* () {
    const issues = yield* IssueService.IssueService;
    const pullRequests = yield* PullRequestService.PullRequestService;
    const projects = yield* ProjectService.ProjectService;
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));

    const authorizeWrite = Effect.fn("WorkflowForge.authorizeWrite")(function* (
      projectId: ProjectId,
    ) {
      const scope = yield* yield* WorkflowForgeWriteScope;
      if (scope.allowedProjectIds !== undefined && !scope.allowedProjectIds.includes(projectId)) {
        return yield* new WorkflowForgeError({
          reason: `Project ${projectId} is outside the workflow's authorized scope.`,
        });
      }
      const project = yield* projects
        .getById(projectId)
        .pipe(Effect.mapError(failed("Could not read the project")));
      if (
        Option.isNone(project) ||
        project.value.deletedAt !== null ||
        project.value.archivedAt != null
      ) {
        return yield* new WorkflowForgeError({ reason: `Project ${projectId} is not active.` });
      }
      if (scope.responsibleBotId !== undefined) {
        for (const botId of [scope.responsibleBotId, ...(scope.ancestorBotIds ?? [])]) {
          yield* checkWorkflowBot(sql, botId, projectId).pipe(
            Effect.mapError((error) => new WorkflowForgeError({ reason: error.reason })),
          );
        }
      }
    });

    const projectIdOf = Effect.fn("WorkflowForge.projectIdOf")(function* (project: string) {
      if (!isProjectPath(project)) return ProjectId.make(project);
      const found = yield* projects
        .getByWorkspaceRoot(project)
        .pipe(Effect.mapError(failed("Could not read the project")));
      if (Option.isNone(found)) {
        return yield* new WorkflowForgeError({ reason: `No project is registered at ${project}.` });
      }
      return found.value.id;
    });

    const issueRef = Effect.fn("WorkflowForge.issueRef")(function* (issue: IssueAddress) {
      if (!("project" in issue)) {
        return {
          projectId: issue.projectId,
          tracker: issue.tracker,
          host: issue.host,
          scope: issue.scope,
          key: issue.key,
        } satisfies IssueRef;
      }
      const resolved = yield* issues
        .resolveUrl(issue.url, yield* projectIdOf(issue.project))
        .pipe(Effect.mapError(failed(`Could not find the issue at ${issue.url}`)));
      return {
        projectId: resolved.projectId,
        tracker: resolved.tracker,
        host: resolved.host,
        scope: resolved.scope,
        key: resolved.key,
      } satisfies IssueRef;
    });

    const pullRequestRef = Effect.fn("WorkflowForge.pullRequestRef")(function* (
      pullRequest: PullRequestAddress,
    ) {
      if (!("project" in pullRequest)) {
        return {
          projectId: pullRequest.projectId,
          host: pullRequest.host,
          repository: pullRequest.repository,
          number: pullRequest.number,
        } satisfies PullRequestRef;
      }
      const parsed = sourceControlDefinitions.parseChangeRequestUrl(pullRequest.url)?.link;
      if (parsed === undefined) {
        return yield* new WorkflowForgeError({
          reason: `${pullRequest.url} is not a pull request address.`,
        });
      }
      const key = normalizeThreadPullRequestKey(parsed);
      return {
        projectId: yield* projectIdOf(pullRequest.project),
        host: key.host,
        repository: key.repository,
        number: key.number,
      } satisfies PullRequestRef;
    });

    // An address that is a whole listing row already says what the item is called.
    const seenOf = (address: object) => ({
      ...("title" in address && typeof address.title === "string" ? { title: address.title } : {}),
      ...("url" in address && typeof address.url === "string" ? { url: address.url } : {}),
    });
    const issueTouched = (ref: IssueRef, address: IssueAddress) =>
      noteReference({ ...issueReference(ref), ...seenOf(address) });
    const pullRequestTouched = (ref: PullRequestRef, seen: PullRequestSeen) =>
      noteReference(pullRequestReferenceOf(ref, seen));

    const listPullRequestPage = Effect.fn("WorkflowForge.listPullRequestPage")(function* (
      query: PullRequestQuery,
      cursors?: PullRequestListCursors,
    ) {
      return yield* pullRequests
        .list({
          projectId: yield* projectIdOf(query.project),
          state: query.state ?? "open",
          ...(query.query === undefined ? {} : { query: query.query }),
          ...(query.limit === undefined ? {} : { limit: query.limit }),
          ...(cursors === undefined ? {} : { cursors }),
        })
        .pipe(Effect.mapError(failed("Could not list pull requests")));
    });

    return WorkflowForge.of({
      issues: {
        list: Effect.fn("WorkflowForge.issues.list")(function* (query) {
          const result = yield* issues
            .list({
              projectId: yield* projectIdOf(query.project),
              state: query.state ?? "open",
              ...(query.labels === undefined ? {} : { labels: [...query.labels] }),
              ...(query.query === undefined ? {} : { query: query.query }),
              ...(query.assignee === undefined ? {} : { assignee: query.assignee }),
              ...(query.sort === undefined ? {} : { sort: query.sort }),
              ...(query.limit === undefined ? {} : { limit: query.limit }),
            })
            .pipe(Effect.mapError(failed("Could not list issues")));
          // A listing answers with what it could read. One that read nothing is a failure.
          const problem = result.errors[0];
          if (result.entries.length === 0 && problem !== undefined) {
            return yield* new WorkflowForgeError({
              reason: `Could not list issues: ${problem.message}`,
            });
          }
          return result.entries;
        }),
        read: Effect.fn("WorkflowForge.issues.read")(function* (issue) {
          const ref = yield* issueRef(issue);
          const detail = yield* issues
            .detail(ref)
            .pipe(Effect.mapError(failed("Could not read the issue")));
          yield* noteReference(issueReference(ref, detail));
          return detail;
        }),
        comment: Effect.fn("WorkflowForge.issues.comment")(function* (issue, body) {
          const ref = yield* issueRef(issue);
          yield* authorizeWrite(ref.projectId);
          yield* issues
            .comment({ ...ref, body })
            .pipe(Effect.mapError(failed("Could not comment on the issue")));
          yield* issueTouched(ref, issue);
        }),
        setState: Effect.fn("WorkflowForge.issues.setState")(function* (issue, state) {
          const ref = yield* issueRef(issue);
          yield* authorizeWrite(ref.projectId);
          yield* issues
            .setState({ ...ref, state })
            .pipe(Effect.mapError(failed("Could not change the issue's state")));
          yield* issueTouched(ref, issue);
        }),
        create: Effect.fn("WorkflowForge.issues.create")(function* (input) {
          const projectId = yield* projectIdOf(input.project);
          const scope = yield* issues
            .projectScope(projectId)
            .pipe(Effect.mapError(failed("Could not find the project's issue tracker")));
          yield* authorizeWrite(scope.projectId);
          const created = yield* issues
            .create({
              projectId: scope.projectId,
              tracker: scope.tracker,
              host: scope.host,
              scope: scope.scope,
              title: input.title,
              body: input.body ?? "",
              labels: [...(input.labels ?? [])],
              assignees: [...(input.assignees ?? [])],
            })
            .pipe(Effect.mapError(failed("Could not file the issue")));
          yield* noteReference({
            ...issueReference({ ...scope, key: created.key }),
            title: input.title,
            url: created.url,
            state: "open",
          });
          return created;
        }),
      },
      pullRequests: {
        listPage: listPullRequestPage,
        openedPage: Effect.fn("WorkflowForge.openedPage")(function* (project, after, limit) {
          return yield* pullRequests
            .openedPage({ projectId: yield* projectIdOf(project), after, limit })
            .pipe(Effect.mapError(failed("Could not continue the pull request creation scan")));
        }),
        list: Effect.fn("WorkflowForge.pullRequests.list")(function* (query) {
          const result = yield* listPullRequestPage(query);
          const problem = result.errors[0];
          if (result.entries.length === 0 && problem !== undefined) {
            return yield* new WorkflowForgeError({
              reason: `Could not list pull requests: ${problem.message}`,
            });
          }
          return result.entries;
        }),
        read: Effect.fn("WorkflowForge.pullRequests.read")(function* (pullRequest) {
          const ref = yield* pullRequestRef(pullRequest);
          // Fresh, not a held copy: checks that passed before a push must not end a wait after it.
          const detail = yield* pullRequests
            .detail({ ...ref, allowStale: false })
            .pipe(Effect.mapError(failed("Could not read the pull request")));
          yield* pullRequestTouched(ref, detail);
          return detail;
        }),
        comment: Effect.fn("WorkflowForge.pullRequests.comment")(function* (pullRequest, body) {
          const ref = yield* pullRequestRef(pullRequest);
          yield* authorizeWrite(ref.projectId);
          yield* pullRequests
            .comment({ ...ref, body })
            .pipe(Effect.mapError(failed("Could not comment on the pull request")));
          yield* pullRequestTouched(ref, seenOf(pullRequest));
        }),
        act: Effect.fn("WorkflowForge.pullRequests.act")(function* (pullRequest, action, options) {
          const ref = yield* pullRequestRef(pullRequest);
          yield* authorizeWrite(ref.projectId);
          yield* pullRequests
            .runAction({
              ...ref,
              action,
              ...(options?.mergeMethod === undefined ? {} : { mergeMethod: options.mergeMethod }),
            })
            .pipe(Effect.mapError(failed(`Could not ${action} the pull request`)));
          yield* pullRequestTouched(ref, seenOf(pullRequest));
        }),
      },
    });
  }),
);
