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
import { CodexProviderCapabilitiesV2 } from "../../testkit/execution/testProviderCapabilities.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as CommandReceiptStore from "../../../src/execution/engine/journal/CommandReceiptStore.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as RuntimePolicy from "../../../src/execution/engine/projects/RuntimePolicy.ts";
import * as ProviderAdapterRegistry from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import {
  deliverWorkerOriginNotice,
  unconfirmedWorkerNoticeText,
} from "../../../src/work/attempt/workReconciler.ts";
import * as ProviderReplayHarness from "../../testkit/provider/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for an unconfirmed Worker notice"),
} as ProviderRuntimeEntry;

const layerDatabase = SqlitePersistence.layerMemory;
const layerPolicy = Layer.succeed(RuntimePolicy.RuntimePolicyV2, {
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
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false, runtimePolicyLayer: layerPolicy },
  ),
);

it.effect(
  "wakes the initiating Bot with an unconfirmed notice and delivers a later result separately",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:worker-unconfirmed-origin");
      const attemptId = WorkAttemptId.make("attempt-unconfirmed-notice");
      const unconfirmedText = unconfirmedWorkerNoticeText(
        "Native Worker dispatch could not be confirmed.",
      );
      const confirmedText = "The checks passed.";
      yield* orchestrator.dispatch({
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

      yield* deliverWorkerOriginNotice(orchestrator.dispatch, {
        threadId,
        attemptId,
        kind: "unconfirmed",
        text: unconfirmedText,
      });
      const afterNotice = yield* projections.getThreadRecords(threadId, ["messages", "runs"]);
      const notice = afterNotice.messages.find(
        (message) => message.id === MessageId.make(`worker-unconfirmed:${attemptId}`),
      );
      assert.equal(notice?.text, unconfirmedText);
      assert.equal(
        afterNotice.runs.some((run) => run.userMessageId === notice?.id),
        true,
      );

      yield* deliverWorkerOriginNotice(orchestrator.dispatch, {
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
      assert.equal(
        afterResult.runs.some((run) => run.userMessageId === result?.id),
        true,
      );
    }).pipe(Effect.provide(layerTest)),
);
