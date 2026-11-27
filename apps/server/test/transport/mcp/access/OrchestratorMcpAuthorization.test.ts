import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  AutomationGrantId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import {
  ScheduledTask,
  ScheduledTaskError,
} from "@exodus/contracts/legacy-ade";
import { ToolId } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProviderAdapterRegistry from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../../../src/execution/engine/threads/ThreadLaunchService.ts";
import * as GitVcsDriver from "../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as ThreadManagementService from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ProjectService from "../../../../src/workspace/project/store/ProjectService.ts";
import * as ScheduledTaskService from "../../../../src/legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as SecretRequests from "../../../../src/access/secrets/SecretRequests.ts";
import * as RemoteDelegation from "../../../../src/host/connection/peer/RemoteDelegation.ts";
import type { McpInvocationScope } from "../../../../src/protocol/command/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "../../../../src/transport/mcp/services/OrchestratorMcpService.ts";
import {
  AutomationGrants,
  layerAutomationGrants,
} from "../../../../src/automation/grant/automationGrants.ts";
import {
  bindScheduledTaskOwnerInTx,
  readScheduledTaskObservation,
} from "../../../../src/automation/delivery/scheduledTaskObservation.ts";
import {
  authorizeScheduledTask,
  fenceScheduledTaskTools,
  readScheduledTaskCaller,
  requireNativeScheduleThread,
} from "../../../../src/access/session/McpAccess.ts";
import { SourceAuthorization } from "../../../../src/access/disclosure/SourceAuthorization.ts";
import {
  botId,
  grantProject,
  layer as authorizationLayer,
  otherThreadId,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
  threadId,
  workerCaller,
} from "../../../access/session/Authorization.testkit.ts";

const nativeThreadId = ThreadId.make("thread:native-a");
const decodeScheduledTask = Schema.decodeUnknownSync(ScheduledTask);
const projectBThreadId = ThreadId.make("thread:project-b");
const instanceId = ProviderInstanceId.make("pi");

const shell = (id: ThreadId, projectId: ProjectId) => ({
  ...liveThreadShell(id),
  projectId,
});

const shells = [
  shell(threadId, projectA),
  shell(nativeThreadId, projectA),
  shell(otherThreadId, projectA),
  shell(projectBThreadId, projectB),
];

const projection = (id: ThreadId, projectId: ProjectId) =>
  idleThreadProjection(shell(id, projectId));

const callerScope = (id: ThreadId): McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:authz"),
  requestNamespace: "client:authz",
  thread: { threadId: id, providerSessionId: "session:authz", providerInstanceId: instanceId },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const nativeClient: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:authz"),
  requestNamespace: "client:authz",
  thread: undefined,
  client: { sessionId: "native", label: "MCP client", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const mcpLayer = OrchestratorMcpService.layer.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  Layer.provide(
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadRecords: (id) =>
          Effect.succeed(projection(id, id === projectBThreadId ? projectB : projectA)),
        getThreadShell: (id) =>
          Effect.succeed(shells.find((candidate) => candidate.id === id) ?? null),
        getProjectThreadRecords: (input) =>
          Effect.succeed(
            projection(input.threadId, input.threadId === projectBThreadId ? projectB : projectA),
          ),
        getRunCount: () => Effect.succeed(0),
        getTimelinePage: () =>
          Effect.succeed({ items: [], totalItems: 0, hasMore: false, hasEarlier: false }),
        listProjectThreads: (input) =>
          Effect.succeed(
            shells.filter(
              (candidate) =>
                input.projectId === undefined || candidate.projectId === input.projectId,
            ),
          ),
        getShellSnapshot: (options) =>
          Effect.succeed({
            threads: shells.filter(
              (candidate) =>
                options?.threadIds === undefined || options.threadIds.includes(candidate.id),
            ),
          } as never),
      }),
      ServerSettings.layerTest(),
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
        list: () => Effect.succeed([]),
      }),
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) =>
          id === projectA || id === projectB
            ? Effect.succeedSome({
                id,
                title: id,
                workspaceRoot: `/projects/${id}`,
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-10-18T00:00:00.000Z",
                updatedAt: "2026-10-18T00:00:00.000Z",
                deletedAt: null,
              })
            : Effect.succeedNone,
      }),
      Layer.mock(SecretRequests.SecretRequests)({}),
      Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
    ),
  ),
);

const testLayer = Layer.mergeAll(mcpLayer, authorizationLayer);

it.effect("authorizes a detached schedule for its Bot and rejects a revoked Automation grant", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* seedRoomMember();
    yield* grantProject("grant-detached-project");
    yield* sql`DELETE FROM exodus_execution_bindings WHERE thread_id = ${threadId}`;
    const grantId = AutomationGrantId.make("detached-grant");
    const audience = { kind: "bot_private" as const, botId };
    const grants = yield* AutomationGrants;
    const granted = yield* grants.dispatchCommand({
      command: "automation.putGrant",
      requestId: RequestId.make("grant-detached-task"),
      expectedVersion: null,
      payload: {
        grantId,
        botId,
        projectId: projectA,
        ceiling: {
          schemaVersion: 1,
          sourceSelectors: [{ ownerKind: "project", projectId: projectA }],
          triggers: ["schedule"],
          allowedActions: [{ schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience }],
          allowedToolIds: [],
          allowedAudiences: [audience],
          runtimeCeiling: { maxRuntimeMode: "approval-required" },
          minIntervalMs: 60_000,
          quotaWindowMs: 60_000,
          maxRunsPerWindow: 1,
          maxCostUnitsPerWindow: null,
          maxConcurrency: 1,
          maxDepth: 0,
          maxFanOut: 1,
          allowWebhook: false,
          allowOfflineCatchup: false,
        },
      },
    });
    assert.equal(granted.outcome.kind, "success");
    const at = "2026-11-26T00:00:00.000Z";
    const detached = decodeScheduledTask({
      id: "task:detached",
      title: "Check build",
      prompt: "Read the last build status",
      enabled: true,
      schedule: { type: "interval", everyMs: 60_000 },
      projectId: projectA,
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId, model: "local" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
      createdAt: at,
      updatedAt: at,
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
    });
    yield* sql.withTransaction(bindScheduledTaskOwnerInTx(detached, roomCaller));
    const authorization = yield* SourceAuthorization;
    const authorize = authorizeScheduledTask(callerScope(roomCaller.threadId), detached, (task) =>
      readScheduledTaskObservation(task).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError((cause) => new ScheduledTaskError({ message: "Lookup failed", cause })),
      ),
    ).pipe(
      Effect.provideService(SourceAuthorization, {
        ...authorization,
        authorizeExecution: () => Effect.succeed({ decision: "allow", subject: "exodus" }),
      }),
    );
    assert.equal((yield* authorize)?.botId, botId);
    yield* sql`UPDATE exodus_automation_grants SET revoked_at = ${at}, revision = revision + 1 WHERE grant_id = ${grantId}`;
    assert.equal((yield* authorize.pipe(Effect.flip)).code, "capability_denied");
  }).pipe(Effect.provide(layerAutomationGrants.pipe(Layer.provideMerge(authorizationLayer)))),
);

it.effect("fences ephemeral Workers at tool exposure and at the schedule command boundary", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedWorker();
    const authorization = yield* SourceAuthorization;
    const scope = callerScope(workerCaller.threadId);
    const tools = [ToolId.make("mcp__exodus__schedule_task"), ToolId.make("read")];
    const filtered = yield* fenceScheduledTaskTools(
      { ...authorization, readAuthorizedToolIds: () => Effect.succeed(tools) },
      {
        ...scope.thread!,
        execution: {
          runId: RunId.make("worker-run"),
          bindingId: workerCaller.bindingId,
          bindingGeneration: workerCaller.generation,
        },
      },
    );
    assert.deepEqual(filtered, [ToolId.make("read")]);
    const denied = yield* readScheduledTaskCaller(scope).pipe(
      Effect.provideService(SourceAuthorization, {
        ...authorization,
        authorizeExecution: () => Effect.succeed({ decision: "allow", subject: "exodus" }),
      }),
      Effect.flip,
    );
    assert.equal(denied.code, "capability_denied");
  }).pipe(Effect.provide(authorizationLayer)),
);

it.effect("lets a granted bot list and read its project and denies an ungranted project", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* grantProject("request:grant");
    const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
    const scope = callerScope(threadId);
    const listed = yield* mcp.listThreads(scope, { projectId: projectA });
    assert.deepEqual(
      listed.threads.map((thread) => thread.threadId),
      [threadId, nativeThreadId],
    );

    const deniedList = yield* mcp.listThreads(scope, { projectId: projectB }).pipe(Effect.flip);
    assert.equal(deniedList.code, "capability_denied");
    assert.include(deniedList.message, "project_grant_missing");

    const deniedAll = yield* mcp.listThreads(scope, { allProjects: true }).pipe(Effect.flip);
    assert.equal(deniedAll.code, "capability_denied");
    assert.include(deniedAll.message, "every project");

    const own = yield* mcp.readThread(scope, { threadId });
    assert.equal(own.thread.threadId, threadId);

    const native = yield* mcp.readThread(scope, { threadId: nativeThreadId });
    assert.equal(native.thread.threadId, nativeThreadId);

    const otherBot = yield* mcp.readThread(scope, { threadId: otherThreadId }).pipe(Effect.flip);
    assert.equal(otherBot.code, "capability_denied");
    assert.include(otherBot.message, "cross_conversation_denied");

    const ungranted = yield* mcp
      .readThread(scope, { threadId: projectBThreadId })
      .pipe(Effect.flip);
    assert.equal(ungranted.code, "capability_denied");
    assert.include(ungranted.message, "project_grant_missing");

    const sendDenied = yield* mcp
      .sendToThread(scope, { threadId: projectBThreadId, message: "hello" })
      .pipe(Effect.flip);
    assert.equal(sendDenied.code, "capability_denied");
    assert.include(sendDenied.message, "project_grant_missing");

    yield* revokeProject("request:revoke");
    const afterRevoke = yield* mcp.listThreads(scope, { projectId: projectA }).pipe(Effect.flip);
    assert.equal(afterRevoke.code, "capability_denied");
    assert.include(afterRevoke.message, "binding_invalidated");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("leaves native T3 callers unconstrained when the authorization service is present", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("request:grant");
    const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
    const listed = yield* mcp.listThreads(nativeClient, { allProjects: true });
    assert.equal(listed.projectId, null);
    assert.deepEqual(
      listed.threads.map((thread) => thread.threadId),
      [threadId, nativeThreadId, otherThreadId, projectBThreadId],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("blocks native MCP callers from operating on Bot-owned Automation schedules", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* seedRoomMember();
    yield* grantProject("grant-native-schedule-deny");
    const grantId = AutomationGrantId.make("native-deny-grant");
    const audience = { kind: "bot_private" as const, botId };
    const grants = yield* AutomationGrants;
    const granted = yield* grants.dispatchCommand({
      command: "automation.putGrant",
      requestId: RequestId.make("req-native-schedule-deny"),
      expectedVersion: null,
      payload: {
        grantId,
        botId,
        projectId: projectA,
        ceiling: {
          schemaVersion: 1,
          sourceSelectors: [{ ownerKind: "project", projectId: projectA }],
          triggers: ["schedule"],
          allowedActions: [{ schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience }],
          allowedToolIds: [],
          allowedAudiences: [audience],
          runtimeCeiling: { maxRuntimeMode: "approval-required" },
          minIntervalMs: 60_000,
          quotaWindowMs: 60_000,
          maxRunsPerWindow: 1,
          maxCostUnitsPerWindow: null,
          maxConcurrency: 1,
          maxDepth: 0,
          maxFanOut: 1,
          allowWebhook: false,
          allowOfflineCatchup: false,
        },
      },
    });
    assert.equal(granted.outcome.kind, "success");
    const at = "2026-11-26T00:00:00.000Z";
    const botOwnedTask = decodeScheduledTask({
      id: "task:bot-owned-native-deny",
      title: "Bot automation",
      prompt: "Inspect status",
      enabled: true,
      schedule: { type: "interval", everyMs: 60_000 },
      projectId: projectA,
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId, model: "local" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
      createdAt: at,
      updatedAt: at,
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
    });
    yield* sql.withTransaction(bindScheduledTaskOwnerInTx(botOwnedTask, roomCaller));
    const denied = yield* authorizeScheduledTask(nativeClient, botOwnedTask, (task) =>
      readScheduledTaskObservation(task).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError((cause) => new ScheduledTaskError({ message: "Lookup failed", cause })),
      ),
    ).pipe(Effect.flip);
    assert.equal(denied.code, "capability_denied");
  }).pipe(Effect.provide(layerAutomationGrants.pipe(Layer.provideMerge(authorizationLayer)))),
);

it.effect(
  "fails closed in requireNativeScheduleThread without services or confirmed native thread",
  () =>
    Effect.gen(function* () {
      const noServices = yield* requireNativeScheduleThread(
        nativeClient,
        nativeThreadId,
        projectA,
      ).pipe(Effect.flip);
      assert.equal(noServices.code, "capability_denied");

      const checked = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const missingRow = yield* requireNativeScheduleThread(
          nativeClient,
          nativeThreadId,
          projectA,
        ).pipe(Effect.flip);
        assert.equal(missingRow.code, "capability_denied");

        yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (
          ${nativeThreadId}, ${projectA}, 'Native', 'pi', 'full-access', 'default',
          '2026-11-26T00:00:00.000Z', '2026-11-26T00:00:00.000Z', '{}'
        )
      `;
        yield* requireNativeScheduleThread(nativeClient, nativeThreadId, projectA);
      }).pipe(Effect.provide(authorizationLayer));
      assert.isUndefined(checked);
    }),
);
