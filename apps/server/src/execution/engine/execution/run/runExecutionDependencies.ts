import * as Effect from "effect/Effect";
import * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import * as PreviewAgentActivity from "../../../../workspace/preview/session/PreviewAgentActivity.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import * as CheckpointService from "../../checkpoints/CheckpointService.ts";
import * as EventSink from "../../commit/EventSink.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderEventIngestor from "../../commit/ProviderEventIngestor.ts";
import * as RunFinalizationService from "../RunFinalizationService.ts";
import * as RuntimePolicy from "../../projects/RuntimePolicy.ts";
import * as ThreadCommandExecutor from "../../commit/ThreadCommandExecutor.ts";
import * as TurnItemPositionStore from "../../journal/TurnItemPositionStore.ts";

export const captureRunExecutionDependencies = Effect.fnUntraced(function* () {
  const scope = yield* Effect.scope;
  const checkpointService = yield* CheckpointService.CheckpointServiceV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const previewAgentActivity = yield* PreviewAgentActivity.PreviewAgentActivity;
  const turnItemPositions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
  const finalizationObserver = yield* RunFinalizationService.RunFinalizationObserver;
  const mcpCredentials = yield* ProviderMcpCredentialPort.ProviderMcpCredentialPort;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const scopeServices = yield* RuntimePolicy.captureProjectScopeServices();
  return {
    scope,
    checkpointService,
    eventSink,
    idAllocator,
    providerEventIngestor,
    serverSettings,
    previewAgentActivity,
    turnItemPositions,
    finalizationObserver,
    mcpCredentials,
    threadCommands,
    scopeServices,
  };
});
