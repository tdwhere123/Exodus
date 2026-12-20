import {
  DelegatedTaskRequests,
  InternalCommandWrites,
} from "../../../../../src/execution/engine/commands/router/commandWrites.ts";
import { assert, it } from "@effect/vitest";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { CodexProviderCapabilitiesV2 } from "../../../../testkit/execution/testProviderCapabilities.ts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlitePersistence from "../../../../../src/platform/sqlite/Sqlite.ts";

import * as CommandReceiptStore from "../../../../../src/execution/kernel/CommandReceiptStore.ts";
import * as ProjectionStore from "../../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as RuntimePolicy from "../../../../../src/execution/binding/executionStart.ts";
import * as TestProviderAdapterRegistry from "../../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import {
  nativeDispatchCommandId,
  workerDelegationCommandId,
} from "../../../../../src/protocol/command/DispatchEffect.ts";
import { dispatchFailureAction } from "../../../../../src/work/attempt/workReconciler.ts";
import * as ProviderReplayHarness from "../../../../testkit/provider/ProviderReplayHarness.ts";
import type { ProviderRuntimeEntry } from "../../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  continuationKey: `test:instance:${instanceId}`,
  enabled: true,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for a policy lookup retry"),
} as ProviderRuntimeEntry;

let lookups = 0;
let failNextLookup = false;
const layerDatabase = SqlitePersistence.layerMemory;
const layerPolicy = Layer.succeed(RuntimePolicy.ExecutionPolicy, {
  resolve: (input) => {
    lookups += 1;
    if (failNextLookup) {
      failNextLookup = false;
      return Effect.fail(
        new RuntimePolicy.RuntimePolicyResolveError({
          projectId: input.thread.projectId,
          providerInstanceId: input.modelSelection.instanceId,
          reason: "enumeration",
          cause: "Active project enumeration failed.",
        }),
      );
    }
    return Effect.succeed({
      runtimeMode: input.thread.runtimeMode,
      interactionMode: input.thread.interactionMode,
      cwd: input.thread.worktreePath,
    });
  },
});
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "policy-lookup-retry" },
    TestProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false, runtimePolicyLayer: layerPolicy },
  ),
);

it.effect(
  "retries the same native and delegated command ids after a transient policy lookup and admits one run",
  () =>
    Effect.gen(function* () {
      lookups = 0;
      failNextLookup = false;
      const orchestrator = yield* InternalCommandWrites;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const receipts = yield* CommandReceiptStore.CommandReceipts;
      const threadId = ThreadId.make("thread:policy-lookup-retry");
      const commandId = nativeDispatchCommandId("worker-effect-1");
      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make("create:policy-lookup-retry"),
        threadId,
        projectId: ProjectId.make("project:policy-lookup-retry"),
        title: "Policy lookup retry",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const command = {
        type: "message.dispatch" as const,
        commandId,
        threadId,
        messageId: MessageId.make("message:policy-lookup-retry"),
        text: "continue after the lookup recovers",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" as const },
        createdBy: "user" as const,
        creationSource: "web" as const,
      };

      failNextLookup = true;
      const first = yield* orchestrator(command).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(first));
      if (Exit.isFailure(first)) {
        const error = Cause.findErrorOption(first.cause);
        assert.isTrue(error._tag === "Some");
        if (error._tag === "Some") {
          assert.equal(dispatchFailureAction(error.value, true).action, "retry");
        }
      }
      assert.isTrue(Option.isNone(yield* receipts.getByCommandId(commandId)));
      assert.equal(lookups, 1);

      const admitted = yield* orchestrator(command);
      assert.equal("replayed" in admitted, false);
      const runs = yield* projections
        .getThreadRecords(threadId, ["runs"])
        .pipe(Effect.map(({ runs }) => runs));
      assert.equal(runs.length, 1);
      const accepted = yield* receipts.getByCommandId(commandId);
      assert.isTrue(Option.isSome(accepted));
      if (Option.isSome(accepted)) {
        assert.equal(accepted.value.status, "accepted");
      }
      assert.equal(lookups, 2);

      const replay = yield* orchestrator(command);
      assert.equal(replay.replayed, true);
      assert.equal(replay.sequence, admitted.sequence);
      const afterReplay = yield* projections
        .getThreadRecords(threadId, ["runs"])
        .pipe(Effect.map(({ runs }) => runs.length));
      assert.equal(afterReplay, 1);
      assert.equal(lookups, 2);

      const parentThreadId = ThreadId.make("thread:policy-lookup-parent");
      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make("create:policy-lookup-parent"),
        threadId: parentThreadId,
        projectId: ProjectId.make("project:policy-lookup-parent"),
        title: "Delegation parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator({
        type: "message.dispatch",
        commandId: CommandId.make("send:policy-lookup-parent"),
        threadId: parentThreadId,
        messageId: MessageId.make("message:policy-lookup-parent"),
        text: "parent turn",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const parentRuns = yield* projections
        .getThreadRecords(parentThreadId, ["runs"])
        .pipe(Effect.map(({ runs }) => runs));
      const parentRun = parentRuns[0];
      assert.ok(parentRun?.rootNodeId);
      const delegateId = workerDelegationCommandId(
        ExecutionSnapshotId.make("snapshot-policy-lookup"),
      );
      const delegate = {
        type: "delegated_task.request" as const,
        commandId: delegateId,
        parentThreadId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId,
        task: "continue after the lookup recovers",
        completionWake: "always" as const,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
      };
      const lookupsBeforeDelegate = lookups;
      failNextLookup = true;
      const delegateFirst = yield* (yield* DelegatedTaskRequests)(delegate).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(delegateFirst));
      if (Exit.isFailure(delegateFirst)) {
        const error = Cause.findErrorOption(delegateFirst.cause);
        assert.isTrue(error._tag === "Some");
        if (error._tag === "Some") {
          assert.equal(dispatchFailureAction(error.value, true).action, "retry");
          assert.notEqual(error.value._tag, "OrchestratorCommandPreviouslyRejectedError");
        }
      }
      assert.isTrue(Option.isNone(yield* receipts.getByCommandId(delegateId)));
      assert.equal(lookups, lookupsBeforeDelegate + 1);
      const admittedDelegate = yield* (yield* DelegatedTaskRequests)(delegate);
      assert.equal("replayed" in admittedDelegate, false);
      const { subagents } = yield* projections.getThreadRecords(parentThreadId, ["subagents"]);
      assert.equal(subagents.length, 1);
      const childThreadId = subagents[0]?.childThreadId;
      assert.ok(childThreadId);
      const childRuns = yield* projections
        .getThreadRecords(childThreadId, ["runs"])
        .pipe(Effect.map(({ runs }) => runs.length));
      assert.equal(childRuns, 1);
      const delegateReceipt = yield* receipts.getByCommandId(delegateId);
      assert.isTrue(Option.isSome(delegateReceipt));
      if (Option.isSome(delegateReceipt)) {
        assert.equal(delegateReceipt.value.status, "accepted");
      }
      const replayDelegate = yield* (yield* DelegatedTaskRequests)(delegate);
      assert.equal(replayDelegate.replayed, true);
      const childRunsAfterReplay = yield* projections
        .getThreadRecords(childThreadId, ["runs"])
        .pipe(Effect.map(({ runs }) => runs.length));
      assert.equal(childRunsAfterReplay, 1);
    }).pipe(Effect.provide(layerTest)),
);
