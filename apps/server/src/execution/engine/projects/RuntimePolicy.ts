import { ModelSelection, OrchestrationV2AppThread, RuntimeMode } from "@exodus/contracts/execution";
import { ProjectId, ProviderInstanceId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type { VcsStatusLocalResult } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import * as ProviderInstanceRegistry from "../../provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import * as WorkspaceFolders from "../../../workspace/files/fs/WorkspaceFolders.ts";
import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";

export class RuntimePolicyResolveError extends Schema.TaggedError<RuntimePolicyResolveError>()(
  "RuntimePolicyResolveError",
  {
    projectId: ProjectId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to resolve runtime policy for provider instance ${this.providerInstanceId} in project ${this.projectId}.`;
  }
}

export const RuntimePolicyV2Override = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  reasoningEffort: Schema.optional(Schema.String),
});
export type RuntimePolicyV2Override = typeof RuntimePolicyV2Override.Type;

type WorkspaceResolution = {
  readonly cwdSource: "worktreePath" | "projectRoot" | "override";
  readonly multiRootDegraded: boolean;
};

type ResolvedRuntimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy & {
  readonly workspaceResolution?: WorkspaceResolution;
};

export const NON_REPOSITORY_LOCAL_STATUS: VcsStatusLocalResult = {
  isRepo: false,
  hasPrimaryRemote: false,
  isDefaultRef: false,
  refName: null,
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
};

export interface BusinessProjectScopeInput {
  readonly threadId?: ThreadId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly cwd?: string | undefined;
  readonly isScratchProject?: ((projectId: ProjectId) => Effect.Effect<boolean>) | undefined;
}

export interface ProjectScopeServices {
  readonly sqlOpt: Option.Option<SqlClient.SqlClient>;
  readonly projectsOpt: Option.Option<ProjectStore.ProjectStoreV2["Service"]>;
  readonly serverConfigOpt: Option.Option<ServerConfig.ServerConfig["Service"]>;
  readonly pathOpt: Option.Option<Path.Path>;
  readonly fsOpt: Option.Option<FileSystem.FileSystem>;
}

const emptyProjectScopeServices: ProjectScopeServices = {
  sqlOpt: Option.none(),
  projectsOpt: Option.none(),
  serverConfigOpt: Option.none(),
  pathOpt: Option.none(),
  fsOpt: Option.none(),
};

export const captureProjectScopeServices = Effect.fn("RuntimePolicyV2.captureProjectScopeServices")(
  function* (): Effect.fn.Return<ProjectScopeServices> {
    return {
      sqlOpt: yield* Effect.serviceOption(SqlClient.SqlClient),
      projectsOpt: yield* Effect.serviceOption(ProjectStore.ProjectStoreV2),
      serverConfigOpt: yield* Effect.serviceOption(ServerConfig.ServerConfig),
      pathOpt: yield* Effect.serviceOption(Path.Path),
      fsOpt: yield* Effect.serviceOption(FileSystem.FileSystem),
    };
  },
);

const resolveProjectScopeServices = Effect.fn("RuntimePolicyV2.resolveProjectScopeServices")(
  function* (captured?: ProjectScopeServices): Effect.fn.Return<ProjectScopeServices> {
    const live = yield* captureProjectScopeServices();
    return {
      sqlOpt: Option.isSome(live.sqlOpt) ? live.sqlOpt : (captured?.sqlOpt ?? Option.none()),
      projectsOpt: Option.isSome(live.projectsOpt)
        ? live.projectsOpt
        : (captured?.projectsOpt ?? Option.none()),
      serverConfigOpt: Option.isSome(live.serverConfigOpt)
        ? live.serverConfigOpt
        : (captured?.serverConfigOpt ?? Option.none()),
      pathOpt: Option.isSome(live.pathOpt) ? live.pathOpt : (captured?.pathOpt ?? Option.none()),
      fsOpt: Option.isSome(live.fsOpt) ? live.fsOpt : (captured?.fsOpt ?? Option.none()),
    };
  },
);

const canonicalizePathForScope = (
  fsOpt: Option.Option<FileSystem.FileSystem>,
  pathService: Path.Path,
  target: string,
): Effect.Effect<string> => {
  const resolved = pathService.resolve(target);
  if (Option.isNone(fsOpt)) return Effect.succeed(resolved);
  const fs = fsOpt.value;
  return fs.realPath(resolved).pipe(
    Effect.catch(() => {
      const parent = pathService.dirname(resolved);
      if (parent === resolved) return Effect.succeed(resolved);
      return fs.realPath(parent).pipe(
        Effect.map((realParent) => pathService.join(realParent, pathService.basename(resolved))),
        Effect.orElseSucceed(() => resolved),
      );
    }),
  );
};

const isWithinScopeDirectory = (pathService: Path.Path, parent: string, candidate: string) => {
  const relative = pathService.relative(parent, candidate);
  return relative === "" || (!relative.startsWith("..") && !pathService.isAbsolute(relative));
};

const resolveScratchRoot = Effect.fn("RuntimePolicyV2.resolveScratchRoot")(function* (
  services: ProjectScopeServices,
) {
  if (Option.isNone(services.serverConfigOpt) || Option.isNone(services.pathOpt)) return undefined;
  const baseDir = services.serverConfigOpt.value.baseDir;
  if (typeof baseDir !== "string" || baseDir.length === 0) return undefined;
  const rawScratchRoot = services.pathOpt.value.resolve(baseDir, "scratch");
  return yield* canonicalizePathForScope(services.fsOpt, services.pathOpt.value, rawScratchRoot);
});

const loadProjectWorkspaceRoot = Effect.fn("RuntimePolicyV2.loadProjectWorkspaceRoot")(function* (
  projectId: ProjectId,
  services: ProjectScopeServices,
) {
  if (Option.isSome(services.projectsOpt)) {
    const project = yield* services.projectsOpt.value
      .get(projectId, { includeDeleted: true })
      .pipe(Effect.orElseSucceed(Option.none));
    if (Option.isSome(project)) return project.value.workspaceRoot;
  }
  if (Option.isSome(services.sqlOpt)) {
    const rows = yield* services.sqlOpt.value<{ readonly workspaceRoot: string }>`
        SELECT workspace_root AS workspaceRoot
        FROM projection_projects
        WHERE project_id = ${projectId}
        LIMIT 1
      `.pipe(Effect.orElseSucceed(() => []));
    return rows[0]?.workspaceRoot;
  }
  return undefined;
});

const isScratchFolderOwnedByActiveProject = Effect.fn(
  "RuntimePolicyV2.isScratchFolderOwnedByActiveProject",
)(function* (
  normalizedCwd: string,
  scratchRoot: string,
  services: ProjectScopeServices,
  pathService: Path.Path,
) {
  const workspaceRoots = Option.isSome(services.projectsOpt)
    ? yield* services.projectsOpt.value.list({ includeDeleted: false }).pipe(
        Effect.map((projects) => projects.map((project) => project.workspaceRoot)),
        Effect.orElseSucceed(() => undefined),
      )
    : Option.isSome(services.sqlOpt)
      ? yield* services.sqlOpt.value<{ readonly workspaceRoot: string }>`
          SELECT workspace_root AS workspaceRoot FROM projection_projects WHERE deleted_at IS NULL
        `.pipe(
          Effect.map((rows) => rows.map((row) => row.workspaceRoot)),
          Effect.orElseSucceed(() => undefined),
        )
      : [];
  if (workspaceRoots === undefined) return undefined;
  for (const rawRoot of workspaceRoots) {
    const projectRoot = yield* canonicalizePathForScope(services.fsOpt, pathService, rawRoot);
    if (projectRoot === scratchRoot) continue;
    if (isWithinScopeDirectory(pathService, projectRoot, normalizedCwd)) return true;
  }
  return false;
});

const deferred = Symbol("project enumeration unavailable");

const isolatedWorkerProjectPrefix = "exodus-isolated-worker:";

export function isolatedWorkerAttemptId(projectId: ProjectId) {
  return projectId.startsWith(isolatedWorkerProjectPrefix)
    ? projectId.slice(isolatedWorkerProjectPrefix.length)
    : undefined;
}

const resolveBusinessScope = Effect.fn("RuntimePolicyV2.resolveBusinessScope")(function* (
  input: BusinessProjectScopeInput,
  capturedServices: ProjectScopeServices = emptyProjectScopeServices,
): Effect.fn.Return<ProjectId | null | undefined | typeof deferred> {
  if (input.projectId === null) return null;

  const services = yield* resolveProjectScopeServices(capturedServices);
  let candidateProjectId: ProjectId | undefined = input.projectId;

  if (input.threadId !== undefined && Option.isSome(services.sqlOpt)) {
    const sql = services.sqlOpt.value;
    const bindingRows = yield* sql<{
      readonly projectId: string | null;
      readonly status: string;
      readonly invalidationReason: string | null;
    }>`
        SELECT project_id AS projectId, status, invalidation_reason AS invalidationReason
        FROM exodus_execution_bindings
        WHERE thread_id = ${input.threadId}
      `.pipe(Effect.orElseSucceed(() => []));

    if (bindingRows.length > 0) {
      const validProjectBinding = bindingRows.find(
        (row) => row.status === "valid" && row.projectId !== null,
      );
      if (validProjectBinding?.projectId !== null && validProjectBinding?.projectId !== undefined) {
        candidateProjectId ??= ProjectId.make(validProjectBinding.projectId);
      } else if (
        !bindingRows.some((row) => row.invalidationReason === "project_promoted") &&
        bindingRows.some((row) => row.projectId === null)
      ) {
        return null;
      }
    }

    if (candidateProjectId === undefined) {
      const threadRows = yield* sql<{ readonly projectId: string }>`
          SELECT project_id AS projectId
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${input.threadId}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
      const projectedProjectId = threadRows[0]?.projectId;
      if (typeof projectedProjectId === "string" && projectedProjectId.length > 0) {
        candidateProjectId = ProjectId.make(projectedProjectId);
      }
    }
  }

  if (
    candidateProjectId !== undefined &&
    isolatedWorkerAttemptId(candidateProjectId) !== undefined
  ) {
    return null;
  }
  if (candidateProjectId !== undefined && input.isScratchProject !== undefined) {
    if (yield* input.isScratchProject(candidateProjectId)) return null;
  }

  const scratchRoot = yield* resolveScratchRoot(services);

  if (
    candidateProjectId !== undefined &&
    Option.isSome(services.pathOpt) &&
    scratchRoot !== undefined
  ) {
    const workspaceRoot = yield* loadProjectWorkspaceRoot(candidateProjectId, services);
    if (workspaceRoot !== undefined) {
      const projectRoot = yield* canonicalizePathForScope(
        services.fsOpt,
        services.pathOpt.value,
        workspaceRoot,
      );
      if (projectRoot === scratchRoot) return null;
    }
  }

  if (input.cwd !== undefined && Option.isSome(services.pathOpt) && scratchRoot !== undefined) {
    const normalizedCwd = yield* canonicalizePathForScope(
      services.fsOpt,
      services.pathOpt.value,
      input.cwd,
    );
    if (normalizedCwd === scratchRoot) return null;
    if (isWithinScopeDirectory(services.pathOpt.value, scratchRoot, normalizedCwd)) {
      const promoted = yield* isScratchFolderOwnedByActiveProject(
        normalizedCwd,
        scratchRoot,
        services,
        services.pathOpt.value,
      );
      if (promoted === undefined) return deferred;
      if (!promoted) return null;
    }
  }

  return candidateProjectId;
});

/** A confirmed scratch scope is null. An unresolved project identity is undefined. */
export const resolveBusinessProjectId = (
  input: BusinessProjectScopeInput,
  capturedServices?: ProjectScopeServices,
) =>
  resolveBusinessScope(input, capturedServices).pipe(
    Effect.map((scope) => (scope === deferred ? undefined : scope)),
  );

export const isProjectlessSession = (
  input: BusinessProjectScopeInput,
  capturedServices?: ProjectScopeServices,
): Effect.Effect<boolean> =>
  resolveBusinessProjectId(input, capturedServices).pipe(
    Effect.map((projectId) => projectId === null),
  );

export const isProjectlessCwd = (
  cwd: string,
  capturedServices?: ProjectScopeServices,
): Effect.Effect<boolean> => isProjectlessSession({ cwd }, capturedServices);

export const filterProjectScoped = <T>(
  items: ReadonlyArray<T>,
  scopeOf: (item: T) => BusinessProjectScopeInput,
  capturedServices?: ProjectScopeServices,
): Effect.Effect<ReadonlyArray<T>> =>
  Effect.filter(items, (item) =>
    resolveBusinessScope(scopeOf(item), capturedServices).pipe(
      Effect.map((scope) => scope !== null && scope !== deferred),
    ),
  );

const filterThreadsByProject = <
  T extends { readonly id: ThreadId; readonly projectId: ProjectId | null },
>(
  threads: ReadonlyArray<T>,
  capturedServices?: ProjectScopeServices,
): Effect.Effect<ReadonlyArray<T>> =>
  filterProjectScoped(
    threads,
    (thread) => ({ threadId: thread.id, projectId: thread.projectId }),
    capturedServices,
  );

const isThreadProjectScoped = (
  threadId: ThreadId,
  capturedServices?: ProjectScopeServices,
): Effect.Effect<boolean> =>
  isProjectlessSession({ threadId }, capturedServices).pipe(Effect.map((p) => !p));

export const scopedThreadReader = <
  T extends { readonly id: ThreadId; readonly projectId: ProjectId | null },
  E = never,
>(
  readThreads: (threadId?: ThreadId) => Effect.Effect<ReadonlyArray<T>, E>,
) =>
  captureProjectScopeServices().pipe(
    Effect.map((capturedServices) => {
      const read = (threadId?: ThreadId) =>
        readThreads(threadId).pipe(
          Effect.flatMap((t) => filterThreadsByProject(t, capturedServices)),
        );
      return Object.assign(read, {
        filter: <U extends { readonly id: ThreadId; readonly projectId: ProjectId | null }>(
          threads: ReadonlyArray<U>,
        ) => filterThreadsByProject(threads, capturedServices),
        isEventScoped: (event: { readonly threadId: ThreadId }) =>
          isThreadProjectScoped(event.threadId, capturedServices),
      });
    }),
  );

export const whenProjectScoped = <A, E, R>(
  scope: BusinessProjectScopeInput,
  run: () => Effect.Effect<A, E, R>,
  capturedServices?: ProjectScopeServices,
): Effect.Effect<void, E, R> =>
  resolveBusinessScope(scope, capturedServices).pipe(
    Effect.flatMap((id) =>
      id === deferred || id === null ? Effect.void : run().pipe(Effect.asVoid),
    ),
  );

export const resolveWorkspaceIdentity = Effect.fn("RuntimePolicyV2.resolveWorkspaceIdentity")(
  function* (policy: ResolvedRuntimePolicy) {
    if (policy.cwd === null || policy.workspaceResolution === undefined) return undefined;
    const fs = yield* FileSystem.FileSystem;
    const canonicalRoots = (paths: ReadonlyArray<string>) =>
      Effect.forEach([...new Set(paths)], (path) => fs.realPath(path)).pipe(
        Effect.map((roots) => [...new Set(roots)].sort()),
      );
    const cwd = yield* fs.realPath(policy.cwd);
    if ((yield* fs.stat(cwd)).type !== "Directory") return undefined;
    return {
      cwdSource: policy.workspaceResolution.cwdSource,
      cwd,
      trackedRoots: yield* canonicalRoots(
        policy.workspace?.folders.map((folder) => folder.path) ?? [],
      ),
      extraRoots: yield* canonicalRoots(policy.workspace?.extraRoots ?? []),
    };
  },
);

export interface RuntimePolicyV2Shape {
  readonly resolve: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<ResolvedRuntimePolicy, RuntimePolicyResolveError>;
}

export class RuntimePolicyV2 extends Context.Service<RuntimePolicyV2, RuntimePolicyV2Shape>()(
  "@exodus/server/execution/engine/projects/RuntimePolicy/RuntimePolicyV2",
) {}

export const layer: Layer.Layer<RuntimePolicyV2> = Layer.succeed(RuntimePolicyV2, {
  resolve: Effect.fn("RuntimePolicyV2.resolve")(function (input) {
    return Effect.succeed({
      runtimeMode: input.thread.runtimeMode,
      interactionMode: input.thread.interactionMode,
      cwd: input.thread.worktreePath,
    });
  }),
});

function providerRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
): RuntimeMode {
  return supportedRuntimeModes === undefined ||
    supportedRuntimeModes.length === 0 ||
    supportedRuntimeModes.includes(runtimeMode)
    ? runtimeMode
    : "approval-required";
}

const resolveCwd = Effect.fn("RuntimePolicyV2.resolveCwd")(function* (
  projects: ProjectStore.ProjectStoreV2["Service"],
  input: Parameters<RuntimePolicyV2Shape["resolve"]>[0],
) {
  if (input.thread.worktreePath !== null) return input.thread.worktreePath;
  const { projectId } = input.thread;
  if (isolatedWorkerAttemptId(projectId) !== undefined) {
    return yield* new RuntimePolicyResolveError({
      projectId,
      providerInstanceId: input.modelSelection.instanceId,
      cause: "Missing isolated worker cwd.",
    });
  }
  const providerInstanceId = input.modelSelection.instanceId;
  const project = yield* projects
    .get(projectId)
    .pipe(
      Effect.mapError(
        (cause) => new RuntimePolicyResolveError({ projectId, providerInstanceId, cause }),
      ),
    );
  if (Option.isNone(project)) {
    return yield* new RuntimePolicyResolveError({
      projectId,
      providerInstanceId,
      cause: "Project not found.",
    });
  }
  return project.value.workspaceRoot;
});

export const layerFromProjectStore: Layer.Layer<
  RuntimePolicyV2,
  never,
  | ProjectStore.ProjectStoreV2
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | WorkspaceFolders.WorkspaceFolders
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const scopeServices = yield* captureProjectScopeServices();
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolve")(function* (input) {
        const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
        const supportedRuntimeModes =
          instance === undefined
            ? undefined
            : (yield* instance.snapshot.getSnapshot).supportedRuntimeModes;
        const cwd = yield* resolveCwd(projects, input);
        const businessScope = yield* resolveBusinessScope(
          {
            threadId: input.thread.id,
            projectId: input.thread.projectId,
            cwd,
          },
          scopeServices,
        );
        if (businessScope === deferred) {
          return yield* new RuntimePolicyResolveError({
            projectId: input.thread.projectId,
            providerInstanceId: input.modelSelection.instanceId,
            cause: "Active project enumeration failed.",
          });
        }
        const projectless = businessScope === null;
        // The turn can still run in its own cwd, as a single-folder thread does.
        const workspace = projectless
          ? undefined
          : yield* workspaceFolders
              .forThread({
                projectId: input.thread.projectId,
                worktreePath: input.thread.worktreePath,
              })
              .pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Could not resolve the thread's tracked folders.", cause).pipe(
                    Effect.as(undefined),
                  ),
                ),
              );
        return {
          ...ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: providerRuntimeMode(input.thread.runtimeMode, supportedRuntimeModes),
            interactionMode: input.thread.interactionMode,
            cwd,
            ...(workspace === undefined || workspace.folders.length === 0 ? {} : { workspace }),
          }),
          workspaceResolution: {
            cwdSource:
              isolatedWorkerAttemptId(input.thread.projectId) !== undefined
                ? "override"
                : input.thread.worktreePath === null
                  ? "projectRoot"
                  : "worktreePath",
            multiRootDegraded: projectless ? false : workspace === undefined,
          },
        } satisfies ResolvedRuntimePolicy;
      }),
    });
  }),
);

export function layerWithOverride(
  override: RuntimePolicyV2Override,
): Layer.Layer<RuntimePolicyV2, never, RuntimePolicyV2> {
  return Layer.effect(
    RuntimePolicyV2,
    Effect.gen(function* () {
      const base = yield* RuntimePolicyV2;
      return {
        resolve: (input) =>
          base.resolve(input).pipe(
            Effect.map((policy) => ({
              ...ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                ...policy,
                ...(override.cwd === undefined ? {} : { cwd: override.cwd }),
                ...(override.approvalPolicy === undefined
                  ? {}
                  : { approvalPolicy: override.approvalPolicy }),
                ...(override.sandboxPolicy === undefined
                  ? {}
                  : { sandboxPolicy: override.sandboxPolicy }),
                ...(override.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: override.reasoningEffort }),
              }),
              ...(policy.workspaceResolution === undefined
                ? {}
                : {
                    workspaceResolution: {
                      ...policy.workspaceResolution,
                      cwdSource:
                        override.cwd === undefined
                          ? policy.workspaceResolution.cwdSource
                          : "override",
                    },
                  }),
            })),
          ),
      } satisfies RuntimePolicyV2Shape;
    }),
  );
}
