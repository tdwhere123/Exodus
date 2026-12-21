import {
  IssueOperationError,
  IssueTrackerKind,
  IssueUnavailableError,
  SourceControlProviderKind,
  type IssueDetail,
  type IssueError,
  type IssueRef,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { parseUrl } from "@exodus/shared/url";
import * as Effect from "effect/Effect";

import { sourceControlDefinitions } from "../forge/sourceControlDefinitions.ts";
import {
  findStandaloneIssueUrl,
  toIssueDetail,
  type ProjectListFilter,
  type SupportedProject,
} from "./issueProjectBindings.ts";
import { isNotFound, toIssueError } from "./issueServiceErrors.ts";
import type * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

export interface IssueUrlResolutionDeps {
  readonly registry: IssueTrackerRegistry.IssueTrackerRegistry["Service"];
  readonly listProjects: (filter: ProjectListFilter) => Effect.Effect<
    {
      readonly supported: ReadonlyArray<SupportedProject>;
    },
    IssueError
  >;
}

/** A host whose hostname does not name it, such as GitHub Enterprise Server, is vouched for by a project on it. */
const parseOnProjectHost = (
  listProjects: IssueUrlResolutionDeps["listProjects"],
  value: string,
) => {
  const url = parseUrl(value);
  if (url === null) return Effect.succeed(null);
  return listProjects({ host: url.hostname, authority: url.host.toLowerCase() }).pipe(
    Effect.map(({ supported }) => {
      for (const project of supported) {
        const parsed = sourceControlDefinitions.parseIssueUrl(
          value,
          SourceControlProviderKind.make(project.tracker),
        );
        if (parsed !== null) return parsed;
      }
      return null;
    }),
  );
};

const selectProjectForUrl = (
  candidates: ReadonlyArray<SupportedProject>,
  scope: string,
  scopeAlias: string | undefined,
  key: string,
  preferredProjectId: ProjectId | undefined,
  allowProject: ((projectId: ProjectId) => Effect.Effect<boolean>) | undefined,
) => {
  const preferFirst = (projects: ReadonlyArray<SupportedProject>) =>
    projects.find((project) => project.project.id === preferredProjectId) ?? projects[0];
  const own =
    preferFirst(candidates.filter((project) => project.scope.toLowerCase() === scope)) ??
    preferFirst(candidates.filter((project) => project.scope.toLowerCase() === scopeAlias));
  const lender = own ?? (allowProject === undefined ? preferFirst(candidates) : undefined);
  if (lender === undefined) return null;
  const served = {
    ...lender,
    scope: own === undefined ? scope : lender.scope,
    writable: own !== undefined,
  };
  return { lender, served, key };
};

const resolveStandaloneIssue = Effect.fnUntraced(function* (
  standalone: NonNullable<ReturnType<typeof findStandaloneIssueUrl>>,
  onTracker: ReadonlyArray<SupportedProject>,
  scope: string,
  preferredProjectId: ProjectId | undefined,
  allowProject: ((projectId: ProjectId) => Effect.Effect<boolean>) | undefined,
  serve: (candidates: ReadonlyArray<SupportedProject>) => {
    readonly lender: SupportedProject;
    readonly served: SupportedProject & { readonly writable: boolean };
    readonly resolved: IssueRef & { readonly host: string; readonly writable: boolean };
  } | null,
): Effect.fn.Return<
  IssueRef & {
    readonly host: string;
    readonly writable: boolean;
    readonly issue?: IssueDetail;
  },
  IssueError
> {
  // Team keys repeat across workspaces, and each account reaches one: try the accounts in
  // preference order, and keep the one whose canonical issue URL names the link's workspace.
  // The exact team before a fallback, as `serve` and the client resolver pick it.
  const exact = onTracker.filter((project) => project.scope.toLowerCase() === scope);
  const preferred = (projects: ReadonlyArray<SupportedProject>) => [
    ...projects.filter((project) => project.project.id === preferredProjectId),
    ...projects,
  ];
  const ordered = [...preferred(exact), ...preferred(onTracker)];
  const accounts = [...new Set(ordered.map((project) => project.accountId))];
  if (accounts.length === 0) {
    return yield* new IssueUnavailableError({ reason: "tracker-unsupported" });
  }
  let failure: IssueError | null = null;
  for (const accountId of accounts) {
    const found = serve(onTracker.filter((project) => project.accountId === accountId));
    if (found === null) continue;
    const read = yield* found.lender.api
      .getIssue({
        cwd: found.lender.project.workspaceRoot,
        host: found.lender.host,
        scope: standalone.link.scope,
        key: standalone.link.key,
      })
      .pipe(Effect.mapError(toIssueError("resolveUrl")), Effect.result);
    if (read._tag === "Failure") {
      // Another workspace's account not having the key is a miss, not why the link failed.
      if (failure === null || isNotFound(failure)) failure = read.failure;
      continue;
    }
    const canonicalUrl = parseUrl(read.success.url);
    const canonical = canonicalUrl === null ? null : standalone.api.parseIssueUrl(canonicalUrl);
    if (canonical !== null && canonical.workspace === standalone.link.workspace) {
      return { ...found.resolved, issue: toIssueDetail(found.served, read.success) };
    }
  }
  return yield* (
    failure ??
      new IssueOperationError({
        operation: "resolveUrl",
        reason: "not-found",
        detail: "This issue URL does not belong to the connected workspace.",
      })
  );
});

export const makeIssueUrlResolver = (deps: IssueUrlResolutionDeps) =>
  Effect.fn("IssueService.resolveUrl")(function* (
    url: string,
    preferredProjectId?: ProjectId,
    allowProject?: (projectId: ProjectId) => Effect.Effect<boolean>,
  ): Effect.fn.Return<
    IssueRef & {
      readonly host: string;
      readonly writable: boolean;
      readonly issue?: IssueDetail;
    },
    IssueError
  > {
    const recognized = sourceControlDefinitions.parseIssueUrl(url);
    const standalone =
      recognized === null ? findStandaloneIssueUrl(deps.registry.standalone, url) : null;
    const gitHost =
      recognized ??
      (standalone === null ? yield* parseOnProjectHost(deps.listProjects, url) : null);
    const parsed =
      gitHost === null
        ? standalone
        : { tracker: IssueTrackerKind.make(gitHost.definition.kind), link: gitHost.link };
    if (parsed === null) {
      return yield* new IssueOperationError({
        operation: "resolveUrl",
        reason: "not-found",
        detail: "This is not a recognised issue URL.",
      });
    }
    const { tracker, link } = parsed;
    // A link names its server's port; a binding does only when its remote or web URL did.
    const authority = new URL(url).host.toLowerCase();
    const { supported } = yield* deps.listProjects({ host: link.host, authority });
    const onHost = supported.filter((project) => project.tracker === tracker);
    const onAuthority = onHost.filter((project) => project.host === authority);
    const matching = onAuthority.length > 0 ? onAuthority : onHost;
    const onTracker =
      allowProject === undefined
        ? matching
        : yield* Effect.filter(matching, ({ project }) => allowProject(project.id));
    const scope = link.scope.toLowerCase();
    const serve = (candidates: ReadonlyArray<SupportedProject>) => {
      const selected = selectProjectForUrl(
        candidates,
        scope,
        gitHost?.link.scopeAlias,
        link.key,
        preferredProjectId,
        allowProject,
      );
      if (selected === null) return null;
      const served = {
        ...selected.served,
        scope: selected.served.writable ? selected.served.scope : link.scope,
      };
      return {
        lender: selected.lender,
        served,
        resolved: {
          projectId: selected.lender.project.id,
          tracker: selected.lender.tracker,
          host: selected.lender.host,
          scope: served.scope,
          key: link.key,
          writable: served.writable,
        },
      };
    };
    if (standalone === null) {
      const found = serve(onTracker);
      if (found === null) {
        return yield* new IssueUnavailableError({ reason: "tracker-unsupported" });
      }
      return found.resolved;
    }
    return yield* resolveStandaloneIssue(
      standalone,
      onTracker,
      scope,
      preferredProjectId,
      allowProject,
      serve,
    );
  });
