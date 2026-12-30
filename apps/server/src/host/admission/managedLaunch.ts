import { managedBwrapArgs } from "@exodus/shared/host/managedBwrap";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { PhysicalResourceAdmission } from "./resourceAdmission.ts";
import { reserveHeavyOperation, ResourceReservationError } from "./resourceReservation.ts";

const isResourceReservationError = Schema.is(ResourceReservationError);

// The CLI uses a Host-selected local endpoint and an empty config directory. No ambient
// Docker context, credential helper, Git configuration or project environment is inherited.
const cliEnvironmentKeys = new Set([
  "HOME",
  "USERPROFILE",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "TMPDIR",
]);
export function isolatedCliEnvironment(hostEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(hostEnv).filter(
      ([key, value]) => value !== undefined && cliEnvironmentKeys.has(key.toUpperCase()),
    ),
  );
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
  const reservation = yield* reserveHeavyOperation(broker, input).pipe(
    Effect.mapError((cause) => new ManagedLaunchError({ reason: cause.reason })),
  );
  const { send } = reservation;
  const launch = yield* send("launch");
  if (launch.status !== 200 || launch.directory === undefined)
    return yield* new ManagedLaunchError({ reason: launch.reason });
  const directory = launch.directory;
  const confirmation = launch.containerId === undefined ? undefined : yield* send("confirm");
  const isolatedExec = confirmation?.isolatedExec;
  if (
    launch.containerId !== undefined &&
    (confirmation?.status !== 200 || isolatedExec?.args.at(-1) !== launch.containerId)
  )
    return yield* new ManagedLaunchError({
      reason: confirmation?.reason ?? "membership_unverified",
    });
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
  const confirm = Effect.fn("ManagedLaunch.confirm")(function* (
    expectedPid?: number,
  ): Effect.fn.Return<void, ManagedLaunchError> {
    if (isolatedExec) return;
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
  });
  const command = (executable: string, args: ReadonlyArray<string>) =>
    isolatedExec
      ? [isolatedExec.command, ...isolatedExec.args, executable, ...args]
      : [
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
    ...(isolatedExec ? { isolatedExec } : {}),
    command,
    writeScript: (executable: string, args: ReadonlyArray<string>) => {
      if (isolatedExec)
        return Effect.fail(new ManagedLaunchError({ reason: "host_script_unavailable" }));
      const file = path.join(state, "launch.sh");
      const line = command(executable, args).map(quotePosix).join(" ");
      return fs.writeFileString(file, `exec ${line}\n`).pipe(
        Effect.as(file),
        Effect.mapError((cause) => new ManagedLaunchError({ reason: "bootstrap_staging", cause })),
      );
    },
    confirm,
    supervise: <A, E, R>(work: Effect.Effect<A, E, R>) =>
      reservation
        .supervise(work)
        .pipe(
          Effect.mapError((cause) =>
            isResourceReservationError(cause)
              ? new ManagedLaunchError({ reason: cause.reason })
              : cause,
          ),
        ),
  };
});

export type ManagedLaunch = Effect.Success<ReturnType<typeof prepareManagedLaunch>>;
export const quotePosix = (word: string) => "'" + word.replaceAll("'", "'\"'\"'") + "'";
