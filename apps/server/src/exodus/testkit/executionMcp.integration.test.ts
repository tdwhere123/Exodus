// @effect-diagnostics globalFetchInEffect:off - exercise the actual HTTP response and session headers.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
} from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { IssuesToolkit } from "../../mcp/toolkits/issues/tools.ts";
import * as IssuesHandlers from "../../mcp/toolkits/issues/handlers.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProjectCloneTracker from "../../project/ProjectCloneTracker.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as SourceControlRepository from "../../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as GitManager from "../../git/GitManager.ts";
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
