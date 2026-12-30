import * as NodeServices from "@effect/platform-node/NodeServices";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { ServerSettingsService } from "../../../src/host/settings/serverSettings.ts";
import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { ExecutionPolicy } from "../../../src/execution/binding/executionStart.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";
import { layer as workLayer } from "../../../src/work/item/workService.ts";
import { BindingExecution } from "../../../src/execution/kernel/BindingExecution.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { layerNoScratchProjects, projectA } from "../../access/session/Authorization.testkit.ts";

export const piInstanceId = ProviderInstanceId.make("pi-main");

export const makeWorkflowWorkService = Effect.fn("WorkflowWorkerTest.makeWorkService")(function* (
  projectRoot: string,
  stateDir: string,
  now: string,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const piProvider = {
    provider: "pi",
    driver: PI_DRIVER_KIND,
    instanceId: piInstanceId,
    enabled: true,
    installed: true,
    version: "1.6.0",
    availability: "available",
    status: "ready",
    auth: { status: "authenticated", type: "pi" },
    checkedAt,
    models: [{ slug: "openai/gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  } as unknown as ServerProvider;
  const workInfra = Layer.mergeAll(
    ServerSettingsService.layerTest(),
    Layer.mock(ServerConfig)({ stateDir } as never),
    Layer.mock(BindingExecution)({}),
    Layer.mock(ExecutionPolicy)({
      resolve: () =>
        Effect.succeed({
          cwd: projectRoot,
          workspaceResolution: { cwdSource: "projectRoot", multiRootDegraded: false },
        } as never),
    }),
    Layer.mock(ProjectStoreV2)({
      get: (id) =>
        Effect.succeed(
          id === projectA
            ? Option.some({
                projectId: projectA,
                title: "Project A",
                workspaceRoot: projectRoot,
                defaultModelSelection: null,
                defaultThreadEnvMode: null,
                hasCustomTitle: false,
                autoPull: false,
                faviconPath: null,
                projectIcon: null,
                scripts: [],
                trackedFolders: [],
                pinnedAt: null,
                archivedAt: null,
                createdAt: now as never,
                updatedAt: now as never,
                deletedAt: null,
              })
            : Option.none(),
        ),
    }),
    Layer.mock(ProviderInstanceRegistry)({
      getInstance: (id) =>
        Effect.succeed(
          id === piInstanceId
            ? ({
                driverKind: PI_DRIVER_KIND,
                enabled: true,
                snapshot: { getSnapshot: Effect.succeed(piProvider) },
                snapshotForCwd: () => Effect.succeed(piProvider),
              } as never)
            : undefined,
        ),
    }),
    Layer.mock(ProviderRegistry)({
      getProviders: Effect.succeed([piProvider]),
    }),
    layerNoScratchProjects,
    layerWorkBotParticipant,
    NodeServices.layer,
  );
  const realWork = workLayer.pipe(Layer.provide(workInfra));
  return { realWork, piProvider };
});
