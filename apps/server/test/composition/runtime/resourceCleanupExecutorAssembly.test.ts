import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as CheckpointRollbackService from "../../../src/execution/engine/checkpoints/CheckpointRollbackService.ts";
import { BindingSend } from "../../../src/execution/engine/commands/dispatch/bindingSend.ts";
import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import type * as EffectOutbox from "../../../src/execution/engine/journal/EffectOutbox.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as RunFinalizationService from "../../../src/execution/engine/execution/RunFinalizationService.ts";
import * as ProviderSessionManager from "../../../src/execution/engine/sessions/ProviderSessionManager.ts";
import * as ProviderTurnControlService from "../../../src/execution/engine/execution/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../../../src/execution/engine/execution/ProviderTurnStartService.ts";
import * as RuntimeRequestService from "../../../src/execution/engine/execution/RuntimeRequestService.ts";
import * as ResourceCleanupService from "../../../src/execution/engine/reactions/ResourceCleanupService.ts";
import * as ThreadTitleRegenerationService from "../../../src/execution/engine/reactions/ThreadTitleRegenerationService.ts";
import * as ThreadManagementService from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as DeviceService from "../../../src/workspace/device/service/DeviceService.ts";
import * as PreviewManager from "../../../src/workspace/preview/session/Manager.ts";
import * as TerminalManager from "../../../src/workspace/terminal/Manager.ts";

const threadId = ThreadId.make("thread:resource-cleanup-assembly");

const terminalCleanupEffect = (now: DateTime.Utc): EffectOutbox.OrchestrationEffectV2 => {
  const timestamp = DateTime.formatIso(now);
  return {
    id: "effect:resource-cleanup-assembly",
    commandId: CommandId.make("command:resource-cleanup-assembly"),
    threadId,
    request: { type: "terminal.cleanup" },
    status: "running",
    attemptCount: 1,
    availableAt: timestamp,
    leaseOwner: "test-worker",
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: null,
    lastError: null,
    outcomeCode: null,
  };
};

const layerExecutorDependencies = Layer.mergeAll(
  Layer.mock(ProviderTurnControlService.ProviderTurnControlServiceV2)({}),
  Layer.succeed(
    ProviderSessionManager.ProviderSessionManagerV2,
    ProviderSessionManager.ProviderSessionManagerV2.of({
      shutdown: Effect.void,
      open: () => Effect.die("unused open"),
      get: () => Effect.succeedNone,
      isLive: () => Effect.succeed(false),
      close: () => Effect.void,
      closeInstance: () => Effect.void,
      release: () => Effect.void,
      detach: () => Effect.void,
      otherWorkingThreads: () => Effect.succeed([]),
      releaseUnlessBusy: () => Effect.succeed(true),
      forgetLoadedProviderThread: () => Effect.void,
      subscribePromptSuggestion: () => Stream.empty,
    }),
  ),
  Layer.mock(ProviderTurnStartService.ProviderTurnStartServiceV2)({}),
  Layer.mock(RunFinalizationService.RunFinalizationService)({}),
  Layer.mock(CheckpointRollbackService.CheckpointRollbackServiceV2)({}),
  Layer.mock(RuntimeRequestService.RuntimeRequestServiceV2)({}),
  Layer.mock(ThreadTitleRegenerationService.ThreadTitleRegenerationService)({}),
  Layer.mock(Orchestrator.OrchestratorV2)({}),
  Layer.succeed(BindingSend, () => Effect.die("Unexpected binding send.")),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(ProjectionStore.ProjectionStoreV2)({
    findThread: () => Effect.succeed(null),
  }),
  ServerSettings.layerTest(),
);

const layerResourceCleanup = (closed: Ref.Ref<ReadonlyArray<string>>) =>
  ResourceCleanupService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(TerminalManager.TerminalManager)({
          close: (input) => Ref.update(closed, (ids) => [...ids, input.threadId]),
        }),
        Layer.mock(PreviewManager.PreviewManager)({ close: () => Effect.void }),
        Layer.mock(DeviceService.DeviceService)({
          controlSnapshot: () => ({ devices: [] }),
          sessionsForThread: () => Effect.succeed([]),
        }),
      ),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "resource-cleanup-assembly-" })),
    Layer.provide(NodeServices.layer),
    Layer.provide(layerReaderDatabase),
  );

it.effect("production executor assembly closes terminals through ResourceCleanupService", () =>
  Effect.gen(function* () {
    const closed = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = EffectWorker.layerExecutor.pipe(
      Layer.provide(layerExecutorDependencies),
      Layer.provideMerge(layerResourceCleanup(closed)),
    );
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      yield* executor.execute(terminalCleanupEffect(yield* DateTime.now));
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(closed), [threadId]);
  }),
);

it.effect("does not close terminals when ResourceCleanupService is only a mergeAll sibling", () =>
  Effect.gen(function* () {
    const closed = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = Layer.mergeAll(
      EffectWorker.layerExecutor.pipe(Layer.provide(layerExecutorDependencies)),
      layerResourceCleanup(closed),
    );
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      yield* executor.execute(terminalCleanupEffect(yield* DateTime.now));
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(closed), []);
  }),
);
