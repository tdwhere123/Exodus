import { CommandId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type { ProjectScript } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { PreparationInput } from "../threadLaunchContract.ts";
import { failureDetail } from "../threadWorkspacePreparation.ts";
import type { captureThreadLaunchDependencies } from "./threadLaunchDependencies.ts";
import type { LaunchWorkspaceClaim } from "./threadLaunchWorkspaceAbandon.ts";

export const runLaunchSetupScript = Effect.fnUntraced(function* (input: {
  readonly deps: Pick<
    Effect.Success<ReturnType<typeof captureThreadLaunchDependencies>>,
    "setupTracker" | "setupScripts" | "threads" | "mapError"
  >;
  readonly claim: LaunchWorkspaceClaim;
  readonly preparation: PreparationInput;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly tracked: boolean;
  readonly worktreePath: string | null;
  readonly workspaceRoot: string;
  readonly project: {
    readonly id: PreparationInput["projectId"];
    readonly workspaceRoot: string;
    readonly scripts: ReadonlyArray<ProjectScript>;
  };
}) {
  const { setupTracker, setupScripts, threads, mapError } = input.deps;
  if (input.runId !== null && input.worktreePath !== null) {
    yield* threads
      .dispatch({
        type: "prepared-run.progress",
        commandId: CommandId.make(`${input.preparation.commandId}:progress:setup`),
        threadId: input.threadId,
        runId: input.runId,
        phase: "setup",
      })
      .pipe(Effect.mapError(mapError(input.preparation, "update-thread", input.threadId)));
  }
  yield* setupTracker.stageStatus(input.threadId, "setup-script", "running");
  const setup =
    input.worktreePath === null
      ? ({ status: "no-script" } as const)
      : yield* setupScripts
          .runForThread({
            threadId: input.threadId,
            projectId: input.preparation.projectId,
            projectCwd: input.workspaceRoot,
            worktreePath: input.worktreePath,
            ...(input.tracked
              ? {
                  observeCompletion: {
                    onOutputLine: (line: string) =>
                      setupTracker.appendTail(input.threadId, "setup-script", line),
                  },
                }
              : {}),
            project: {
              id: input.project.id,
              workspaceRoot: input.workspaceRoot,
              scripts: input.project.scripts,
            },
          })
          .pipe(Effect.mapError(mapError(input.preparation, "run-setup-script", input.threadId)));

  let awaitAsyncSetup = Effect.void;
  if (setup.status === "started") {
    input.claim.setupTerminalId = setup.terminalId;
    yield* setupTracker.update(input.threadId, (snapshot) => ({
      ...snapshot,
      setupScript: {
        name: setup.scriptName,
        command: setup.scriptCommand,
        terminalId: setup.terminalId,
      },
    }));
    if (setup.completion) {
      const awaitCompletion = Effect.gen(function* () {
        const completion = yield* setup.completion!;
        yield* setupTracker.stageStatus(
          input.threadId,
          "setup-script",
          completion.exitCode === 0 ? "done" : "failed",
          `exited with ${completion.exitCode ?? "no exit code"}`,
        );
        if (completion.exitCode !== 0 && !setup.async)
          return yield* mapError(
            input.preparation,
            "run-setup-script",
            input.threadId,
          )(`Setup script exited with ${completion.exitCode ?? "no exit code"}.`);
      });
      if (setup.async) {
        // Record the result when the script ends, not after the agent starts.
        const asyncSetup = yield* awaitCompletion.pipe(
          Effect.catchCause((cause) =>
            setupTracker.stageStatus(
              input.threadId,
              "setup-script",
              "failed",
              failureDetail(Cause.squash(cause)),
            ),
          ),
          Effect.forkChild,
        );
        awaitAsyncSetup = Fiber.join(asyncSetup);
      } else {
        yield* awaitCompletion;
      }
    } else {
      yield* setupTracker.stageStatus(input.threadId, "setup-script", "done");
    }
  } else {
    yield* setupTracker.stageStatus(input.threadId, "setup-script", "skipped");
  }
  return awaitAsyncSetup;
});
