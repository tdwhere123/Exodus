import { GitCommandError } from "@exodus/contracts/workspace";
import { resolveSpawnCommand, runsGitWithoutConsole } from "@exodus/shared/shell";
import * as Effect from "effect/Effect";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import type { ManagedLaunch } from "../../../../host/admission/managedLaunch.ts";
import type { ExecuteGitInput } from "../driver/GitVcsDriverContract.ts";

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
  if (command === "reset")
    return options.some((arg) => ["--hard", "--merge", "--keep"].includes(arg));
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
) {
  const resolved = yield* resolveSpawnCommand("git", [], { env });
  const executable = resolved.shell ? "git" : resolved.command;
  const [command, ...args] = managed?.command(executable, input.args) ?? [
    executable,
    ...input.args,
  ];
  const spawnError = (cause: unknown) =>
    new GitCommandError({
      ...gitCommandContext(input),
      detail: "Failed to spawn Git process.",
      cause,
    });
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
