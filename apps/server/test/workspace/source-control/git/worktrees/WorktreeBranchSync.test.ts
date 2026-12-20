import { assert, it } from "@effect/vitest";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import type { ExecutionThreadShell, ExecutionServerCommand } from "@exodus/contracts/execution";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as GitWorkflowService from "../../../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as VcsStatusBroadcaster from "../../../../../src/workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import * as ProjectionStore from "../../../../../src/execution/projection/ProjectionStore.ts";
import * as CommandErrors from "../../../../../src/execution/kernel/commandErrors.ts";
import { InternalCommandWrites } from "../../../../../src/execution/kernel/writeAuthority.ts";
import { worktreeBranchPortLayer } from "../../../../../src/execution/threads/sourceControlThreadPortLive.ts";
import * as WorktreeBranchSync from "../../../../../src/workspace/source-control/git/worktrees/WorktreeBranchSync.ts";

it.effect.each([false, true])(
  "reconciles shared worktree branches without changing root checkouts or detached HEADs, conflict=%s",
  (conflict) => {
    const reconciled = Deferred.makeUnsafe<void>();
    const commands: ExecutionServerCommand[] = [];
    const thread = (id: string, branch: string, worktreePath: string | null) =>
      ({ id: ThreadId.make(id), branch, worktreePath }) as ExecutionThreadShell;
    const snapshot = {
      schemaVersion: 2,
      snapshotSequence: 0,
      threads: [
        thread("generated", "t3/unify-converter-branches", "/worktree"),
        thread("shared", "t3/bfc349ae", "/link/worktree"),
        thread("current", "union", "/worktree"),
        thread("root", "main", null),
        thread("other", "feature", "/other"),
      ],
      archivedThreads: [thread("archived", "t3/bfc349ae", "/worktree")],
    };
    return Effect.gen(function* () {
      yield* Layer.build(WorktreeBranchSync.layer.pipe(Layer.provide(worktreeBranchPortLayer)));
      yield* Deferred.await(reconciled);
      assert.deepEqual(
        commands.map((command) => {
          assert.equal(command.type, "thread.metadata.update");
          if (command.type !== "thread.metadata.update") throw new Error("Unexpected command");
          return [
            command.threadId,
            command.branch,
            command.expectedBranch,
            command.expectedWorktreePath,
          ];
        }),
        [
          ["generated", "union", "t3/unify-converter-branches", "/worktree"],
          ["shared", "union", "t3/bfc349ae", "/link/worktree"],
          ["archived", "union", "t3/bfc349ae", "/worktree"],
        ],
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            realPath: (path) => Effect.succeed(path === "/link/worktree" ? "/worktree" : path),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadWorktreePaths: () =>
              Effect.succeed(
                [...snapshot.threads, ...snapshot.archivedThreads].flatMap((thread) =>
                  thread.worktreePath === null
                    ? []
                    : [
                        {
                          threadId: thread.id,
                          worktreePath: thread.worktreePath,
                          branch: thread.branch,
                        },
                      ],
                ),
              ),
          }),
          Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
            streamBranchChanges: Stream.fromIterable([null, "t3/bfc349ae", "union"]).pipe(
              Stream.map((refName) => ({
                cwd: "/worktree",
                refName,
              })),
              Stream.ensuring(Deferred.succeed(reconciled, undefined)),
            ),
          }),
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            currentBranch: () => Effect.succeed("union"),
          }),
          Layer.succeed(InternalCommandWrites, (command) =>
            Effect.gen(function* () {
              commands.push(command);
              if (
                command.type === "thread.metadata.update" &&
                command.threadId === ThreadId.make("generated") &&
                conflict
              ) {
                return yield* new CommandErrors.OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "Thread moved before branch metadata could be applied.",
                });
              }
              return { sequence: commands.length, storedEvents: [] };
            }),
          ),
        ),
      ),
    );
  },
);
