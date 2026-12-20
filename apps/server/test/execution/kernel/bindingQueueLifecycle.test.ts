import { assert, it } from "@effect/vitest";
import type { OrchestrationV2Run, OrchestrationV2StoredEvent } from "@exodus/contracts/execution";
import { CommandId, RunAttemptId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { startBindingQueueLifecycle } from "../../../src/execution/kernel/queue/bindingQueueLifecycle.ts";
import type { CommitDeferredSteer } from "../../../src/execution/kernel/queue/deferredSteerWake.ts";

const child = ThreadId.make("thread:child");
const parent = ThreadId.make("thread:parent");

// Lifecycle ports read only identity, queue order and state; persistence validation is tested separately.
function run(
  id: string,
  status: OrchestrationV2Run["status"],
  extra: Partial<OrchestrationV2Run> = {},
) {
  return {
    id: RunId.make(id),
    threadId: child,
    status,
    ordinal: 1,
    ...extra,
  } as OrchestrationV2Run;
}

function update(sequence: number, payload: OrchestrationV2Run, recovery = false) {
  return {
    sequence,
    commandId: CommandId.make(`${recovery ? "command:runtime-reconcile:" : "command:"}${sequence}`),
    event: { type: "run.updated", threadId: payload.threadId, payload },
  } as OrchestrationV2StoredEvent;
}

function runningTurn(sequence: number, attemptId: string) {
  return {
    sequence,
    event: {
      type: "provider-turn.updated",
      threadId: child,
      payload: { status: "running", runAttemptId: RunAttemptId.make(attemptId) },
    },
  } as OrchestrationV2StoredEvent;
}

const harness = Effect.fn("test.queueLifecycle")(function* (
  events: ReadonlyArray<OrchestrationV2StoredEvent>,
  options: {
    readonly runs?: ReadonlyArray<OrchestrationV2Run>;
    readonly commitSteer?: CommitDeferredSteer;
    readonly retryFails?: boolean;
    readonly blockAdvance?: Effect.Effect<void>;
  } = {},
) {
  const locks = yield* KeyedLock.make<ThreadId>();
  const tails = new Map([
    ["run.updated", yield* Deferred.make<void>()],
    ["provider-turn.updated", yield* Deferred.make<void>()],
  ]);
  const cursors: number[] = [];
  const calls: string[] = [];
  const registered = yield* Deferred.make<KeyedLock.KeyedRunner<ThreadId>>();
  yield* startBindingQueueLifecycle({
    readSteerRuns: () => Effect.succeed(options.runs ?? []),
    eventSink: {
      latestSequence: () => Effect.succeed(10),
      stream: (input) => {
        cursors.push(input!.afterSequence!);
        return Stream.fromIterable(events).pipe(
          Stream.filter(
            (event) =>
              event.sequence > input!.afterSequence! && event.event.type === input!.eventType,
          ),
          Stream.ensuring(Deferred.succeed(tails.get(input!.eventType!)!, undefined)),
        );
      },
    },
    locks,
    queue: {
      advanceAfterTerminal: (threadId, ended) =>
        Effect.gen(function* () {
          calls.push(`advance:${ended.id}`);
          assert.include(yield* locks.activeKeys, threadId);
          if (options.blockAdvance !== undefined && threadId === child) yield* options.blockAdvance;
        }),
    },
    retryContinuationStart: () =>
      Effect.gen(function* () {
        calls.push("retry");
        if (options.retryFails) return yield* Effect.fail("retry unavailable");
      }),
    childSettlement: {
      settleDelegatedCompletion: (threadId, runId) =>
        Effect.gen(function* () {
          assert.include(yield* locks.activeKeys, threadId);
          calls.push(`settle:${runId}`);
        }),
      updateDelegatedParentTask: (threadId, runId) =>
        Effect.gen(function* () {
          assert.notInclude(yield* locks.activeKeys, threadId);
          yield* locks.withLock(
            parent,
            Effect.sync(() => {
              calls.push(`parent:${runId}`);
            }),
          );
        }),
      startChildWorkSettlement: ({ afterSequence, threadReactions }) =>
        Effect.gen(function* () {
          cursors.push(afterSequence);
          yield* Deferred.succeed(registered, threadReactions);
        }),
    },
    commitSteer: (command) =>
      Effect.gen(function* () {
        assert.include(yield* locks.activeKeys, command.threadId);
        yield* (options.commitSteer ?? (() => Effect.void))(command);
      }),
  });
  const runner = yield* Deferred.await(registered);
  const drain = Effect.fn("test.drainQueueLifecycle")(function* (threadId = child) {
    // Wait for both tails to enqueue their reactions, then fence that binding's shared lane.
    yield* Effect.forEach(tails.values(), (done) => Deferred.await(done));
    const done = yield* Deferred.make<void>();
    yield* runner.run(threadId, Deferred.succeed(done, undefined).pipe(Effect.asVoid));
    yield* Deferred.await(done);
  });
  return { calls, cursors, drain };
});

it.effect(
  "retries a continuation and settles completion under the child lock before synchronizing its parent",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const failed = run("failed", "failed", {
          restartContinuationOfRunId: RunId.make("original"),
        });
        const h = yield* harness([update(11, failed)]);
        yield* h.drain();
        assert.deepEqual(h.cursors, [10, 10, 10]);
        assert.deepEqual(h.calls, ["retry", "settle:failed", "advance:failed", "parent:failed"]);
      }),
    ),
);

it.effect("continues terminal and parent settlement when continuation scheduling fails", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const failed = run("failed", "failed", {
        restartContinuationOfRunId: RunId.make("original"),
      });
      const h = yield* harness([update(11, failed)], { retryFails: true });
      yield* h.drain();
      assert.deepEqual(h.calls, ["retry", "settle:failed", "advance:failed", "parent:failed"]);
    }),
  ),
);

it.effect(
  "leaves old and recovery terminals to recovery but synchronizes held delegated work",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const delegatedTaskId = "task:held" as NonNullable<OrchestrationV2Run["delegatedTaskId"]>;
        const h = yield* harness([
          update(10, run("old", "completed")),
          update(11, run("recovered", "failed"), true),
          update(12, run("held", "queued", { delegatedTaskId, queueHeld: true }), true),
          update(13, run("waiting", "waiting", { delegatedTaskId })),
          update(14, run("cancelled", "cancelled")),
        ]);
        yield* h.drain();
        assert.deepEqual(h.calls, [
          "parent:held",
          "parent:waiting",
          "settle:cancelled",
          "advance:cancelled",
          "parent:cancelled",
        ]);
      }),
    ),
);

it.effect("advances another binding while a terminal handler is blocked", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const blocked = yield* Deferred.make<void>();
      const entered = yield* Deferred.make<void>();
      const other = ThreadId.make("thread:other");
      const h = yield* harness(
        [
          update(11, run("first", "completed")),
          update(12, run("second", "completed", { threadId: other })),
        ],
        {
          blockAdvance: Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(blocked)),
          ),
        },
      );
      yield* Deferred.await(entered);
      yield* h.drain(other);
      assert.include(h.calls, "parent:second");
      assert.notInclude(h.calls, "parent:first");
      yield* Deferred.succeed(blocked, undefined);
      yield* h.drain();
      assert.include(h.calls, "parent:first");
    }),
  ),
);

it.effect(
  "delivers matching deferred steers in FIFO order after a rejected promotion and ignores stale attempts",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const commands: Parameters<CommitDeferredSteer>[0][] = [];
        const target = run("active", "running", {
          activeAttemptId: RunAttemptId.make("attempt:current"),
        });
        const h = yield* harness(
          [runningTurn(11, "attempt:old"), runningTurn(12, "attempt:current")],
          {
            runs: [
              run("later", "queued", { ordinal: 2, steerWhenReadyRunId: target.id }),
              run("unrelated", "queued", { steerWhenReadyRunId: RunId.make("different") }),
              target,
              run("first", "queued", { queueRevision: 4, steerWhenReadyRunId: target.id }),
            ],
            commitSteer: (command) =>
              Effect.gen(function* () {
                commands.push(command);
                if (command.queuedRunId === RunId.make("first"))
                  return yield* Effect.die("promotion rejected");
              }),
          },
        );
        yield* h.drain();
        assert.deepEqual(
          commands.map((command) => [
            command.queuedRunId,
            command.expectedRevision,
            command.commandId,
          ]),
          [
            ["first", 4, "command:deferred-steer:first:active:attempt:current"],
            ["later", 0, "command:deferred-steer:later:active:attempt:current"],
          ],
        );
      }),
    ),
);
