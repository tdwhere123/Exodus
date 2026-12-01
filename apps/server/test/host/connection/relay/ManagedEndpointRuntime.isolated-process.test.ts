// @effect-diagnostics-next-line nodeBuiltinImport:off -- Isolated process fork uses Node IPC and real signals.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

type FixtureMessage =
  | {
      readonly type: "ready";
      readonly mode: string;
      readonly status: string;
      readonly spawned: number;
      readonly sigintListeners: number;
      readonly sigtermListeners: number;
      readonly parentPid?: number;
      readonly childPid?: number;
      readonly parentPgid?: number;
      readonly childPgid?: number;
    }
  | { readonly type: "spawn"; readonly pid: number; readonly count: number }
  | { readonly type: "kill"; readonly pid: number; readonly count: number }
  | {
      readonly type: "final";
      readonly spawned: number;
      readonly killed: number;
      readonly sigintListeners: number;
      readonly sigtermListeners: number;
    };

const fixtureUrl = new URL("./managedEndpointRuntime-exit.fixture.ts", import.meta.url);

const runIsolated = Effect.fn("ManagedEndpointRuntimeIsolated.run")(function* (
  mode: string,
  afterReady: (child: NodeChildProcess.ChildProcess) => void,
  options: { readonly detached?: boolean } = {},
) {
  const ready = yield* Deferred.make<Extract<FixtureMessage, { type: "ready" }>>();
  const final = yield* Deferred.make<Extract<FixtureMessage, { type: "final" }>>();
  const exited = yield* Deferred.make<readonly [number | null, NodeJS.Signals | null]>();
  const detached = options.detached === true;
  const child = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const child = NodeChildProcess.fork(NodeURL.fileURLToPath(fixtureUrl), [mode], {
        execArgv: [],
        detached,
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      });
      child.on("message", (message: FixtureMessage) => {
        if (message.type === "ready") Deferred.doneUnsafe(ready, Effect.succeed(message));
        if (message.type === "final") Deferred.doneUnsafe(final, Effect.succeed(message));
      });
      child.once("exit", (code, signal) => {
        Deferred.doneUnsafe(exited, Effect.succeed([code, signal]));
      });
      child.once("error", (error) => {
        Deferred.doneUnsafe(ready, Effect.die(error));
        Deferred.doneUnsafe(final, Effect.die(error));
        Deferred.doneUnsafe(exited, Effect.die(error));
      });
      return child;
    }),
    (child) =>
      Effect.sync(() => {
        if (child.exitCode === null && child.signalCode === null && !child.killed) {
          const pid = child.pid;
          if (detached && pid !== undefined) {
            try {
              process.kill(-pid, "SIGKILL");
            } catch {
              child.kill("SIGKILL");
            }
          } else {
            child.kill("SIGKILL");
          }
        }
      }).pipe(Effect.andThen(Deferred.await(exited))),
  );
  const readyMessage = yield* Deferred.await(ready);
  afterReady(child);
  const finalMessage = yield* Deferred.await(final);
  const exit = yield* Deferred.await(exited);
  return { readyMessage, finalMessage, exit };
}, Effect.scoped);

it.live.each(["SIGINT", "SIGTERM"] as const)(
  "isolated process drains a still-running connector on %s without respawn",
  (signal) =>
    Effect.gen(function* () {
      const result = yield* runIsolated("drain", (child) => {
        assert.isTrue(child.kill(signal));
      });
      assert.equal(result.readyMessage.status, "running");
      assert.equal(result.readyMessage.spawned, 1);
      assert.equal(result.finalMessage.spawned, 1);
      assert.equal(result.finalMessage.killed, 1);
      assert.isBelow(result.finalMessage.sigtermListeners, result.readyMessage.sigtermListeners);
      assert.isBelow(result.finalMessage.sigintListeners, result.readyMessage.sigintListeners);
    }),
);

it.live.each(["SIGINT", "SIGTERM"] as const)(
  "isolated process does not respawn a connector that exits with the %s process group",
  (signal) =>
    Effect.gen(function* () {
      const result = yield* runIsolated("group-exit", (child) => {
        assert.isTrue(child.kill(signal));
      });
      assert.equal(result.finalMessage.spawned, 1);
    }),
);

it.live("isolated process duplicate SIGTERM still drains once and removes listeners", () =>
  Effect.gen(function* () {
    const result = yield* runIsolated("duplicate", (child) => {
      assert.isTrue(child.kill("SIGTERM"));
      child.kill("SIGTERM");
    });
    assert.equal(result.finalMessage.spawned, 1);
    assert.isBelow(result.finalMessage.sigtermListeners, result.readyMessage.sigtermListeners);
  }),
);

it.live("isolated process IPC stop plus connector exit does not respawn before drain", () =>
  Effect.gen(function* () {
    const result = yield* runIsolated("ipc-stop", (child) => {
      assert.isTrue(child.send("stop"));
    });
    assert.equal(result.finalMessage.spawned, 1);
    assert.equal(result.finalMessage.killed, 1);
  }),
);

it.live.skipIf(process.platform !== "linux")(
  "isolated process does not respawn a real same-process-group child on group SIGTERM",
  () =>
    Effect.gen(function* () {
      const result = yield* runIsolated(
        "real-group-exit",
        (child) => {
          const pid = child.pid;
          if (pid === undefined) throw new Error("isolated process has no pid");
          process.kill(-pid, "SIGTERM");
        },
        { detached: true },
      );
      assert.equal(result.readyMessage.status, "running");
      assert.equal(result.readyMessage.spawned, 1);
      assert.isTrue(result.readyMessage.childPid !== undefined);
      assert.notEqual(result.readyMessage.childPid, result.readyMessage.parentPid);
      assert.equal(result.readyMessage.childPgid, result.readyMessage.parentPgid);
      assert.equal(result.finalMessage.spawned, 1);
    }),
);
