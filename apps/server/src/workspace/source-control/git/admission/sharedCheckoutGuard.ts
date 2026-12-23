import { GitCommandError, type GitManagerServiceError } from "@exodus/contracts/workspace";
import type { ExecutionThreadShell } from "@exodus/contracts/execution";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";

import * as RuntimePolicy from "../../../project/store/WorkspaceRuntimePolicy.ts";
import { WorkspaceThreadCommands } from "../../../project/store/workspaceThreadPorts.ts";
import * as ProjectService from "../../../project/store/ProjectService.ts";

type CheckoutThread = Pick<
  ExecutionThreadShell,
  "id" | "title" | "projectId" | "worktreePath" | "activityRunStatus"
>;

/** Threads with an active run whose working directory is one of `checkoutPaths`. */
export function busyThreadsInCheckout<T extends CheckoutThread>(input: {
  readonly checkoutPaths: ReadonlyArray<string>;
  readonly projectIds: ReadonlySet<ProjectId>;
  readonly threads: ReadonlyArray<T>;
}): ReadonlyArray<T> {
  return input.threads.filter(
    (thread) =>
      (thread.activityRunStatus ?? null) !== null &&
      (thread.worktreePath === null
        ? thread.projectId !== null && input.projectIds.has(thread.projectId)
        : input.checkoutPaths.includes(thread.worktreePath)),
  );
}

function describeBusyCheckout(titles: ReadonlyArray<string>): string {
  const quoted = titles.map((title) => `'${title}'`);
  const names =
    quoted.length <= 2
      ? quoted.join(" and ")
      : `${quoted.slice(0, 2).join(", ")} and ${quoted.length - 2} more`;
  return `${names} ${quoted.length === 1 ? "is" : "are"} still working in this checkout. Wait for ${quoted.length === 1 ? "it" : "them"} to finish, or use a worktree for a separate branch.`;
}

/** Switching a shared checkout's ref moves every thread working in it, mid-turn included. */
export const assertCheckoutIdle = Effect.fn("sharedCheckoutGuard.assertCheckoutIdle")(function* (
  operation: string,
  cwd: string,
  repositoryRoot: (cwd: string) => Effect.Effect<string | null, GitManagerServiceError>,
  knownRoot?: string,
) {
  if (yield* RuntimePolicy.isProjectlessCwd(cwd)) return;
  const projectService = yield* ProjectService.ProjectService;
  const threadManagement = yield* WorkspaceThreadCommands;
  // `git checkout` from a subdirectory moves the whole checkout; records may hold either spelling.
  const root = knownRoot ?? (yield* repositoryRoot(cwd).pipe(Effect.orElseSucceed(() => null)));
  const checkoutPaths = [...new Set([cwd, ...(root === null ? [] : [root])])];
  const rawProjects = yield* projectService.snapshot.pipe(
    Effect.map((snapshot) => snapshot.projects),
    Effect.orElseSucceed(() => []),
  );
  const projects = yield* RuntimePolicy.filterProjectScoped(rawProjects, (project) => ({
    projectId: project.id,
    cwd: project.workspaceRoot,
  }));
  // A project rooted inside the checkout shares it, as in a monorepo package, unless it is its
  // own repository nested there.
  const nested = yield* Effect.forEach(
    projects.filter(
      ({ workspaceRoot }) =>
        root !== null &&
        !checkoutPaths.includes(workspaceRoot) &&
        workspaceRoot.startsWith(`${root}/`),
    ),
    (project) =>
      repositoryRoot(project.workspaceRoot).pipe(
        Effect.map((projectRoot) => (projectRoot === root ? [project] : [])),
        Effect.orElseSucceed(() => []),
      ),
    { concurrency: "unbounded" },
  );
  const projectIds = new Set(
    [
      ...projects.filter(({ workspaceRoot }) => checkoutPaths.includes(workspaceRoot)),
      ...nested.flat(),
    ].map(({ id }) => id),
  );
  // Archiving does not stop a run, so archived threads can still be working. Each lookup fails
  // open on its own, so one failure keeps what the others found.
  const snapshots = yield* Effect.forEach(
    [
      ...checkoutPaths.map((worktreePath) => threadManagement.getShellSnapshot({ worktreePath })),
      ...[...projectIds].map((projectId) => threadManagement.getShellSnapshot({ projectId })),
    ],
    (snapshot) => snapshot.pipe(Effect.orElseSucceed(() => ({ threads: [], archivedThreads: [] }))),
    { concurrency: "unbounded" },
  );
  const busy = busyThreadsInCheckout({
    checkoutPaths,
    projectIds,
    threads: snapshots.flatMap((snapshot) => [...snapshot.threads, ...snapshot.archivedThreads]),
  });
  const titles = [...new Map(busy.map((thread) => [thread.id, thread.title])).values()];
  if (titles.length === 0) return;
  return yield* new GitCommandError({
    operation,
    command: "git checkout",
    cwd,
    detail: describeBusyCheckout(titles),
  });
});
