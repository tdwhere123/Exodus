import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import {
  BindingId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import type { Project } from "@exodus/contracts/workspace";
import type { ScheduledTask, ScheduledTaskUpsertInput } from "@exodus/contracts/legacy-ade";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { makeCallerContext } from "../../../../src/transport/mcp/access/callerContext.ts";
import { threadManagementFailure } from "../../../../src/transport/mcp/access/threadAccess.ts";
import type { McpInvocationScope } from "../../../../src/protocol/command/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../../transport/mcp/access/McpToolAccess.testkit.ts";
import { makeScheduledTasks } from "../../../../src/legacy-ade/scheduled-tasks/schedule/scheduledTasks.ts";

const projectId = ProjectId.make("project:sched-unit");
const threadId = ThreadId.make("thread:sched-unit");
const instanceId = ProviderInstanceId.make("pi");
const runId = RunId.make("run:sched-unit");
const now = DateTime.makeUnsafe("2026-10-05T00:00:00.000Z");
const isoNow = "2026-10-05T00:00:00.000Z";

const clientScope: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:sched-unit"),
  requestNamespace: "client:sched-unit",
  thread: undefined,
  client: { sessionId: "client-1", label: "Test client", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const threadScope: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:sched-unit"),
  requestNamespace: "provider-session:sched-unit",
  thread: {
    threadId,
    providerSessionId: "provider-session:sched-unit",
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const makeProject = (defaultModelSelection: Project["defaultModelSelection"]): Project => ({
  id: projectId,
  title: "Scheduled project",
  workspaceRoot: "/repo/sched-unit",
  defaultModelSelection,
  scripts: [],
  createdAt: isoNow,
  updatedAt: isoNow,
  deletedAt: null,
});

const makeTask = (overrides?: Partial<ScheduledTask>): ScheduledTask => ({
  id: ScheduledTaskId.make("scheduled-task:unit-1"),
  title: "Daily check",
  prompt: "Run checks",
  enabled: true,
  schedule: { type: "webhook", signature: null },
  projectId,
  threadId: null,
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId, model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "agent",
  creationSource: "mcp",
  createdAt: "2026-10-05T00:00:00.000Z",
  updatedAt: "2026-10-05T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
  webhook: {
    path: "/hooks/secret",
    url: "https://t3.example/hooks/secret",
    hasSecret: false,
  },
  ...overrides,
});

const activeParentProjection = (): OrchestrationV2ThreadProjection => {
  const base = idleThreadProjection({
    ...liveThreadShell(threadId),
    projectId,
    providerInstanceId: instanceId,
  });
  return {
    ...base,
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-5.4" },
        providerThreadId: null,
        userMessageId: MessageId.make("msg:unit-1"),
        rootNodeId: NodeId.make("node:root"),
        activeAttemptId: null,
        status: "running",
        checkpointId: null,
        contextHandoffId: null,
        requestedAt: now,
        startedAt: now,
        completedAt: null,
      },
    ],
  };
};

describe("scheduledTasks", () => {
  it.effect("blocks protected thread mutations and enforces project/default-model boundaries", () =>
    Effect.gen(function* () {
      let projectDefault: Project["defaultModelSelection"] = null;
      const upserts: Array<ScheduledTaskUpsertInput> = [];
      const parent = activeParentProjection();
      const callerContext = makeCallerContext({
        getThreadRecords: () => Effect.succeed(parent),
        getThreadShell: () => Effect.succeed(null),
        getProjectThreadRecords: () => Effect.succeed(parent),
      });
      const service = makeScheduledTasks({
        threadManagement: {
          getThreadShell: () => Effect.succeed(null),
        },
        callerContext,
        mapThreadManagementError: threadManagementFailure,
        scheduledTasks: {
          list: () => Effect.succeed({ tasks: [] }),
          upsert: (input) => {
            upserts.push(input);
            return Effect.succeed({ task: makeTask() });
          },
          delete: () =>
            Effect.succeed({ id: ScheduledTaskId.make("scheduled-task:unit-1"), deleted: true }),
        },
        gitDriver: {
          resolveCommit: () => Effect.succeed({ commitSha: "abc123" }),
          resolvePrimaryRemoteName: () => Effect.succeed("origin"),
          resolveDefaultBranchName: () => Effect.succeed("main"),
        },
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        requireProject: () => Effect.succeed(makeProject(projectDefault)),
      });

      const protectedScope: McpInvocationScope = {
        ...threadScope,
        thread: {
          ...threadScope.thread!,
          execution: {
            bindingId: BindingId.make("binding:1"),
            bindingGeneration: 1,
            runId,
          },
        },
      };
      const protectedErr = yield* service
        .scheduleTask(protectedScope, {
          prompt: "Check",
          schedule: { type: "interval", everyMs: 60_000 },
        })
        .pipe(Effect.flip);
      assert.equal(protectedErr.code, "capability_denied");

      const bindErr = yield* service
        .scheduleTask(clientScope, {
          projectId,
          bindToCurrentThread: true,
          prompt: "Check",
          schedule: { type: "interval", everyMs: 60_000 },
        })
        .pipe(Effect.flip);
      assert.equal(bindErr.code, "invalid_request");

      const missingDefault = yield* service
        .scheduleTask(clientScope, {
          projectId,
          prompt: "Check",
          schedule: { type: "webhook" },
        })
        .pipe(Effect.flip);
      assert.equal(missingDefault.code, "invalid_request");

      projectDefault = { instanceId, model: "gpt-5.4" };
      const readOnlyClient: McpInvocationScope = {
        ...clientScope,
        client: { sessionId: "ro", label: "RO", access: "read-only" },
      };
      const createdReadOnly = yield* service.scheduleTask(readOnlyClient, {
        projectId,
        prompt: "Check",
        schedule: { type: "webhook" },
      });
      assert.isUndefined(createdReadOnly.webhookUrl);
      assert.equal(upserts[0]?.workspaceStrategy.type, "worktree");
    }),
  );
});
