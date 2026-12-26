// @effect-diagnostics-next-line nodeBuiltinImport:off -- Stop the isolated fixture at an acknowledged SQLite commit.
import * as NodeChildProcess from "node:child_process";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, MessageId, ThreadId } from "@exodus/contracts/protocol/identity";
import { checkpointWorkspace } from "@exodus/provider-testing/replayWorkspace";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { InternalCommandWrites } from "../../../../src/execution/kernel/writeAuthority.ts";
import { ExecutionOutbox } from "../../../../src/execution/outbox/EffectOutbox.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";
import { DelegationRecovery } from "../../../../src/execution/recovery/DelegationRecovery.ts";
import { databaseLayer } from "../../binding/Admission.testkit.ts";
import { nextTurnSelectionHarness } from "./steeringHarness.testkit.ts";

const killAfterCommit = (path: string, cwd: string, phase: string) =>
  Effect.callback<void, Error>((resume) => {
    const child = NodeChildProcess.fork(
      new URL("./steer-crash.fixture.ts", import.meta.url),
      [path, cwd, phase],
      {
        execArgv: [],
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      },
    );
    let reached = false;
    child.once("message", (message) => {
      reached = message === phase;
      child.kill("SIGKILL");
    });
    child.once("error", (error) => resume(Effect.fail(error)));
    child.once("exit", (code, signal) =>
      resume(
        reached && signal === "SIGKILL"
          ? Effect.void
          : Effect.die(new Error(`Fixture exited before ${phase}: ${code}/${signal}`)),
      ),
    );
    return Effect.sync(() => {
      child.kill("SIGKILL");
    });
  });

it.live.each(["pending", "returning"] as const)(
  "recovers Stop after SIGKILL during %s without replaying an interrupt",
  (phase) =>
    Effect.gen(function* () {
      const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const dbPath = (yield* Path.Path).join(directory, "state.sqlite");
      const cwd = yield* checkpointWorkspace("steer-crash");
      yield* killAfterCommit(dbPath, cwd, phase);
      const threadId = ThreadId.make("thread:stop-recovery");
      const { layer, interrupted, started, steered } = yield* nextTurnSelectionHarness({
        name: "stop-recovery",
        cwd,
        storage: { databaseLayer: databaseLayer(dbPath), recoverOnStartup: true },
      });
      yield* Effect.gen(function* () {
        const reads = yield* ProjectionStoreV2;
        const dispatch = yield* InternalCommandWrites;
        const projection = reads.getThreadProjection(threadId);
        const before = yield* projection;
        const pause = before.thread.queuePause!;
        const ids = [MessageId.make("one"), MessageId.make("two")];
        assert.deepEqual(pause.hold?.steerClear, {
          status: phase === "pending" ? "unknown" : "reconciled",
          messageIds: ids,
        });
        const queued = before.runs.filter((run) => run.status === "queued");
        assert.deepEqual(
          queued.map((run) => run.userMessageId),
          phase === "pending" ? [] : ids,
        );
        yield* (yield* DelegationRecovery).recoverDelegatedTasks;
        const replay = yield* projection;
        assert.deepEqual(replay.thread.queuePause, pause);
        assert.deepEqual(replay.runs, before.runs);
        const interrupts = (yield* (yield* ExecutionOutbox).listByCommandId(
          CommandId.make("stop"),
        )).filter((effect) => effect.request.type === "provider-turn.interrupt");
        assert.deepEqual(
          interrupts.map((effect) => [effect.status, effect.attemptCount]),
          [["cancelled", phase === "pending" ? 0 : 1]],
        );
        const release = {
          type: phase === "pending" ? "queue.resume" : "queue.clear",
          threadId,
          commandId: CommandId.make("release"),
          expectedPauseVersion: pause.version,
        } as const;
        yield* dispatch(release);
        assert.isTrue((yield* dispatch(release)).replayed);
        const released = yield* projection;
        assert.isNull(released.thread.queuePause?.hold);
        assert.isFalse(released.runs.some((run) => run.status === "queued"));
        assert.deepEqual([started, steered, interrupted], [[], [], []]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
);
