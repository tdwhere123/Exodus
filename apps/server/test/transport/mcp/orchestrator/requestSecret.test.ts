import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  SecretRef,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { makeCallerContext } from "../../../../src/transport/mcp/access/callerContext.ts";
import { makeRequestSecret } from "../../../../src/transport/mcp/orchestrator/requestSecret.ts";
import type { McpInvocationScope } from "../../../../src/protocol/command/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../access/McpToolAccess.testkit.ts";

const projectId = ProjectId.make("project:request-secret-unit");
const threadId = ThreadId.make("thread:request-secret-unit");
const instanceId = ProviderInstanceId.make("pi");
const runId = RunId.make("run:request-secret-unit");
const now = DateTime.makeUnsafe("2026-10-05T00:00:00.000Z");

const threadScope: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:request-secret-unit"),
  requestNamespace: "provider-session:request-secret-unit",
  thread: {
    threadId,
    providerSessionId: "provider-session:request-secret-unit",
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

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

describe("requestSecret", () => {
  it.effect(
    "never leaks pasted or saved secret values, closes cards on timeout, and returns savedRef",
    () =>
      Effect.gen(function* () {
        const parent = activeParentProjection();
        const callerContext = makeCallerContext({
          getThreadRecords: () => Effect.succeed(parent),
          getThreadShell: () => Effect.succeed(null),
          getProjectThreadRecords: () => Effect.succeed(parent),
        });
        let secretItemStatus: "pending" | "saved" = "pending";
        const recordedStatuses: Array<string> = [];
        const pendingTurnItems = yield* Ref.make<OrchestrationV2ThreadProjection["turnItems"]>([]);
        const cardOpened = yield* Deferred.make<void>();
        const requestSecret = makeRequestSecret({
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
          secretRequests: {
            savePasted: () => Effect.succeed("/tmp/pasted-secret"),
            saveToFile: () => Effect.succeed({ file: "/tmp/saved-secret" }),
            savedRef: () => Effect.succeedSome(SecretRef.make("secret-ref:1")),
          },
          requestKey: (key) => Effect.succeed(key ?? "generated-key"),
        });

        const pastedReject = yield* requestSecret(threadScope, {
          label: "API key",
          reason: "Needed for deploy",
          value: "super-secret-raw-value",
          delivery: "secretRef",
        }).pipe(Effect.flip);
        assert.equal(pastedReject.code, "invalid_request");

        const pastedResult = yield* requestSecret(threadScope, {
          label: "API key",
          reason: "Needed for deploy",
          value: "super-secret-raw-value",
        });
        assert.deepEqual(pastedResult, { status: "saved", file: "/tmp/pasted-secret" });
        assert.notInclude(JSON.stringify(pastedResult), "super-secret-raw-value");

        const timedOutFiber = yield* requestSecret(threadScope, {
          label: "Token",
          reason: "Authenticate",
          timeoutMs: 1_000,
        }).pipe(Effect.forkChild);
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
        const savedRefResult = yield* requestSecret(threadScope, {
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
