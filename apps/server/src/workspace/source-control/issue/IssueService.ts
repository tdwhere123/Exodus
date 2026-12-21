// A project bound to a standalone tracker (Linear) in settings lists it beside its git host's.
// References outside the project's own repositories (upstream and fork) may be read on the host,
// but every write must pass through requireWritable.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  IssueOperationError,
  IssueTrackerKind,
  IssueUnavailableError,
  type IssueCandidates,
  type IssueCommentInput,
  type IssueCommentsPage,
  type IssueCommentsPageInput,
  type IssueCreateInput,
  type IssueCreateResult,
  type IssueDetail,
  type IssueError,
  type IssueListEntry,
  type IssueListInput,
  type IssueListProjectError,
  type IssueListResult,
  type IssueReactionInput,
  type IssueRef,
  type IssueScopeRef,
  type IssueSetStateInput,
  type IssueTemplateList,
  type IssueTrackerSummary,
  type IssueUpdateInput,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import {
  type IssueInvolvementFilter,
  type IssueTrackerError,
  type TrackerIssueLink,
} from "@exodus/source-control-core/server/IssueTracker";

import * as ProjectService from "../../project/store/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/store/RepositoryIdentityResolver.ts";
import * as IssueTrackerBindings from "./IssueTrackerBindings.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";
import {
  listCursorKey,
  makeIssueProjectResolver,
  SCOPE_CONCURRENCY,
  toIssueDetail,
  viewerKey,
  type SupportedProject,
} from "./issueProjectBindings.ts";
import {
  isTrackerUnusable,
  toIssueError,
  unsupported,
  trackerDetail,
} from "./issueServiceErrors.ts";
import { makeIssueUrlResolver } from "./issueUrlResolution.ts";
export { trackerDetail } from "./issueServiceErrors.ts";

const DEFAULT_LIST_LIMIT = 50;

const interactive =
  <I, A>(call: (input: I) => Effect.Effect<A, IssueError>) =>
  (input: I) =>
    call(input).pipe(Effect.provideService(SourceControlRateLimit.Interactive, true));

const traced =
  <I, A>(operation: string, call: (input: I) => Effect.Effect<A, IssueError>) =>
  (input: I) =>
    call(input).pipe(Effect.withSpan(`IssueService.${operation}`));

export class IssueService extends Context.Service<
  IssueService,
  {
    readonly list: (input: IssueListInput) => Effect.Effect<IssueListResult, IssueError>;
    readonly detail: (input: IssueRef) => Effect.Effect<IssueDetail, IssueError>;
    readonly linkMetadata: (input: IssueRef) => Effect.Effect<TrackerIssueLink, IssueError>;
    readonly comments: (
      input: IssueCommentsPageInput,
    ) => Effect.Effect<IssueCommentsPage, IssueError>;
    readonly templates: (input: IssueScopeRef) => Effect.Effect<IssueTemplateList, IssueError>;
    readonly candidates: (input: IssueScopeRef) => Effect.Effect<IssueCandidates, IssueError>;
    readonly create: (input: IssueCreateInput) => Effect.Effect<IssueCreateResult, IssueError>;
    readonly comment: (input: IssueCommentInput) => Effect.Effect<void, IssueError>;
    readonly update: (input: IssueUpdateInput) => Effect.Effect<void, IssueError>;
    readonly setState: (input: IssueSetStateInput) => Effect.Effect<void, IssueError>;
    readonly react: (input: IssueReactionInput) => Effect.Effect<void, IssueError>;
    /**
     * The tracker and container a project's own issues live in: the bound `scope` when named, else
     * the one `key`'s prefix names, else the project's default.
     */
    readonly projectScope: (
      projectId: ProjectId,
      select?: { readonly key?: string | undefined; readonly scope?: string | undefined },
    ) => Effect.Effect<IssueScopeRef & { readonly host: string }, IssueError>;
    /**
     * Resolve through a matching project, preferring `preferredProjectId`; other scopes are read-only.
     * Standalone links must match the workspace in the issue's canonical URL from the connected
     * tracker; that read comes back as `issue`, so callers need not read it again.
     */
    readonly resolveUrl: (
      url: string,
      preferredProjectId?: ProjectId,
      allowProject?: (projectId: ProjectId) => Effect.Effect<boolean>,
    ) => Effect.Effect<
      IssueRef & {
        readonly host: string;
        readonly writable: boolean;
        readonly issue?: IssueDetail;
      },
      IssueError
    >;
  }
>()("@exodus/server/workspace/source-control/issue/IssueService") {}

const collectTrackerSummaries = (
  supported: ReadonlyArray<SupportedProject>,
): Map<string, IssueTrackerSummary> => {
  const trackers = new Map<string, IssueTrackerSummary>();
  // Every project counts once, including worktrees of a scope read once below and forks.
  const counted = new Set<string>();
  for (const project of supported) {
    const countKey = `${project.host} ${project.project.id}`;
    if (counted.has(countKey)) continue;
    counted.add(countKey);
    const existing = trackers.get(project.host);
    trackers.set(
      project.host,
      existing === undefined
        ? {
            tracker: project.tracker,
            host: project.host,
            projectCount: 1,
            capabilities: project.api.capabilities,
            configured: true,
            detail: null,
          }
        : { ...existing, projectCount: existing.projectCount + 1 },
    );
  }
  return trackers;
};

const applyTrackerAvailability = (
  trackers: Map<string, IssueTrackerSummary>,
  hostAccounts: Map<string, Set<string>>,
  unusable: Map<string, string>,
  usable: Set<string>,
  unimplemented: Map<string, { tracker: IssueTrackerKind; projectIds: Set<ProjectId> }>,
) => {
  for (const [host, accounts] of hostAccounts) {
    const details = [...accounts].map((account) => unusable.get(account));
    const existing = trackers.get(host);
    if (existing === undefined || usable.has(host) || details.includes(undefined)) continue;
    trackers.set(host, { ...existing, configured: false, detail: details[0] ?? null });
  }
  for (const [host, { tracker, projectIds }] of unimplemented) {
    trackers.set(host, {
      tracker,
      host,
      projectCount: projectIds.size,
      capabilities: null,
      configured: false,
      detail: "Issues cannot be browsed for this host yet.",
    });
  }
};

const loadViewerRequests = Effect.fnUntraced(function* (
  involvement: NonNullable<IssueListInput["involvement"]>,
  scopes: Map<string, SupportedProject>,
  viewers: Map<string, string>,
) {
  // Only a narrowed listing compares against the signed-in account; `all` never reads it.
  const viewerRequests = new Map<string, Effect.Effect<string, IssueTrackerError>>();
  if (involvement === "all") return viewerRequests;
  for (const project of scopes.values()) {
    const key = viewerKey(project);
    if (viewerRequests.has(key)) continue;
    const request = yield* Effect.cached(
      project.api
        .getViewer({ cwd: project.project.workspaceRoot, host: project.host })
        .pipe(Effect.tap((viewer) => Effect.sync(() => viewers.set(key, viewer)))),
    );
    viewerRequests.set(key, request);
  }
  return viewerRequests;
});

const makeListIssues = (
  listProjects: ReturnType<typeof makeIssueProjectResolver>["listProjects"],
): IssueService["Service"]["list"] =>
  Effect.fn("IssueService.list")(function* (input) {
    // Trackers name every host so a client narrowed to one can switch to another; only the
    // narrowed host's scopes are read.
    const { supported, unimplemented } = yield* listProjects({
      projectId: input.projectId,
      excludeProjectIds: input.excludeProjectIds,
    });
    const host = input.host?.trim().toLowerCase();
    const limit = input.limit ?? DEFAULT_LIST_LIMIT;
    // Worktrees of one repository are separate projects, and every repository of an Azure
    // DevOps project shares its work items; read each scope once.
    const scopes = new Map<string, SupportedProject>();
    for (const project of supported) {
      if (host !== undefined && project.host !== host) continue;
      const key = listCursorKey(project);
      if (!scopes.has(key)) scopes.set(key, project);
    }
    const viewers = new Map<string, string>();
    const trackers = collectTrackerSummaries(supported);
    const entries: IssueListEntry[] = [];
    const errors: IssueListProjectError[] = [];
    const nextCursors: Record<string, string> = {};
    const involvement = input.involvement ?? "all";
    const viewerRequests = yield* loadViewerRequests(involvement, scopes, viewers);
    // Accounts of one tracker share its host: the host is unusable only when every account read
    // failed for want of a tool or credential. Otherwise a failure stays its projects' error.
    const hostAccounts = new Map<string, Set<string>>();
    for (const project of scopes.values()) {
      const accounts = hostAccounts.get(project.host) ?? new Set();
      hostAccounts.set(project.host, accounts.add(viewerKey(project)));
    }
    const unusable = new Map<string, string>();
    const usable = new Set<string>();
    const readScope = Effect.fnUntraced(function* (project: SupportedProject) {
      const key = listCursorKey(project);
      // A continuation names the scopes it wants; one not named has nothing to add.
      if (input.cursors !== undefined && input.cursors[key] === undefined) return;
      const cursor = input.cursors?.[key];
      const filter: Effect.Effect<IssueInvolvementFilter, IssueTrackerError> =
        involvement === "all"
          ? Effect.succeed({ involvement })
          : viewerRequests
              .get(viewerKey(project))!
              .pipe(Effect.map((viewer) => ({ involvement, viewer })));
      const page = yield* filter.pipe(
        Effect.flatMap((resolved) =>
          project.api.listIssues({
            ...resolved,
            cwd: project.project.workspaceRoot,
            host: project.host,
            scope: project.scope,
            state: input.state,
            limit,
            query: input.query,
            labels: input.labels,
            assignee: input.assignee,
            sort: input.sort ?? "updated",
            cursor,
            refresh: input.refresh,
          }),
        ),
        Effect.result,
      );
      if (page._tag === "Failure") {
        if (cursor !== undefined) nextCursors[key] = cursor;
        if (isTrackerUnusable(page.failure))
          unusable.set(viewerKey(project), trackerDetail(page.failure));
        else usable.add(project.host);
        // A fork or a multi-team binding reads several scopes; the failure names its own.
        const forked = supported.some(
          (other) => other.project.id === project.project.id && other.scope !== project.scope,
        );
        errors.push({
          projectId: project.project.id,
          projectTitle: forked
            ? `${project.project.title} (${project.scope})`
            : project.project.title,
          message: trackerDetail(page.failure),
        });
        return;
      }
      usable.add(project.host);
      for (const item of page.success.items) {
        entries.push({
          ...item,
          tracker: project.tracker,
          host: project.host,
          scope: project.scope,
          projectId: project.project.id,
          projectTitle: project.project.title,
        });
      }
      if (page.success.nextCursor !== null) nextCursors[key] = page.success.nextCursor;
    });

    yield* Effect.forEach(scopes.values(), readScope, {
      concurrency: SCOPE_CONCURRENCY,
      discard: true,
    });
    applyTrackerAvailability(trackers, hostAccounts, unusable, usable, unimplemented);
    entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      viewers: Object.fromEntries(viewers),
      trackers: [...trackers.values()],
      entries,
      errors,
      nextCursors,
      scopes: [...scopes.values()].map((project) => ({
        projectId: project.project.id,
        tracker: project.tracker,
        host: project.host,
        scope: project.scope,
      })),
    };
  });

const makeIssueMutations = (
  requireWritable: ReturnType<typeof makeIssueProjectResolver>["requireWritable"],
) => {
  const create: IssueService["Service"]["create"] = (input) =>
    requireWritable(input, "create").pipe(
      Effect.flatMap((project) =>
        project.api.create === undefined || !project.api.capabilities.create
          ? Effect.fail(unsupported("create", "filing issues"))
          : project.api
              .create({
                cwd: project.project.workspaceRoot,
                host: project.host,
                scope: project.scope,
                title: input.title,
                body: input.body,
                labels: input.labels,
                assignees: input.assignees,
              })
              .pipe(Effect.mapError(toIssueError("create"))),
      ),
    );

  const comment: IssueService["Service"]["comment"] = (input) =>
    requireWritable(input, "comment").pipe(
      Effect.flatMap((project) => {
        if (input.body.trim().length === 0) {
          return Effect.fail(
            new IssueOperationError({ operation: "comment", detail: "A comment needs some text." }),
          );
        }
        return project.api.comment === undefined || !project.api.capabilities.comment
          ? Effect.fail(unsupported("comment", "comments"))
          : project.api
              .comment({
                cwd: project.project.workspaceRoot,
                host: project.host,
                scope: project.scope,
                key: input.key,
                body: input.body,
              })
              .pipe(Effect.mapError(toIssueError("comment")));
      }),
    );

  const update: IssueService["Service"]["update"] = (input) =>
    requireWritable(input, "update").pipe(
      Effect.flatMap((project) => {
        const { capabilities } = project.api;
        const wantsWords = input.title !== undefined || input.body !== undefined;
        if (!wantsWords && input.labels === undefined && input.assignees === undefined) {
          return Effect.fail(
            new IssueOperationError({ operation: "update", detail: "Nothing to change." }),
          );
        }
        if (project.api.update === undefined) return Effect.fail(unsupported("update", "edits"));
        if (wantsWords && !capabilities.edit)
          return Effect.fail(unsupported("update", "editing the title or body"));
        if (input.labels !== undefined && !capabilities.labels)
          return Effect.fail(unsupported("update", "labels"));
        if (input.assignees !== undefined && !capabilities.assignees)
          return Effect.fail(unsupported("update", "assignees"));
        return project.api
          .update({
            cwd: project.project.workspaceRoot,
            host: project.host,
            scope: project.scope,
            key: input.key,
            title: input.title,
            body: input.body,
            labels: input.labels,
            assignees: input.assignees,
          })
          .pipe(Effect.mapError(toIssueError("update")));
      }),
    );

  const setState: IssueService["Service"]["setState"] = (input) =>
    requireWritable(input, "setState").pipe(
      Effect.flatMap((project) => {
        if (project.api.setState === undefined)
          return Effect.fail(unsupported("setState", "changing an issue's state"));
        return project.api
          .setState({
            cwd: project.project.workspaceRoot,
            host: project.host,
            scope: project.scope,
            key: input.key,
            state: input.state,
          })
          .pipe(Effect.mapError(toIssueError("setState")));
      }),
    );

  const react: IssueService["Service"]["react"] = (input) =>
    requireWritable(input, "react").pipe(
      Effect.flatMap((project) =>
        project.api.setReaction === undefined || !project.api.capabilities.reactions
          ? Effect.fail(unsupported("react", "reactions"))
          : project.api
              .setReaction({
                cwd: project.project.workspaceRoot,
                host: project.host,
                scope: project.scope,
                key: input.key,
                subjectId: input.subjectId,
                content: input.content,
                reacted: input.reacted,
              })
              .pipe(Effect.mapError(toIssueError("react"))),
      ),
    );

  return { create, comment, update, setState, react };
};

const makeIssueReaders = (
  requireProject: ReturnType<typeof makeIssueProjectResolver>["requireProject"],
) => {
  const detail: IssueService["Service"]["detail"] = (input) =>
    requireProject(input).pipe(
      Effect.flatMap((project) =>
        project.api
          .getIssue({
            cwd: project.project.workspaceRoot,
            host: project.host,
            scope: project.scope,
            key: input.key,
          })
          .pipe(
            Effect.mapError(toIssueError("detail")),
            Effect.map((issue) => toIssueDetail(project, issue)),
          ),
      ),
    );

  const linkMetadata: IssueService["Service"]["linkMetadata"] = (input) =>
    requireProject(input).pipe(
      Effect.flatMap((project) => {
        const read = project.api.getIssueLink ?? project.api.getIssue;
        return read({
          cwd: project.project.workspaceRoot,
          host: project.host,
          scope: project.scope,
          key: input.key,
        }).pipe(
          Effect.map(({ title, url, displayKey }) => ({ title, url, displayKey })),
          Effect.mapError(toIssueError("detail")),
        );
      }),
    );

  const comments: IssueService["Service"]["comments"] = (input) =>
    requireProject(input).pipe(
      Effect.flatMap((project) =>
        project.api
          .getComments({
            cwd: project.project.workspaceRoot,
            host: project.host,
            scope: project.scope,
            key: input.key,
            cursor: input.cursor,
          })
          .pipe(Effect.mapError(toIssueError("comments"))),
      ),
    );

  const templates: IssueService["Service"]["templates"] = (input) =>
    requireProject(input).pipe(
      Effect.flatMap((project) =>
        project.api.listTemplates === undefined || !project.api.capabilities.templates
          ? Effect.fail(unsupported("templates", "issue templates"))
          : project.api
              .listTemplates({
                cwd: project.project.workspaceRoot,
                host: project.host,
                scope: project.scope,
              })
              .pipe(Effect.mapError(toIssueError("templates"))),
      ),
    );

  const candidates: IssueService["Service"]["candidates"] = (input) =>
    requireProject(input).pipe(
      Effect.flatMap((project) =>
        project.api.listCandidates === undefined ||
        !(project.api.capabilities.labels || project.api.capabilities.assignees)
          ? Effect.fail(unsupported("candidates", "labels or assignees"))
          : project.api
              .listCandidates({
                cwd: project.project.workspaceRoot,
                host: project.host,
                scope: project.scope,
              })
              .pipe(Effect.mapError(toIssueError("candidates"))),
      ),
    );

  return { detail, linkMetadata, comments, templates, candidates };
};

const make = Effect.gen(function* () {
  const registry = yield* IssueTrackerRegistry.IssueTrackerRegistry;
  const projects = yield* ProjectService.ProjectService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
  const { listProjects, requireProject, requireWritable } = makeIssueProjectResolver({
    registry,
    projects,
    repositoryIdentities,
    bindings,
  });

  const projectScope: IssueService["Service"]["projectScope"] = Effect.fn(
    "IssueService.projectScope",
  )(function* (projectId, select) {
    const { supported } = yield* listProjects({ projectId });
    if (supported.length === 0) {
      return yield* new IssueUnavailableError({ reason: "tracker-unsupported" });
    }
    const named = select?.scope?.trim().toLowerCase();
    const prefix = select?.key?.toLowerCase();
    const own =
      named === undefined
        ? (supported.find((candidate) => prefix?.startsWith(`${candidate.scope.toLowerCase()}-`)) ??
          supported[0])
        : supported.find((candidate) => candidate.scope.toLowerCase() === named);
    if (own === undefined) {
      return yield* new IssueOperationError({
        operation: "scope",
        reason: "not-found",
        detail: `This project does not track ${select?.scope?.trim()}. Use one of: ${[...new Set(supported.map((candidate) => candidate.scope))].join(", ")}.`,
      });
    }
    return { projectId, tracker: own.tracker, host: own.host, scope: own.scope };
  });

  const readers = makeIssueReaders(requireProject);
  const mutations = makeIssueMutations(requireWritable);
  const resolveUrl = makeIssueUrlResolver({ registry, listProjects });

  return IssueService.of({
    list: makeListIssues(listProjects),
    detail: traced("detail", readers.detail),
    linkMetadata: traced("linkMetadata", readers.linkMetadata),
    comments: traced("comments", readers.comments),
    templates: traced("templates", readers.templates),
    candidates: interactive(traced("candidates", readers.candidates)),
    create: interactive(traced("create", mutations.create)),
    comment: interactive(traced("comment", mutations.comment)),
    update: interactive(traced("update", mutations.update)),
    setState: interactive(traced("setState", mutations.setState)),
    react: interactive(traced("react", mutations.react)),
    projectScope,
    resolveUrl,
  });
});

export const layer = Layer.effect(IssueService, make);
