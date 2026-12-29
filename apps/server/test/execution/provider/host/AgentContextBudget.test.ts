import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  BindingId,
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";

import { McpProviderSessions } from "@exodus/provider-core/server/McpProviderSessions";
import { resolveToolCeiling } from "@exodus/provider-core/server/toolCeiling";
import { SourceAuthorization } from "../../../../src/access/disclosure/SourceAuthorization.ts";
import {
  isToolCallableByPolicy,
  isToolListedByPolicy,
  isToolSearchableByPolicy,
  listDirectToolNamesForSession,
  resolveToolExposureTier,
  type ToolExposureSessionContext,
} from "../../../../src/access/policy/PolicyEngine.ts";
import {
  buildToolCatalog,
  MatterToolName,
} from "../../../../src/access/tool-policy/toolCatalog.ts";
import { BotService } from "../../../../src/bot/identity/BotService.ts";
import { PersonaDocuments } from "../../../../src/bot/persona/storage/PersonaDocuments.ts";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as McpInvocationContext from "../../../../src/protocol/command/McpInvocationContext.ts";

import { AssetSigner } from "../../../../src/content/media/AssetSigner.ts";
import { ServerSecretStore } from "../../../../src/access/secrets/ServerSecretStore.ts";
import { ServerConfig } from "../../../../src/platform/config/ServerConfig.ts";
import { WorkspaceFileSystem } from "../../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import { DraftProposalStore } from "../../../../src/workspace/files/leases/draftProposalStore.ts";
import { DeviceService } from "../../../../src/workspace/device/service/DeviceService.ts";
import { ServerEnvironment } from "../../../../src/host/connection/endpoints/ServerEnvironment.ts";
import { GitManager } from "../../../../src/workspace/source-control/git/workflows/GitManager.ts";
import { GitWorkflowService } from "../../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import { TaskFolders } from "../../../../src/workspace/files/fs/TaskFolders.ts";
import * as McpHttpServer from "../../../../src/transport/mcp/server/McpHttpServer.ts";
import { CommandAdmission } from "../../../../src/execution/binding/CommandAdmission.ts";
import { NewsSource } from "../../../../src/observation/subscription/newsSource.ts";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import { PreviewAutomationBroker } from "../../../../src/workspace/preview/session/PreviewAutomationBroker.ts";
import { OrchestrationEventStore } from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { ThreadLinkWrites } from "../../../../src/execution/commands/thread/threadLinks.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "../../../../src/execution/sessions/ProviderAdapterRegistry.ts";
import { ThreadIssueService } from "../../../../src/workspace/source-control/issue/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../../../src/execution/threads/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../../../src/execution/threads/ThreadManagementService.ts";
import { ThreadSearch } from "../../../../src/execution/streams/ThreadSearch.ts";
import { PeerForwarding } from "../../../../src/host/connection/peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../../../../src/host/connection/peer/PeerLinkRequests.ts";
import { PeerLinks } from "../../../../src/host/connection/peer/PeerLinks.ts";
import { RemoteDelegation } from "../../../../src/host/connection/peer/RemoteDelegation.ts";
import { PreviewManager } from "../../../../src/workspace/preview/session/Manager.ts";
import { Workflows } from "../../../../src/workflow/run/Workflows.ts";
import { HtmlPreviewBrowser } from "../../../../src/content/artifact/HtmlRender.ts";
import { ManagedProjectFolders } from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProjectCloneTracker } from "../../../../src/workspace/project/clone/ProjectCloneTracker.ts";
import { ProjectService } from "../../../../src/workspace/project/store/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../../../../src/workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import { IssueService } from "../../../../src/workspace/source-control/issue/IssueService.ts";
import { PullRequestReviewGuideService } from "../../../../src/workspace/source-control/pull-request/review/PullRequestReviewGuideService.ts";
import { PullRequestMcpService } from "../../../../src/workspace/source-control/pull-request/toolkit/PullRequestMcpService.ts";
import { PullRequestService } from "../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import { SecretRequests } from "../../../../src/access/secrets/SecretRequests.ts";
import { ServerSettingsService } from "../../../../src/host/settings/serverSettings.ts";
import { SourceControlRepositoryService } from "../../../../src/workspace/source-control/forge/SourceControlRepositoryService.ts";
import { GitVcsDriver } from "../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../../../../src/workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import { DocumentText } from "../../../../src/content/attachment/DocumentText.ts";
import { EnvironmentThemeService } from "../../../../src/host/settings/environmentTheme.ts";
import { ProviderRegistry } from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import budget from "../../../../src/execution/provider/host/agentContextBudget.json" with { type: "json" };

// Registration only stores tool definitions, so the handlers' services are never called.
const toolHandlerServices = Layer.mergeAll(
  Layer.mock(AssetSigner)({}),
  Layer.mock(BotService)({}),
  Layer.mock(CommandAdmission)({}),
  Layer.mock(NewsSource)({ stored: () => undefined }),
  Layer.mock(EnvironmentSourceRegistry)({ definitions: [] }),
  Layer.mock(DeviceService)({ controlSnapshot: () => ({ devices: [] }) }),
  Layer.mock(DraftProposalStore)({}),
  Layer.mock(WorkspaceFileSystem)({}),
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
  Layer.succeed(ThreadLinkWrites, () => Effect.die(new Error("Unexpected link write"))),
  Layer.mock(OrchestrationEventStore)({}),
  Layer.mock(PeerForwarding)({}),
  Layer.mock(PeerLinkRequests)({}),
  Layer.mock(PeerLinks)({}),
  Layer.mock(PreviewAutomationBroker)({}),
  Layer.mock(HtmlPreviewBrowser)({ noSandbox: false }),
  Layer.mock(PreviewManager)({}),
  Layer.mock(Workflows)({}),
  Layer.mock(ProjectCloneTracker)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ProjectSetupScriptRunner)({}),
  Layer.mock(ProjectionStoreV2)({}),
  Layer.mock(ProviderAdapterRegistryV2)({}),
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestMcpService)({}),
  Layer.mock(PullRequestService)({}),
  Layer.mock(GitManager)({}),
  Layer.mock(RemoteDelegation)({}),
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
    const catalog = mcp.tools.map(({ tool }) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
    const measured = { mcpToolListJsonBytes: utf8Bytes(JSON.stringify(catalog)) };
    if (
      (yield* Config.String("VITE_EXODUS_BENCH").pipe(Config.withDefault(""))) === "mcp-catalog"
    ) {
      const entries = catalog
        .map((tool) => ({
          name: tool.name,
          bytes: utf8Bytes(JSON.stringify(tool)),
          descriptionBytes: utf8Bytes(tool.description ?? ""),
        }))
        .sort((a, b) => b.bytes - a.bytes);
      yield* Console.info(JSON.stringify({ ...measured, entries })).pipe(
        Effect.provideService(Console.Console, Console.Console.defaultValue()),
      );
    }

    if ((yield* Config.String("VITE_EXODUS_BENCH").pipe(Config.withDefault(""))) === "rich-wire") {
      const richTools = mcp.tools
        .filter(({ tool }) => ["exodus_ui", "html_render", "html_preview"].includes(tool.name))
        .map(({ tool: { name, description, inputSchema } }) => ({
          name,
          bytes: utf8Bytes(JSON.stringify({ name, description, inputSchema })),
        }));
      expect(richTools).toHaveLength(3);
      // Only the opt-in report bypasses the test console that captures it.effect output.
      yield* Console.info(
        "[EXODUS_BENCH_RICH_CATALOG] " +
          JSON.stringify({
            toolCount: mcp.tools.length,
            catalogBytes: measured.mcpToolListJsonBytes,
            richTools,
          }),
      ).pipe(Effect.provideService(Console.Console, Console.Console.defaultValue()));
    }

    expect(
      measured,
      "Set agentContextBudget.json to the measured values. Before you cut text to fit, run the evals that cover it (evals/README.md).",
    ).toEqual(budget);
  }).pipe(Effect.provide(layerAdvertisedTools)),
);

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "agent-context-budget", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "agent-context-budget", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

// The catalog budget measures every advertised tool, not per-turn prompt injection:
// exodus_matters stays deferred behind tool_search and exposes only Bot-facing parameters.
it.effect(
  "keeps exodus_matters deferred behind tool_search with collaboration inputs and private boundaries",
  () =>
    Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const matterEntries = mcp.tools.filter(({ tool }) => tool.name.includes("matter"));
      expect(matterEntries.map(({ tool }) => tool.name)).toEqual([MatterToolName]);
      const [registered] = matterEntries;
      expect(registered).toBeDefined();
      if (registered === undefined) return;
      expect(registered.tool._meta?.["anthropic/alwaysLoad"]).toBeUndefined();

      const serverCatalog = buildToolCatalog(
        mcp.tools.map(({ tool, annotations }) => ({
          name: tool.name,
          description: tool.description ?? "",
          annotations,
        })),
      );
      const allCatalogToolNames = mcp.tools.map(({ tool }) => tool.name);
      const allCatalogToolIds = resolveToolCeiling({
        allowedToolIds: allCatalogToolNames.map((name) => `mcp__exodus__${name}`),
      });
      const mainSession: ToolExposureSessionContext = {
        kind: "bot_main",
        projectId: null,
        isMainBot: true,
        hasActiveProjectGrant: false,
        deferredToolSearchEnabled: true,
        allowedToolIds: allCatalogToolIds,
      };

      const directToolNames = listDirectToolNamesForSession(
        serverCatalog,
        mainSession,
        allCatalogToolNames,
      );
      expect(directToolNames.length).toBeLessThan(allCatalogToolNames.length);
      expect(directToolNames).not.toContain(MatterToolName);
      expect(resolveToolExposureTier(serverCatalog, mainSession, MatterToolName)).toBe("deferred");
      expect(isToolSearchableByPolicy(serverCatalog, mainSession, MatterToolName)).toBe(true);
      expect(
        isToolListedByPolicy(serverCatalog, mainSession, MatterToolName, {
          mode: "deferred",
          isDeferredLoaded: false,
        }),
      ).toBe(false);
      expect(
        isToolListedByPolicy(serverCatalog, mainSession, MatterToolName, {
          mode: "deferred",
          isDeferredLoaded: true,
        }),
      ).toBe(true);

      const inputSchema = registered.tool.inputSchema as {
        readonly type?: string;
        readonly properties?: Record<string, unknown>;
        readonly required?: ReadonlyArray<string>;
      };
      const advertisedProperties = inputSchema.properties ?? {};
      expect(inputSchema.type).toBe("object");
      expect(Object.keys(advertisedProperties).toSorted()).toEqual([
        "collaborationId",
        "expectedVersion",
        "next",
        "progress",
        "snapshotId",
      ]);
      expect(inputSchema.required).toEqual(["snapshotId", "progress", "next"]);
      expect(advertisedProperties.collaborationId).toEqual({ type: "string", minLength: 1 });
      expect(advertisedProperties.expectedVersion).toEqual({ type: "integer", minimum: 1 });
      expect(advertisedProperties.snapshotId).toEqual({
        anyOf: [{ type: "string", minLength: 1 }, { type: "null" }],
      });
      for (const field of ["progress", "next"] as const) {
        expect(advertisedProperties[field]).toEqual({
          anyOf: [
            expect.objectContaining({ type: "string", minLength: 1, maxLength: 2048 }),
            { type: "null" },
          ],
        });
      }

      for (const restrictedSession of [
        { ...mainSession, allowedToolIds: undefined },
        { ...mainSession, allowedToolIds: new Set<string>() },
        ...(
          [
            "room_member",
            "bot_fork",
            "ephemeral_worker",
            "native_thread",
            "outside_client",
          ] as const
        ).map((kind) => ({ ...mainSession, kind })),
      ]) {
        expect(resolveToolExposureTier(serverCatalog, restrictedSession, MatterToolName)).toBe(
          "forbidden",
        );
        expect(isToolCallableByPolicy(serverCatalog, restrictedSession, MatterToolName)).toBe(
          false,
        );
        expect(isToolSearchableByPolicy(serverCatalog, restrictedSession, MatterToolName)).toBe(
          false,
        );
        expect(
          isToolListedByPolicy(serverCatalog, restrictedSession, MatterToolName, {
            mode: "catalog",
            isDeferredLoaded: true,
          }),
        ).toBe(false);
      }

      const threadBase = {
        threadId: ThreadId.make("thread:budget-test"),
        providerSessionId: "session:budget-test",
        providerInstanceId: ProviderInstanceId.make("pi"),
      };
      const nativeScope: McpInvocationContext.McpInvocationScope = {
        environmentId: EnvironmentId.make("env:budget-test"),
        requestNamespace: "session:budget-test",
        thread: threadBase,
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      const executionBase: McpInvocationContext.McpInvocationScope = {
        ...nativeScope,
        thread: {
          ...threadBase,
          execution: {
            runId: RunId.make("run:budget-test"),
            bindingId: BindingId.make("binding:budget-test"),
            bindingGeneration: 1,
          },
        },
        executionKind: "bot_main",
        executionToolIds: allCatalogToolIds,
      };
      const { executionToolIds: _omittedCeiling, ...missingCeilingScope } = executionBase;
      const callMattersFailure = (
        scope: McpInvocationContext.McpInvocationScope,
        args: Record<string, unknown>,
      ) =>
        mcp.callTool({ name: MatterToolName, arguments: args }).pipe(
          Effect.flip,
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
        );

      const listArgs = { snapshotId: null, progress: null, next: null };
      for (const deniedScope of [
        {
          ...nativeScope,
          thread: undefined,
          client: { sessionId: "outside", label: "Outside", access: "full-access" as const },
        },
        nativeScope,
        missingCeilingScope,
        { ...executionBase, executionKind: "ephemeral_worker" as const },
        {
          ...executionBase,
          executionToolIds: resolveToolCeiling({ allowedToolIds: ["mcp__exodus__send_to_user"] }),
        },
      ]) {
        const denied = yield* callMattersFailure(deniedScope, listArgs);
        expect(denied.message).toContain(`Tool '${MatterToolName}' not found`);
      }

      // Owner-only MatterChange/MatterDraft fields stay rejected at the advertised schema boundary.
      for (const [privateField, value] of [
        ["matterId", "matter:private"],
        ["botId", "bot:other"],
        ["readFields", ["goal"]],
        ["appendProgress", true],
        ["replaceNext", true],
        ["action", "collaborate"],
        ["status", "completed"],
        ["sources", []],
        ["documentIds", []],
      ] as const) {
        const rejected = yield* callMattersFailure(executionBase, {
          ...listArgs,
          [privateField]: value,
        });
        expect(rejected.message).toContain(`Unknown argument "${privateField}"`);
      }

      const missingRequired = yield* callMattersFailure(executionBase, {
        collaborationId: "collab:1",
      });
      expect(String(missingRequired)).toContain("snapshotId");

      const emptyCollaborationId = yield* callMattersFailure(executionBase, {
        ...listArgs,
        collaborationId: "",
      });
      expect(String(emptyCollaborationId)).toContain("collaborationId");

      const nonPositiveVersion = yield* callMattersFailure(executionBase, {
        ...listArgs,
        collaborationId: "collab:1",
        expectedVersion: 0,
      });
      expect(String(nonPositiveVersion)).toContain("greater than or equal to 1");
    }).pipe(Effect.provide(layerAdvertisedTools)),
);
