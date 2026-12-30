import { isDesktopManagedPlatform } from "../../../../platform/process/scope/desktopWorkspace.ts";
import { GitCommandError } from "@exodus/contracts/workspace";
import { resolveSpawnCommand, runsGitWithoutConsole } from "@exodus/shared/shell";
import * as Effect from "effect/Effect";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import {
  isolatedCliEnvironment,
  ManagedLaunchError,
  type ManagedLaunch,
} from "../../../../host/admission/managedLaunch.ts";
import type { ExecuteGitInput } from "../driver/GitVcsDriverContract.ts";
import { prepareIsolatedGitInvocation } from "./isolatedGit.ts";

export function gitCommandContext(input: Pick<ExecuteGitInput, "operation" | "cwd" | "args">) {
  return {
    operation: input.operation,
    command: "git",
    cwd: input.cwd,
    argumentCount: input.args.length,
  } as const;
}

const globalOptionsWithValue = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);
const heavyCommands = new Set([
  "gc",
  "clone",
  "fetch",
  "repack",
  "checkout",
  "switch",
  "pull",
  "maintenance",
]);

export function isHeavyGitCommand(args: ReadonlyArray<string>): boolean {
  let index = 0;
  while (args[index]?.startsWith("-")) {
    index += globalOptionsWithValue.has(args[index]!) ? 2 : 1;
  }
  const command = args[index];
  const operands = args.slice(index + 1);
  const separator = operands.indexOf("--");
  const options = separator === -1 ? operands : operands.slice(0, separator);
  if (command === undefined || options.includes("-h") || options.includes("--help")) return false;
  if (command === "worktree") return operands[0] === "add";
  if (command === "submodule") return operands.includes("update");
  if (command === "reset") return operands.includes("--hard") || operands.includes("--merge");
  if (command === "read-tree") return options.includes("-u");
  if (command === "sparse-checkout") return options.includes("set") || options.includes("reapply");
  return heavyCommands.has(command);
}

export const spawnGit = Effect.fn("GitVcsDriver.spawn")(function* (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  input: ExecuteGitInput,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  managed: ManagedLaunch | undefined,
  options?: {
    readonly canonicalCwd?: string | undefined;
    readonly containerEnv?: NodeJS.ProcessEnv | undefined;
  },
) {
  const spawnError = (cause: unknown) =>
    new GitCommandError({
      ...gitCommandContext(input),
      detail: "Failed to spawn Git process.",
      cause,
    });
  const isolatedExec = managed?.isolatedExec;
  if (isolatedExec !== undefined) {
    const prepared = prepareIsolatedGitInvocation({
      isolatedExec,
      hostCwd: input.cwd,
      canonicalCwd: options?.canonicalCwd,
      hostPlatform: platform,
      args: input.args,
      gitEnv: options?.containerEnv ?? input.env,
    });
    if (!prepared.ok) {
      return yield* new GitCommandError({
        ...gitCommandContext(input),
        detail: prepared.detail,
      });
    }
    const child = yield* spawner
      .spawn(
        ChildProcess.make(prepared.value.command, [...prepared.value.args], {
          cwd: input.cwd,
          env: isolatedCliEnvironment(env),
          extendEnv: false,
          forceKillAfter: "1 second",
          ...(platform === "win32" ? { windowsHide: true } : {}),
        }),
      )
      .pipe(
        Effect.mapError(spawnError),
        Effect.catchDefect((cause) => Effect.fail(spawnError(cause))),
      );
    if (managed !== undefined) {
      // Desktop prepareManagedLaunch confirms the container ahead of time; confirm() is a no-op.
      yield* managed.confirm().pipe(Effect.mapError(spawnError));
    }
    return child;
  }
  if (isDesktopManagedPlatform(platform)) {
    const cause = new ManagedLaunchError({ reason: "containment_unavailable" });
    return yield* new GitCommandError({
      ...gitCommandContext(input),
      detail: cause.message,
      cause,
    });
  }
  const resolved = yield* resolveSpawnCommand("git", [], { env });
  const executable = resolved.shell ? "git" : resolved.command;
  const [command, ...args] = managed?.command(executable, input.args) ?? [
    executable,
    ...input.args,
  ];
  const child = yield* spawner
    .spawn(
      ChildProcess.make(command!, args, {
        cwd: input.cwd,
        env,
        extendEnv: false,
        forceKillAfter: "1 second",
        ...(runsGitWithoutConsole(platform, executable, input.args)
          ? { detached: true, windowsHide: true }
          : {}),
      }),
    )
    .pipe(
      Effect.mapError(spawnError),
      Effect.catchDefect((cause) => Effect.fail(spawnError(cause))),
    );
  if (managed !== undefined) {
    yield* managed.confirm(Number(child.pid)).pipe(Effect.mapError(spawnError));
  }
  return child;
});
