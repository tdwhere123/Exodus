import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";

import { McpProviderSessions } from "@exodus/provider-core/server/McpProviderSessions";
import { SourceAuthorization } from "../../../src/exodus/authorization/SourceAuthorization.ts";
import { BotService } from "../../../src/exodus/bots/BotService.ts";
import { PersonaDocuments } from "../../../src/exodus/persona/PersonaDocuments.ts";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpServer } from "effect/ai";

import { AssetSigner } from "../../../src/assets/AssetSigner.ts";
import { ServerSecretStore } from "../../../src/auth/ServerSecretStore.ts";
import { ServerConfig } from "../../../src/config.ts";
import { DeviceService } from "../../../src/device/DeviceService.ts";
import { ServerEnvironment } from "../../../src/environment/ServerEnvironment.ts";
import { GitManager } from "../../../src/git/GitManager.ts";
import { GitWorkflowService } from "../../../src/git/GitWorkflowService.ts";
import { TaskFolders } from "../../../src/workspace/TaskFolders.ts";
import * as McpHttpServer from "../../../src/mcp/McpHttpServer.ts";
import { PreviewAutomationBroker } from "../../../src/mcp/PreviewAutomationBroker.ts";
import { OrchestratorV2 } from "../../../src/orchestration-v2/commands/Orchestrator.ts";
import { ProviderAdapterRegistryV2 } from "../../../src/orchestration-v2/sessions/ProviderAdapterRegistry.ts";
import { ThreadIssueService } from "../../../src/orchestration-v2/threads/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../../src/orchestration-v2/threads/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../../src/orchestration-v2/threads/ThreadManagementService.ts";
import { ThreadSearch } from "../../../src/orchestration-v2/streams/ThreadSearch.ts";
import { PeerForwarding } from "../../../src/peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../../../src/peer/PeerLinkRequests.ts";
import { PeerLinks } from "../../../src/peer/PeerLinks.ts";
import { RemoteDelegation } from "../../../src/peer/RemoteDelegation.ts";
import { PreviewManager } from "../../../src/preview/Manager.ts";
import { Workflows } from "../../../src/workflows/Workflows.ts";
import { PreviewBrowser } from "../../../src/preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../../../src/project/ManagedProjectFolders.ts";
import { ProjectCloneTracker } from "../../../src/project/ProjectCloneTracker.ts";
import { ProjectService } from "../../../src/project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../../../src/project/ProjectSetupScriptRunner.ts";
import { IssueService } from "../../../src/issue/IssueService.ts";
import { PullRequestReviewGuideService } from "../../../src/pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../../../src/pullRequest/PullRequestService.ts";
import { ScheduledTaskService } from "../../../src/scheduledTasks/ScheduledTaskService.ts";
import { SecretRequests } from "../../../src/secrets/SecretRequests.ts";
import { ServerSettingsService } from "../../../src/settings/serverSettings.ts";
import { SourceControlRepositoryService } from "../../../src/sourceControl/SourceControlRepositoryService.ts";
import { GitVcsDriver } from "../../../src/vcs/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../../../src/vcs/VcsStatusBroadcaster.ts";
import { DocumentText } from "../../../src/attachments/DocumentText.ts";
import { EnvironmentThemeService } from "../../../src/settings/environmentTheme.ts";
import { ProviderRegistry } from "../../../src/provider/registry/ProviderRegistry.ts";
import budget from "../../../src/provider/host/agentContextBudget.json" with { type: "json" };

// Registration only stores tool definitions, so the handlers' services are never called.
const toolHandlerServices = Layer.mergeAll(
  Layer.mock(AssetSigner)({}),
  Layer.mock(BotService)({}),
  Layer.mock(DeviceService)({}),
  Layer.mock(DocumentText)({}),
  Layer.mock(EnvironmentThemeService)({}),
  Layer.mock(GitVcsDriver)({}),
  Layer.mock(GitWorkflowService)({}),
  Layer.mock(TaskFolders)({}),
  Layer.mock(IssueService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "" }),
  Layer.mock(McpProviderSessions)({}),
  Layer.mock(PersonaDocuments)({}),
  Layer.mock(SourceAuthorization)({}),
  Layer.mock(OrchestratorV2)({}),
  Layer.mock(PeerForwarding)({}),
  Layer.mock(PeerLinkRequests)({}),
  Layer.mock(PeerLinks)({}),
  Layer.mock(PreviewAutomationBroker)({}),
  Layer.mock(PreviewBrowser)({}),
  Layer.mock(PreviewManager)({}),
  Layer.mock(Workflows)({}),
  Layer.mock(ProjectCloneTracker)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ProjectSetupScriptRunner)({}),
  Layer.mock(ProviderAdapterRegistryV2)({}),
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService)({}),
  Layer.mock(GitManager)({}),
  Layer.mock(RemoteDelegation)({}),
  Layer.mock(ScheduledTaskService)({}),
  Layer.mock(SecretRequests)({}),
  NodeSqliteClient.layer({ filename: ":memory:" }),
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-agent-context-budget-" }),
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(ServerSecretStore)({}),
  Layer.mock(ServerSettingsService)({}),
  Layer.mock(SourceControlRepositoryService)({}),
  Layer.mock(ThreadIssueService)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(ThreadManagementService)({}),
  Layer.mock(ThreadSearch)({}),
  Layer.mock(VcsStatusBroadcaster)({}),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const utf8Bytes = (text: string) => Buffer.byteLength(text, "utf8");

const layerAdvertisedTools = McpHttpServer.layerTools.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(toolHandlerServices),
);

// Claude Code loads these tools up front instead of behind ToolSearch, outside this budget.
it.effect("only request_secret and send_to_user ask Claude Code to load them up front", () =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    const alwaysLoad = mcp.tools
      .filter(({ tool }) => tool._meta?.["anthropic/alwaysLoad"] !== undefined)
      .map(({ tool }) => [tool.name, tool._meta]);
    expect(alwaysLoad).toEqual([
      ["request_secret", { "anthropic/alwaysLoad": true }],
      ["send_to_user", { "anthropic/alwaysLoad": true }],
    ]);
  }).pipe(Effect.provide(layerAdvertisedTools)),
);

// CI rejects a PR that raises any value above main's agentContextBudget.json, so growth
// needs the agent-context-increase label. Lower the values when the text shrinks.
it.effect("agent context matches the committed budget", () =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    const measured = {
      mcpToolListJsonBytes: utf8Bytes(
        JSON.stringify(
          mcp.tools.map(({ tool }) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        ),
      ),
    };

    expect(
      measured,
      "Set agentContextBudget.json to the measured values. Before you cut text to fit, run the evals that cover it (evals/README.md).",
    ).toEqual(budget);
  }).pipe(Effect.provide(layerAdvertisedTools)),
);
