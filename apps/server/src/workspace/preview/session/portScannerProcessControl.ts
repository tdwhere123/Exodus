import {
  PreviewStopLocalServerError,
  type DiscoveredLocalServer,
  type PreviewStopLocalServerInput,
} from "@exodus/contracts/workspace";
import { signalProcessGroup } from "@exodus/provider-core/server/processGroup";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Semaphore from "effect/Semaphore";

import type * as ProcessRunner from "../../../platform/process/processRunner.ts";
import {
  agentCommandsInGroup,
  exitedWithError,
  isNoSuchProcess,
  isOwned,
  parseEnvironmentVariables,
  parseProcessTable,
  stoppableProcessGroup,
  type AgentCommandStopWatcher,
  type AgentListener,
  type ProcessTableRow,
} from "./portScannerProcessModel.ts";
import { PS_MAX_OUTPUT_BYTES, PS_TIMEOUT_MS } from "./portScannerProbes.ts";

const STOP_GRACE_MS = 3_000;
const STOP_POLL_INTERVAL = Duration.millis(250);

export interface PortProcessControlDeps {
  readonly processRunner: ProcessRunner.ProcessRunner["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly hostPlatform: NodeJS.Platform;
  readonly scanSemaphore: Semaphore.Semaphore;
  readonly socketOwnersRef: Ref.Ref<
    ReadonlyMap<string, { readonly pid: number; readonly processName: string | null }>
  >;
  readonly agentThreadsRef: Ref.Ref<ReadonlyMap<number, AgentListener | null>>;
  readonly agentCommandStopWatchers: ReadonlySet<AgentCommandStopWatcher>;
  readonly markAgentScanPending: () => void;
  readonly scanOnce: () => Effect.Effect<ReadonlyArray<DiscoveredLocalServer>>;
}

/** Each process's launch values for `names`; a process that cannot be read is left out. */
const readEnvironmentVariablesFor = Effect.fn("PortDiscovery.readEnvironmentVariables")(function* (
  deps: PortProcessControlDeps,
  pids: ReadonlyArray<number>,
  names: ReadonlyArray<string>,
) {
  if (deps.hostPlatform === "linux") {
    const read = yield* Effect.forEach(pids, (pid) =>
      deps.fileSystem.readFileString(`/proc/${pid}/environ`).pipe(
        Effect.map((raw) => [pid, parseEnvironmentVariables(raw, "\0", names)] as const),
        Effect.option,
      ),
    );
    return new Map(read.flatMap(Option.toArray));
  }
  const result = yield* deps.processRunner
    .run({
      command: "ps",
      args: ["-E", "-ww", "-o", "pid=,command=", "-p", pids.join(",")],
      timeout: Duration.millis(PS_TIMEOUT_MS),
      maxOutputBytes: PS_MAX_OUTPUT_BYTES,
    })
    .pipe(Effect.option);
  const variables = new Map<number, ReadonlyMap<string, string>>();
  for (const line of Option.isSome(result) ? result.value.stdout.split("\n") : []) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    if (match) {
      variables.set(Number(match[1]), parseEnvironmentVariables(match[2]!, /\s+/, names));
    }
  }
  return variables;
});

const agentCommandStopsFor = Effect.fn("PortDiscovery.agentCommandStops")(function* (
  deps: PortProcessControlDeps,
  leader: ProcessTableRow | undefined,
) {
  const watchers = [...deps.agentCommandStopWatchers];
  if (leader === undefined || watchers.length === 0) return [];
  const names = [...new Set(watchers.map((watcher) => watcher.variable))];
  const commands = agentCommandsInGroup(
    yield* readEnvironmentVariablesFor(deps, [leader.pid, leader.ppid], names),
    leader,
  );
  return watchers.flatMap((watcher) => {
    const command = commands.get(watcher.variable);
    return command === undefined ? [] : [{ watcher, command }];
  });
});

// Fails when `ps` does, so an empty table never reads as every process having exited.
const readProcessTableFor = (deps: PortProcessControlDeps) =>
  Effect.suspend(() =>
    deps.processRunner.run({
      command: "ps",
      args: ["-A", "-o", "pid=,ppid=,pgid="],
      timeout: Duration.millis(PS_TIMEOUT_MS),
      maxOutputBytes: PS_MAX_OUTPUT_BYTES,
    }),
  ).pipe(
    Effect.mapError((cause) => new PreviewStopLocalServerError({ reason: "signal-failed", cause })),
    Effect.filterOrFail(
      (result) => !exitedWithError(result),
      () => new PreviewStopLocalServerError({ reason: "signal-failed" }),
    ),
    Effect.map((result) => parseProcessTable(result.stdout)),
  );

const signalUntilStoppedFor = Effect.fn("PortDiscovery.signalUntilStopped")(function* (
  deps: PortProcessControlDeps,
  input: PreviewStopLocalServerInput,
) {
  if (deps.hostPlatform === "win32") {
    return yield* new PreviewStopLocalServerError({ reason: "unsupported" });
  }
  // A socket can outlive its cached owner. Wait for any in-flight scan before invalidating
  // that owner, so the /proc fallback confirms who holds it before a signal is sent.
  yield* deps.scanSemaphore.withPermits(1)(
    Ref.update(
      deps.socketOwnersRef,
      (owners) => new Map([...owners].filter(([, owner]) => owner.pid !== input.pid)),
    ),
  );
  // The pid comes from a client, so only a server this scan attributes to a thread is signaled,
  // from its environment as read now.
  yield* Ref.update(deps.agentThreadsRef, (threads) => {
    const next = new Map(threads);
    next.delete(input.pid);
    return next;
  });
  deps.markAgentScanPending();
  const listed = (yield* deps.scanOnce()).some(
    (server) => server.pid === input.pid && server.port === input.port && isOwned(server),
  );
  if (!listed) return yield* new PreviewStopLocalServerError({ reason: "not-found" });
  const readTable = readProcessTableFor(deps);
  const table = yield* readTable;
  // It exited after the scan, so there is nothing left to stop.
  if (!table.has(input.pid)) return;
  const group = stoppableProcessGroup(table, input.pid, process.pid);
  if (group === null) return yield* new PreviewStopLocalServerError({ reason: "shared-group" });
  // False when the whole group already exited.
  const signalGroup = (signal: "SIGTERM" | "SIGKILL") =>
    Effect.suspend(() => {
      try {
        signalProcessGroup(group, signal);
        return Effect.succeed(true);
      } catch (cause) {
        return isNoSuchProcess(cause)
          ? Effect.succeed(false)
          : Effect.fail(new PreviewStopLocalServerError({ reason: "signal-failed", cause }));
      }
    });
  // Told before the signal, since the CLI can report the exit before a later step runs.
  const commandStops = yield* agentCommandStopsFor(deps, table.get(group));
  yield* Effect.forEach(commandStops, ({ watcher, command }) => watcher.onStop(command), {
    discard: true,
  });
  const abandonCommandStops = Effect.forEach(
    commandStops,
    ({ watcher, command }) => watcher.onStopAbandoned(command),
    { discard: true },
  );
  if (!(yield* signalGroup("SIGTERM").pipe(Effect.tapError(() => abandonCommandStops)))) {
    return yield* abandonCommandStops;
  }
  // While one of the group's original members is still in it, the group has not been reused,
  // so SIGKILL goes only to the job that ignored SIGTERM.
  const members = [...table.values()].filter((row) => row.pgid === group).map((row) => row.pid);
  const jobRunning = readTable.pipe(
    Effect.map((current) => members.some((pid) => current.get(pid)?.pgid === group)),
    Effect.orElseSucceed(() => false),
  );
  const deadline = (yield* Clock.currentTimeMillis) + STOP_GRACE_MS;
  while ((yield* Clock.currentTimeMillis) < deadline) {
    yield* Effect.sleep(STOP_POLL_INTERVAL);
    if (!(yield* jobRunning)) return;
  }
  yield* signalGroup("SIGKILL");
});

export const makePortProcessControl = (deps: PortProcessControlDeps) => ({
  signalUntilStopped: (input: PreviewStopLocalServerInput) => signalUntilStoppedFor(deps, input),
});
