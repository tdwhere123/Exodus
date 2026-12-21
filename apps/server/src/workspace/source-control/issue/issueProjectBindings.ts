import {
  IssueOperationError,
  IssueTrackerKind,
  IssueUnavailableError,
  issueTrackerBindingScopes,
  type IssueDetail,
  type IssueError,
  type IssueListInput,
  type IssueScopeRef,
  type IssueTrackerAccountId,
  type IssueTrackerProjectBinding,
  type OrchestrationProjectShell,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { parseUrl } from "@exodus/shared/url";
import type {
  IssueTrackerApi,
  StandaloneIssueTrackerApi,
  TrackerIssueDetail,
} from "@exodus/source-control-core/server/IssueTracker";
import { asIssueTrackerAccount } from "@exodus/source-control-core/server/IssueTrackerHost";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as ProjectService from "../../project/store/ProjectService.ts";
import type * as RepositoryIdentityResolver from "../../project/store/RepositoryIdentityResolver.ts";
import { sourceControlDefinitions } from "../forge/sourceControlDefinitions.ts";
import { readOnly } from "./issueServiceErrors.ts";
import type * as IssueTrackerBindings from "./IssueTrackerBindings.ts";
import type * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

export const SCOPE_CONCURRENCY = 4;

/** One project's resolved tracker: which driver, where it is served from, and its container. */
export interface ProjectTrackerBinding {
  readonly tracker: IssueTrackerKind;
  readonly host: string;
  readonly scope: string;
  /** The standalone tracker account the scope is read with; null for git hosts and first accounts. */
  readonly accountId: IssueTrackerAccountId | null;
}

/** A project the registry has a tracker for, ready to serve reads and writes. */
export interface SupportedProject extends ProjectTrackerBinding {
  readonly project: OrchestrationProjectShell;
  readonly api: IssueTrackerApi;
}

export interface ProjectListFilter {
  readonly projectId?: IssueListInput["projectId"];
  readonly excludeProjectIds?: IssueListInput["excludeProjectIds"];
  readonly host?: string | undefined;
  /** The link's `host:port`, for a host whose binding keeps its port. */
  readonly authority?: string | undefined;
}

export interface IssueProjectResolverDeps {
  readonly registry: IssueTrackerRegistry.IssueTrackerRegistry["Service"];
  readonly projects: ProjectService.ProjectService["Service"];
  readonly repositoryIdentities: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"];
  readonly bindings: IssueTrackerBindings.IssueTrackerBindingsRepository["Service"];
}

/**
 * The git-host path of resolution: the tracker is the host's own, named like the remote's
 * provider kind. A fork reads its upstream and its own repository.
 */
function resolveGitHostBindings(
  project: OrchestrationProjectShell,
): ReadonlyArray<ProjectTrackerBinding> {
  return sourceControlDefinitions.issueBindings(project.repositoryIdentity).map((binding) => ({
    ...binding,
    tracker: IssueTrackerKind.make(binding.tracker),
    accountId: null,
  }));
}

export function findStandaloneIssueUrl(
  trackers: ReadonlyArray<StandaloneIssueTrackerApi>,
  value: string,
) {
  const url = parseUrl(value);
  if (url === null) return null;
  for (const api of trackers) {
    const link = api.parseIssueUrl(url);
    if (link !== null) return { api, tracker: api.kind, link };
  }
  return null;
}

/** Lower case, so a scope keeps its cursor whichever project's spelling is read. Clients group by the leading host. */
export function listCursorKey(project: ProjectTrackerBinding): string {
  const scope = project.scope.toLowerCase();
  return project.accountId === null
    ? `${project.host} ${scope}`
    : `${project.host} ${project.accountId}/${scope}`;
}

export function viewerKey(project: ProjectTrackerBinding): string {
  return project.accountId === null ? project.host : `${project.host} ${project.accountId}`;
}

export const toIssueDetail = (
  project: SupportedProject & { readonly writable: boolean },
  issue: TrackerIssueDetail,
): IssueDetail => ({
  ...issue,
  tracker: project.tracker,
  host: project.host,
  scope: project.scope,
  projectId: project.project.id,
  projectTitle: project.project.title,
  writable: project.writable,
  capabilities: project.api.capabilities,
});

const resolveStandaloneBindings = (
  registry: IssueTrackerRegistry.IssueTrackerRegistry["Service"],
  binding: IssueTrackerProjectBinding | undefined,
): ReadonlyArray<ProjectTrackerBinding> => {
  if (binding === undefined) return [];
  const api = registry.standalone.find((tracker) => tracker.kind === binding.tracker);
  if (api === undefined) return [];
  const host = api.standalone.host;
  const accountId = binding.accountId ?? null;
  return issueTrackerBindingScopes(binding).map((scope) => ({
    tracker: binding.tracker,
    host,
    scope,
    accountId,
  }));
};

/**
 * Where a project's issues live: its bound standalone tracker, its git host's, or both. The
 * tracker bound in Settings leads, as the one the user chose for the project.
 */
const resolveProjectTracker = (
  deps: IssueProjectResolverDeps,
  project: OrchestrationProjectShell,
  binding: IssueTrackerProjectBinding | undefined,
) =>
  (project.repositoryIdentity != null
    ? Effect.succeed(project.repositoryIdentity)
    : deps.repositoryIdentities.resolve(project.workspaceRoot)
  ).pipe(
    Effect.map((repositoryIdentity) => {
      const gitHost = resolveGitHostBindings({ ...project, repositoryIdentity });
      return [...resolveStandaloneBindings(deps.registry, binding), ...gitHost];
    }),
  );

const loadBoundCandidates = Effect.fnUntraced(function* (
  deps: IssueProjectResolverDeps,
  allShells: ReadonlyArray<OrchestrationProjectShell>,
  filter: ProjectListFilter,
) {
  const shells = allShells.filter((project) => !filter.excludeProjectIds?.includes(project.id));
  if (shells.length === 0) return [];
  // One read per listing, not per project, and never cached so Settings changes apply.
  const bound = yield* deps.bindings.list(filter.projectId).pipe(
    // A failed read is not an unbound project: that would list the git host's issues alone.
    Effect.mapError(
      (cause) =>
        new IssueOperationError({
          operation: "listProjects",
          detail: "The project's issue tracker binding could not be read.",
          cause,
        }),
    ),
  );
  return yield* Effect.forEach(
    shells,
    (project) =>
      resolveProjectTracker(deps, project, bound.get(project.id)).pipe(
        Effect.map((candidates) => candidates.map((candidate) => ({ project, ...candidate }))),
      ),
    { concurrency: SCOPE_CONCURRENCY },
  );
});

const attachTrackerApis = Effect.fnUntraced(function* (
  deps: IssueProjectResolverDeps,
  bound: ReadonlyArray<
    ReadonlyArray<ProjectTrackerBinding & { readonly project: OrchestrationProjectShell }>
  >,
  filter: ProjectListFilter,
) {
  const host = filter.host?.trim().toLowerCase();
  const supported: SupportedProject[] = [];
  const unimplemented = new Map<
    string,
    { tracker: IssueTrackerKind; projectIds: Set<ProjectId> }
  >();
  const candidates = bound
    .flat()
    .filter(
      (candidate) =>
        host === undefined || candidate.host === host || candidate.host === filter.authority,
    );
  const uniqueTrackers = [...new Set(candidates.map((candidate) => candidate.tracker))];
  const loaded = yield* Effect.forEach(
    uniqueTrackers,
    (tracker) => deps.registry.get(tracker).pipe(Effect.map((api) => [tracker, api] as const)),
    { concurrency: SCOPE_CONCURRENCY },
  );
  const byTracker = new Map(loaded);
  for (const candidate of candidates) {
    const api = byTracker.get(candidate.tracker) ?? null;
    if (api === null) {
      const counted = unimplemented.get(candidate.host);
      if (counted === undefined)
        unimplemented.set(candidate.host, {
          tracker: candidate.tracker,
          projectIds: new Set([candidate.project.id]),
        });
      else counted.projectIds.add(candidate.project.id);
      continue;
    }
    supported.push({ ...candidate, api: asIssueTrackerAccount(api, candidate.accountId) });
  }
  return { supported, unimplemented };
});

export const makeIssueProjectResolver = (deps: IssueProjectResolverDeps) => {
  const listProjects = (filter: ProjectListFilter) =>
    (filter.projectId === undefined
      ? deps.projects.listShells()
      : deps.projects.getShell(filter.projectId).pipe(Effect.map(Option.toArray))
    ).pipe(
      Effect.mapError(
        (cause) =>
          new IssueOperationError({
            operation: "listProjects",
            detail: "The project list could not be read.",
            cause,
          }),
      ),
      Effect.flatMap((allShells) => loadBoundCandidates(deps, allShells, filter)),
      Effect.flatMap((bound) => attachTrackerApis(deps, bound, filter)),
    );

  /**
   * The project whose checkout and credentials serve a reference, and whether the reference is
   * one of the project's own scopes. A reference naming another scope on the same tracker and
   * host is served by the project but marked read-only. A project with two trackers serves the
   * one the reference names.
   */
  const requireProject = (
    ref: IssueScopeRef,
  ): Effect.Effect<SupportedProject & { readonly writable: boolean }, IssueError> =>
    listProjects({ projectId: ref.projectId }).pipe(
      Effect.flatMap(({ supported }) => {
        const host = ref.host?.trim().toLowerCase();
        const onHost = supported.filter(
          (candidate) =>
            candidate.tracker === ref.tracker && (host === undefined || candidate.host === host),
        );
        const scope = ref.scope.trim();
        const own = onHost.find(
          (candidate) => candidate.scope.toLowerCase() === scope.toLowerCase(),
        );
        const served = own ?? onHost[0];
        if (served === undefined) {
          return Effect.fail(new IssueUnavailableError({ reason: "tracker-unsupported" }));
        }
        return Effect.succeed({ ...served, scope, writable: own !== undefined });
      }),
    );

  const requireWritable = (ref: IssueScopeRef, operation: string) =>
    requireProject(ref).pipe(
      Effect.filterOrFail(
        (project) => project.writable,
        () => readOnly(operation),
      ),
    );

  return { listProjects, requireProject, requireWritable };
};
