import { InternalCommandWrites } from "../../../src/execution/engine/commands/router/commandWrites.ts";
import { WorkOriginNoticeWrites } from "../../../src/execution/kernel/BindingExecution.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { ProviderRuntimeEntry } from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import { PiProviderCapabilitiesV2 } from "../../testkit/execution/testProviderCapabilities.ts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { DispatchTargetProject } from "../../../src/execution/engine/commands/router/context.ts";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

import * as CommandReceiptStore from "../../../src/execution/kernel/CommandReceiptStore.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as RuntimePolicy from "../../../src/execution/binding/executionStart.ts";
import * as TestProviderAdapterRegistry from "../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import {
  deliverWorkerOriginNotice,
  unconfirmedWorkerNoticeText,
} from "../../../src/work/attempt/workReconciler.ts";
import * as ProviderReplayHarness from "../../testkit/provider/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("pi");
const modelSelection = { instanceId, model: "fixture/model" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("pi"),
  continuationKey: `test:instance:${instanceId}`,
  enabled: true,
  getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for an unconfirmed Worker notice"),
} as ProviderRuntimeEntry;

const layerDatabase = SqlitePersistence.layerMemory;
const layerPolicy = Layer.succeed(RuntimePolicy.ExecutionPolicy, {
  resolve: (input) =>
    Effect.succeed({
      runtimeMode: input.thread.runtimeMode,
      interactionMode: input.thread.interactionMode,
      cwd: input.thread.worktreePath,
    }),
});
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "worker-unconfirmed-notice" },
    TestProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false, runtimePolicyLayer: layerPolicy },
  ),
);

it.effect(
  "wakes the initiating Bot with an unconfirmed notice and delivers a later result separately",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      const notices = yield* WorkOriginNoticeWrites;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:worker-unconfirmed-origin");
      const attemptId = WorkAttemptId.make("attempt-unconfirmed-notice");
      const unconfirmedText = unconfirmedWorkerNoticeText(
        "Native Worker dispatch could not be confirmed.",
      );
      const confirmedText = "The checks passed.";
      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make("create:worker-unconfirmed-origin"),
        threadId,
        projectId: ProjectId.make("project:worker-unconfirmed-origin"),
        title: "Unconfirmed worker origin",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });

      const receipts = yield* CommandReceiptStore.CommandReceipts;
      const deliverUnconfirmed = deliverWorkerOriginNotice(notices.deliver, {
        threadId,
        attemptId,
        kind: "unconfirmed",
        text: unconfirmedText,
      });
      const denied = yield* deliverUnconfirmed.pipe(
        Effect.provideService(DispatchTargetProject, ProjectId.make("project:another-origin")),
        Effect.exit,
      );
      assert.isTrue(Exit.isFailure(denied));
      assert.isTrue(
        Option.isNone(
          yield* receipts.getByCommandId(CommandId.make(`server:worker-unconfirmed:${attemptId}`)),
        ),
      );
      yield* deliverUnconfirmed;
      // Recovery replays the same durable command instead of creating another Run.
      yield* deliverUnconfirmed;
      const afterNotice = yield* projections.getThreadRecords(threadId, ["messages", "runs"]);
      const notice = afterNotice.messages.find(
        (message) => message.id === MessageId.make(`worker-unconfirmed:${attemptId}`),
      );
      assert.equal(notice?.text, unconfirmedText);
      assert.equal(afterNotice.messages.filter((message) => message.id === notice?.id).length, 1);
      assert.equal(afterNotice.runs.filter((run) => run.userMessageId === notice?.id).length, 1);

      yield* deliverWorkerOriginNotice(notices.deliver, {
        threadId,
        attemptId,
        kind: "confirmed",
        workerOutcome: "failed",
        text: confirmedText,
      });
      const afterResult = yield* projections.getThreadRecords(threadId, ["messages", "runs"]);
      const result = afterResult.messages.find(
        (message) => message.id === MessageId.make(`worker-result:${attemptId}`),
      );
      assert.equal(result?.notification?.outcome, "failed");
      assert.equal(result?.notification?.summary, "Worker outcome is failed");
      const stillUnconfirmed = afterResult.messages.find((message) => message.id === notice?.id);
      assert.equal(stillUnconfirmed?.text, unconfirmedText);
      assert.equal(result?.text, confirmedText);
      assert.notEqual(result?.id, notice?.id);
      const noticeRun = afterResult.runs.find((run) => run.userMessageId === notice?.id);
      const resultRun = afterResult.runs.find((run) => run.userMessageId === result?.id);
      assert.isDefined(noticeRun);
      assert.isDefined(resultRun);
      assert.isAbove(resultRun!.ordinal, noticeRun!.ordinal);
    }).pipe(Effect.provide(layerTest)),
);
