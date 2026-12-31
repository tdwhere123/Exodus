import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SECRET_REQUEST_UNSAVED_NOTE } from "@exodus/contracts/access";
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
import type { ExecutionThreadProjection, ExecutionThreadShell } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";

import * as SecretRequests from "../../../../src/access/secrets/SecretRequests.ts";
import { SourceAuthorization } from "../../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../../src/bot/identity/BotService.ts";
import { PersonaDocuments } from "../../../../src/bot/persona/storage/PersonaDocuments.ts";
import { BotHistoryService } from "../../../../src/conversation/history/BotHistoryService.ts";
import { RichContentService } from "../../../../src/content/rich/richContentService.ts";
import { CommandAdmission } from "../../../../src/execution/binding/CommandAdmission.ts";
import * as ThreadManagementService from "../../../../src/execution/threads/ThreadManagementService.ts";
import { WorkService } from "../../../../src/work/item/workService.ts";
import { OrchestrationEventStore } from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { makeCallerContext } from "../../../../src/transport/mcp/access/callerContext.ts";
import { makeRequestSecret } from "../../../../src/transport/mcp/access/requestSecret.ts";
import * as McpHttpServer from "../../../../src/transport/mcp/server/McpHttpServer.ts";
import * as McpInvocationContext from "../../../../src/protocol/command/McpInvocationContext.ts";
import type { McpInvocationScope } from "../../../../src/protocol/command/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";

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

const activeParentProjection = (): ExecutionThreadProjection => {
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
        let secretItemStatus: "pending" | "saved" | "declined" = "pending";
        const recordedStatuses: Array<string> = [];
        const pendingTurnItems = yield* Ref.make<ExecutionThreadProjection["turnItems"]>([]);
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
            recordAccessRequest: (command) => {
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

        // Denial paths: missing orchestration capability and declined request never return secret data.
        const deniedCapability = yield* requestSecret(
          { ...threadScope, capabilities: new Set() },
          { label: "Token", reason: "Authenticate" },
        ).pipe(Effect.flip);
        assert.equal(deniedCapability.code, "capability_denied");

        secretItemStatus = "declined";
        yield* Ref.set(pendingTurnItems, [
          {
            id: TurnItemId.make(
              `turn-item:secret-request:${encodeURIComponent(threadId)}:${encodeURIComponent(`${runId}:declined-key`)}`,
            ),
            type: "secret_request",
            secretStatus: "declined",
          } as never,
        ]);
        const declinedResult = yield* requestSecret(threadScope, {
          label: "Token",
          reason: "Authenticate",
          clientRequestId: "declined-key",
        });
        assert.deepEqual(declinedResult, {
          status: "declined",
          note: SECRET_REQUEST_UNSAVED_NOTE.declined,
        });
      }),
  );

  it.effect("registers request_secret in ExodusToolkit with success and capability denial", () =>
    Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const client = McpSchema.McpServerClient.of({
        clientId: 1,
        protocolVersion: "2025-06-18",
        clientCapabilities: {},
        clientInfo: { name: "request-secret-test", version: "1.0.0" },
        initializePayload: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "request-secret-test", version: "1.0.0" },
        },
        getClient: Effect.die("unused"),
      });

      const ok = yield* mcp
        .callTool({
          name: "request_secret",
          arguments: { label: "Deploy Token", reason: "Push artifact", value: "tok-val" },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, threadScope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      assert.isFalse(ok.isError);
      assert.deepEqual(ok.structuredContent, { status: "saved", file: "/tmp/exodus-pasted" });
      assert.notInclude(JSON.stringify(ok), "tok-val");

      const revoked = yield* mcp
        .callTool({
          name: "request_secret",
          arguments: { label: "Deploy Token", reason: "Push artifact", value: "tok-val" },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...threadScope,
            capabilities: new Set<McpInvocationContext.McpCapability>(),
          }),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      assert.isTrue(revoked.isError);
      assert.include(JSON.stringify(revoked), "capability_denied");
    }).pipe(
      Effect.provide(
        McpHttpServer.layerExodusToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.mock(ThreadManagementService.ThreadManagementService)({
                getThreadRecords: () => Effect.succeed(activeParentProjection()),
                getThreadShell: () =>
                  Effect.succeed(
                    activeParentProjection().thread as unknown as ExecutionThreadShell,
                  ),
                getProjectThreadRecords: () => Effect.succeed(activeParentProjection()),
              }),
              Layer.mock(SecretRequests.SecretRequests)({
                savePasted: () => Effect.succeed("/tmp/exodus-pasted"),
              }),
              Layer.mock(SourceAuthorization)({}),
              Layer.mock(CommandAdmission)({}),
              Layer.mock(BotService)({}),
              Layer.mock(PersonaDocuments)({}),
              Layer.mock(BotHistoryService)({}),
              Layer.mock(RichContentService)({}),
              Layer.mock(WorkService)({}),
              Layer.mock(CommandAdmission)({}),
              Layer.mock(OrchestrationEventStore)({}),
              Layer.succeed(SqlClient.SqlClient, {} as never),
            ),
          ),
        ),
      ),
    ),
  );
});
