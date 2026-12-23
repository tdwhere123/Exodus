import type { ExecutionThreadShell } from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { WorkspaceThreadCommands } from "../store/workspaceThreadPorts.ts";
import * as ProjectService from "../store/ProjectService.ts";

/** The directory a thread works in, or undefined when the thread or its project is gone. */
export const resolveThreadWorkspaceRoot = Effect.fn("resolveThreadWorkspaceRoot")(
  function* <E>(readThread: Effect.Effect<ExecutionThreadShell | null, E>) {
    const projects = yield* ProjectService.ProjectService;
    const shell = yield* readThread;
    if (shell === null) return undefined;
    if (shell.worktreePath) return shell.worktreePath;
    if (shell.projectId === null) return undefined;
    return Option.getOrUndefined(yield* projects.getById(shell.projectId))?.workspaceRoot;
  },
  Effect.orElseSucceed(() => undefined),
);

export const threadWorkspaceRoot = Effect.fn("threadWorkspaceRoot")(function* (threadId: ThreadId) {
  const threads = yield* WorkspaceThreadCommands;
  return yield* resolveThreadWorkspaceRoot(threads.getThreadShell(threadId));
});
