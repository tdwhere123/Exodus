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
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  type ScheduledTask,
} from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { IssuesToolkit } from "../../mcp/toolkits/issues/tools.ts";
import * as IssuesHandlers from "../../mcp/toolkits/issues/handlers.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProjectEnrichment from "../../project/ProjectEnrichmentService.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import * as ProjectCloneTracker from "../../project/ProjectCloneTracker.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as SourceControlRepository from "../../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as GitManager from "../../git/GitManager.ts";
import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import * as IssueService from "../../issue/IssueService.ts";
import * as ThreadIssueService from "../../orchestration-v2/ThreadIssueService.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import * as PullRequestWatchService from "../../pullRequest/PullRequestWatchService.ts";
import * as PullRequestReviewGuideService from "../../pullRequest/PullRequestReviewGuideService.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../../peer/RemoteDelegation.ts";
import * as PeerForwarding from "../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { OrchestrationEventStore } from "../../persistence/OrchestrationEventStore.ts";
import {
  grantProject,
  layer as authorizationLayer,
  mainCaller,
  otherThreadId,
  projectA,
  projectB,
  revokeProject,
  seedMainBot,
  seedOtherBot,
  threadId,
} from "../authorization/Authorization.testkit.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
  seedExecutionRun,
} from "./executionHttpTestkit.ts";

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
      allowedToolIds: ["t3_thread_search"],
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
          name: "t3_thread_search",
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
      allowedToolIds: ["t3_thread_search"],
    });
    const { config: secondConfig } = yield* http.issue(second, instanceId);
    const secondSession = yield* initializeMcp(secondConfig);
    const listedWithGrant = yield* mcpRequest(secondConfig, "tools/list", {}, secondSession);
    expect(yield* Effect.promise(() => listedWithGrant.text())).toContain("t3_thread_search");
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
  Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
  Layer.mock(ThreadSearch.ThreadSearch)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/fixture" }),
  Layer.mock(SourceControlRepository.SourceControlRepositoryService)({}),
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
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
  "refuses unbound protected schedules and stops a bound schedule after grant revocation",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("grant-bound-schedule");
      let sends = 0;
      const threadLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed(shellFor(id)),
        getThreadRecords: (id) => Effect.succeed(idleThreadProjection(shellFor(id))),
        sendToThread: () =>
          Effect.sync(() => {
            sends++;
            return {} as never;
          }),
      });
      const services = yield* Layer.build(
        Layer.merge(
          ScheduledTasks.layer.pipe(
            Layer.provide(Layer.mergeAll(ManagedPolicy.layerTest(), Scheduler.layer, threadLayer)),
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
        McpHttpServer.layerOrchestratorToolkit.pipe(
          Layer.provide(Layer.mergeAll(layerTargets, threadLayer, Layer.succeedContext(services))),
        ),
      );
      const runId = RunId.make("protected-scheduler-run");
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection,
        allowedToolIds: ["mcp__t3-code__schedule_task"],
      });
      const { config } = yield* http.issue(runId, instanceId);
      const session = yield* initializeMcp(config);
      const schedule = { prompt: "Check in", schedule: { type: "interval", everyMs: 60_000 } };
      const unbound = yield* invoke(config, session, "schedule_task", {
        ...schedule,
        bindToCurrentThread: false,
      });
      expect(unbound).toContain("capability_denied");
      expect((yield* tasks.list()).tasks).toEqual([]);
      expect(yield* invoke(config, session, "schedule_task", schedule)).toContain("Check in");
      const [task] = (yield* tasks.list()).tasks;
      if (task === undefined) return yield* Effect.die("Expected a saved bound schedule");
      expect(task.threadId).toBe(threadId);
      expect(
        yield* invoke(config, session, "schedule_task", {
          scheduledTaskId: task.id,
          bindToCurrentThread: false,
        }),
      ).toContain("capability_denied");
      yield* revokeProject("revoke-bound-schedule");
      const result = yield* tasks.runNow({ id: task.id });
      expect(result.threadId).toBeNull();
      expect(result.task).toMatchObject({
        lastRunStatus: "failed",
        lastRunError: expect.stringContaining("binding_invalidated"),
      });
      expect(sends).toBe(0);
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
        allowedToolIds: ["mcp__t3-code__t3_thread_launch"],
      });
      const { config: sessionConfig } = yield* http.issue(runId, instanceId);
      const session = yield* initializeMcp(sessionConfig);
      expect(
        yield* invoke(sessionConfig, session, "t3_thread_launch", {
          scratch: true,
          title: "Scratch probe",
        }),
      ).toContain("capability_denied");
      expect(yield* fs.exists(scratch)).toBe(false);
      expect(yield* sql`SELECT project_id FROM projection_projects`).toEqual(before);
    }).pipe(Effect.provide(Layer.merge(layerTargets, authorizationLayer))),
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
      yield* store.apply({
        id: EventId.make("created:inherited-run"),
        type: "run.created",
        threadId: sourceId,
        runId: sourceRunId,
        occurredAt: now,
        payload: {
          id: sourceRunId,
          threadId: sourceId,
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
              getThreadShell: (id) => store.getThreadShell(id).pipe(Effect.orDie),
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
        allowedToolIds: ["mcp__t3-code__t3_thread_read"],
      });
      const { config } = yield* http.issue(runId, instanceId);
      const session = yield* initializeMcp(config);
      const read = invoke(config, session, "t3_thread_read", {
        threadId: forkId,
        view: "activity",
      });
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
      yield* grantProject("grant-fork-ancestor", { projectId: projectB });
      const visible = yield* read;
      expect(visible).toContain("inherited-answer");
      expect(visible).toContain("inherited-activity");
      expect(visible).toContain(sourceId);
      yield* revokeProject("revoke-fork-ancestor", { projectId: projectB });
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql`SELECT status, invalidation_reason FROM exodus_execution_bindings WHERE binding_id = ${mainCaller.bindingId}`,
      ).toEqual([{ status: "invalidated", invalidation_reason: "grant_revoked" }]);
    }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(authorizationLayer)))),
);

it.live("checks project grants and thread privacy before listing or mutating scheduled tasks", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* grantProject("grant-scheduled-tasks");
    const time = "2026-11-20T00:00:00.000Z";
    const own: ScheduledTask = {
      id: ScheduledTaskId.make("own-task"),
      title: "Own task",
      prompt: "Own scheduled work",
      projectId: projectA,
      threadId,
      enabled: true,
      schedule: { type: "interval", everyMs: 60_000 },
      workspaceStrategy: { type: "root" },
      modelSelection: shellFor(threadId).modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
      createdAt: time,
      updatedAt: time,
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
    };
    const privateTask: ScheduledTask = {
      ...own,
      id: ScheduledTaskId.make("peer-task"),
      title: "Peer's private schedule",
      threadId: otherThreadId,
    };
    const otherProject: ScheduledTask = {
      ...own,
      id: ScheduledTaskId.make("other-project-task"),
      projectId: projectB,
      threadId: foreignThreadId,
    };
    const tasks = [own, privateTask, otherProject];
    const registrations = Layer.merge(
      McpHttpServer.layerThreadToolkit,
      McpHttpServer.layerOrchestratorToolkit,
    ).pipe(
      Layer.provide(
        Layer.merge(
          layerTargets,
          Layer.mock(ScheduledTasks.ScheduledTaskService)({
            list: () => Effect.succeed({ tasks }),
          }),
        ),
      ),
    );
    const http = yield* makeExecutionHttp(registrations);
    const runId = RunId.make("scheduled-tools");
    yield* seedExecutionRun({
      runId,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection,
      allowedToolIds: [
        "list_scheduled_tasks",
        "schedule_task",
        "delete_scheduled_task",
        "run_scheduled_task_now",
      ].map((name) => `mcp__t3-code__${name}`),
    });
    const { config } = yield* http.issue(runId, instanceId);
    const session = yield* initializeMcp(config);
    const list = yield* invoke(config, session, "list_scheduled_tasks", { projectId: projectA });
    expect(list).toContain("Own scheduled work");
    expect(list).not.toContain("Peer's private schedule");
    expect(
      yield* invoke(config, session, "list_scheduled_tasks", { projectId: projectB }),
    ).toContain("project_grant_missing");
    for (const [target, reason] of [
      [privateTask, "cross_conversation_denied"],
      [otherProject, "project_grant_missing"],
    ] as const) {
      expect(
        yield* invoke(config, session, "schedule_task", {
          scheduledTaskId: target.id,
          enabled: false,
        }),
      ).toContain(reason);
      expect(
        yield* invoke(config, session, "delete_scheduled_task", { scheduledTaskId: target.id }),
      ).toContain(reason);
      expect(
        yield* invoke(config, session, "run_scheduled_task_now", { taskId: target.id }),
      ).toContain(reason);
    }
  }).pipe(Effect.provide(authorizationLayer)),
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
      ["t3_project_read", { projectId: projectB }, "project_grant_missing"],
      ["t3_project_create", { title: "Protected create" }, "cannot create or clone a project"],
      [
        "t3_project_clone",
        { remoteUrl: "https://example.test/fixture.git", destinationPath: "/fixture" },
        "cannot create or clone a project",
      ],
    ] as const;
    yield* seedExecutionRun({
      runId,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection,
      allowedToolIds: cases.map(([name]) => `mcp__t3-code__${name}`),
    });
    const { config } = yield* http.issue(runId, instanceId);
    const session = yield* initializeMcp(config);
    for (const [name, args, reason] of cases) {
      expect(yield* invoke(config, session, name, args)).toContain(reason);
    }
  }).pipe(Effect.provide(authorizationLayer)),
);
