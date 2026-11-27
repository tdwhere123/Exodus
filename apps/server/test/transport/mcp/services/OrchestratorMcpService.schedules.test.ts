import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  BindingId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderAdapters from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as Launch from "../../../../src/execution/engine/threads/ThreadLaunchService.ts";
import * as Threads from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as RemoteDelegation from "../../../../src/host/connection/peer/RemoteDelegation.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import * as ManagedProjectFolders from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as Projects from "../../../../src/workspace/project/store/ProjectService.ts";
import * as Providers from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as Schedules from "../../../../src/legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.ts";
import * as ScheduledTasksTestkit from "../../../legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.testkit.ts";
import * as Scheduler from "../../../../src/platform/clock/Scheduler.ts";
import * as Secrets from "../../../../src/access/secrets/SecretRequests.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as Git from "../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import type { McpInvocationScope } from "../../../../src/protocol/command/McpInvocationContext.ts";
import * as LegacyTransportHandlers from "../../../../src/composition/legacy/legacyTransportHandlers.ts";
import * as Mcp from "../../../../src/transport/mcp/services/OrchestratorMcpService.ts";
import { idleThreadProjection, liveThreadShell } from "../access/McpToolAccess.testkit.ts";

const projectId = ProjectId.make("project");

const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  Sqlite.layerMemory,
  ServerSettings.layerTest(),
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

const layerOrchestratorMcp = Mcp.layer.pipe(
  Layer.provide(LegacyTransportHandlers.layerOrchestratorScheduledTaskMcpExtension),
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

const layer = ScheduledTasksTestkit.layer.pipe(Layer.provideMerge(dependencies));

it.effect("refuses protected schedule writes before loading the caller or task", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const before = yield* schedules.list();
    const scope: McpInvocationScope = {
      ...client,
      client: undefined,
      thread: {
        threadId: ThreadId.make("protected-scheduler"),
        providerSessionId: "protected-session",
        providerInstanceId: ProviderInstanceId.make("pi"),
        execution: {
          bindingId: BindingId.make("protected-schedule-binding"),
          bindingGeneration: 1,
          runId: RunId.make("protected-schedule-run"),
        },
      },
    };
    yield* Effect.gen(function* () {
      const mcp = yield* Mcp.OrchestratorMcpService;
      for (const write of [
        mcp
          .scheduleTask(scope, {
            prompt: "Check in",
            schedule: { type: "interval", everyMs: 60_000 },
          })
          .pipe(Effect.asVoid),
        mcp.updateScheduledTask(scope, { scheduledTaskId: id, enabled: false }).pipe(Effect.asVoid),
        mcp.deleteScheduledTask(scope, { scheduledTaskId: id }).pipe(Effect.asVoid),
      ]) {
        expect((yield* write.pipe(Effect.flip)).code).toBe("capability_denied");
      }
    }).pipe(Effect.provide(layerOrchestratorMcp));
    expect(yield* schedules.list()).toEqual(before);
  }).pipe(Effect.provide(layer)),
);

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
      Effect.provide(layerOrchestratorMcp),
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
        Effect.provide(layerOrchestratorMcp),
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
