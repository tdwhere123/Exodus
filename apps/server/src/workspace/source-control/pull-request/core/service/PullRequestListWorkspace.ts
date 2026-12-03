import { isSshRemoteUrl } from "@exodus/shared/sourceControl";
import {
  PullRequestOperationError,
  PullRequestUnavailableError,
  type OrchestrationProjectShell,
  type PullRequestListInput,
  type PullRequestRef,
  type SourceControlProviderInfo,
  SourceControlProviderKind,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { sourceControlDefinitions } from "../../../forge/sourceControlDefinitions.ts";
import * as ProjectService from "../../../../project/store/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../../project/store/RepositoryIdentityResolver.ts";
import * as SourceControlProviderRegistry from "../../../forge/SourceControlProviderRegistry.ts";
import type { SourceControlProviderContext } from "@exodus/source-control-core/server/SourceControlProvider";
import type { PullRequestProviderApi } from "@exodus/source-control-core/server/PullRequestProvider";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as PullRequestProviderRegistry from "../PullRequestProviderRegistry.ts";
import { REPOSITORY_CONCURRENCY } from "./PullRequestServiceShared.ts";
import { withRateLimitBackoff } from "./PullRequestViewer.ts";
import {
  sharedProjectReads,
  type PullRequestError,
  type SupportedProject,
  type WorkspaceProjects,
} from "../pullRequestTypes.ts";
import { listCursorKey } from "./PullRequestListRead.ts";

const remoteHostKey = (recognized: SourceControlProviderInfo, remoteUrl: string) =>
  `${recognized.baseUrl}\n${isSshRemoteUrl(remoteUrl) ? "ssh" : "web"}`;

const httpRemoteHost = (remoteUrl: string): string | null => {
  try {
    const remote = new URL(remoteUrl);
    return remote.protocol === "http:" || remote.protocol === "https:"
      ? remote.host.toLowerCase()
      : null;
  } catch {
    return null;
  }
};

export type PullRequestListWorkspaceInput = {
  readonly registry: PullRequestProviderRegistry.PullRequestProviderRegistry["Service"];
  readonly projects: ProjectService.ProjectService["Service"];
  readonly repositoryIdentities: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"];
  readonly sourceControlProviders: SourceControlProviderRegistry.SourceControlProviderRegistry["Service"];
  readonly rateLimits: SourceControlRateLimit.SourceControlRateLimit["Service"];
};

export const pullRequestListWorkspaceInput = Context.Reference<PullRequestListWorkspaceInput>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestListWorkspace/input",
  {
    defaultValue: () => {
      throw new Error("PullRequestListWorkspace input missing");
    },
  },
);

export const makePullRequestListWorkspace = Effect.gen(function* () {
  const { registry, projects, repositoryIdentities, sourceControlProviders, rateLimits } =
    yield* pullRequestListWorkspaceInput;

  const resolveRemoteHosts = Effect.fn("PullRequestService.resolveRemoteHosts")(function* (
    listed: ReadonlyArray<OrchestrationProjectShell>,
    filter: Pick<PullRequestListInput, "projectId" | "host">,
  ) {
    type Candidate = {
      readonly project: OrchestrationProjectShell;
      readonly context: SourceControlProviderContext;
    };
    const candidatesByKey = new Map<string, Candidate[]>();
    for (const project of listed) {
      if (filter.projectId !== undefined && project.id !== filter.projectId) continue;
      const identity = project.repositoryIdentity;
      if (
        !identity ||
        identity.provider === undefined ||
        sourceControlDefinitions.repositorySelector(identity) === null
      )
        continue;
      if (identity.provider !== "unknown") {
        const provider = yield* sourceControlProviders
          .get(identity.provider)
          .pipe(Effect.orElseSucceed(() => null));
        if (provider?.resolveRemoteWebHost === undefined) continue;
      }
      const host = sourceControlDefinitions.changeRequestHost(identity, "unknown");
      if (
        filter.host !== undefined &&
        host !== "unknown" &&
        host !== filter.host.toLowerCase() &&
        httpRemoteHost(identity.locator.remoteUrl) !== filter.host.toLowerCase() &&
        !isSshRemoteUrl(identity.locator.remoteUrl)
      ) {
        continue;
      }
      const { remoteName, remoteUrl } = identity.locator;
      const recognized = sourceControlDefinitions.recognizeRemote(remoteUrl);
      if (recognized === null) continue;
      const candidate = {
        project,
        context: {
          provider:
            identity.provider === "unknown"
              ? recognized
              : { ...recognized, kind: identity.provider },
          remoteName,
          remoteUrl,
          ...(filter.host !== undefined && isSshRemoteUrl(remoteUrl)
            ? { requestedHost: filter.host }
            : {}),
        },
      };
      const key = remoteHostKey(recognized, remoteUrl);
      const candidates = candidatesByKey.get(key);
      if (candidates === undefined) candidatesByKey.set(key, [candidate]);
      else candidates.push(candidate);
    }
    return yield* resolveRemoteHostCandidates(candidatesByKey, sourceControlProviders);
  });

  const readWorkspaceProjects = makeReadWorkspaceProjects({
    projects,
    repositoryIdentities,
    registry,
    rateLimits,
    resolveRemoteHosts,
  });

  const listWorkspaceProjects = (
    filter: Pick<PullRequestListInput, "projectId" | "projectIds" | "host">,
  ): Effect.Effect<WorkspaceProjects, PullRequestError> =>
    Effect.flatMap(sharedProjectReads, (shared) => {
      if (shared === null || !shared.open) return readWorkspaceProjects(filter);
      const key = JSON.stringify([filter.projectId, filter.projectIds, filter.host]);
      const existing = shared.reads.get(key);
      if (existing !== undefined) return existing;
      return Effect.cached(readWorkspaceProjects(filter)).pipe(
        Effect.tap((read) => Effect.sync(() => shared.reads.set(key, read))),
        Effect.flatten,
      );
    });

  const withSharedProjectReads = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const shared = { open: true, reads: new Map() };
      return effect.pipe(
        Effect.provideService(sharedProjectReads, shared),
        Effect.ensuring(
          Effect.sync(() => {
            shared.open = false;
            shared.reads.clear();
          }),
        ),
      );
    });

  const requireProject = makeRequireProject({
    listWorkspaceProjects,
    projects,
    registry,
    rateLimits,
  });

  const canonicalRef = Effect.fn("PullRequestService.canonicalRef")(function* <
    I extends PullRequestRef,
  >(ref: I) {
    const project = yield* requireProject(ref);
    return {
      ...ref,
      projectId: project.project.id,
      host: project.host,
      repository: project.repository,
    };
  });

  const servesProject = (projectId: ProjectId) =>
    listWorkspaceProjects({ projectId }).pipe(
      Effect.map(({ supported }) => supported.length > 0),
      Effect.orElseSucceed(() => true),
    );

  const changes = (ref: PullRequestRef) =>
    Stream.unwrap(
      requireProject(ref).pipe(
        Effect.map((project) =>
          project.api.changeRequestEvents === undefined
            ? Stream.empty
            : project.api.changeRequestEvents({
                cwd: project.project.workspaceRoot,
                repository: project.repository,
                host: project.host,
                number: ref.number,
              }),
        ),
        Effect.orElseSucceed(() => Stream.empty),
      ),
    );

  return {
    resolveRemoteHosts,
    listWorkspaceProjects,
    withSharedProjectReads,
    requireProject,
    canonicalRef,
    servesProject,
    changes,
  };
});

const resolveRemoteHostCandidates = Effect.fn("PullRequestService.resolveRemoteHostCandidates")((
  candidatesByKey: Map<
    string,
    Array<{
      readonly project: OrchestrationProjectShell;
      readonly context: SourceControlProviderContext;
    }>
  >,
  sourceControlProviders: SourceControlProviderRegistry.SourceControlProviderRegistry["Service"],
) => {
  type Candidate = {
    readonly project: OrchestrationProjectShell;
    readonly context: SourceControlProviderContext;
  };
  type RemoteHost = { readonly kind: SourceControlProviderKind; readonly host: string | null };
  const resolveContext = (resolveInput: {
    readonly cwd: string;
    readonly context: SourceControlProviderContext;
  }) =>
    sourceControlProviders.resolveHandle(resolveInput).pipe(Effect.map((handle) => handle.context));
  const resolveCandidate = ({ project, context }: Candidate) =>
    (context.provider.kind === "unknown"
      ? resolveContext({ cwd: project.workspaceRoot, context }).pipe(
          Effect.map((resolved) =>
            resolved === null || resolved.provider.kind === "unknown"
              ? null
              : { context: resolved, discovered: true },
          ),
        )
      : Effect.succeed({ context, discovered: false })
    ).pipe(
      Effect.flatMap((found) =>
        found === null
          ? Effect.succeed(null)
          : sourceControlProviders.get(found.context.provider.kind).pipe(
              Effect.flatMap(
                (provider) =>
                  provider.resolveRemoteWebHost?.({
                    cwd: project.workspaceRoot,
                    context: found.context,
                    resolveContext: found.discovered
                      ? () => Effect.succeed(found.context)
                      : resolveContext,
                  }) ?? Effect.succeed(null),
              ),
              Effect.orElseSucceed(() => null),
              Effect.map((host): RemoteHost => ({ kind: found.context.provider.kind, host })),
            ),
      ),
      Effect.orElseSucceed(() => null),
    );
  const resolveKey = Effect.fn("PullRequestService.resolveRemoteHost")(function* (
    candidates: ReadonlyArray<Candidate>,
  ) {
    let fallback: RemoteHost | null = null;
    for (const candidate of candidates) {
      const resolved = yield* resolveCandidate(candidate);
      if (resolved === null) continue;
      if (resolved.host !== null || !isSshRemoteUrl(candidate.context.remoteUrl)) {
        return resolved;
      }
      fallback ??= resolved;
    }
    return fallback;
  });
  return Effect.forEach(
    candidatesByKey,
    ([key, candidates]) =>
      resolveKey(candidates).pipe(Effect.map((resolved) => [key, resolved] as const)),
    { concurrency: REPOSITORY_CONCURRENCY },
  ).pipe(Effect.map((resolved) => new Map(resolved)));
});

const makeReadWorkspaceProjects = (input: {
  readonly projects: ProjectService.ProjectService["Service"];
  readonly repositoryIdentities: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"];
  readonly registry: PullRequestProviderRegistry.PullRequestProviderRegistry["Service"];
  readonly rateLimits: SourceControlRateLimit.SourceControlRateLimit["Service"];
  readonly resolveRemoteHosts: (
    listed: ReadonlyArray<OrchestrationProjectShell>,
    filter: Pick<PullRequestListInput, "projectId" | "host">,
  ) => Effect.Effect<
    Map<string, { readonly kind: SourceControlProviderKind; readonly host: string | null } | null>
  >;
}) => {
  const { projects, repositoryIdentities, registry, rateLimits, resolveRemoteHosts } = input;
  return (
    filter: Pick<PullRequestListInput, "projectId" | "projectIds" | "host">,
  ): Effect.Effect<WorkspaceProjects, PullRequestError> =>
    (filter.projectId === undefined
      ? projects.listShells(
          filter.projectIds === undefined ? undefined : { projectIds: filter.projectIds },
        )
      : projects.getShell(filter.projectId).pipe(Effect.map(Option.toArray))
    ).pipe(
      Effect.mapError(
        (error) =>
          new PullRequestOperationError({
            operation: "listProjects",
            detail: "The project list could not be read.",
            cause: error,
          }),
      ),
      Effect.flatMap((listed) =>
        Effect.forEach(
          listed,
          (project) =>
            project.repositoryIdentity != null
              ? Effect.succeed(project)
              : repositoryIdentities
                  .resolve(project.workspaceRoot)
                  .pipe(Effect.map((repositoryIdentity) => ({ ...project, repositoryIdentity }))),
          { concurrency: REPOSITORY_CONCURRENCY },
        ),
      ),
      Effect.flatMap((listed) =>
        resolveRemoteHosts(listed, filter).pipe(
          Effect.map((remoteHosts) => ({ remoteHosts, projects: listed })),
        ),
      ),
      Effect.flatMap(({ remoteHosts, projects: listed }) => {
        const kinds = new Set<SourceControlProviderKind>();
        for (const project of listed) {
          const identity = project.repositoryIdentity;
          let kind = identity?.provider;
          if (!identity || kind === undefined) continue;
          const recognized = sourceControlDefinitions.recognizeRemote(identity.locator.remoteUrl);
          const remote =
            recognized === null
              ? undefined
              : remoteHosts.get(remoteHostKey(recognized, identity.locator.remoteUrl));
          kinds.add(remote?.kind ?? kind);
        }
        return Effect.forEach(
          [...kinds],
          (kind) => registry.get(kind).pipe(Effect.map((api) => [kind, api] as const)),
          { concurrency: REPOSITORY_CONCURRENCY },
        ).pipe(
          Effect.map((entries) => {
            const byKind = new Map(entries);
            return collectWorkspaceProjects(
              listed,
              filter,
              remoteHosts,
              { get: (kind) => byKind.get(kind) ?? null },
              rateLimits,
            );
          }),
        );
      }),
    );
};

const collectWorkspaceProjects = (
  listed: ReadonlyArray<OrchestrationProjectShell>,
  filter: Pick<PullRequestListInput, "projectId" | "projectIds" | "host">,
  remoteHosts: Map<
    string,
    { readonly kind: SourceControlProviderKind; readonly host: string | null } | null
  >,
  registry: {
    readonly get: (kind: SourceControlProviderKind) => PullRequestProviderApi | null;
  },
  rateLimits: SourceControlRateLimit.SourceControlRateLimit["Service"],
): WorkspaceProjects => {
  const supported: SupportedProject[] = [];
  const unimplemented = new Map<
    string,
    { kind: SourceControlProviderKind; projectCount: number }
  >();
  const viewerRoots = new Map<string, string[]>();
  const refinedProjectIdsByHost = new Map<string, ProjectId[]>();
  const seen = new Set<string>();
  for (const project of listed) {
    if (filter.projectId !== undefined && project.id !== filter.projectId) continue;
    if (filter.projectIds !== undefined && !filter.projectIds.includes(project.id)) continue;
    const identity = project.repositoryIdentity;
    let kind = identity?.provider;
    const repository = sourceControlDefinitions.repositorySelector(project.repositoryIdentity);
    if (!identity || kind === undefined || repository === null) continue;
    const recognized = sourceControlDefinitions.recognizeRemote(identity.locator.remoteUrl);
    const remote =
      recognized === null
        ? undefined
        : remoteHosts.get(remoteHostKey(recognized, identity.locator.remoteUrl));
    kind = remote?.kind ?? kind;
    const host = remote?.host ?? sourceControlDefinitions.changeRequestHost(identity, kind);
    if (filter.host !== undefined && host !== filter.host.toLowerCase()) {
      continue;
    }
    if (host !== sourceControlDefinitions.changeRequestHost(identity, identity.provider)) {
      const projectIds = refinedProjectIdsByHost.get(host);
      if (projectIds === undefined) refinedProjectIdsByHost.set(host, [project.id]);
      else projectIds.push(project.id);
    }
    const registered = registry.get(kind);
    const api = registered?.servesHost?.(host) === false ? null : registered;
    if (api !== null) {
      const roots = viewerRoots.get(host);
      if (roots === undefined) viewerRoots.set(host, [project.workspaceRoot]);
      else if (!roots.includes(project.workspaceRoot)) roots.push(project.workspaceRoot);
    }
    const repositoryKey = api?.repositoryKey?.({ canonicalKey: identity.canonicalKey }) ?? null;
    const key = listCursorKey(host, repositoryKey ?? repository);
    if (seen.has(key)) continue;
    seen.add(key);
    if (api === null) {
      const counted = unimplemented.get(host);
      if (counted === undefined) unimplemented.set(host, { kind, projectCount: 1 });
      else counted.projectCount += 1;
      continue;
    }
    supported.push({
      cursorKey: key,
      project,
      api: withRateLimitBackoff(api, host, rateLimits),
      repository,
      host,
      remote:
        repositoryKey ??
        sourceControlDefinitions.repositoryKeyFromRemote(`https://${host}/${repository}`),
      repositoryKey:
        repositoryKey === null
          ? null
          : sourceControlDefinitions.canonicalRepositoryKey(repositoryKey.toLowerCase()),
    });
  }
  return { supported, unimplemented, viewerRoots, refinedProjectIdsByHost };
};

const makeRequireProject = (input: {
  readonly listWorkspaceProjects: (
    filter: Pick<PullRequestListInput, "projectId" | "projectIds" | "host">,
  ) => Effect.Effect<WorkspaceProjects, PullRequestError>;
  readonly projects: ProjectService.ProjectService["Service"];
  readonly registry: PullRequestProviderRegistry.PullRequestProviderRegistry["Service"];
  readonly rateLimits: SourceControlRateLimit.SourceControlRateLimit["Service"];
}) => {
  const { listWorkspaceProjects, projects, registry, rateLimits } = input;
  return (ref: PullRequestRef): Effect.Effect<SupportedProject, PullRequestError> =>
    listWorkspaceProjects({ projectId: ref.projectId }).pipe(
      Effect.flatMap(({ supported }): Effect.Effect<SupportedProject, PullRequestError> => {
        const own = supported[0];
        const repository = ref.repository.trim();
        const host = ref.host?.trim().toLowerCase();
        if (own !== undefined && own.repository.toLowerCase() === repository.toLowerCase()) {
          if (host === undefined || host === own.host) return Effect.succeed(own);
        }
        if (host === undefined) {
          if (own === undefined) {
            return Effect.fail(new PullRequestUnavailableError({ reason: "provider-unsupported" }));
          }
          return Effect.fail(
            new PullRequestOperationError({
              operation: "resolveRepository",
              detail: "The change request does not belong to the selected project.",
            }),
          );
        }
        return routeHostedProject({
          ref,
          host,
          repository,
          supported,
          listWorkspaceProjects,
          projects,
          registry,
          rateLimits,
        });
      }),
    );
};

const routeHostedProject = (input: {
  readonly ref: PullRequestRef;
  readonly host: string;
  readonly repository: string;
  readonly supported: ReadonlyArray<SupportedProject>;
  readonly listWorkspaceProjects: (
    filter: Pick<PullRequestListInput, "projectId" | "projectIds" | "host">,
  ) => Effect.Effect<WorkspaceProjects, PullRequestError>;
  readonly projects: ProjectService.ProjectService["Service"];
  readonly registry: PullRequestProviderRegistry.PullRequestProviderRegistry["Service"];
  readonly rateLimits: SourceControlRateLimit.SourceControlRateLimit["Service"];
}): Effect.Effect<SupportedProject, PullRequestError> => {
  const { ref, host, repository, listWorkspaceProjects, projects, registry, rateLimits } = input;
  const referenceKey = `${host}/${repository}`.toLowerCase();
  const repositoryKey = sourceControlDefinitions.canonicalRepositoryKey(referenceKey);
  return listWorkspaceProjects(
    sourceControlDefinitions.findByRepositoryKey(referenceKey) ? {} : { host },
  ).pipe(
    Effect.flatMap(({ supported }) => {
      const onHost = supported.filter((candidate) => candidate.host === host);
      const route =
        supported.find(
          (candidate) =>
            candidate.repositoryKey !== null && candidate.repositoryKey === repositoryKey,
        ) ??
        onHost.find(
          (candidate) =>
            candidate.repositoryKey === null &&
            candidate.repository.toLowerCase() === repository.toLowerCase(),
        ) ??
        onHost.find((candidate) => candidate.repositoryKey === null);
      if (route === undefined) {
        return publicHostProject({
          ref,
          host,
          repository,
          projects,
          registry,
          rateLimits,
          referenceKey,
        });
      }
      return Effect.succeed(
        route.repositoryKey !== null || route.repository.toLowerCase() === repository.toLowerCase()
          ? route
          : {
              ...route,
              repository,
              remote: sourceControlDefinitions.repositoryKeyFromRemote(
                `https://${host}/${repository}`,
              ),
            },
      );
    }),
  );
};

const publicHostProject = Effect.fn("PullRequestService.publicHostProject")(function* (input: {
  readonly ref: PullRequestRef;
  readonly host: string;
  readonly repository: string;
  readonly projects: ProjectService.ProjectService["Service"];
  readonly registry: PullRequestProviderRegistry.PullRequestProviderRegistry["Service"];
  readonly rateLimits: SourceControlRateLimit.SourceControlRateLimit["Service"];
  readonly referenceKey: string;
}) {
  const { ref, host, repository, projects, registry, rateLimits, referenceKey } = input;
  const publicHost = sourceControlDefinitions.findByPublicHost(host);
  const api = publicHost === undefined ? null : yield* registry.get(publicHost.kind);
  if (api?.readsPublicHostWithoutCheckout) {
    const selected = yield* projects.getShell(ref.projectId).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestOperationError({
            operation: "resolveRepository",
            detail: "The selected project could not be read.",
            cause,
          }),
      ),
    );
    if (Option.isSome(selected)) {
      return {
        cursorKey: listCursorKey(host, repository),
        project: selected.value,
        api: withRateLimitBackoff(api, host, rateLimits),
        repository,
        host,
        remote: sourceControlDefinitions.repositoryKeyFromRemote(`https://${host}/${repository}`),
        repositoryKey: null,
      };
    }
  }
  const owner = publicHost ?? sourceControlDefinitions.findByRepositoryKey(referenceKey);
  const readable = owner === undefined ? null : yield* registry.get(owner.kind);
  if (
    readable !== null &&
    !readable.readsPublicHostWithoutCheckout &&
    readable.servesHost?.(host) !== false
  ) {
    return yield* new PullRequestUnavailableError(
      readable.repositoryKey === undefined
        ? { reason: "repository-without-project", host }
        : { reason: "repository-without-project", repository },
    );
  }
  return yield* new PullRequestUnavailableError({ reason: "provider-unsupported" });
});
