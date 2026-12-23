import { ProjectId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type { VcsStatusLocalResult } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";

import type { WorkspaceFolders } from "../../files/fs/WorkspaceFolders.ts";
import * as ManagedProjectFolders from "../ManagedProjectFoldersTag.ts";
import * as ProjectStore from "./ProjectStore.ts";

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
}

export interface ProjectScopeServices {
  readonly sqlOpt: Option.Option<SqlClient.SqlClient>;
  readonly projectsOpt: Option.Option<ProjectStore.ProjectStoreV2["Service"]>;
  readonly managedFoldersOpt: Option.Option<ManagedProjectFolders.ManagedProjectFolders["Service"]>;
  readonly serverConfigOpt: Option.Option<ServerConfig.ServerConfig["Service"]>;
  readonly pathOpt: Option.Option<Path.Path>;
  readonly fsOpt: Option.Option<FileSystem.FileSystem>;
}

const emptyProjectScopeServices: ProjectScopeServices = {
  sqlOpt: Option.none(),
  projectsOpt: Option.none(),
  managedFoldersOpt: Option.none(),
  serverConfigOpt: Option.none(),
  pathOpt: Option.none(),
  fsOpt: Option.none(),
};

export const captureProjectScopeServices = Effect.fn("ExecutionPolicy.captureProjectScopeServices")(
  function* (): Effect.fn.Return<ProjectScopeServices> {
    return {
      sqlOpt: yield* Effect.serviceOption(SqlClient.SqlClient),
      projectsOpt: yield* Effect.serviceOption(ProjectStore.ProjectStoreV2),
      managedFoldersOpt: yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders),
      serverConfigOpt: yield* Effect.serviceOption(ServerConfig.ServerConfig),
      pathOpt: yield* Effect.serviceOption(Path.Path),
      fsOpt: yield* Effect.serviceOption(FileSystem.FileSystem),
    };
  },
);

const resolveProjectScopeServices = Effect.fn("ExecutionPolicy.resolveProjectScopeServices")(
  function* (captured?: ProjectScopeServices): Effect.fn.Return<ProjectScopeServices> {
    const live = yield* captureProjectScopeServices();
    return {
      sqlOpt: Option.isSome(live.sqlOpt) ? live.sqlOpt : (captured?.sqlOpt ?? Option.none()),
      projectsOpt: Option.isSome(live.projectsOpt)
        ? live.projectsOpt
        : (captured?.projectsOpt ?? Option.none()),
      managedFoldersOpt: Option.isSome(live.managedFoldersOpt)
        ? live.managedFoldersOpt
        : (captured?.managedFoldersOpt ?? Option.none()),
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

const resolveScratchRoot = Effect.fn("ExecutionPolicy.resolveScratchRoot")(function* (
  services: ProjectScopeServices,
) {
  if (Option.isNone(services.pathOpt)) return undefined;
  if (Option.isSome(services.managedFoldersOpt)) {
    // ManagedProjectFolders owns scratch placement. An unavailable scratch root stays unavailable.
    const located = yield* services.managedFoldersOpt.value.scratchRoot;
    if (Option.isNone(located) || located.value.length === 0) return undefined;
    return yield* canonicalizePathForScope(services.fsOpt, services.pathOpt.value, located.value);
  }
  if (Option.isNone(services.serverConfigOpt)) return undefined;
  const baseDir = services.serverConfigOpt.value.baseDir;
  if (typeof baseDir !== "string" || baseDir.length === 0) return undefined;
  const rawScratchRoot = services.pathOpt.value.resolve(baseDir, "scratch");
  return yield* canonicalizePathForScope(services.fsOpt, services.pathOpt.value, rawScratchRoot);
});

const loadProjectWorkspaceRoot = Effect.fn("ExecutionPolicy.loadProjectWorkspaceRoot")(function* (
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
        FROM exodus_projects
        WHERE project_id = ${projectId}
        LIMIT 1
      `.pipe(Effect.orElseSucceed(() => []));
    return rows[0]?.workspaceRoot;
  }
  return undefined;
});

const isScratchFolderOwnedByActiveProject = Effect.fn(
  "ExecutionPolicy.isScratchFolderOwnedByActiveProject",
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
          SELECT workspace_root AS workspaceRoot FROM exodus_projects WHERE deleted_at IS NULL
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

const projectEnumerationUnavailable = Symbol("project enumeration unavailable");

const isolatedWorkerProjectPrefix = "exodus-isolated-worker:";

export function isolatedWorkerAttemptId(projectId: ProjectId) {
  return projectId.startsWith(isolatedWorkerProjectPrefix)
    ? projectId.slice(isolatedWorkerProjectPrefix.length)
    : undefined;
}

const resolveBusinessScope = Effect.fn("ExecutionPolicy.resolveBusinessScope")(function* (
  input: BusinessProjectScopeInput,
  capturedServices: ProjectScopeServices = emptyProjectScopeServices,
  activeProjectRoot?: string,
): Effect.fn.Return<ProjectId | null | undefined | typeof projectEnumerationUnavailable> {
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
      const threadRows = yield* sql<{
        readonly workspaceKind: string;
        readonly projectId: string | null;
      }>`
          SELECT workspace_kind AS workspaceKind, project_id AS projectId
          FROM exodus_threads
          WHERE thread_id = ${input.threadId}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
      const threadRow = threadRows[0];
      if (threadRow?.workspaceKind === "scratch") {
        return null;
      }
      const projectedProjectId = threadRow?.projectId;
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

  const scratchRoot = yield* resolveScratchRoot(services);

  if (
    candidateProjectId !== undefined &&
    Option.isSome(services.pathOpt) &&
    scratchRoot !== undefined
  ) {
    const workspaceRoot =
      activeProjectRoot ?? (yield* loadProjectWorkspaceRoot(candidateProjectId, services));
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
      if (promoted === undefined) return projectEnumerationUnavailable;
      if (!promoted) return null;
    }
  }

  return candidateProjectId;
});

export const resolveThreadWorkspace = Effect.fn("WorkspaceRuntimePolicy.resolveThreadWorkspace")(
  function* (
    thread: {
      readonly id: ThreadId;
      readonly projectId: ProjectId | null;
      readonly worktreePath: string | null;
    },
    admittedCwd: string | undefined,
    projects: ProjectStore.ProjectStoreV2["Service"],
    folders: WorkspaceFolders["Service"],
    services: ProjectScopeServices,
  ) {
    const { projectId, worktreePath } = thread;
    let cwd = worktreePath ?? admittedCwd;
    if (cwd === undefined) {
      if (projectId === null) {
        return yield* Effect.fail({
          reason: "missing_record" as const,
          cause: "Scratch thread workspace folder is missing.",
        });
      }
      // Only an active project can supply a missing cwd. Scope probes also inspect deleted rows.
      const project = yield* projects
        .get(projectId)
        .pipe(Effect.mapError((cause) => ({ reason: "storage" as const, cause })));
      if (Option.isNone(project)) {
        return yield* Effect.fail({
          reason: "missing_record" as const,
          cause: "Project not found.",
        });
      }
      cwd = project.value.workspaceRoot;
    }
    if (projectId === null) {
      const resolvedServices = yield* resolveProjectScopeServices(services);
      const scratchRoot = yield* resolveScratchRoot(resolvedServices);
      if (scratchRoot === undefined && Option.isSome(resolvedServices.managedFoldersOpt)) {
        return yield* Effect.fail({
          reason: "missing_record" as const,
          cause: "Scratch thread workspace is unavailable.",
        });
      }
      if (scratchRoot !== undefined && Option.isSome(resolvedServices.pathOpt)) {
        const canonicalCwd = yield* canonicalizePathForScope(
          resolvedServices.fsOpt,
          resolvedServices.pathOpt.value,
          cwd,
        );
        if (!isWithinScopeDirectory(resolvedServices.pathOpt.value, scratchRoot, canonicalCwd)) {
          return yield* Effect.fail({
            reason: "missing_record" as const,
            cause: "Scratch thread workspace escapes scratchRoot.",
          });
        }
      }
    }
    const scope = yield* resolveBusinessScope(
      { threadId: thread.id, projectId, cwd },
      services,
      worktreePath === null && admittedCwd === undefined ? cwd : undefined,
    );
    if (scope === projectEnumerationUnavailable) {
      return yield* Effect.fail({
        reason: "enumeration" as const,
        cause: "Active project enumeration failed.",
      });
    }
    const workspace =
      scope === null || projectId === null
        ? undefined
        : yield* folders
            .forThread({ projectId, worktreePath })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not resolve the thread's tracked folders.", cause).pipe(
                  Effect.as(undefined),
                ),
              ),
            );
    return {
      cwd,
      workspace,
      multiRootDegraded: scope !== null && workspace === undefined,
      cwdSource:
        projectId !== null && isolatedWorkerAttemptId(projectId) !== undefined
          ? "override"
          : worktreePath === null
            ? "projectRoot"
            : "worktreePath",
    } as const;
  },
);

/** A confirmed scratch scope is null. An unresolved project identity is undefined. */
export const resolveBusinessProjectId = (
  input: BusinessProjectScopeInput,
  capturedServices?: ProjectScopeServices,
) =>
  resolveBusinessScope(input, capturedServices).pipe(
    Effect.map((scope) => (scope === projectEnumerationUnavailable ? undefined : scope)),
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
      Effect.map((scope) => scope !== null && scope !== projectEnumerationUnavailable),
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
      id === projectEnumerationUnavailable || id === null ? Effect.void : run().pipe(Effect.asVoid),
    ),
  );
