import { layerOutboxEffectHandlers } from "../../../../src/composition/runtime/runtimePorts.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PI_DRIVER_KIND, type OrchestrationV2Command } from "@exodus/contracts/execution";
import {
  ProjectId,
  ProviderInstanceId,
  BotId,
  RequestId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import { RoomSendMessageCommand } from "@exodus/contracts/conversation";
import type { ProviderRuntimeEntry } from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerConfig } from "../../../../src/platform/config/ServerConfig.ts";
import { BindingSend } from "../../../../src/execution/engine/commands/dispatch/bindingSend.ts";
import { OrchestratorV2 } from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as EffectWorker from "../../../../src/execution/engine/effects/EffectWorker.ts";
import { CheckpointRollbackServiceV2 } from "../../../../src/execution/engine/checkpoints/CheckpointRollbackService.ts";
import { ProviderTurnControlServiceV2 } from "../../../../src/execution/engine/execution/ProviderTurnControlService.ts";
import { ProviderTurnStartServiceV2 } from "../../../../src/execution/engine/execution/ProviderTurnStartService.ts";
import { RunFinalizationService } from "../../../../src/execution/engine/execution/RunFinalizationService.ts";
import { RuntimeRequestServiceV2 } from "../../../../src/execution/engine/execution/RuntimeRequestService.ts";
import * as EffectOutbox from "../../../../src/execution/engine/journal/EffectOutbox.ts";
import * as ProjectStore from "../../../../src/workspace/project/store/ProjectStore.ts";
import { RuntimePolicyV2 } from "../../../../src/execution/engine/projects/RuntimePolicy.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ProviderRecovery from "../../../../src/execution/engine/reactions/ProviderRuntimeRecoveryService.ts";
import { ResourceCleanupService } from "../../../../src/execution/engine/reactions/ResourceCleanupService.ts";
import { ThreadTitleRegenerationService } from "../../../../src/execution/engine/reactions/ThreadTitleRegenerationService.ts";
import { layerSingle } from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "../../../../src/execution/engine/sessions/ProviderSessionManager.ts";
import { layerWithRegistry } from "../../../testkit/provider/ProviderReplayHarness.ts";
import { PiProviderCapabilitiesV2 } from "../../../testkit/execution/testProviderCapabilities.ts";
import { ThreadManagementService } from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import { OrchestrationEventStore } from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { ManagedProjectFolders } from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import { admissionLayer, databaseLayer } from "../../../execution/binding/Admission.testkit.ts";
import * as PersonaDocuments from "../../../../src/bot/persona/storage/PersonaDocuments.ts";
import { createRoomInTx } from "../../../../src/conversation/room/crud/roomStore.ts";
import * as RoomRecovery from "../../../../src/conversation/room/recovery/roomRecoveryService.ts";

export const cedar = BotId.make("room-recovery-cedar");
export const birch = BotId.make("room-recovery-birch");
export const requestId = RequestId.make("room-recovery-send");
export const officialText = "One official message for both members.";
export const partialReply = "An unfinished reply from Cedar";
export const crashWindows = [
  "before-admission-commit",
  "after-admission-commit",
  "between-recipients",
  "after-native-dispatch",
  "during-reply-publication",
  "after-lazy-thread-creation",
] as const;

const pi = ProviderInstanceId.make("room-recovery-pi");
const scratch = ProjectId.make("room-recovery-scratch");
const model = "fixture/model";
const time = "2026-11-26T00:00:00.000Z";

const provider: ServerProvider = {
  instanceId: pi,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: time,
  models: [{ slug: model, name: "Fixture", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};

export const makeRecoveryDirectory = FileSystem.FileSystem.use((fs) =>
  fs.makeTempDirectoryScoped({ directory: "/tmp", prefix: "exodus-room-recovery-" }),
).pipe(Effect.provide(NodeServices.layer));

export function recoveryLayer(directory: string) {
  const database = databaseLayer(`${directory}/state.sqlite`);
  const personas = PersonaDocuments.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        database,
        NodeServices.layer,
        Layer.mock(ServerConfig)({ stateDir: directory } as ServerConfig["Service"]),
      ),
    ),
  );
  const store = Layer.mergeAll(
    admissionLayer.pipe(Layer.provide(personas)),
    EffectOutbox.layer,
    ProjectStore.layer,
    ProjectionStore.layer,
  ).pipe(Layer.provideMerge(database));
  const native = layerWithRegistry(
    { name: "room-crash-recovery" },
    layerSingle({
      instanceId: pi,
      driver: PI_DRIVER_KIND,
      getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () => Effect.die("The Room crash fixture stops short of model execution"),
    } as ProviderRuntimeEntry),
    { databaseLayer: database, runEffectWorker: false },
  );
  const folders = Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      return Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: directory,
        ensureScratchProject: Effect.succeed({ projectId: scratch }),
        isScratchProject: (id) => Effect.succeed(id === scratch),
        folderForThread: ({ threadId }) => {
          const folder = path.join(directory, "scratch", threadId);
          return fs
            .makeDirectory(folder, { recursive: true })
            .pipe(Effect.as(Option.some(folder)), Effect.orDie);
        },
      });
    }),
  );
  const room = Layer.mergeAll(
    folders,
    Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([provider]) }),
    Layer.mock(ProviderInstanceRegistry)({
      getInstance: () =>
        Effect.succeed({
          driverKind: PI_DRIVER_KIND,
          enabled: true,
          snapshot: { getSnapshot: Effect.succeed(provider) },
        } as ProviderInstance),
    }),
    Layer.mock(RuntimePolicyV2)({
      resolve: ({ thread }) =>
        Effect.succeed({
          cwd: thread.worktreePath,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          workspaceResolution: { cwdSource: "worktreePath", multiRootDegraded: false },
        }),
    }),
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const nativeRecovery = ProviderRecovery.layer.pipe(
    Layer.provide(
      Layer.merge(
        IdAllocator.layer,
        ServerSettings.layerTest({
          continueThreadsAfterServerUpdate: false,
        }),
      ),
    ),
  );
  const threads = Layer.effect(
    ThreadManagementService,
    OrchestratorV2.useSync((orchestrator) =>
      ThreadManagementService.of({
        dispatch: orchestrator.dispatch,
      } as ThreadManagementService["Service"]),
    ),
  ).pipe(Layer.provide(native));
  return Layer.merge(RoomRecovery.layer, nativeRecovery).pipe(
    Layer.provideMerge(Layer.mergeAll(store, native, room, threads)),
  );
}

export const seedRoom = Effect.fn("RoomRecoveryFixture.seed")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, default_provider_instance_id, default_model,
      default_effort, version, created_at, updated_at
    ) VALUES
      (${cedar}, 'Cedar', 'green', 'active', ${pi}, ${model}, 'medium', 1, ${time}, ${time}),
      (${birch}, 'Birch', 'blue', 'active', ${pi}, ${model}, 'medium', 1, ${time}, ${time})
  `;
  const {
    result: { room },
  } = yield* sql.withTransaction(
    createRoomInTx({
      name: "Recovery Room",
      coordinatorBotId: cedar,
      memberBotIds: [birch],
    }),
  );
  return room.roomId;
});

export const roomSend = (roomId: RoomId) =>
  ({
    command: RoomSendMessageCommand,
    requestId,
    payload: {
      roomId,
      text: officialText,
      mentions: [
        { kind: "bot", botId: cedar },
        { kind: "bot", botId: birch },
      ],
    },
  }) as const;

export const runRoomEffect = Effect.fn("RoomRecoveryFixture.runEffect")(function* (
  options: {
    readonly beforeNative?: (command: OrchestrationV2Command) => Effect.Effect<void>;
    readonly afterNative?: (command: OrchestrationV2Command) => Effect.Effect<void>;
  } = {},
) {
  const native = yield* OrchestratorV2;
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const layerDispatchDependencies = Layer.mergeAll(
    Layer.succeed(SqlClient.SqlClient, sql),
    Layer.succeed(OrchestrationEventStore, events),
    Layer.mock(ThreadManagementService)({
      dispatch: Effect.fn("RoomRecoveryFixture.dispatchNative")(function* (command) {
        if (command.type !== "thread.create" && command.type !== "message.dispatch") {
          return yield* Effect.die("Expected a Room native dispatch command");
        }
        yield* options.beforeNative?.(command) ?? Effect.void;
        const result = yield* native.dispatch(command);
        yield* options.afterNative?.(command) ?? Effect.void;
        return result;
      }),
    }),
  );
  const executor = Layer.fresh(EffectWorker.layerExecutor).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(OrchestratorV2, native),
        Layer.succeed(BindingSend, () => Effect.die("Unexpected binding send.")),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
        Layer.fresh(layerOutboxEffectHandlers),
        Layer.mock(CheckpointRollbackServiceV2)({}),
        Layer.mock(ProviderTurnControlServiceV2)({}),
        Layer.mock(ProviderTurnStartServiceV2)({}),
        Layer.mock(RunFinalizationService)({}),
        Layer.mock(RuntimeRequestServiceV2)({}),
        Layer.mock(ResourceCleanupService)({}),
        Layer.mock(ThreadTitleRegenerationService)({}),
        Layer.mock(ProviderSessionManagerV2)({}),
        ServerSettings.layerTest({}),
      ),
    ),
    Layer.provide(layerDispatchDependencies),
  );
  return yield* EffectWorker.OrchestrationEffectWorkerV2.use((worker) => worker.runOnce()).pipe(
    Effect.provide(EffectWorker.layerWithOptions().pipe(Layer.provide(executor))),
    Effect.provideService(EffectOutbox.EffectOutboxV2, outbox),
  );
});
