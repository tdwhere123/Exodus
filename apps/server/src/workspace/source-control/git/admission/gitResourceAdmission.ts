import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import { GitCommandError } from "@exodus/contracts/workspace";
import { managedBwrapArgs } from "@exodus/shared/host/managedBwrap";
import { resolveSpawnCommand, runsGitWithoutConsole } from "@exodus/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import {
  PhysicalResourceAdmission,
  type ResourceRequest,
} from "../../../../host/admission/resourceAdmission.ts";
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
  if (command === "reset") return operands.includes("--hard") || operands.includes("--merge");
  if (command === "read-tree") return options.includes("-u");
  if (command === "sparse-checkout") return options.includes("set") || options.includes("reapply");
  return heavyCommands.has(command);
}

export class ManagedLaunchError extends Schema.TaggedError<ManagedLaunchError>()(
  "ManagedLaunchError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Could not launch the managed process (${this.reason}).`;
  }
}

// The bootstrap cannot execute the payload before the server verifies membership and the cap.
const bootstrap = [
  'printf "%s" "$$" > "$1/cgroup.procs" || exit 125',
  'printf "%s" "$$" > "$2/pid" || exit 125',
  'remaining=200; while [ ! -f "$2/go" ]; do',
  '  [ "$remaining" -gt 0 ] && [ -d "$2" ] || exit 125',
  "  remaining=$((remaining - 1)); sleep 0.1",
  "done",
  "shift 2",
  `exec /usr/bin/bwrap ${managedBwrapArgs.join(" ")} -- "$@"`,
].join("\n");

type Broker = PhysicalResourceAdmission["Service"];

/** A scoped launch shared by host-owned scripts and Git. The process must finish inside the scope. */
export const prepareManagedLaunch = Effect.fn("ManagedLaunch.prepare")(function* (
  broker: Broker,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  input: { readonly cwd: string; readonly runId: string },
) {
  const state = yield* fs
    .makeTempDirectoryScoped({ prefix: "exodus-managed-launch-" })
    .pipe(Effect.mapError((cause) => new ManagedLaunchError({ reason: "staging", cause })));
  const sessionId = uuidV4Unsafe();
  const request = { ...input, sessionId, workload: { kind: "script" } } as const;
  const reserved = yield* Effect.acquireRelease(
    broker.handle({ ...request, action: "reserve", operationId: sessionId }),
    (response) => {
      if (response.epoch === undefined || response.operationId === undefined) return Effect.void;
      return broker
        .handle({
          ...request,
          operationId: response.operationId,
          epoch: response.epoch,
          action: "finish",
        })
        .pipe(
          Effect.flatMap((settled) =>
            settled.status === 200
              ? Effect.void
              : Effect.logWarning("Managed process cleanup", settled.reason),
          ),
        );
    },
  );
  if (reserved.epoch === undefined || reserved.operationId === undefined)
    return yield* new ManagedLaunchError({ reason: reserved.reason });
  const lease = { ...request, epoch: reserved.epoch, operationId: reserved.operationId };
  const send = (action: ResourceRequest["action"], pid?: number) =>
    broker.handle({ ...lease, action, ...(pid === undefined ? {} : { pid }) });
  let permit = reserved;
  while (permit.status === 202) {
    yield* Effect.sleep("500 millis");
    permit = yield* send("reserve");
  }
  if (permit.status !== 200) return yield* new ManagedLaunchError({ reason: permit.reason });
  const launch = yield* send("launch");
  if (launch.status !== 200 || launch.directory === undefined)
    return yield* new ManagedLaunchError({ reason: launch.reason });
  const directory = launch.directory;
  const confirmedGate = yield* Deferred.make<void>();
  const pidFile = path.join(state, "pid");
  const ready = Effect.gen(function* () {
    while (true) {
      const member = yield* fs.readFileString(pidFile).pipe(Effect.option);
      const pid = Option.isSome(member) ? Number(member.value) : NaN;
      if (Number.isSafeInteger(pid) && pid > 0) return pid;
      yield* Effect.sleep("50 millis");
    }
  }).pipe(
    Effect.timeoutOption("15 seconds"),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new ManagedLaunchError({ reason: "bootstrap_timeout" })),
        onSome: Effect.succeed,
      }),
    ),
  );
  const confirm = Effect.fn("ManagedLaunch.confirm")(function* (expectedPid?: number) {
    const pid = yield* ready;
    if (expectedPid !== undefined && expectedPid !== pid)
      return yield* new ManagedLaunchError({ reason: "bootstrap_identity" });
    const confirmed = yield* send("confirm", pid);
    if (confirmed.status !== 200)
      return yield* new ManagedLaunchError({ reason: confirmed.reason });
    yield* fs
      .writeFileString(path.join(state, "go"), "")
      .pipe(
        Effect.mapError((cause) => new ManagedLaunchError({ reason: "bootstrap_release", cause })),
      );
    yield* Deferred.succeed(confirmedGate, undefined);
  });
  const renew = Effect.gen(function* () {
    yield* Deferred.await(confirmedGate);
    while (true) {
      yield* Effect.sleep("5 seconds");
      const heartbeat = yield* send("renew");
      if (heartbeat.status !== 200)
        return yield* new ManagedLaunchError({ reason: heartbeat.reason });
    }
  });
  const command = (executable: string, args: ReadonlyArray<string>) => [
    "/bin/sh",
    "-c",
    bootstrap,
    "exodus-managed-launch",
    directory,
    state,
    executable,
    ...args,
  ];
  return {
    command,
    writeScript: (executable: string, args: ReadonlyArray<string>) => {
      const file = path.join(state, "launch.sh");
      const line = command(executable, args).map(quotePosix).join(" ");
      return fs.writeFileString(file, `exec ${line}\n`).pipe(
        Effect.as(file),
        Effect.mapError((cause) => new ManagedLaunchError({ reason: "bootstrap_staging", cause })),
      );
    },
    confirm,
    supervise: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.raceFirst(work, renew),
  };
});

export type ManagedLaunch = Effect.Success<ReturnType<typeof prepareManagedLaunch>>;
export const quotePosix = (word: string) => "'" + word.replaceAll("'", "'\"'\"'") + "'";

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
