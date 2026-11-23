import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderAdapters from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Launch from "../orchestration-v2/ThreadLaunchService.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Secrets from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as Mcp from "./OrchestratorMcpService.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";

const projectId = ProjectId.make("project");

const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  Sqlite.layerMemory,
  ServerSettings.layerTest(),
  ManagedPolicy.layerTest(),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(Projects.ProjectService)({}),
  Layer.mock(Providers.ProviderRegistry)({}),
  Layer.mock(ProviderAdapters.ProviderAdapterRegistryV2)({}),
  Layer.mock(Threads.ThreadManagementService)({}),
  Layer.mock(Launch.ThreadLaunchService)({}),
  Layer.mock(Git.GitVcsDriver)({}),
  Layer.mock(Secrets.SecretRequests)({}),
  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
  Layer.mock(Scheduler.Scheduler)({ register: () => Effect.void }),
);

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("schedule-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const fixture = Effect.gen(function* () {
  const schedules = yield* Schedules.ScheduledTaskService;
  const { task } = yield* schedules.upsert({
    title: "Scheduled review",
    prompt: "Review",
    projectId,
    schedule: { type: "interval", everyMs: 60_000 },
    enabled: true,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  return { schedules, id: task.id };
});

const layer = Schedules.layer.pipe(Layer.provideMerge(dependencies));

it.effect("an MCP edit cannot recreate a concurrently deleted schedule", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const editing = {
      ...schedules,
      list: () => schedules.list().pipe(Effect.tap(() => schedules.delete({ id }))),
    };
    const result = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((mcp) =>
        mcp.updateScheduledTask(client, { scheduledTaskId: id, enabled: false }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, editing),
      Effect.result,
    );
    expect((yield* schedules.list()).tasks).toEqual([]);
    expect(result._tag).toBe("Failure");
  }).pipe(Effect.provide(layer)),
);

it.effect.each(["edit", "delete"] as const)(
  "a native thread cannot %s a schedule after its destination changes",
  (operation) =>
    Effect.gen(function* () {
      const { schedules, id } = yield* fixture;
      const moved = ProjectId.make("project:moved");
      const moving = {
        ...schedules,
        list: () =>
          schedules
            .list()
            .pipe(
              Effect.tap(({ tasks }) =>
                tasks[0] === undefined
                  ? Effect.void
                  : schedules.upsert({ ...tasks[0], projectId: moved }).pipe(Effect.asVoid),
              ),
            ),
      };
      const threadId = ThreadId.make("thread:native-schedule-editor");
      const shell = { ...liveThreadShell(threadId), projectId };
      const scope = {
        ...client,
        client: undefined,
        thread: {
          threadId,
          providerInstanceId: shell.providerInstanceId,
          providerSessionId: "session",
        },
      };
      const result = yield* Mcp.OrchestratorMcpService.pipe(
        Effect.flatMap((mcp) =>
          operation === "edit"
            ? mcp
                .updateScheduledTask(scope, { scheduledTaskId: id, prompt: "Stale prompt" })
                .pipe(Effect.asVoid)
            : mcp.deleteScheduledTask(scope, { scheduledTaskId: id }).pipe(Effect.asVoid),
        ),
        Effect.provide(Mcp.layer),
        Effect.provideService(Schedules.ScheduledTaskService, moving),
        Effect.provide(
          Layer.mock(Threads.ThreadManagementService)({
            getThreadRecords: () => Effect.succeed(idleThreadProjection(shell)),
          }),
        ),
        Effect.flip,
      );
      expect(result.code).toBe("orchestration_error");
      expect((yield* schedules.list()).tasks).toMatchObject([
        { id, projectId: moved, prompt: "Review" },
      ]);
    }).pipe(Effect.provide(layer)),
);
