import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import * as PreviewAgentActivity from "../../../../workspace/preview/session/PreviewAgentActivity.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import * as WorkspaceFolders from "../../../../workspace/files/fs/WorkspaceFolders.ts";
import * as GitTurnCheckpointService from "../../../../workspace/source-control/git/GitTurnCheckpointService.ts";
import * as EventSink from "../../commit/EventSink.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderEventIngestor from "../../commit/ProviderEventIngestor.ts";
import * as RunFinalizationService from "../RunFinalizationService.ts";
import * as WorkspaceRuntimePolicy from "../../../../workspace/project/store/WorkspaceRuntimePolicy.ts";
import * as ThreadCommandExecutor from "../../../kernel/ThreadCommandExecutor.ts";
import * as TurnItemPositionStore from "../../../kernel/TurnItemPositionStore.ts";

export const captureRunExecutionDependencies = Effect.fnUntraced(function* () {
  const scope = yield* Effect.scope;
  const checkpointService = yield* GitTurnCheckpointService.GitTurnCheckpointService;
  const workspaceFolders = Option.getOrUndefined(
    yield* Effect.serviceOption(WorkspaceFolders.WorkspaceFolders),
  );
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const previewAgentActivity = yield* PreviewAgentActivity.PreviewAgentActivity;
  const turnItemPositions = yield* TurnItemPositionStore.TimelinePositions;
  const finalizationObserver = yield* RunFinalizationService.RunFinalizationObserver;
  const mcpCredentials = yield* ProviderMcpCredentialPort.ProviderMcpCredentialPort;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const scopeServices = yield* WorkspaceRuntimePolicy.captureProjectScopeServices();
  return {
    scope,
    checkpointService,
    workspaceFolders,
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
