import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  SecretRef,
  ThreadId,
  TurnItemId,
  BindingId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import type { Project } from "@exodus/contracts/workspace";
import type { ScheduledTask, ScheduledTaskUpsertInput } from "@exodus/contracts/legacy-ade";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { makeCallerContext } from "../../../../src/transport/mcp/access/callerContext.ts";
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
          getThreadRecords: () => Effect.succeed(parent),
          dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] } as never),
        },
        callerContext,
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
        secretRequests: {
          savePasted: () => Effect.succeed("/tmp/secret"),
          saveToFile: () => Effect.succeed({ file: "/tmp/secret" }),
          savedRef: () => Effect.succeedNone,
        },
        requireProject: () => Effect.succeed(makeProject(projectDefault)),
        requestKey: (key) => Effect.succeed(key ?? "generated-key"),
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

  it.effect(
    "requestSecret never leaks pasted or saved secret values and closes cards on timeout",
    () =>
      Effect.gen(function* () {
        const parent = activeParentProjection();
        const recordedStatuses: Array<string> = [];
        let secretItemStatus: "pending" | "saved" | "declined" = "pending";
        const pendingTurnItems = yield* Ref.make<OrchestrationV2ThreadProjection["turnItems"]>([]);
        const callerContext = makeCallerContext({
          getThreadRecords: () => Effect.succeed(parent),
          getThreadShell: () => Effect.succeed(null),
          getProjectThreadRecords: () => Effect.succeed(parent),
        });
        const cardOpened = yield* Deferred.make<void>();
        const service = makeScheduledTasks({
          threadManagement: {
            getThreadShell: () => Effect.succeed(null),
            getThreadRecords: () =>
              Ref.get(pendingTurnItems).pipe(
                Effect.map((turnItems) => ({
                  ...parent,
                  turnItems,
                })),
              ),
            dispatch: (command) => {
              if (command.type !== "secret_request.record") {
                return Effect.die("unexpected command");
              }
              recordedStatuses.push(command.secretStatus);
              const item = {
                id: command.turnItemId,
                type: "secret_request" as const,
                secretStatus:
                  secretItemStatus === "pending" ? command.secretStatus : secretItemStatus,
                label: command.label,
                reason: command.reason,
              };
              return Ref.set(pendingTurnItems, [item as never]).pipe(
                Effect.andThen(
                  command.secretStatus === "pending"
                    ? Deferred.succeed(cardOpened, undefined)
                    : Effect.void,
                ),
                Effect.as({ sequence: 1, storedEvents: [] } as never),
              );
            },
          },
          callerContext,
          scheduledTasks: {
            list: () => Effect.succeed({ tasks: [] }),
            upsert: () => Effect.succeed({ task: makeTask() }),
            delete: () =>
              Effect.succeed({ id: ScheduledTaskId.make("scheduled-task:unit-1"), deleted: true }),
          },
          gitDriver: {
            resolveCommit: () => Effect.succeed({ commitSha: "abc123" }),
            resolvePrimaryRemoteName: () => Effect.succeed("origin"),
            resolveDefaultBranchName: () => Effect.succeed("main"),
          },
          serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
          secretRequests: {
            savePasted: () => Effect.succeed("/tmp/pasted-secret"),
            saveToFile: () => Effect.succeed({ file: "/tmp/saved-secret" }),
            savedRef: () => Effect.succeedSome(SecretRef.make("secret-ref:1")),
          },
          requireProject: () => Effect.succeed(makeProject({ instanceId, model: "gpt-5.4" })),
          requestKey: (key) => Effect.succeed(key ?? "generated-key"),
        });

        const pastedReject = yield* service
          .requestSecret(threadScope, {
            label: "API key",
            reason: "Needed for deploy",
            value: "super-secret-raw-value",
            delivery: "secretRef",
          })
          .pipe(Effect.flip);
        assert.equal(pastedReject.code, "invalid_request");

        const pastedResult = yield* service.requestSecret(threadScope, {
          label: "API key",
          reason: "Needed for deploy",
          value: "super-secret-raw-value",
        });
        assert.deepEqual(pastedResult, { status: "saved", file: "/tmp/pasted-secret" });
        assert.notInclude(JSON.stringify(pastedResult), "super-secret-raw-value");

        const timedOutFiber = yield* service
          .requestSecret(threadScope, {
            label: "Token",
            reason: "Authenticate",
            timeoutMs: 1_000,
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(cardOpened);
        yield* TestClock.adjust(Duration.millis(1_000));
        const timedOut = yield* Fiber.join(timedOutFiber);
        assert.equal(timedOut.status, "timed_out");
        assert.deepEqual(recordedStatuses, ["pending", "cancelled"]);

        secretItemStatus = "saved";
        yield* Ref.set(pendingTurnItems, [
          {
            id: TurnItemId.make(
              `turn-item:secret-request:${encodeURIComponent(threadId)}:${encodeURIComponent(`${runId}:saved-key`)}`,
            ),
            type: "secret_request",
            secretStatus: "saved",
          } as never,
        ]);
        const savedRefResult = yield* service.requestSecret(threadScope, {
          label: "Token",
          reason: "Authenticate",
          clientRequestId: "saved-key",
        });
        assert.deepEqual(savedRefResult, {
          status: "saved",
          secretRef: SecretRef.make("secret-ref:1"),
        });
      }),
  );
});
