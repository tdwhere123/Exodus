// @effect-diagnostics globalFetchInEffect:off - exercise the actual HTTP response and session headers.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  CommandId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { GitCommandError } from "@exodus/contracts/workspace";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import * as LegacyTransportHandlers from "../../../src/composition/legacy/legacyTransportHandlers.ts";
import { idleThreadProjection, liveThreadShell } from "../../transport/mcp/access/McpToolAccess.testkit.ts";
import { IssuesToolkit } from "../../../src/transport/mcp/toolkits/workspace/issues/tools.ts";
import * as IssuesHandlers from "../../../src/transport/mcp/toolkits/workspace/issues/handlers.ts";
import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as RuntimeLayer from "../../../src/composition/runtime/runtimeLayer.ts";
import * as ThreadLaunch from "../../../src/execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ThreadSearch from "../../../src/execution/engine/streams/ThreadSearch.ts";
import * as ScheduledTasks from "../../../src/legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.ts";
import * as Scheduler from "../../../src/platform/clock/Scheduler.ts";
import * as ProviderRegistry from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import * as ProjectEnrichment from "../../../src/workspace/project/store/ProjectEnrichmentService.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as ProjectCloneTracker from "../../../src/workspace/project/clone/ProjectCloneTracker.ts";
import * as ManagedProjectFolders from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as SourceControlRepository from "../../../src/workspace/source-control/forge/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as GitManager from "../../../src/workspace/source-control/git/workflows/GitManager.ts";
import * as GitWorkflow from "../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as IssueService from "../../../src/workspace/source-control/issue/IssueService.ts";
import * as ThreadIssueService from "../../../src/execution/engine/threads/ThreadIssueService.ts";
import * as PullRequestService from "../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as PullRequestWatchService from "../../../src/legacy-ade/pull-request-watch/PullRequestWatchService.ts";
import * as PullRequestReviewGuideService from "../../../src/workspace/source-control/pull-request/review/PullRequestReviewGuideService.ts";
import * as SecretRequests from "../../../src/access/secrets/SecretRequests.ts";
import * as RemoteDelegation from "../../../src/host/connection/peer/RemoteDelegation.ts";
import * as PeerForwarding from "../../../src/host/connection/peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../../src/host/connection/peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../src/host/connection/peer/PeerLinks.ts";
import * as DocumentText from "../../../src/content/attachment/DocumentText.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  grantProject,
  mainCaller,
  otherCaller,
  otherThreadId,
  projectA,
  projectB,
  revokeProject,
  seedMainBot,
  seedOtherBot,
  seedWorker,
  threadId,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import { ObservationExecutionAdmission } from "../../../src/automation/delivery/observationExecution.ts";
import { createSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { scheduledTaskSubscriptionId } from "../../../src/automation/delivery/webhookObservation.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
  seedExecutionRun,
} from "./executionHttpTestkit.ts";
import { layer as authorizationLayer } from "../persona/personaRuntime.testkit.ts";

const instanceId = ProviderInstanceId.make("local-pi");
const modelSelection = { instanceId, model: "local/fixture", effort: "high" } as const;
const foreignThreadId = ThreadId.make("thread:granted-other-project");

it.live("rejects ungranted search and stale MCP credentials while the new Run can search", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* grantProject("grant-search");
    let searches = 0;
    const http = yield* makeExecutionHttp(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeCrypto.layer,
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({ ...liveThreadShell(threadId), projectId: projectA }),
            }),
            Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
            Layer.mock(ThreadSearch.ThreadSearch)({
              searchThreads: ({ projectId }) => {
                searches++;
                return Effect.succeed({
                  matches:
                    projectId === projectB
                      ? [
                          {
                            threadId: foreignThreadId,
                            projectId: projectB,
                            title: "Other project data",
                            source: "title" as const,
                          },
                        ]
                      : [
                          {
                            threadId,
                            projectId: projectA,
                            title: "Visible thread",
                            source: "title" as const,
                          },
                          {
                            threadId: otherThreadId,
                            projectId: projectA,
                            title: "Private peer",
                            source: "title" as const,
                          },
                        ],
                });
              },
            }),
          ),
        ),
      ),
    );
    const first = RunId.make("search-first");
    yield* seedExecutionRun({
      runId: first,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection,
      allowedToolIds: ["exodus_thread_search"],
    });
    const { config: firstConfig } = yield* http.issue(first, instanceId);
    const firstSession = yield* initializeMcp(firstConfig);
    const invokeSearch = (
      config: McpProviderSessionConfig,
      sessionId: string,
      projectId: typeof projectA,
    ) =>
      mcpRequest(
        config,
        "tools/call",
        {
          name: "exodus_thread_search",
          arguments: { query: "thread", projectId },
        },
        sessionId,
      );
    const denied = yield* invokeSearch(firstConfig, firstSession, projectB);
    expect(yield* Effect.promise(() => denied.text())).toContain("project_grant_missing");
    expect(searches).toBe(0);

    const closed = RunId.make("search-empty-ceiling");
    yield* seedExecutionRun({
      runId: closed,
      ordinal: 2,
      cwd: "/workspace",
      modelSelection,
      allowedToolIds: [],
    });
    const { config: closedConfig } = yield* http.issue(closed, instanceId);
    const closedSession = yield* initializeMcp(closedConfig);
    const listed = yield* mcpRequest(closedConfig, "tools/list", {}, closedSession);
    expect(yield* Effect.promise(() => listed.text())).toContain('"tools":[]');
    const hidden = yield* invokeSearch(closedConfig, closedSession, projectA);
    expect(yield* Effect.promise(() => hidden.text())).toContain("not found");
    expect(searches).toBe(0);

    const second = RunId.make("search-second");
    yield* seedExecutionRun({
      runId: second,
      ordinal: 3,
      cwd: "/workspace",
      modelSelection,
      allowedToolIds: ["exodus_thread_search"],
    });
    const { config: secondConfig } = yield* http.issue(second, instanceId);
    const secondSession = yield* initializeMcp(secondConfig);
    const listedWithGrant = yield* mcpRequest(secondConfig, "tools/list", {}, secondSession);
    expect(yield* Effect.promise(() => listedWithGrant.text())).toContain("exodus_thread_search");
    expect((yield* invokeSearch(firstConfig, firstSession, projectA)).status).toBe(403);
    expect((yield* invokeSearch(secondConfig, firstSession, projectA)).status).toBe(403);
    const allowed = yield* invokeSearch(secondConfig, secondSession, projectA);
    const payload = yield* Effect.promise(() => allowed.text());
    expect(allowed.status).toBe(200);
    expect(payload).toContain("Visible thread");
    expect(payload).not.toContain("Private peer");
    expect(searches).toBe(1);

    yield* grantProject("grant-other-search", { projectId: projectB });
    const other = yield* invokeSearch(secondConfig, secondSession, projectB);
    expect(yield* Effect.promise(() => other.text())).toContain("Other project data");
    expect(searches).toBe(2);

    yield* revokeProject("revoke-search", { projectId: projectB });
    const events = yield* OrchestrationEventStore;
    const page = yield* events.readExodusEventsPage({
      afterSequence: 0,
      throughSequence: yield* events.latestExodusSequence,
      limit: 20,
    });
    expect(page.map(({ event }) => event.change)).toContainEqual({
      kind: "upsert",
      entity: {
        entity: "binding",
        value: expect.objectContaining({
          bindingId: mainCaller.bindingId,
          projectId: projectA,
          status: "invalidated",
          invalidationReason: "grant_revoked",
        }),
      },
    });
    expect((yield* invokeSearch(secondConfig, secondSession, projectA)).status).toBe(403);
    const barrier = secondConfig.execution!;
    const permit = yield* Effect.promise(() =>
      fetch(barrier.barrierEndpoint, {
        method: "POST",
        headers: { authorization: `Bearer ${barrier.barrierToken}` },
      }),
    );
    expect(permit.status).toBe(403);
    expect(searches).toBe(2);
  }).pipe(Effect.provide(authorizationLayer)),
);

const shellFor = (id: ThreadId) => ({
  ...liveThreadShell(id),
  projectId: id === foreignThreadId ? projectB : projectA,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: modelSelection.model },
});

const layerTargets = Layer.mergeAll(
  NodeCrypto.layer,
  ServerSettings.layerTest(),
  ServerConfig.layerTest(process.cwd(), { prefix: "protected-mcp-targets-" }),
  Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (id) => Effect.succeed(shellFor(id)),
    getThreadRecords: (id) => Effect.succeed(idleThreadProjection(shellFor(id))),
  }),
  Layer.mock(Orchestrator.OrchestratorV2)({ getThreadShell: (id) => Effect.succeed(shellFor(id)) }),
  Layer.mock(ProviderRegistry.ProviderRegistry)({}),
  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
  Layer.mock(ThreadLaunch.ThreadLaunchService)({
    isNonGitProject: () => Effect.succeed(false),
  }),
  Layer.mock(ThreadSearch.ThreadSearch)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/fixture",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(SourceControlRepository.SourceControlRepositoryService)({}),
  Layer.mock(GitVcsDriver.GitVcsDriver)({
    resolvePrimaryRemoteName: () =>
      Effect.fail(
        new GitCommandError({
          operation: "remote",
          command: "git",
          cwd: "/fixture",
          detail: "no remote",
        }),
      ),
    resolveCommit: () => Effect.succeed({ commitSha: "0000000000000000000000000000000000000000" }),
  }),
  Layer.mock(GitManager.GitManager)({}),
  Layer.mock(IssueService.IssueService)({}),
  Layer.mock(ThreadIssueService.ThreadIssueService)({}),
  Layer.mock(PullRequestService.PullRequestService)({}),
  Layer.mock(PullRequestWatchService.PullRequestWatchService)({}),
  Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
  Layer.mock(PeerForwarding.PeerForwarding)({}),
  Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
  Layer.mock(PeerLinks.PeerLinks)({}),
  Layer.mock(DocumentText.DocumentText)({}),
).pipe(Layer.provideMerge(NodeServices.layer));

const invoke = (config: McpProviderSessionConfig, sessionId: string, name: string, args: object) =>
  mcpRequest(config, "tools/call", { name, arguments: args }, sessionId).pipe(
    Effect.flatMap((response) => Effect.promise(() => response.text())),
  );

const layerProjectServices = RuntimeLayer.layerProjectService.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({
        getAvailable: () =>
          Effect.succeed({
            repositoryIdentity: null,
            repositoryIdentityResolved: false,
            faviconPath: null,
          }),
        invalidate: () => Effect.void,
      }),
      Layer.mock(WorkspacePaths.WorkspacePaths)({
        normalizeWorkspaceRoot: (root) => Effect.succeed(root),
      }),
    ),
  ),
);

it.live(
  "limits Bot schedule management and manual firing to the owner and requires Automation approval to start work",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* seedWorker();
      yield* grantProject("grant-bound-schedule");
      yield* grantProject("grant-peer-schedule", { botId: otherCaller.botId });
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-11-26T00:00:00.000Z";
      for (const caller of [mainCaller, otherCaller]) {
        yield* sql`
          INSERT INTO exodus_current_bindings (
            binding_id, conversation_id, bot_id, binding_kind, version, updated_at
          ) VALUES (${caller.bindingId}, ${caller.conversationId}, ${caller.botId}, 'bot_main', 1, ${now})
        `;
      }
      const nativeId = ThreadId.make("thread:native-schedule");
      const noWorkerAdmission = Layer.succeed(ObservationExecutionAdmission, {
        work: {
          startWorker: () =>
            Effect.die("A schedule without Automation approval must not start work"),
        },
      });
      const threadLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed(shellFor(id)),
        getThreadRecords: (id) => Effect.succeed(idleThreadProjection(shellFor(id))),
      });
      const services = yield* Layer.build(
        Layer.merge(
          ScheduledTasks.layer.pipe(
            Layer.provide(Layer.mergeAll(Scheduler.layer, threadLayer, noWorkerAdmission)),
          ),
          layerProjectServices,
        ).pipe(Layer.provide(layerTargets)),
      );
      const tasks = Context.get(services, ScheduledTasks.ScheduledTaskService);
      const projects = Context.get(services, ProjectService.ProjectService);
      const fs = yield* FileSystem.FileSystem;
      yield* projects.create({
        projectId: projectA,
        commandId: CommandId.make("create-scheduled-task-project"),
        title: "Scheduled task project",
        workspaceRoot: yield* fs.makeTempDirectoryScoped(),
      });
      const http = yield* makeExecutionHttp(
        Layer.merge(McpHttpServer.layerOrchestratorToolkit, McpHttpServer.layerThreadToolkit).pipe(
          Layer.provide(LegacyTransportHandlers.layerLegacyMcpExtensions),
          Layer.provide(Layer.mergeAll(layerTargets, threadLayer, Layer.succeedContext(services))),
        ),
      );
      const runId = RunId.make("protected-scheduler-run");
      const allowedToolIds = [
        "schedule_task",
        "list_scheduled_tasks",
        "delete_scheduled_task",
        "run_scheduled_task_now",
      ].map((name) => `mcp__exodus__${name}`);
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection,
        allowedToolIds,
      });
      const { config } = yield* http.issue(runId, instanceId);
      const session = yield* initializeMcp(config);
      const schedule = { type: "interval", everyMs: 60_000 } as const;
      const save = (title: string, target: ThreadId, owner?: typeof mainCaller) =>
        tasks.upsert(
          {
            title,
            prompt: title,
            projectId: shellFor(target).projectId,
            threadId: owner === undefined ? target : null,
            enabled: false,
            schedule,
            workspaceStrategy: { type: "root" },
            modelSelection: shellFor(target).modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
          },
          undefined,
          owner,
        );
      const { task: native } = yield* save("User-private schedule", nativeId);
      yield* createSubscriptionInTx({
        subscriptionId: scheduledTaskSubscriptionId(native),
        ownerKind: "user_private",
        ownerId: "user",
        sourceKind: "schedule",
        targetKey: native.id,
        credentialScopeKey: native.id,
        filterDigest: "interval",
        projectId: null,
        exclusiveBotId: null,
        schedule,
        nextDueAt: null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      const { task: peer } = yield* save("Other Bot schedule", otherThreadId, otherCaller);
      const { task: ungranted } = yield* save("Ungrantable schedule", foreignThreadId);
      const created = yield* invoke(config, session, "schedule_task", {
        title: "Own schedule",
        prompt: "Inspect the schedule",
        schedule,
        enabled: false,
      });
      expect(created).toContain("Own schedule");
      const { tasks: saved } = yield* tasks.list();
      const task = saved.find(({ title }) => title === "Own schedule");
      expect(task).toBeDefined();
      if (task === undefined) return yield* Effect.die("Scheduled MCP fixture was not created.");
      expect(task.threadId).toBeNull();
      expect(yield* tasks.readObservation?.(task) ?? Effect.undefined).toMatchObject({
        rules: [{ executorKind: "bot_worker", status: "awaiting_approval", grantId: null }],
      });
      const list = yield* invoke(config, session, "list_scheduled_tasks", { projectId: projectA });
      expect(list).toContain(task.title);
      expect(list).not.toContain(native.title);
      expect(list).not.toContain(peer.title);
      expect(
        yield* invoke(config, session, "list_scheduled_tasks", { projectId: projectB }),
      ).toContain("project_grant_missing");
      expect(
        yield* invoke(config, session, "schedule_task", {
          scheduledTaskId: task.id,
          title: "Updated schedule",
        }),
      ).toContain("Updated schedule");
      // Unapproved Bot schedules remain awaiting human Automation approval and cannot be fired early.
      expect(
        yield* invoke(config, session, "run_scheduled_task_now", { taskId: task.id }),
      ).toContain("capability_denied");
      for (const target of [native, peer, ungranted]) {
        expect(
          yield* invoke(config, session, "list_scheduled_tasks", { scheduledTaskId: target.id }),
        ).toContain("capability_denied");
        expect(
          yield* invoke(config, session, "schedule_task", {
            scheduledTaskId: target.id,
            enabled: true,
          }),
        ).toContain("capability_denied");
        expect(
          yield* invoke(config, session, "delete_scheduled_task", { scheduledTaskId: target.id }),
        ).toContain("capability_denied");
        expect(
          yield* invoke(config, session, "run_scheduled_task_now", { taskId: target.id }),
        ).toContain("capability_denied");
      }
      const workerRunId = RunId.make("worker-scheduler-run");
      yield* seedExecutionRun({
        runId: workerRunId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection,
        allowedToolIds,
        caller: workerCaller,
      });
      const worker = yield* http.issue(workerRunId, instanceId, workerCaller);
      const workerSession = yield* initializeMcp(worker.config);
      for (const [name, args] of [
        ["schedule_task", { scheduledTaskId: task.id, enabled: true }],
        ["delete_scheduled_task", { scheduledTaskId: task.id }],
        ["run_scheduled_task_now", { taskId: task.id }],
      ] as const) {
        expect(yield* invoke(worker.config, workerSession, name, args)).toContain(
          "capability_denied",
        );
      }
      yield* revokeProject("revoke-bound-schedule");
      const revokedResponse = yield* mcpRequest(
        config,
        "tools/call",
        { name: "run_scheduled_task_now", arguments: { taskId: task.id } },
        session,
      );
      expect(revokedResponse.status).toBe(403);
      expect(
        yield* sql`
        SELECT channel FROM exodus_observation_deliveries
        WHERE subscription_id = ${scheduledTaskSubscriptionId(task)} AND channel <> 'notification_view'
      `,
      ).toEqual([]);
    }).pipe(
      Effect.provide(Layer.mergeAll(authorizationLayer, NodeServices.layer, NodeCrypto.layer)),
    ),
);

it.live(
  "refuses protected scratch launch before creating a directory or registering a project",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("grant-caller-only");
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const scratch = ManagedProjectFolders.scratchFolderRoot(config.baseDir, path);
      const before = yield* sql`SELECT project_id FROM projection_projects`;
      expect(yield* fs.exists(scratch)).toBe(false);
      const scratchServices = ManagedProjectFolders.layer.pipe(
        Layer.provide(layerProjectServices),
        Layer.provide(
          Layer.mock(GitWorkflow.GitWorkflowService)({
            repositoryRoot: () => Effect.succeed(null),
          }),
        ),
      );
      const http = yield* makeExecutionHttp(
        McpHttpServer.layerProjectRegistration.pipe(Layer.provide(scratchServices)),
      );
      const runId = RunId.make("protected-scratch-launch");
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection,
        allowedToolIds: ["mcp__exodus__exodus_thread_launch"],
      });
      const { config: sessionConfig } = yield* http.issue(runId, instanceId);
      const session = yield* initializeMcp(sessionConfig);
      expect(
        yield* invoke(sessionConfig, session, "exodus_thread_launch", {
          scratch: true,
          title: "Scratch probe",
        }),
      ).toContain("capability_denied");
      expect(yield* fs.exists(scratch)).toBe(false);
      expect(yield* sql`SELECT project_id FROM projection_projects`).toEqual(before);
    }).pipe(Effect.provide(Layer.merge(authorizationLayer, layerTargets))),
);

it.live(
  "reads only authorized fork ancestry and binds access to the ancestor's project grant",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("grant-fork-destination");
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sourceId = foreignThreadId;
      const forkId = ThreadId.make("thread:readable-fork");
      const sourceRunId = RunId.make("inherited-run");
      const parentThread = idleThreadProjection(shellFor(sourceId)).thread;
      const fork = {
        ...idleThreadProjection(shellFor(forkId)).thread,
        lineage: {
          rootThreadId: sourceId,
          parentThreadId: sourceId,
          relationshipToParent: "fork" as const,
        },
        forkedFrom: { type: "run" as const, threadId: sourceId, runId: sourceRunId },
      };
      const now = parentThread.createdAt;
      for (const thread of [parentThread, fork, idleThreadProjection(shellFor(threadId)).thread]) {
        yield* store.apply({
          id: EventId.make(`created:${thread.id}`),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        });
      }
      const sourceMessageId = MessageId.make("inherited-message");
      const addRun = (id: ThreadId, runId: RunId) =>
        store.apply({
          id: EventId.make(`created:${runId}`),
          type: "run.created",
          threadId: id,
          runId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId: id,
            ordinal: 1,
            modelSelection: parentThread.modelSelection,
            providerInstanceId: instanceId,
            providerThreadId: null,
            userMessageId: sourceMessageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        });
      yield* addRun(sourceId, sourceRunId);
      const addItem = (
        owner: ThreadId,
        runId: RunId | null,
        item: "assistant_message" | "system_notice",
        name: string,
        ordinal: number,
      ) =>
        store.apply({
          id: EventId.make(`created:${name}`),
          type: "turn-item.updated",
          threadId: owner,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(name),
            threadId: owner,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            ...(item === "assistant_message"
              ? { type: item, messageId: MessageId.make(name), text: name, streaming: false }
              : { type: item, message: name }),
          },
        });
      yield* addItem(sourceId, sourceRunId, "assistant_message", "inherited-answer", 1);
      yield* addItem(sourceId, sourceRunId, "system_notice", "inherited-activity", 2);
      yield* addItem(forkId, null, "assistant_message", "local-answer", 1);
      const registrations = McpHttpServer.layerOrchestratorToolkit.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerTargets,
            Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (id, options) => store.getThreadShell(id, options).pipe(Effect.orDie),
              findThreadLineage: (id) =>
                store
                  .findThreadLineage(id)
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new Orchestrator.OrchestratorProjectionError({ threadId: id, cause }),
                    ),
                  ),
              listProjectThreads: ({ projectId }) =>
                store.listActiveThreads(projectId).pipe(Effect.orDie),
              getShellSnapshot: (options) => store.getShellSnapshot(options).pipe(Effect.orDie),
              getThreadRecords: (id, fields, filter) =>
                store.getThreadRecords(id, fields, filter).pipe(Effect.orDie),
              getProjectThreadRecords: ({ threadId }, fields, filter) =>
                store.getThreadRecords(threadId, fields, filter).pipe(Effect.orDie),
              getRunCount: (id) => store.getRunCount(id).pipe(Effect.orDie),
              getTimelinePage: (id, options) =>
                store.getTimelinePage(id, options).pipe(Effect.orDie),
            }),
          ),
        ),
      );
      const http = yield* makeExecutionHttp(registrations);
      const runId = RunId.make("fork-reader-run");
      // Caller admission only uses the real Run and snapshot identity.
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection,
        allowedToolIds: ["mcp__exodus__exodus_thread_read", "mcp__exodus__exodus_thread_list"],
      });
      const { config } = yield* http.issue(runId, instanceId);
      const session = yield* initializeMcp(config);
      const read = invoke(config, session, "exodus_thread_read", {
        threadId: forkId,
        view: "activity",
      });
      const list = invoke(config, session, "exodus_thread_list", {});
      const sql = yield* SqlClient.SqlClient;
      // Reading the denied ancestor's message index would fail on this payload.
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = 'invalid-json'
        WHERE thread_id = ${sourceId} AND turn_item_id = 'inherited-answer'`;
      const hiddenList = yield* list;
      expect(hiddenList).not.toContain(sourceId);
      expect(JSON.parse(hiddenList).result.structuredContent.threads).toContainEqual(
        expect.objectContaining({ threadId: forkId, parentThreadId: null, itemCount: 1 }),
      );
      const hidden = yield* read;
      expect(hidden).toContain("local-answer");
      expect(hidden).not.toContain(sourceId);
      expect(hidden).not.toContain(sourceRunId);
      expect(hidden).not.toContain("inherited-answer");
      expect(hidden).not.toContain("inherited-activity");
      expect(JSON.parse(hidden).result.structuredContent).toMatchObject({
        thread: { parentThreadId: null, itemCount: 1 },
        items: [{ position: 0, sourceThreadId: forkId }],
        hasMore: false,
        earlierPosition: null,
      });
      const [original] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${sourceId}
      `;
      expect(original).toBeDefined();
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = 'invalid-json'
        WHERE thread_id = ${sourceId}`;
      const unreadable = yield* read;
      expect(unreadable).toContain("The operation could not be completed.");
      expect(unreadable).not.toContain(sourceId);
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = ${original!.payload_json}
        WHERE thread_id = ${sourceId}`;
      const olderId = ThreadId.make("thread:authorized-older-ancestor");
      const olderRun = RunId.make("authorized-older-run");
      yield* store.apply({
        id: EventId.make("created:authorized-older-thread"),
        type: "thread.created",
        threadId: olderId,
        occurredAt: now,
        payload: idleThreadProjection(shellFor(olderId)).thread,
      });
      yield* addRun(olderId, olderRun);
      yield* addItem(olderId, olderRun, "assistant_message", "authorized-older-answer", 1);
      yield* store.apply({
        id: EventId.make("made-intermediate-fork"),
        type: "thread.metadata-updated",
        threadId: sourceId,
        occurredAt: now,
        payload: {
          ...parentThread,
          lineage: { rootThreadId: olderId, parentThreadId: olderId, relationshipToParent: "fork" },
          forkedFrom: { type: "run", threadId: olderId, runId: olderRun },
        },
      });
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_remove(payload_json, '$.modelSelection')
        WHERE thread_id = ${sourceId}`;
      const throughDenied = yield* read;
      expect(throughDenied).toContain("authorized-older-answer");
      expect(throughDenied).not.toContain(sourceId);
      expect(throughDenied).not.toContain(sourceRunId);
      expect(JSON.parse(throughDenied).result.structuredContent).toMatchObject({
        thread: { parentThreadId: null, itemCount: 2 },
        items: [{ sourceThreadId: olderId }, { sourceThreadId: forkId }],
      });
      yield* store.apply({
        id: EventId.make("restored-intermediate-projection"),
        type: "thread.metadata-updated",
        threadId: sourceId,
        occurredAt: now,
        payload: {
          ...parentThread,
          lineage: { rootThreadId: olderId, parentThreadId: olderId, relationshipToParent: "fork" },
          forkedFrom: { type: "run", threadId: olderId, runId: olderRun },
        },
      });
      yield* addItem(sourceId, sourceRunId, "assistant_message", "inherited-answer", 1);
      yield* grantProject("grant-fork-ancestor", { projectId: projectB });
      expect(JSON.parse(yield* list).result.structuredContent.threads).toContainEqual(
        expect.objectContaining({ threadId: forkId, parentThreadId: sourceId, itemCount: 6 }),
      );
      expect(
        yield* sql`SELECT 1 FROM exodus_binding_source_dependencies
        WHERE binding_id = ${mainCaller.bindingId} AND project_id = ${projectB}`,
      ).toHaveLength(1);
      const visible = yield* read;
      expect(visible).toContain("inherited-answer");
      expect(visible).toContain("inherited-activity");
      expect(visible).toContain(sourceId);
      yield* revokeProject("revoke-fork-ancestor", { projectId: projectB });
      expect(
        yield* sql`SELECT status, invalidation_reason FROM exodus_execution_bindings WHERE binding_id = ${mainCaller.bindingId}`,
      ).toEqual([{ status: "invalidated", invalidation_reason: "grant_revoked" }]);
    }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(authorizationLayer)))),
);

it.live("applies project grants to issue, pull request and project MCP tools", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("grant-forge-tools");
    const registrations = Layer.mergeAll(
      McpHttpServer.layerProjectRegistration,
      McpHttpServer.layerPullRequestsToolkit,
      McpHttpServer.toolkitRegistration(IssuesToolkit, IssuesHandlers.layer),
    ).pipe(Layer.provide(layerTargets));
    const http = yield* makeExecutionHttp(registrations);
    const runId = RunId.make("project-and-forge-tools");
    const cases = [
      ["list_issues", { projectId: projectB }, "project_grant_missing"],
      ["list_thread_pull_requests", { threadId: foreignThreadId }, "project_grant_missing"],
      ["exodus_project_read", { projectId: projectB }, "project_grant_missing"],
      ["exodus_project_create", { title: "Protected create" }, "cannot create or clone a project"],
      [
        "exodus_project_clone",
        { remoteUrl: "https://example.test/fixture.git", destinationPath: "/fixture" },
        "cannot create or clone a project",
      ],
    ] as const;
    yield* seedExecutionRun({
      runId,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection,
      allowedToolIds: cases.map(([name]) => `mcp__exodus__${name}`),
    });
    const { config } = yield* http.issue(runId, instanceId);
    const session = yield* initializeMcp(config);
    for (const [name, args, reason] of cases) {
      expect(yield* invoke(config, session, name, args)).toContain(reason);
    }
  }).pipe(Effect.provide(authorizationLayer)),
);
