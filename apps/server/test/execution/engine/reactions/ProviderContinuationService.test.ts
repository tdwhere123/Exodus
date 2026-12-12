import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  ExecutionSnapshotId,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as ProviderContinuationService from "../../../../src/execution/engine/reactions/ProviderContinuationService.ts";
import * as ThreadManagementService from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import { workerDelegationCommandId } from "../../../../src/protocol/command/DispatchEffect.ts";

const threadId = ThreadId.make("thread-provider-continuation");
const providerThreadId = ProviderThreadId.make("provider-thread-continuation");
const parentRunId = RunId.make("run-provider-continuation-parent");
const delegatedMessageId = MessageId.make("message-provider-continuation-delegated");
const request: ProviderContinuationRequests.ProviderContinuationRequest = {
  threadId,
  providerThreadId,
  delegatedCompletion: { parentRunId, generation: 1, messageId: delegatedMessageId },
};

const delegatedProjection = (
  disposition: "open" | "stopped" | "disposed" = "open",
  taskIds: ReadonlyArray<string> = [
    "node-provider-continuation-first",
    "node-provider-continuation-second",
  ],
) =>
  ({
    thread: { archivedAt: null, deletedAt: null },
    messages: [],
    subagents: [],
    providerTurns: [],
    runs: [
      {
        id: parentRunId,
        delegatedCompletion: {
          disposition,
          nextGeneration: 2,
          delivery: {
            generation: 1,
            messageId: delegatedMessageId,
            taskIds,
          },
        },
      },
    ],
  }) as unknown as OrchestrationV2ThreadProjection;

function layerTest(input: {
  readonly dispatched: Queue.Queue<unknown>;
  readonly getThreadRecords: () => Effect.Effect<OrchestrationV2ThreadProjection>;
  readonly beforeDispatch?: (threadId: ThreadId) => Effect.Effect<void>;
}) {
  const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadRecords: input.getThreadRecords,
    dispatch: (command) =>
      (
        ("threadId" in command ? input.beforeDispatch?.(command.threadId) : undefined) ??
        Effect.void
      ).pipe(Effect.andThen(Queue.offer(input.dispatched, command)), Effect.as({} as never)),
  });
  const layerWorker = ProviderContinuationService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(IdAllocator.layer, ProviderContinuationRequests.layer, layerThreads),
    ),
  );
  return Layer.merge(ProviderContinuationRequests.layer, layerWorker);
}

describe("ProviderContinuationService", () => {
  it.effect("recovers an unaccepted persisted steer using the same delivery identity", () =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const original = delegatedProjection();
      const interruptedRunId = RunId.make("interrupted-mailbox-run");
      const recovered = {
        ...original,
        runs: [
          ...original.runs,
          {
            id: interruptedRunId,
            status: "interrupted",
            userMessageId: MessageId.make("original-user-input"),
          },
        ],
        messages: [
          {
            id: delegatedMessageId,
            runId: interruptedRunId,
            delegatedCompletion: { parentRunId, generation: 1, taskIds: [] },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer(request);
        const command = (yield* Queue.take(dispatched)) as {
          messageId: MessageId;
          delegatedCompletion: { generation: number; taskIds: readonly string[] };
        };
        assert.equal(command.messageId, delegatedMessageId);
        assert.equal(command.delegatedCompletion.generation, 1);
        assert.equal(command.delegatedCompletion.taskIds.length, 2);
      }).pipe(
        Effect.provide(
          layerTest({ dispatched, getThreadRecords: () => Effect.succeed(recovered) }),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect("dispatches a current delegated completion as one server-owned queued message", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer(request);
        const command = (yield* Queue.take(dispatched)) as {
          readonly createdBy: string;
          readonly creationSource: string;
          readonly delegatedCompletion: {
            readonly generation: number;
            readonly parentRunId: RunId;
            readonly taskIds: ReadonlyArray<string>;
          };
          readonly dispatchMode: { readonly type: string };
          readonly messageId: MessageId;
          readonly text: string;
        };
        assert.equal(command.createdBy, "agent");
        assert.equal(command.creationSource, "server");
        assert.deepEqual(command.dispatchMode, { type: "queue_after_active" });
        assert.equal(command.messageId, delegatedMessageId);
        assert.equal(command.delegatedCompletion.parentRunId, parentRunId);
        assert.equal(command.delegatedCompletion.generation, 1);
        assert.deepEqual(command.delegatedCompletion.taskIds, [
          "node-provider-continuation-first",
          "node-provider-continuation-second",
        ]);
        assert.include(command.text, "task_status");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () => Effect.succeed(delegatedProjection()),
          }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect(
    "a project-disabled instance refuses a delegated-completion wake exactly once, disposes it, and never retries",
    () => {
      return Effect.gen(function* () {
        const attempts = yield* Ref.make(0);
        const disposed = yield* Queue.unbounded<unknown>();
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(delegatedProjection()),
          dispatch: (command) => {
            if ((command as { type: string }).type === "message.dispatch") {
              return Ref.update(attempts, (count) => count + 1).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                      projectId: ProjectId.make("project-provider-continuation-disabled"),
                      instanceId: ProviderInstanceId.make(
                        "instance-provider-continuation-disabled",
                      ),
                    }) as never,
                  ),
                ),
              );
            }
            return Queue.offer(disposed, command).pipe(Effect.as({} as never));
          },
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(IdAllocator.layer, ProviderContinuationRequests.layer, layerThreads),
          ),
        );

        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer(request);
          yield* Effect.yieldNow;
          assert.equal(yield* Ref.get(attempts), 1);

          const dispositions = (yield* Queue.takeAll(disposed)) as ReadonlyArray<{
            type: string;
            taskId: string;
          }>;
          assert.deepEqual(
            dispositions.map((command) => ({ type: command.type, taskId: command.taskId })),
            [
              {
                type: "delegated_task.completion-delivery.dispose",
                taskId: "node-provider-continuation-first",
              },
            ],
          );

          yield* TestClock.adjust("1 hour");
          yield* Effect.yieldNow;
          assert.equal(yield* Ref.get(attempts), 1);
          assert.equal(yield* Queue.size(disposed), 0);
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      });
    },
  );

  it.effect.each(["archivedAt", "deletedAt"] as const)(
    "disposes the Worker delivery without waking a thread marked %s",
    (field) =>
      Effect.gen(function* () {
        const taskId = IdAllocator.derive.delegatedTaskNode({
          commandId: workerDelegationCommandId(ExecutionSnapshotId.make("worker:unavailable")),
        });
        const base = delegatedProjection("open", [taskId]);
        const dispatched = yield* Queue.unbounded<unknown>();
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer(request);
          const command = (yield* Queue.take(dispatched)) as { type: string; taskId: NodeId };
          assert.equal(command.type, "delegated_task.completion-delivery.dispose");
          assert.equal(command.taskId, taskId);
          yield* TestClock.adjust("1 minute");
          assert.equal(yield* Queue.size(dispatched), 0);
        }).pipe(
          Effect.provide(
            layerTest({
              dispatched,
              getThreadRecords: () =>
                Effect.succeed({
                  ...base,
                  thread: { ...base.thread, [field]: "2026-01-01T00:00:00.000Z" },
                }),
            }),
          ),
          Effect.scoped,
        );
      }),
  );

  it.effect.each(["open", "stopped", "disposed"] as const)(
    "rechecks a %s cohort before retrying a failed dispatch",
    (disposition) =>
      Effect.gen(function* () {
        const attempted = yield* Deferred.make<void>();
        const attempts: MessageId[] = [];
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () =>
            Effect.succeed(delegatedProjection(attempts.length === 0 ? "open" : disposition)),
          dispatch: (command) => {
            if (command.type !== "message.dispatch") return Effect.die("Unexpected disposal");
            attempts.push(command.messageId);
            if (attempts.length > 1) return Effect.succeed({} as never);
            return Deferred.succeed(attempted, undefined).pipe(
              Effect.andThen(
                Effect.fail(
                  new Orchestrator.OrchestratorDispatchError({
                    commandId: CommandId.make(String(command.commandId)),
                    commandType: command.type,
                    cause: new Error("Temporary dispatch failure"),
                  }),
                ),
              ),
            );
          },
        });
        const worker = ProviderContinuationService.layer.pipe(
          Layer.provideMerge(ProviderContinuationRequests.layer),
          Layer.provide(Layer.mergeAll(IdAllocator.layer, layerThreads)),
        );
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer(request);
          yield* Deferred.await(attempted);
          yield* TestClock.adjust("1 minute");
          assert.deepEqual(
            attempts,
            disposition === "open"
              ? [delegatedMessageId, delegatedMessageId]
              : [delegatedMessageId],
          );
        }).pipe(Effect.provide(worker), Effect.scoped);
      }),
  );

  it.effect(
    "drops stopped and disposed delegated completions instead of reviving them after recovery",
    () => {
      return Effect.gen(function* () {
        for (const disposition of ["stopped", "disposed"] as const) {
          const dispatched = yield* Queue.unbounded<unknown>();
          yield* Effect.gen(function* () {
            const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
            yield* requests.offer(request);
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
          }).pipe(
            Effect.provide(
              layerTest({
                dispatched,
                getThreadRecords: () => Effect.succeed(delegatedProjection(disposition)),
              }),
            ),
            Effect.scoped,
          );
        }
      });
    },
  );

  it.effect("does not redispatch a persisted delegated completion message during recovery", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer(request);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () =>
              Effect.succeed({
                ...delegatedProjection(),
                messages: [{ id: delegatedMessageId }],
              } as unknown as OrchestrationV2ThreadProjection),
          }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect(
    "discards stale generation and message IDs before dispatching the current delivery",
    () =>
      Effect.gen(function* () {
        const dispatched = yield* Queue.unbounded<unknown>();
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({
            ...request,
            delegatedCompletion: { ...request.delegatedCompletion, generation: 0 },
          });
          yield* requests.offer({
            ...request,
            delegatedCompletion: {
              ...request.delegatedCompletion,
              messageId: MessageId.make("stale-delivery"),
            },
          });
          yield* requests.offer(request);
          yield* Queue.take(dispatched);
          yield* TestClock.adjust("1 minute");
          assert.equal(yield* Queue.size(dispatched), 0);
        }).pipe(
          Effect.provide(
            layerTest({
              dispatched,
              getThreadRecords: () => Effect.succeed(delegatedProjection()),
            }),
          ),
          Effect.scoped,
        );
      }),
  );

  it.effect(
    "a wake held by another thread's parent lock does not delay other threads' wakes",
    () => {
      return Effect.gen(function* () {
        const dispatched = yield* Queue.unbounded<unknown>();
        const blockedChildId = ThreadId.make("thread-provider-continuation-blocked-child");
        const dispatchedAt = new Map<ThreadId, number>();
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({ ...request, threadId: blockedChildId });
          yield* requests.offer(request);
          yield* TestClock.adjust("10 minutes");
          yield* Queue.take(dispatched);
          yield* Queue.take(dispatched);
          assert.equal(dispatchedAt.get(blockedChildId), 10 * 60 * 1000);
          assert.equal(dispatchedAt.get(threadId), 0);
        }).pipe(
          Effect.provide(
            layerTest({
              dispatched,
              getThreadRecords: () => Effect.succeed(delegatedProjection()),
              // Models the child's message intake waiting on its coordinator's dispatch lock.
              beforeDispatch: (dispatchThreadId) =>
                (dispatchThreadId === blockedChildId
                  ? Effect.sleep("10 minutes")
                  : Effect.void
                ).pipe(
                  Effect.andThen(Clock.currentTimeMillis),
                  Effect.map((now) => void dispatchedAt.set(dispatchThreadId, now)),
                ),
            }),
          ),
          Effect.scoped,
        );
      });
    },
  );

  it.effect(
    "filters out non-waking taskIds from delegated completion continuations and skips when none remain",
    () =>
      Effect.gen(function* () {
        const base = delegatedProjection("open");
        const alwaysTaskId = NodeId.make("task_continuation_always");
        const neverTaskId = NodeId.make("task_continuation_never");
        const withDelivery = (
          taskIds: ReadonlyArray<NodeId>,
          subagents: Array<{ readonly id: NodeId; readonly completionWake: "always" | "never" }>,
        ) =>
          ({
            ...base,
            runs: base.runs.map((run) =>
              run.id === parentRunId && run.delegatedCompletion?.delivery
                ? {
                    ...run,
                    delegatedCompletion: {
                      ...run.delegatedCompletion,
                      delivery: { ...run.delegatedCompletion.delivery, taskIds },
                    },
                  }
                : run,
            ),
            subagents,
          }) as unknown as OrchestrationV2ThreadProjection;

        // Run both mixed-task and all-never scenarios through ProviderContinuationService.layer.
        for (const scenario of [
          {
            name: "mixed",
            projection: withDelivery(
              [neverTaskId, alwaysTaskId],
              [
                { id: neverTaskId, completionWake: "never" },
                { id: alwaysTaskId, completionWake: "always" },
              ],
            ),
            expectedDispatches: 1,
          },
          {
            name: "all-never",
            projection: withDelivery([neverTaskId], [{ id: neverTaskId, completionWake: "never" }]),
            expectedDispatches: 0,
          },
        ]) {
          const scenarioDispatched: Array<{ readonly text: string }> = [];
          const readChecked = yield* Deferred.make<void>();
          const done = yield* Deferred.make<void>();
          const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () =>
              Deferred.succeed(readChecked, undefined).pipe(Effect.as(scenario.projection)),
            dispatch: (command) =>
              Effect.sync(() => {
                if (command.type === "message.dispatch") {
                  scenarioDispatched.push({ text: command.text });
                }
              }).pipe(
                Effect.andThen(Deferred.succeed(done, undefined)),
                Effect.as({ sequence: 1, storedEvents: [] } as never),
              ),
          });
          const layerWorker = ProviderContinuationService.layer.pipe(
            Layer.provideMerge(ProviderContinuationRequests.layer),
            Layer.provide(Layer.mergeAll(IdAllocator.layer, layerThreads)),
          );
          yield* Effect.gen(function* () {
            const reqs = yield* ProviderContinuationRequests.ProviderContinuationRequests;
            yield* reqs.offer(request);
            yield* Deferred.await(readChecked);
            if (scenario.expectedDispatches === 0) {
              yield* Effect.yieldNow;
              yield* Effect.yieldNow;
            } else {
              yield* Deferred.await(done);
            }
          }).pipe(Effect.provide(layerWorker), Effect.scoped);
          assert.equal(scenarioDispatched.length, scenario.expectedDispatches, scenario.name);
          if (scenario.expectedDispatches === 1) {
            assert.include(scenarioDispatched[0]!.text, alwaysTaskId);
            assert.notInclude(scenarioDispatched[0]!.text, neverTaskId);
          }
        }
      }),
  );
});
