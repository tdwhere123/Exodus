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
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as ProviderContinuationService from "../../../../src/execution/engine/reactions/ProviderContinuationService.ts";
import * as ThreadManagementService from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as EffectOutbox from "../../../../src/execution/engine/journal/EffectOutbox.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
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

function runDispatch(
  projection: OrchestrationV2ThreadProjection,
  commands: unknown[],
  input = request,
) {
  return ProviderContinuationService.dispatchDelegatedCompletion(input).pipe(
    Effect.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadRecords: () => Effect.succeed(projection),
        dispatch: (command) =>
          Effect.sync(() => {
            commands.push(command);
            return {} as never;
          }),
      }),
    ),
  );
}

describe("ProviderContinuationService", () => {
  it.effect("dispatches the revalidated cohort with stable message and command identities", () =>
    Effect.gen(function* () {
      const commands: unknown[] = [];
      yield* runDispatch(delegatedProjection(), commands);
      yield* runDispatch(delegatedProjection(), commands);
      const [first, second] = commands as Array<{
        commandId: CommandId;
        messageId: MessageId;
        delegatedCompletion: { taskIds: string[] };
        dispatchMode: { type: string };
        text: string;
      }>;
      assert.equal(first!.commandId, second!.commandId);
      assert.equal(first!.messageId, delegatedMessageId);
      assert.deepEqual(first!.delegatedCompletion.taskIds, [
        "node-provider-continuation-first",
        "node-provider-continuation-second",
      ]);
      assert.equal(first!.dispatchMode.type, "queue_after_active");
      assert.include(first!.text, "task_status");
    }),
  );

  it.effect.each(["stopped", "disposed"] as const)("does not revive a %s cohort", (disposition) =>
    Effect.gen(function* () {
      const commands: unknown[] = [];
      yield* runDispatch(delegatedProjection(disposition), commands);
      assert.lengthOf(commands, 0);
    }),
  );

  it.effect("rejects stale generations and message identities", () =>
    Effect.gen(function* () {
      const commands: unknown[] = [];
      yield* runDispatch(delegatedProjection(), commands, {
        ...request,
        delegatedCompletion: { ...request.delegatedCompletion, generation: 0 },
      });
      yield* runDispatch(delegatedProjection(), commands, {
        ...request,
        delegatedCompletion: { ...request.delegatedCompletion, messageId: MessageId.make("stale") },
      });
      assert.lengthOf(commands, 0);
    }),
  );

  it.effect("reconciles a persisted message before replay and preserves unknown acceptance", () =>
    Effect.gen(function* () {
      const commands: unknown[] = [];
      const base = delegatedProjection();
      yield* runDispatch(
        {
          ...base,
          messages: [{ id: delegatedMessageId }],
        } as unknown as OrchestrationV2ThreadProjection,
        commands,
      );
      assert.lengthOf(commands, 0);
      const runId = RunId.make("interrupted-mailbox");
      const recovered = {
        ...base,
        runs: [
          ...base.runs,
          {
            id: runId,
            status: "interrupted",
            userMessageId: MessageId.make("other"),
            activeAttemptId: null,
          },
        ],
        messages: [
          {
            id: delegatedMessageId,
            runId,
            delegatedCompletion: { parentRunId, generation: 1, taskIds: [] },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      yield* runDispatch(recovered, commands);
      yield* runDispatch(recovered, commands);
      const [first, second] = commands as Array<{ commandId: CommandId; messageId: MessageId }>;
      assert.equal(first!.messageId, delegatedMessageId);
      assert.equal(first!.commandId, second!.commandId);
      assert.notEqual(
        first!.commandId,
        ProviderContinuationService.delegatedCompletionCommandId(request),
      );
    }),
  );

  it.effect("filters never-waking tasks and skips an empty cohort", () =>
    Effect.gen(function* () {
      const base = delegatedProjection();
      const commands: unknown[] = [];
      const subagents = [
        { id: NodeId.make("node-provider-continuation-first"), completionWake: "never" },
      ];
      yield* runDispatch(
        { ...base, subagents } as unknown as OrchestrationV2ThreadProjection,
        commands,
      );
      assert.deepEqual(
        (commands[0] as { delegatedCompletion: { taskIds: string[] } }).delegatedCompletion.taskIds,
        ["node-provider-continuation-second"],
      );
      yield* runDispatch(
        {
          ...base,
          subagents: [
            ...subagents,
            { id: NodeId.make("node-provider-continuation-second"), completionWake: "never" },
          ],
        } as unknown as OrchestrationV2ThreadProjection,
        commands,
      );
      assert.lengthOf(commands, 1);
    }),
  );

  it.effect.each(["archivedAt", "deletedAt"] as const)("disposes a Worker wake for %s", (field) =>
    Effect.gen(function* () {
      const taskId = IdAllocator.derive.delegatedTaskNode({
        commandId: workerDelegationCommandId(ExecutionSnapshotId.make("worker:unavailable")),
      });
      const base = delegatedProjection("open", [taskId]);
      const commands: unknown[] = [];
      yield* runDispatch(
        { ...base, thread: { ...base.thread, [field]: "2026-01-01T00:00:00.000Z" } },
        commands,
      );
      assert.deepEqual(
        (commands[0] as { type: string }).type,
        "delegated_task.completion-delivery.dispose",
      );
    }),
  );

  it.effect("disposes a disabled instance without starting a second retry loop", () =>
    Effect.gen(function* () {
      const commands: string[] = [];
      yield* ProviderContinuationService.dispatchDelegatedCompletion(request).pipe(
        Effect.provide(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () => Effect.succeed(delegatedProjection()),
            dispatch: (command) => {
              commands.push(command.type);
              return command.type === "message.dispatch"
                ? Effect.fail(
                    new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                      projectId: ProjectId.make("disabled"),
                      instanceId: ProviderInstanceId.make("disabled"),
                    }),
                  )
                : Effect.succeed({} as never);
            },
          }),
        ),
      );
      assert.deepEqual(commands, [
        "message.dispatch",
        "delegated_task.completion-delivery.dispose",
      ]);
    }),
  );

  it.effect(
    "returns a dispatch failure to the Outbox owner and rechecks the cohort on its next execution",
    () =>
      Effect.gen(function* () {
        let attempts = 0;
        const projection = delegatedProjection();
        const layer = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () =>
            Effect.succeed(attempts === 0 ? projection : delegatedProjection("stopped")),
          dispatch: (command) => {
            attempts++;
            return Effect.fail(
              new Orchestrator.OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause: new Error("temporary"),
              }),
            );
          },
        });
        const first = yield* ProviderContinuationService.dispatchDelegatedCompletion(request).pipe(
          Effect.provide(layer),
          Effect.exit,
        );
        assert.isTrue(Exit.isFailure(first));
        yield* ProviderContinuationService.dispatchDelegatedCompletion(request).pipe(
          Effect.provide(layer),
        );
        assert.equal(attempts, 1);
      }),
  );
});

it.effect(
  "persists one completion effect, reclaims it after process loss, and checks Stop before execution",
  () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const offers = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      yield* offers.offer(request);
      yield* offers.offer(request);
      const commandId = ProviderContinuationService.delegatedCompletionCommandId(request);
      assert.lengthOf(yield* outbox.listByCommandId(commandId), 1);
      const exhausted = Option.getOrThrow(yield* outbox.claimNext({ workerId: "exhausted" }));
      assert.isTrue(
        yield* outbox.fail({
          effectId: exhausted.id,
          workerId: "exhausted",
          error: "retry budget exhausted",
        }),
      );
      yield* offers.offer(request);
      assert.isTrue(Option.isNone(yield* outbox.claimNext({ workerId: "duplicate" })));
      yield* offers.offer({ ...request, recovery: "startup" });
      const claimed = Option.getOrThrow(yield* outbox.claimNext({ workerId: "before-crash" }));
      assert.equal(claimed.id, exhausted.id);
      assert.equal(claimed.attemptCount, 2);
      assert.equal(claimed.request.type, "provider-runtime.continue");
      yield* outbox.reconcileAfterProcessLoss;
      const recovered = Option.getOrThrow(yield* outbox.claimNext({ workerId: "after-crash" }));
      assert.equal(recovered.id, claimed.id);
      if (
        recovered.request.type !== "provider-runtime.continue" ||
        recovered.request.delegatedCompletion === undefined
      ) {
        return yield* Effect.die("Recovered completion payload missing");
      }
      const { providerThreadId, ...completion } = recovered.request.delegatedCompletion;
      const recoveredRequest = {
        threadId: recovered.threadId,
        providerThreadId,
        delegatedCompletion: { ...completion, parentRunId: recovered.request.sourceRunId },
      };
      const commands: unknown[] = [];
      yield* runDispatch(delegatedProjection("stopped"), commands, recoveredRequest);
      assert.lengthOf(commands, 0);
      assert.isTrue(yield* outbox.succeed({ effectId: recovered.id, workerId: "after-crash" }));
      yield* offers.offer({ ...request, recovery: "startup" });
      assert.isTrue(Option.isNone(yield* outbox.claimNext({ workerId: "already-settled" })));
    }).pipe(
      Effect.provide(
        ProviderContinuationService.layer.pipe(
          Layer.provideMerge(EffectOutbox.layer),
          Layer.provide(
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: () => Effect.succeed(delegatedProjection()),
            }),
          ),
          Layer.provide(Sqlite.layerMemory),
        ),
      ),
    ),
);

it.effect(
  "surfaces a failed durable offer without notifying execution or consuming its cohort",
  () =>
    Effect.gen(function* () {
      let notifications = 0;
      const projection = delegatedProjection();
      const failure = yield* Effect.gen(function* () {
        const offers = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* offers.offer(request);
      }).pipe(
        Effect.provide(
          ProviderContinuationService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.mock(ProjectionStore.ProjectionStoreV2)({
                  getThreadRecords: () => Effect.succeed(projection),
                }),
                Layer.mock(EffectOutbox.EffectOutboxV2)({
                  enqueue: () =>
                    Effect.fail(new EffectOutbox.EffectOutboxError({ operation: "enqueue" })),
                  notifyAvailable: () =>
                    Effect.sync(() => {
                      notifications++;
                    }),
                }),
              ),
            ),
          ),
        ),
        Effect.exit,
      );
      assert.isTrue(Exit.isFailure(failure));
      assert.equal(notifications, 0);
      const commands: unknown[] = [];
      yield* runDispatch(projection, commands);
      assert.lengthOf(commands, 1);
    }),
);
