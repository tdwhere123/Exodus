import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ProjectId,
  RequestId,
  ThreadId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { WorkRetryCommand } from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { WorkService, layer as workLayer } from "../../../src/work/item/workService.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  listWorkAttemptsForItemInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import {
  RemoteDispatchCapability,
  RemoteWorkerPeer,
  type RemoteWorkerPeerShape,
} from "../../../src/work/remote/remoteWorkerDriver.ts";
import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { ExecutionPolicy } from "../../../src/execution/binding/executionStart.ts";
import { BindingExecution } from "../../../src/execution/kernel/BindingExecution.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import { layer as authTestLayer } from "../../access/session/Authorization.testkit.ts";

const T0 = "2026-12-04T00:00:00.000Z";
const T1 = "2026-12-04T00:05:00.000Z";
const BOT_ID = BotId.make("bot-remote-retry");
const CONV_ID = ConversationId.make("conv-remote-retry");
const MAIN_BINDING_ID = BindingId.make("bind-main-remote-retry");
const ENV_ID = EnvironmentId.make("peer-retry-host");
const REMOTE_PROJECT_ID = ProjectId.make("remote-proj-1");

const makeLayer = (
  peerCalls: Array<{ environmentId: string; prompt: string; receiptKey: string }>,
) => {
  const peerMock: RemoteWorkerPeerShape = {
    accept: (environmentId, input) => {
      peerCalls.push({
        environmentId,
        prompt: input.prompt,
        receiptKey: input.receiptKey,
      });
      return Effect.succeed({
        receiptKey: input.receiptKey,
        status: "running",
        remoteRun: {
          environmentId: environmentId as EnvironmentId,
          runId: "remote-run-2" as never,
          threadId: "remote-thread-2" as never,
        },
        resultText: null,
        errorMessage: null,
        usage: null,
        artifacts: [],
        updatedAt: T1 as never,
      } as never);
    },
    status: () => Effect.fail("unreachable" as const),
    stop: () => Effect.fail("unreachable" as const),
    inspect: () => Effect.fail("unreachable" as const),
  };

  return workLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(BindingExecution)({}),
        Layer.mock(ExecutionPolicy)({}),
        ProjectStore.layer,
        Layer.mock(ProviderInstanceRegistry)({}),
        Layer.mock(ProviderRegistry)({}),
        Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/tmp" }),
      ),
    ),
    Layer.provideMerge(Layer.succeed(RemoteWorkerPeer, peerMock)),
    Layer.provideMerge(
      Layer.succeed(RemoteDispatchCapability, {
        allows: (envId) => envId === ENV_ID,
      }),
    ),
    Layer.provideMerge(layerWorkBotParticipant),
    Layer.provideMerge(EventStore.layer),
    Layer.provideMerge(ProjectStore.layer),
    Layer.provideMerge(ServerConfig.layerTest("/tmp", "/tmp")),
    Layer.provideMerge(authTestLayer),
    Layer.provideMerge(NodeServices.layer),
  );
};

const seedFailedRemoteWorkItem = Effect.fn("RemoteRetryTest.seed")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main,
      default_provider_instance_id, default_model, version, created_at, updated_at
    ) VALUES (
      ${BOT_ID}, 'Remote Retry Bot', 'blue', 'active', 1, 'pi', 'local/model', 1, ${T0}, ${T0}
    )
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, version, created_at, updated_at
    ) VALUES (${CONV_ID}, 'main', ${BOT_ID}, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at, environment_id
    ) VALUES (
      ${MAIN_BINDING_ID}, ${CONV_ID}, ${BOT_ID}, 'bot_main', 1, NULL, '/tmp',
      ${ThreadId.make("thread-main-remote-retry")}, 'valid', 1, ${T0}, ${T0}, 'local'
    )
  `;
  yield* sql`
    INSERT INTO exodus_ssh_managed_peers (
      connection_key, alias, hostname, environment_id, enabled, created_at, updated_at
    ) VALUES ('ssh-retry', 'retry', 'retry.example', ${ENV_ID}, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_bot_host_grants (
      bot_id, environment_id, project_key, project_id, capability_ceiling_json, status, revision, created_at, updated_at
    ) VALUES (${BOT_ID}, ${ENV_ID}, ${REMOTE_PROJECT_ID}, ${REMOTE_PROJECT_ID}, '["read","dispatch"]', 'active', 1, ${T0}, ${T0})
  `;

  const attemptId = WorkAttemptId.make("attempt-remote-1");
  const remoteBindingId = BindingId.make(`remote-bind:${attemptId}`);
  const remoteThreadId = ThreadId.make(`remote:${attemptId}`);
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at, environment_id
    ) VALUES (
      ${remoteBindingId}, NULL, ${BOT_ID}, 'ephemeral_worker', 1, ${REMOTE_PROJECT_ID},
      ${`remote://${ENV_ID}`}, ${remoteThreadId}, 'valid', 1, ${T0}, ${T0}, ${ENV_ID}
    )
  `;
  yield* createWorkItemWithInitialAttemptInTx({
    goal: "Run remote build",
    completionCondition: "Build passes",
    origin: {
      conversationId: CONV_ID,
      bindingId: MAIN_BINDING_ID,
      messageId: null,
      initiator: { kind: "bot", botId: BOT_ID },
      audience: { kind: "bot_private", botId: BOT_ID },
    },
    responsibleBotId: BOT_ID,
    projectId: null,
    targetEnvironmentId: ENV_ID,
    remoteProjectId: REMOTE_PROJECT_ID,
    workspaceStrategy: "worktree",
    attemptId,
    bindingId: remoteBindingId,
    childThreadId: remoteThreadId,
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
    dispatchReceiptKey: `remote-worker:${attemptId}`,
    completionWake: "origin",
    now: T0 as never,
  });
  yield* sql`
    UPDATE exodus_work_attempts
    SET remote_dispatch_prompt = 'original remote prompt'
    WHERE attempt_id = ${attemptId}
  `;
  const failed = yield* recordAttemptTerminalInTx({
    attemptId,
    outcome: "failed",
    result: null,
    failureReason: "peer_timeout",
    now: T1 as never,
  });
  return failed.workItem;
});

it.live(
  "preserves targetEnvironmentId on remote retry without prompt and enforces remote host grant even when prompt is supplied",
  () =>
    Effect.gen(function* () {
      const peerCalls: Array<{ environmentId: string; prompt: string; receiptKey: string }> = [];
      yield* Effect.gen(function* () {
        const work = yield* WorkService;
        const sql = yield* SqlClient.SqlClient;
        const failedItem = yield* seedFailedRemoteWorkItem();

        // 1. Retry WITHOUT payload.prompt: reads frozen remote_dispatch_prompt and stays on remote host
        const retryWithoutPrompt: CommandEnvelope<typeof WorkRetryCommand> = {
          requestId: RequestId.make("req-remote-retry-no-prompt"),
          command: WorkRetryCommand,
          payload: {
            workItemId: failedItem.workItemId,
            expectedVersion: EntityVersion.make(failedItem.version),
          },
        };
        const firstRetry = yield* work.dispatch(retryWithoutPrompt);
        expect(firstRetry.outcome.kind).toBe("success");
        if (firstRetry.outcome.kind !== "success" || !("attempt" in firstRetry.outcome.value))
          return;
        expect(firstRetry.outcome.value.attempt.targetEnvironmentId).toBe(ENV_ID);
        expect(firstRetry.outcome.value.attempt.remoteProjectId).toBe(REMOTE_PROJECT_ID);
        expect(firstRetry.outcome.value.attempt.workspaceStrategy).toBe("worktree");
        expect(peerCalls).toHaveLength(1);
        expect(peerCalls[0]?.environmentId).toBe(ENV_ID);
        expect(peerCalls[0]?.prompt).toBe("original remote prompt");

        // Mark attempt 2 failed so we can test retry WITH prompt after revoking host grant
        const failedAgain = yield* recordAttemptTerminalInTx({
          attemptId: firstRetry.outcome.value.attempt.attemptId,
          outcome: "failed",
          result: null,
          failureReason: "peer_timeout",
          now: T1 as never,
        });

        // 2. Revoke remote host grant, then retry WITH payload.prompt -> MUST fail permission_denied (never fall back to local!)
        yield* sql`
          UPDATE exodus_bot_host_grants SET status = 'revoked', revoked_at = ${T1}, revision = revision + 1
          WHERE bot_id = ${BOT_ID} AND environment_id = ${ENV_ID}
        `;
        const retryRevoked = yield* work.dispatch({
          requestId: RequestId.make("req-remote-retry-revoked"),
          command: WorkRetryCommand,
          payload: {
            workItemId: failedAgain.workItem.workItemId,
            expectedVersion: EntityVersion.make(failedAgain.workItem.version),
            prompt: "override remote prompt",
          },
        });
        expect(retryRevoked.outcome).toEqual({
          kind: "error",
          error: { _tag: "permission_denied" },
        });
        const attemptsAfterDeny = yield* listWorkAttemptsForItemInTx(
          failedAgain.workItem.workItemId,
        );
        expect(attemptsAfterDeny).toHaveLength(2);
        expect(attemptsAfterDeny.every((a) => a.targetEnvironmentId === ENV_ID)).toBe(true);

        // 3. Re-activate host grant, retry WITH payload.prompt -> succeeds on remote host with new prompt
        yield* sql`
          UPDATE exodus_bot_host_grants SET status = 'active', revoked_at = NULL, revision = revision + 1
          WHERE bot_id = ${BOT_ID} AND environment_id = ${ENV_ID}
        `;
        const retryWithPrompt = yield* work.dispatch({
          requestId: RequestId.make("req-remote-retry-with-prompt"),
          command: WorkRetryCommand,
          payload: {
            workItemId: failedAgain.workItem.workItemId,
            expectedVersion: EntityVersion.make(failedAgain.workItem.version),
            prompt: "override remote prompt",
          },
        });
        expect(retryWithPrompt.outcome.kind).toBe("success");
        if (
          retryWithPrompt.outcome.kind !== "success" ||
          !("attempt" in retryWithPrompt.outcome.value)
        )
          return;
        expect(retryWithPrompt.outcome.value.attempt.targetEnvironmentId).toBe(ENV_ID);
        expect(peerCalls).toHaveLength(2);
        expect(peerCalls[1]?.environmentId).toBe(ENV_ID);
        expect(peerCalls[1]?.prompt).toBe("override remote prompt");
      }).pipe(Effect.provide(makeLayer(peerCalls)));
    }),
);
