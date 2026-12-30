import { WorkOriginNoticeWrites } from "../../../src/execution/kernel/BindingExecution.ts";
import { mockWorkThreadCommands } from "../../testkit/work/workThreadCommands.ts";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PI_DRIVER_KIND, ExecutionSnapshot } from "@exodus/contracts/execution";
import {
  AutomationGrantId,
  type BotId,
  ProviderInstanceId,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ProjectId,
  RunId,
  ThreadId,
  RuntimeRequestId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  StartWorkerCommandResult,
  StartWorkerResult,
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
} from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeStartWorkerResult = Schema.decodeUnknownSync(StartWorkerResult);
const decodeStartWorkerCommandResult = Schema.decodeUnknownSync(StartWorkerCommandResult);
const isExecutionSnapshot = Schema.is(ExecutionSnapshot);

import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import {
  grantProject,
  layer,
  layerNoScratchProjects,
  mainCaller,
  operatorPrincipal,
  otherBotId,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import { createSourceDisclosureInTx } from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import {
  RuntimePolicyResolveError,
  ExecutionPolicy,
} from "../../../src/execution/binding/executionStart.ts";
import { OrchestratorDispatchError } from "../../../src/execution/kernel/commandErrors.ts";
import { ExodusDispatchEffect } from "../../../src/execution/binding/DispatchEffect.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";
import { ThreadManagementProviderInstanceDisabledError } from "../../../src/execution/threads/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { WorkService, layer as workLayer } from "../../../src/work/item/workService.ts";
import {
  AutomationGrants,
  layerAutomationGrants,
} from "../../../src/automation/grant/automationGrants.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { queryMatterWorkControl } from "../../../src/work/matter/matterWorkControl.ts";
import {
  WorkReconciler,
  layer as workReconcilerLayer,
} from "../../../src/work/attempt/workReconciler.ts";
import { flushOwedOriginConfirmation } from "../../../src/work/attempt/originConfirmation.ts";
import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  listWorkDeliveriesForItemInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
} from "../../../src/work/item/workStore.ts";

const createUnstartedWorker = Effect.fn("WorkerTest.createUnstartedWorker")(function* () {
  yield* seedMainBot();
  yield* seedWorker();
  return yield* createWorkItemWithInitialAttemptInTx({
    goal: "Produce a file",
    completionCondition: "Report the result",
    origin: {
      conversationId: mainCaller.conversationId,
      bindingId: mainCaller.bindingId,
      initiator: { kind: "bot", botId: mainCaller.botId },
      audience: { kind: "bot_private", botId: mainCaller.botId },
      messageId: null,
    },
    responsibleBotId: workerCaller.botId,
    projectId: workerCaller.projectId,
    bindingId: workerCaller.bindingId,
    childThreadId: workerCaller.threadId,
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
  });
});

it.effect("reserves a Worker answer key and commits a single native outbox effect", () =>
  Effect.gen(function* () {
    const { workItem, attempt } = yield* createUnstartedWorker();
    const sql = yield* SqlClient.SqlClient;
    const service = yield* WorkService;
    const runtimeRequestId = RuntimeRequestId.make("worker-unanswered-question");
    const requestId = RequestId.make("worker-answer-key");
    const time = "2026-11-26T00:00:00.000Z";
    yield* sql`
      INSERT INTO exodus_runtime_interactions (
        runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json
      ) VALUES (
        ${runtimeRequestId}, ${attempt.childThreadId}, 'question', 'user_input', 'pending', ${time}, '{}'
      )
    `;
    const answer = (choice: string): CommandEnvelope<typeof WorkAnswerRuntimeRequestCommand> => ({
      command: WorkAnswerRuntimeRequestCommand,
      requestId,
      payload: {
        workItemId: workItem.workItemId,
        attemptId: attempt.attemptId,
        childThreadId: attempt.childThreadId,
        runtimeRequestId,
        response: { kind: "user_input", answers: { choice } },
      },
    });
    const inputs = [answer("one"), answer("two")];
    const results = yield* Effect.forEach(
      inputs,
      (input) => Effect.result(service.dispatch(input)),
      {
        concurrency: "unbounded",
      },
    );
    expect(results.filter(Result.isSuccess)).toHaveLength(1);
    expect(results.find(Result.isFailure)?.failure).toEqual({
      _tag: "request_conflict",
      requestId,
    });
    const winner = results.findIndex(Result.isSuccess);
    const receipt = results.find(Result.isSuccess)?.success;
    const duplicates = yield* Effect.all(
      [service.dispatch(inputs[winner]!), service.dispatch(inputs[winner]!)],
      {
        concurrency: "unbounded",
      },
    );
    expect(duplicates).toEqual([receipt, receipt]);
    expect(
      yield* sql`
      SELECT status, json_extract(payload_json, '$.response.answers.choice') AS choice
      FROM exodus_effect_outbox WHERE effect_type = 'exodus.worker.answer'
    `,
    ).toEqual([{ status: "pending", choice: ["one", "two"][winner] }]);
  }).pipe(
    Effect.provide(
      workLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            mockWorkThreadCommands({}),
            Layer.mock(ExecutionPolicy)({}),
            Layer.mock(ProjectStoreV2)({}),
            Layer.mock(ProviderInstanceRegistry)({}),
            Layer.mock(ProviderRegistry)({}),
            layerNoScratchProjects,
            layerWorkBotParticipant,
            NodeServices.layer,
          ),
        ),
        Layer.provideMerge(layer),
      ),
    ),
  ),
);

it.effect(
  "admits a projectless isolated Worker with live user_private disclosure and rejects missing disclosure or Room laundering",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedRoomMember();
      yield* grantProject("grant-work-room-origin");
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig;
      const service = yield* WorkService;
      const now = "2026-11-26T00:00:00.000Z";
      const privId = SourceId.make("src-work-user-priv");
      const subscriptionId = ObservationSubscriptionId.make("sub:work-priv");
      const instanceId = ProviderInstanceId.make("pi-main");
      yield* sql`
        UPDATE exodus_bots
        SET default_provider_instance_id = ${instanceId},
            default_model = 'openai/gpt-5',
            default_effort = 'off'
        WHERE bot_id = ${mainCaller.botId}
      `;
      yield* sql`
        UPDATE exodus_execution_bindings
        SET project_id = NULL
        WHERE binding_id = ${mainCaller.bindingId}
      `;
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision,
          created_at, updated_at
        ) VALUES (${roomId}, ${roomCaller.conversationId}, 'Room', ${mainCaller.botId}, ${projectA}, 1, 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, removed_at, updated_at
        ) VALUES (${roomId}, ${mainCaller.botId}, 'active', 1, ${now}, NULL, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
        ) VALUES (
          ${privId}, 'user_private', 'user', 'environment_event', ${subscriptionId}, 'evt:work-priv',
          'system', NULL, 1, 'priv-digest', 'committed', ${now}, NULL
        )
      `;
      yield* sql`
        INSERT INTO exodus_command_receipts (
          request_id, receipt_id, command, request_digest, payload_hash,
          outcome_json, attempt_id, native_commands_json, created_at
        ) VALUES (
          'req-work-disc', 'rec-work-disc', 'disclosure.grant', 'd1', 'p1',
          '{"kind":"success","value":{}}', NULL, '[]', ${now}
        )
      `;

      for (const caller of [mainCaller, roomCaller]) {
        yield* sql`
          INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
            ${caller.threadId}, json_object(
              'id', ${caller.threadId},
              'projectId', ${caller.projectId},
              'title', 'Origin Run',
              'runtimeMode', 'approval-required',
              'interactionMode', 'default',
              'createdAt', ${now},
              'updatedAt', ${now}
            )
          )
        `;
        yield* sql`
          INSERT INTO exodus_runs (
            run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
          ) VALUES (
            ${RunId.make(`run:${caller.threadId}`)}, ${caller.threadId}, 1, 'pi', 'running',
            ${now}, '{"rootNodeId":"node-root-1"}', 'pi-main'
          )
        `;
      }

      const startPrivateWorker = (requestId: string, originCaller: typeof mainCaller) =>
        service.startWorker(
          {
            requestId: RequestId.make(requestId),
            payload: {
              origin: {
                conversationId: originCaller.conversationId,
                bindingId: originCaller.bindingId,
                messageId: null,
                initiator: { kind: "bot", botId: originCaller.botId },
                audience:
                  originCaller.kind === "room_member"
                    ? { kind: "room", roomId }
                    : { kind: "bot_private", botId: originCaller.botId },
              },
              responsibleBotId: originCaller.botId,
              projectId: null,
              goal: "Analyze private observation",
              completionCondition: "Summarize insights privately",
              prompt: "Analyze the disclosed private source.",
              explicitSources: [{ sourceId: privId, revision: Revision.make(1) }],
            },
          },
          { kind: "bot", caller: originCaller, runId: RunId.make(`run:${originCaller.threadId}`) },
        );

      // Without a disclosure grant, starting a projectless Worker referencing user_private denies.
      const deniedMissing = yield* startPrivateWorker("req-start-missing-disc", mainCaller);
      expect(deniedMissing.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });
      const isolatedRoot = path.join(config.stateDir, "exodus-isolated-workers");
      expect(yield* fs.readDirectory(isolatedRoot)).toEqual([]);

      const disclosureId = SourceDisclosureId.make("disc-work-1");
      yield* sql.withTransaction(
        createSourceDisclosureInTx({
          disclosureId,
          targetBotId: mainCaller.botId,
          sourceId: privId,
          sourceRevision: Revision.make(1),
          commandRequestId: RequestId.make("req-work-disc"),
        }),
      );

      // A grant does not make a source with a missing subscription live.
      const deniedUnavailable = yield* startPrivateWorker(
        "req-start-source-unavailable",
        mainCaller,
      );
      expect(deniedUnavailable.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });
      expect(yield* fs.readDirectory(isolatedRoot)).toEqual([]);
      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at,
          status, version, created_at, updated_at
        ) VALUES (
          ${subscriptionId}, 'webhook', 'hook-work-private', 'user:work-private', 'all',
          'user_private', 'user', NULL, NULL, NULL, NULL, 'active', 1, ${now}, ${now}
        )
      `;

      // Room anti-laundering: Room origin cannot access user_private even when bot holds disclosure.
      const deniedRoom = yield* startPrivateWorker("req-start-room-launder", roomCaller);
      expect(deniedRoom.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });
      expect(yield* fs.readDirectory(isolatedRoot)).toEqual([]);

      // Live disclosure + private audience starts in isolated non-project cwd and pins disclosure.
      const admitted = yield* startPrivateWorker("req-start-allowed", mainCaller);
      expect(admitted.outcome.kind).toBe("success");
      if (admitted.outcome.kind !== "success") return;
      const decoded = decodeStartWorkerResult(admitted.outcome.value);
      expect(decoded.workItem.projectId).toBeNull();
      expect(decoded.attempt.executionSnapshotId).not.toBeNull();
      const snapshot = yield* readExecutionSnapshot({
        snapshotId: decoded.attempt.executionSnapshotId!,
      });
      expect(snapshot).toBeDefined();
      expect(snapshot?.workspaceIdentity.cwdSource).toBe("override");
      const expectedIsolatedCwd = yield* fs.realPath(
        path.join(config.stateDir, "exodus-isolated-workers", decoded.attempt.attemptId),
      );
      expect(snapshot?.workspaceIdentity.cwd).toBe(expectedIsolatedCwd);
      expect(snapshot?.disclosures?.map((d) => d.disclosureId)).toEqual([disclosureId]);
      expect(snapshot?.sourceDependencies).toEqual([{ sourceId: privId, revision: 1 }]);
      const [outboxEffect] = yield* sql<{
        readonly id: string;
        readonly payloadJson: string;
      }>`
        SELECT effect_id AS id, payload_json AS payloadJson
        FROM exodus_effect_outbox
        WHERE effect_type = 'exodus.native.dispatch'
      `;
      expect(JSON.parse(outboxEffect!.payloadJson)).toMatchObject({
        create: {
          projectId: `exodus-isolated-worker:${decoded.attempt.attemptId}`,
          worktreePath: snapshot?.workspaceIdentity.cwd,
        },
      });
      const decodeDispatchRequest = Schema.decodeUnknownEffect(
        Schema.fromJsonString(ExodusDispatchEffect),
      );
      const admittedRequest = yield* decodeDispatchRequest(outboxEffect!.payloadJson);
      let admittedSnapshotId: typeof decoded.attempt.executionSnapshotId = null;
      let dispatchMode: "succeed" | "reject" | "unconfirmed" = "succeed";
      const originNotices: Array<{ readonly text?: string; readonly messageId?: string }> = [];
      const hostThreads = mockWorkThreadCommands({
        dispatch: (command) =>
          Effect.sync(() => {
            if (
              command.type !== "message.dispatch" ||
              !command.messageId.startsWith("worker-unconfirmed:")
            ) {
              throw new Error("Only an owed origin notice may use generic dispatch.");
            }
            originNotices.push(command);
            return { sequence: 1, storedEvents: [] };
          }),
        requestDelegatedTask: (command, snapshotId) =>
          Effect.gen(function* () {
            expect(command.parentThreadId).toBe(mainCaller.threadId);
            expect(command.parentRunId).toBe(RunId.make(`run:${mainCaller.threadId}`));
            expect(command.parentNodeId).toBe("node-root-1");
            expect(snapshotId).toBeDefined();
            if (dispatchMode === "reject") {
              return yield* new OrchestratorDispatchError({
                commandType: command.type,
                commandId: command.commandId,
                cause: new RuntimePolicyResolveError({
                  projectId: ProjectId.make("exodus-isolated-worker:rejected"),
                  providerInstanceId: ProviderInstanceId.make("pi-main"),
                  reason: "missing_record",
                  cause: "Isolated worker snapshot was not found.",
                }),
              });
            }
            if (dispatchMode === "unconfirmed") {
              return yield* new ThreadManagementProviderInstanceDisabledError({
                projectId: ProjectId.make("exodus-isolated-worker:unconfirmed"),
                instanceId: ProviderInstanceId.make("pi-main"),
              });
            }
            admittedSnapshotId = snapshotId ?? null;
            return { sequence: 1, storedEvents: [] };
          }),
      });
      const dispatchHost = (
        request: typeof admittedRequest,
        threadId: ThreadId,
        willRetry: boolean,
      ) =>
        Effect.gen(function* () {
          const reconciler = yield* WorkReconciler;
          return yield* reconciler.dispatch(
            { id: `effect-${threadId}`, threadId, request },
            willRetry,
            () => Effect.die("Parent-run delegation must not dispatch a standalone Worker."),
          );
        }).pipe(Effect.provide(workReconcilerLayer.pipe(Layer.provide(hostThreads))));
      yield* dispatchHost(admittedRequest, decoded.childThreadId, true);
      expect(admittedSnapshotId).toBe(decoded.attempt.executionSnapshotId);
      const admittedSnapshot = yield* readExecutionSnapshot({ snapshotId: admittedSnapshotId! });
      expect(admittedSnapshot?.workspaceIdentity.cwd).toBe(expectedIsolatedCwd);
      const admittedAttempt = yield* readWorkAttemptInTx(decoded.attempt.attemptId);
      expect(admittedAttempt?.phase).not.toBe("result_committed");
      expect(admittedAttempt?.failureReason ?? null).toBeNull();
      expect(admittedAttempt?.terminalOutcome ?? null).toBeNull();

      const rejectedStart = yield* startPrivateWorker("req-start-policy-rejected", mainCaller);
      expect(rejectedStart.outcome.kind).toBe("success");
      if (rejectedStart.outcome.kind !== "success") return;
      const rejectedDecoded = decodeStartWorkerResult(rejectedStart.outcome.value);
      const rejectedThreadId = rejectedDecoded.childThreadId;
      dispatchMode = "reject";
      const [rejectedEffect] = yield* sql<{ readonly payloadJson: string }>`
        SELECT payload_json AS payloadJson FROM exodus_effect_outbox
        WHERE effect_type = 'exodus.native.dispatch' AND thread_id = ${rejectedThreadId}
      `;
      yield* dispatchHost(
        yield* decodeDispatchRequest(rejectedEffect!.payloadJson),
        rejectedThreadId,
        true,
      );
      expect(yield* readWorkAttemptInTx(rejectedDecoded.attempt.attemptId)).toMatchObject({
        phase: "result_committed",
        terminalOutcome: "failed",
        failureReason: "Isolated worker snapshot was not found.",
      });
      expect(yield* readWorkItemInTx(rejectedDecoded.workItem.workItemId)).toMatchObject({
        status: "waiting",
        waitingReason: "failed",
      });
      expect(
        (yield* listWorkDeliveriesForItemInTx(rejectedDecoded.workItem.workItemId))[0]?.kind,
      ).toBe("waiting_notice");

      const unconfirmedStart = yield* startPrivateWorker("req-start-unconfirmed", mainCaller);
      expect(unconfirmedStart.outcome.kind).toBe("success");
      if (unconfirmedStart.outcome.kind !== "success") return;
      const unconfirmedDecoded = decodeStartWorkerResult(unconfirmedStart.outcome.value);
      dispatchMode = "unconfirmed";
      const [unconfirmedEffect] = yield* sql<{ readonly payloadJson: string }>`
        SELECT payload_json AS payloadJson FROM exodus_effect_outbox
        WHERE effect_type = 'exodus.native.dispatch' AND thread_id = ${unconfirmedDecoded.childThreadId}
      `;
      const unconfirmedExit = yield* dispatchHost(
        yield* decodeDispatchRequest(unconfirmedEffect!.payloadJson),
        unconfirmedDecoded.childThreadId,
        false,
      ).pipe(Effect.exit);
      expect(unconfirmedExit._tag).toBe("Failure");
      expect(yield* readWorkAttemptInTx(unconfirmedDecoded.attempt.attemptId)).toMatchObject({
        phase: "dispatch_unknown",
        terminalOutcome: null,
        failureReason: null,
      });
      // Dispatch records a durable notice; its independent delivery loop owns the send.
      const [owed] = yield* sql<{ readonly kind: string }>`
        SELECT kind FROM exodus_work_origin_confirmations
        WHERE attempt_id = ${unconfirmedDecoded.attempt.attemptId}
      `;
      expect(owed?.kind).toBe("unconfirmed");
      expect(originNotices).toEqual([]);
      yield* Effect.gen(function* () {
        const notices = yield* WorkOriginNoticeWrites;
        yield* flushOwedOriginConfirmation(notices.deliver, unconfirmedDecoded.childThreadId);
      }).pipe(Effect.provide(hostThreads));
      expect(originNotices.map((notice) => notice.text)).toEqual([
        "Native Worker dispatch could not be confirmed. The outcome is unconfirmed. Retry is disabled until reconciliation.",
      ]);
      expect(yield* readWorkItemInTx(unconfirmedDecoded.workItem.workItemId)).toMatchObject({
        status: "waiting",
        waitingReason: "unknown_outcome",
      });
      expect(
        (yield* listWorkDeliveriesForItemInTx(unconfirmedDecoded.workItem.workItemId))[0]?.kind,
      ).toBe("waiting_notice");
      const concurrent = yield* Effect.all(
        [
          startPrivateWorker("req-start-concurrent", mainCaller),
          startPrivateWorker("req-start-concurrent", mainCaller),
        ],
        { concurrency: "unbounded" },
      );
      expect(concurrent[0]).toEqual(concurrent[1]);
      expect(concurrent[0].outcome.kind).toBe("success");
      if (concurrent[0].outcome.kind !== "success") return;
      const concurrentDecoded = decodeStartWorkerResult(concurrent[0].outcome.value);
      // Revoking the upstream subscription invalidates new admissions even while the grant exists.
      yield* sql`
        UPDATE exodus_observation_subscriptions
        SET status = 'revoked', version = version + 1
        WHERE subscription_id = ${subscriptionId}
      `;
      const deniedRevoked = yield* startPrivateWorker("req-start-source-revoked", mainCaller);
      expect(deniedRevoked.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });
      expect((yield* fs.readDirectory(isolatedRoot)).sort()).toEqual(
        [decoded, rejectedDecoded, unconfirmedDecoded, concurrentDecoded]
          .map((value) => value.attempt.attemptId)
          .sort(),
      );
      // Keep ExecutionSnapshot schema referenced for strict type check verification.
      expect(isExecutionSnapshot(snapshot)).toBe(true);
    }).pipe(
      Effect.provide(
        Layer.unwrap(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "work-svc-isolated-" });
            const piProvider: ServerProvider = {
              provider: "openai",
              driver: PI_DRIVER_KIND,
              instanceId: ProviderInstanceId.make("pi-main"),
              enabled: true,
              installed: true,
              availability: "available",
              status: "ready",
              auth: { status: "authenticated" },
              models: [{ slug: "openai/gpt-5", name: "GPT-5" }],
            } as unknown as ServerProvider;
            const infra = Layer.mergeAll(
              Layer.mock(ServerConfig)({ stateDir } as never),
              mockWorkThreadCommands({}),
              Layer.mock(ExecutionPolicy)({}),
              Layer.mock(ProjectStoreV2)({}),
              Layer.mock(ProviderInstanceRegistry)({
                getInstance: (id) =>
                  Effect.succeed(
                    id === ProviderInstanceId.make("pi-main")
                      ? ({ driverKind: PI_DRIVER_KIND, enabled: true } as never)
                      : undefined,
                  ),
              }),
              Layer.mock(ProviderRegistry)({
                getProviders: Effect.succeed([piProvider]),
              }),
              layerNoScratchProjects,
              layerWorkBotParticipant,
              NodeServices.layer,
            );
            return workLayer.pipe(
              Layer.provide(infra),
              Layer.provideMerge(infra),
              Layer.provideMerge(layer),
            );
          }),
        ).pipe(Layer.provide(NodeServices.layer)),
      ),
    ),
);

it.effect(
  "parks ungranted Bot Worker dispatch in waiting project_grant_approval until cancelled, while automation fails with permission_denied",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      const sql = yield* SqlClient.SqlClient;
      const service = yield* WorkService;
      const now = "2026-11-26T00:00:00.000Z";
      yield* sql`
        UPDATE exodus_execution_bindings SET project_id = NULL WHERE binding_id = ${mainCaller.bindingId}
      `;
      yield* sql`
        INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
          ${mainCaller.threadId}, json_object(
            'id', ${mainCaller.threadId},
            'projectId', ${projectA},
            'title', 'Origin Run',
            'runtimeMode', 'approval-required',
            'interactionMode', 'default',
            'createdAt', ${now},
            'updatedAt', ${now}
          )
        )
      `;
      const parentRunId = RunId.make(`run:${mainCaller.threadId}`);
      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
        ) VALUES (
          ${parentRunId}, ${mainCaller.threadId}, 1, 'pi', 'running',
          ${now}, '{"rootNodeId":"node-root-1"}', 'pi-main'
        )
      `;
      yield* sql`
        INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectB}, 'Project B', '/tmp/project-b', '[]', ${now}, ${now})
      `;

      yield* sql`INSERT INTO exodus_bot_project_grants (bot_id,project_id,status,revision,created_at,updated_at)
        VALUES (${mainCaller.botId},${projectB},'revoked',1,${now},${now})`;
      const pendingReceipt = yield* service.startWorker(
        {
          requestId: RequestId.make("req-bot-ungranted-worker"),
          payload: {
            origin: {
              conversationId: mainCaller.conversationId,
              bindingId: mainCaller.bindingId,
              messageId: null,
              initiator: { kind: "bot", botId: mainCaller.botId },
              audience: { kind: "bot_private", botId: mainCaller.botId },
            },
            responsibleBotId: mainCaller.botId,
            projectId: projectB,
            title: "Inspect Project B",
            goal: "Inspect ungranted repo",
            completionCondition: "Summarize status",
            prompt: "Run read-only checks",
          },
        },
        { kind: "bot", caller: mainCaller, runId: parentRunId },
      );
      expect(pendingReceipt.outcome.kind).toBe("success");
      if (pendingReceipt.outcome.kind !== "success") return;
      const pending = decodeStartWorkerCommandResult(pendingReceipt.outcome.value);
      expect("kind" in pending && pending.kind === "project_grant_pending").toBe(true);
      if (!("kind" in pending) || pending.kind !== "project_grant_pending") return;
      expect(pending.request).toMatchObject({
        targetKind: "worker_dispatch",
        botId: mainCaller.botId,
        projectId: projectB,
        workItemId: pending.workItem.workItemId,
        status: "pending",
        version: 1,
      });
      expect(pending.workItem).toMatchObject({
        status: "waiting",
        waitingReason: "project_grant_approval",
        currentAttemptId: null,
      });
      expect(
        yield* sql`SELECT attempt_id FROM exodus_work_attempts WHERE work_item_id = ${pending.workItem.workItemId}`,
      ).toEqual([]);
      expect(
        yield* sql`SELECT effect_id FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'`,
      ).toEqual([]);

      const cancelled = yield* service.dispatch({
        requestId: RequestId.make("req-cancel-pending-worker"),
        command: WorkCancelCommand,
        payload: {
          workItemId: pending.workItem.workItemId,
          expectedVersion: pending.workItem.version,
        },
      });
      expect(cancelled.outcome.kind).toBe("success");
      expect(yield* readWorkItemInTx(pending.workItem.workItemId)).toMatchObject({
        status: "cancelled",
        currentAttemptId: null,
      });
      expect(
        yield* sql`SELECT status FROM exodus_project_grant_requests WHERE request_id = ${pending.request.requestId}`,
      ).toEqual([{ status: "cancelled" }]);

      const automationDeliveryId = ObservationDeliveryId.make("obs-deliv-ungranted");
      const autoDenied = yield* service.startWorker(
        {
          requestId: RequestId.make("req-auto-ungranted-worker"),
          payload: {
            origin: {
              conversationId: null,
              bindingId: null,
              messageId: null,
              initiator: { kind: "automation", deliveryId: automationDeliveryId },
              audience: { kind: "bot_private", botId: mainCaller.botId },
            },
            responsibleBotId: mainCaller.botId,
            projectId: projectB,
            goal: "Automated run",
            completionCondition: "Report",
            prompt: "Run automatically",
          },
        },
        {
          kind: "automation",
          deliveryId: automationDeliveryId,
          authorize: () => Effect.die("Must not authorize ungranted automation Worker"),
        },
      );
      expect(autoDenied.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });
      expect(
        yield* sql`SELECT request_id FROM exodus_project_grant_requests WHERE status = 'pending'`,
      ).toEqual([]);
    }).pipe(
      Effect.provide(
        workLayer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ServerConfig)({ stateDir: "/tmp" } as never),
              mockWorkThreadCommands({}),
              Layer.mock(ExecutionPolicy)({}),
              Layer.mock(ProjectStoreV2)({
                get: (id) =>
                  Effect.succeed(
                    id === projectB
                      ? Option.some({
                          projectId: projectB,
                          title: "Project B",
                          workspaceRoot: "/tmp/project-b",
                          defaultModelSelection: null,
                          defaultThreadEnvMode: null,
                          hasCustomTitle: false,
                          autoPull: false,
                          faviconPath: null,
                          projectIcon: null,
                          scripts: [],
                          trackedFolders: [],
                          pinnedAt: null,
                          archivedAt: null,
                          createdAt: "2026-11-26T00:00:00.000Z" as never,
                          updatedAt: "2026-11-26T00:00:00.000Z" as never,
                          deletedAt: null,
                        })
                      : Option.none(),
                  ),
              }),
              Layer.mock(ProviderInstanceRegistry)({}),
              Layer.mock(ProviderRegistry)({}),
              layerNoScratchProjects,
              layerWorkBotParticipant,
              NodeServices.layer,
            ),
          ),
          Layer.provideMerge(layer),
        ),
      ),
    ),
);

const workflowWorkerLayer = (prefix: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix });
      const projectRoot = path.join(stateDir, "project");
      yield* fs.makeDirectory(projectRoot, { recursive: true });
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const piProvider = {
        provider: "pi",
        driver: PI_DRIVER_KIND,
        instanceId: ProviderInstanceId.make("pi-main"),
        enabled: true,
        installed: true,
        version: "1.6.0",
        availability: "available",
        status: "ready",
        auth: { status: "authenticated", type: "pi" },
        checkedAt,
        models: [{ slug: "openai/gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
        slashCommands: [],
        skills: [],
      } as unknown as ServerProvider;
      const projectRow = (id: ProjectId) =>
        Option.some({
          projectId: id,
          title: "Workflow Project",
          workspaceRoot: projectRoot,
          defaultModelSelection: null,
          defaultThreadEnvMode: null,
          hasCustomTitle: false,
          autoPull: false,
          faviconPath: null,
          projectIcon: null,
          scripts: [],
          trackedFolders: [],
          pinnedAt: null,
          archivedAt: null,
          createdAt: "2026-11-26T00:00:00.000Z" as never,
          updatedAt: "2026-11-26T00:00:00.000Z" as never,
          deletedAt: null,
        });
      const infra = Layer.mergeAll(
        Layer.mock(ServerConfig)({ stateDir, baseDir: stateDir } as never),
        ServerSettings.layerTest(),
        mockWorkThreadCommands({}),
        Layer.mock(ExecutionPolicy)({
          resolve: () =>
            Effect.succeed({
              cwd: projectRoot,
              workspaceResolution: { cwdSource: "projectRoot", multiRootDegraded: false },
            } as never),
        }),
        Layer.mock(ProjectStoreV2)({
          get: (id) =>
            Effect.succeed(id === projectA || id === projectB ? projectRow(id) : Option.none()),
        }),
        Layer.mock(ProviderInstanceRegistry)({
          getInstance: (id) =>
            Effect.succeed(
              id === ProviderInstanceId.make("pi-main")
                ? ({
                    driverKind: PI_DRIVER_KIND,
                    enabled: true,
                    snapshot: { getSnapshot: Effect.succeed(piProvider) },
                    snapshotForCwd: () => Effect.succeed(piProvider),
                  } as never)
                : undefined,
            ),
        }),
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([piProvider]),
        }),
        layerNoScratchProjects,
        layerWorkBotParticipant,
        NodeServices.layer,
      );
      return Layer.merge(workLayer, layerAutomationGrants).pipe(
        Layer.provide(infra),
        Layer.provideMerge(infra),
        Layer.provideMerge(layer),
      );
    }),
  ).pipe(Layer.provide(NodeServices.layer));

it.effect(
  "rechecks workflow ancestor Bot lifecycle and project grants at Worker admission and dispatch",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* grantProject("grant-ancestor-a", { botId: mainCaller.botId, projectId: projectA });
      yield* grantProject("grant-child-a", { botId: otherBotId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const path = yield* Path.Path;
      const config = yield* ServerConfig;
      const projectRoot = path.join(config.stateDir, "project");
      const service = yield* WorkService;
      const now = "2026-11-26T00:00:00.000Z";
      const instanceId = ProviderInstanceId.make("pi-main");
      yield* sql`
        UPDATE exodus_bots
        SET default_provider_instance_id = ${instanceId},
            default_model = 'openai/gpt-5',
            default_effort = 'off'
        WHERE bot_id IN (${mainCaller.botId}, ${otherBotId})
      `;
      yield* sql`
        INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES
          (${projectA}, 'Project A', ${projectRoot}, '[]', ${now}, ${now}),
          (${projectB}, 'Project B', ${projectRoot}, '[]', ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO workflow_runs (
          run_id, workflow, version, engine_tag, idempotency_key, title, input_json, status,
          parent_run_id, started_at, updated_at
        ) VALUES
          ('wf-parent-run', 'parent', 1, 'parent@1', 'parent-k', 'Parent run', '{}', 'waiting', NULL, ${now}, ${now}),
          ('wf-child-run', 'child', 1, 'child@1', 'child-k', 'Child run', '{}', 'running', 'wf-parent-run', ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO workflow_steps (run_id, name, kind, status, started_at)
        VALUES ('wf-child-run', 'worker-step', 'agent', 'running', ${now})
      `;

      const startChildWorker = (requestId: string, projectId: ProjectId) =>
        service.startWorker(
          {
            requestId: RequestId.make(requestId),
            payload: {
              origin: {
                conversationId: null,
                bindingId: null,
                messageId: null,
                initiator: {
                  kind: "workflow_step",
                  runId: "wf-child-run",
                  stepName: "worker-step",
                },
                audience: { kind: "bot_private", botId: otherBotId },
              },
              responsibleBotId: otherBotId,
              projectId,
              parentRunId: null,
              title: "Child workflow worker",
              goal: "Execute child step",
              completionCondition: "Report outcome",
              prompt: "Run child task",
            },
          },
          { kind: "workflow_step", runId: "wf-child-run", stepName: "worker-step" },
          { ancestorBotIds: [mainCaller.botId] },
        );

      const allowed = yield* startChildWorker("req-wf-ancestor-allowed", projectA);
      if (allowed.outcome.kind !== "success") return yield* Effect.die("Expected Worker admission");
      const { attempt, childThreadId } = decodeStartWorkerResult(allowed.outcome.value);
      const [queued] = yield* sql<{ id: string; payloadJson: string }>`
        SELECT effect_id AS id, payload_json AS payloadJson
        FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'
      `;
      if (queued === undefined) return yield* Effect.die("Expected a durable dispatch request");
      const decodeDispatchRequest = Schema.decodeUnknownEffect(
        Schema.fromJsonString(ExodusDispatchEffect),
      );
      const request = yield* decodeDispatchRequest(queued.payloadJson);
      expect(request.message.worker?.ancestorBotIds).toEqual([mainCaller.botId]);
      expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toHaveLength(1);

      // The child retains its grant while the ancestor loses dispatch authority.
      expect(
        (yield* revokeProject("revoke-wf-ancestor-a", {
          botId: mainCaller.botId,
          projectId: projectA,
        })).outcome.kind,
      ).toBe("success");
      yield* Effect.gen(function* () {
        const reconciler = yield* WorkReconciler;
        yield* reconciler.dispatch({ id: queued.id, threadId: childThreadId, request }, false, () =>
          Effect.die("A revoked Worker must not dispatch."),
        );
      }).pipe(Effect.provide(workReconcilerLayer));
      expect(yield* readWorkAttemptInTx(attempt.attemptId)).toMatchObject({
        phase: "result_committed",
        terminalOutcome: "failed",
        runId: null,
        failureReason: "Worker execution permission changed before dispatch.",
      });
      const deniedRevoked = yield* startChildWorker("req-wf-ancestor-revoked", projectA);
      expect(deniedRevoked.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });

      // If both child and ancestor lack the target project's grant, ancestor denial takes precedence over queuing a pending grant request.
      yield* sql`INSERT INTO exodus_bot_project_grants (bot_id,project_id,status,revision,created_at,updated_at)
        VALUES (${mainCaller.botId},${projectB},'revoked',1,${now},${now}),(${otherBotId},${projectB},'revoked',1,${now},${now})`;
      const deniedBothUngranted = yield* startChildWorker("req-wf-ancestor-ungranted-b", projectB);
      expect(deniedBothUngranted.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });
      expect(
        yield* sql`SELECT request_id FROM exodus_project_grant_requests WHERE status = 'pending'`,
      ).toEqual([]);

      // Restore ancestor grant, then archive and set deletion barrier -> both fail with target_invalidated.
      expect(
        (yield* grantProject("regrant-wf-ancestor-a", {
          botId: mainCaller.botId,
          projectId: projectA,
          expectedVersion: 2,
        })).outcome.kind,
      ).toBe("success");
      yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${mainCaller.botId}`;
      const archivedErr = yield* startChildWorker("req-wf-ancestor-archived", projectA);
      expect(archivedErr.outcome).toEqual({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
      yield* sql`
        UPDATE exodus_bots
        SET lifecycle = 'deleting', deletion_barrier_at = ${now}
        WHERE bot_id = ${mainCaller.botId}
      `;
      const deletingErr = yield* startChildWorker("req-wf-ancestor-deleting", projectA);
      expect(deletingErr.outcome).toEqual({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
      expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toHaveLength(1);
    }).pipe(Effect.provide(workflowWorkerLayer("work-svc-ancestor-"))),
);

it.effect(
  "restores sealed root workflow matterId for child workflow_step Workers, blocks new steps after pause, and keeps unlinked runs independent",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* grantProject("grant-wf-matter-ancestor", {
        botId: mainCaller.botId,
        projectId: projectA,
      });
      yield* grantProject("grant-wf-matter-child", {
        botId: otherBotId,
        projectId: projectA,
      });
      const sql = yield* SqlClient.SqlClient;
      const path = yield* Path.Path;
      const config = yield* ServerConfig;
      const projectRoot = path.join(config.stateDir, "project");
      const service = yield* WorkService;
      const grants = yield* AutomationGrants;
      const now = "2026-11-26T00:00:00.000Z";
      const instanceId = ProviderInstanceId.make("pi-main");
      yield* sql`
        UPDATE exodus_bots
        SET default_provider_instance_id = ${instanceId},
            default_model = 'openai/gpt-5',
            default_effort = 'off'
        WHERE bot_id IN (${mainCaller.botId}, ${otherBotId})
      `;
      yield* sql`
        INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectA}, 'Project A', ${projectRoot}, '[]', ${now}, ${now})
      `;

      const matterA = yield* changeMatter(operatorPrincipal, {
        action: "organize",
        requestId: RequestId.make("req-wf-matter-a"),
        draft: {
          text: {
            title: "Matter A",
            goal: "Keep child workflow Workers bound to sealed Matter A",
            decisions: "Matter A is the frozen workflow authority",
            progress: "",
            next: "Run active child workflow step",
            questions: [],
          },
          sources: [],
          documentIds: [],
        },
      });
      const matterB = yield* changeMatter(operatorPrincipal, {
        action: "organize",
        requestId: RequestId.make("req-wf-matter-b"),
        draft: {
          text: {
            title: "Matter B",
            goal: "Updated rule target that must not hijack an already-claimed workflow run",
            decisions: "Matter B applies only to future claims",
            progress: "",
            next: "Wait for a fresh delivery",
            questions: [],
          },
          sources: [],
          documentIds: [],
        },
      });

      const grantId = AutomationGrantId.make("grant-wf-matter");
      const audience = { kind: "bot_private", botId: otherBotId } as const;
      const allowedAction = (workflowName: string) =>
        ({
          schemaVersion: 1,
          executorKind: "deterministic_workflow",
          workflowName,
          workflowVersion: 1,
          audience,
        }) as const;
      const grantReceipt = yield* grants.dispatchCommand({
        command: "automation.putGrant",
        requestId: RequestId.make("req-wf-matter-grant"),
        expectedVersion: null,
        payload: {
          grantId,
          botId: otherBotId,
          projectId: projectA,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [{ ownerKind: "project", projectId: projectA }],
            triggers: ["webhook"],
            allowedActions: [allowedAction("parent"), allowedAction("mid"), allowedAction("child")],
            allowedToolIds: [],
            allowedAudiences: [audience],
            runtimeCeiling: { maxRuntimeMode: "approval-required" },
            minIntervalMs: 0,
            quotaWindowMs: 60_000,
            maxRunsPerWindow: 5,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 2,
            maxDepth: 5,
            maxFanOut: 6,
            allowWebhook: true,
            allowOfflineCatchup: false,
          },
        },
      });
      expect(grantReceipt.outcome.kind).toBe("success");

      const subscriptionId = ObservationSubscriptionId.make("sub:wf-matter");
      const ruleId = ObservationRuleId.make("rule:wf-matter");
      const plainRuleId = ObservationRuleId.make("rule:wf-plain");
      yield* createSubscriptionInTx({
        subscriptionId,
        sourceKind: "webhook",
        targetKey: "wf-matter-hook",
        credentialScopeKey: "project:wf-matter",
        filterDigest: "all",
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      const baseAction = {
        schemaVersion: 1 as const,
        executorKind: "deterministic_workflow" as const,
        workflowVersion: 1,
        audience,
        toolIds: [],
        subject: "Run root workflow",
        params: {},
      };
      for (const id of [ruleId, plainRuleId]) {
        yield* createRuleInTx({
          ruleId: id,
          subscriptionId,
          executorKind: "deterministic_workflow",
          responsibleBotId: otherBotId,
          targetProjectId: projectA,
          workflowName: "parent",
          creatorKind: "bot",
          grantId,
          grantRevision: Revision.make(1),
          action: baseAction,
          pendingProposal: null,
          resumeAfterSequence: null,
          coalesceWindowMs: 0,
          offlineCatchupEnabled: false,
          maxWakesPerWindow: 5,
          quotaWindowMs: 60_000,
          status: "active",
          createdAt: now,
          updatedAt: now,
        });
      }

      yield* sql`
        INSERT INTO workflow_runs (
          run_id, workflow, version, engine_tag, idempotency_key, title, input_json, status,
          parent_run_id, started_at, updated_at
        ) VALUES
          ('wf-matter-root', 'parent', 1, 'parent@1', 'observation:obs-deliv-wf-matter', 'Matter root run', '{}', 'waiting', NULL, ${now}, ${now}),
          ('wf-matter-mid', 'mid', 1, 'mid@1', 'wf-matter-mid-k', 'Matter mid run', '{}', 'waiting', 'wf-matter-root', ${now}, ${now}),
          ('wf-matter-child', 'child', 1, 'child@1', 'wf-matter-child-k', 'Matter child run', '{}', 'running', 'wf-matter-mid', ${now}, ${now}),
          ('wf-plain-obs-root', 'parent', 1, 'parent@1', 'observation:obs-deliv-wf-plain', 'Plain obs root run', '{}', 'waiting', NULL, ${now}, ${now}),
          ('wf-plain-obs-child', 'child', 1, 'child@1', 'wf-plain-obs-child-k', 'Plain obs child run', '{}', 'running', 'wf-plain-obs-root', ${now}, ${now}),
          ('wf-unlinked-root', 'parent', 1, 'parent@1', 'native-unlinked-root-k', 'Unlinked root run', '{}', 'waiting', NULL, ${now}, ${now}),
          ('wf-unlinked-child', 'child', 1, 'child@1', 'native-unlinked-child-k', 'Unlinked child run', '{}', 'running', 'wf-unlinked-root', ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO workflow_steps (run_id, name, kind, status, started_at)
        VALUES
          ('wf-matter-child', 'worker-step-active', 'agent', 'running', ${now}),
          ('wf-plain-obs-child', 'worker-step-plain', 'agent', 'running', ${now}),
          ('wf-unlinked-child', 'worker-step-unlinked', 'agent', 'running', ${now})
      `;

      // Claimed deterministic_execution deliveries freeze sealed_action_json at claim time.
      yield* sql`
        INSERT INTO exodus_observation_deliveries (
          delivery_id, subscription_id, rule_id, rule_version, channel, grant_id, grant_revision,
          coalesce_key, event_ids_json, source_refs_json, sealed_action_json, claim_generation,
          claimed_mono_ms, status, execution_ref, created_at, updated_at
        ) VALUES (
          'obs-deliv-wf-matter', ${subscriptionId}, ${ruleId}, 1, 'deterministic_execution', ${grantId}, 1,
          'wf-matter-root', '[]', '[]', ${JSON.stringify({
            schemaVersion: 1,
            targetKind: "deterministic_workflow",
            causalRootId: "occ-wf-matter-root",
            causalParentId: null,
            causalDepth: 0,
            disclosures: [],
            reportTargetConversationId: null,
            members: [],
            action: { ...baseAction, matterId: matterA.matterId },
            target: { botId: otherBotId, projectId: projectA, workflowName: "parent" },
          })}, 'claim-gen-wf-matter', 1, 'admitted', 'wf-matter-root', ${now}, ${now}
        ), (
          'obs-deliv-wf-plain', ${subscriptionId}, ${plainRuleId}, 1, 'deterministic_execution', ${grantId}, 1,
          'wf-plain-obs-root', '[]', '[]', ${JSON.stringify({
            schemaVersion: 1,
            targetKind: "deterministic_workflow",
            causalRootId: "occ-wf-plain-root",
            causalParentId: null,
            causalDepth: 0,
            disclosures: [],
            reportTargetConversationId: null,
            members: [],
            action: baseAction,
            target: { botId: otherBotId, projectId: projectA, workflowName: "parent" },
          })}, 'claim-gen-wf-plain', 1, 'admitted', 'wf-plain-obs-root', ${now}, ${now}
        )
      `;

      // Mutate the live rule after claim so it now points to Matter B; the claimed lineage must keep A.
      yield* sql`
        UPDATE exodus_observation_rules
        SET version = 2,
            action_json = json_set(action_json, '$.matterId', ${matterB.matterId}),
            updated_at = ${now}
        WHERE rule_id = ${ruleId}
      `;

      const startStepWorker = (
        requestId: string,
        runId: string,
        stepName: string,
        ancestorBotIds: ReadonlyArray<BotId> = [mainCaller.botId],
      ) =>
        service.startWorker(
          {
            requestId: RequestId.make(requestId),
            payload: {
              origin: {
                conversationId: null,
                bindingId: null,
                messageId: null,
                initiator: { kind: "workflow_step", runId, stepName },
                audience,
              },
              responsibleBotId: otherBotId,
              projectId: projectA,
              parentRunId: null,
              title: `Workflow step ${stepName}`,
              goal: `Execute ${stepName}`,
              completionCondition: "Report outcome",
              prompt: `Run ${stepName}`,
            },
          },
          { kind: "workflow_step", runId, stepName },
          { ancestorBotIds },
        );

      const childProject = { botId: otherBotId, projectId: projectA };
      const revoked = yield* revokeProject("revoke-wf-matter-child", {
        ...childProject,
        expectedVersion: 1,
      });
      expect(revoked.outcome.kind).toBe("success");
      const deniedStep = yield* startStepWorker(
        "req-wf-matter-without-grant",
        "wf-matter-child",
        "worker-step-active",
      );
      expect(deniedStep.outcome).toEqual({ kind: "error", error: { _tag: "permission_denied" } });
      expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toEqual([]);
      expect(yield* sql`SELECT request_id FROM exodus_project_grant_requests`).toEqual([]);
      const restored = yield* grantProject("restore-wf-matter-child", {
        ...childProject,
        expectedVersion: 2,
      });
      expect(restored.outcome.kind).toBe("success");
      // Active Matter A: child workflow step recovers sealed Matter A (never mutated rule Matter B) and records work_item_id.
      const activeReceipt = yield* startStepWorker(
        "req-wf-matter-active",
        "wf-matter-child",
        "worker-step-active",
      );
      if (activeReceipt.outcome.kind !== "success") {
        return yield* Effect.die(
          `Expected active workflow step Worker admission: ${JSON.stringify(activeReceipt.outcome)}`,
        );
      }
      const activeWork = decodeStartWorkerResult(activeReceipt.outcome.value);
      expect(activeWork.workItem.causalRootId).toBe("occ-wf-matter-root");
      expect(activeWork.workItem.causalDepth).toBe(3);
      expect(
        yield* sql<{
          readonly matterId: string;
          readonly matterVersion: number;
          readonly invalidated: number;
          readonly workItemId: string | null;
        }>`
          SELECT matter_id AS matterId, matter_version AS matterVersion,
                 invalidated, work_item_id AS workItemId
          FROM exodus_matter_work_requests
          WHERE work_item_id = ${activeWork.workItem.workItemId}
        `,
      ).toEqual([
        {
          matterId: matterA.matterId,
          matterVersion: matterA.version,
          invalidated: 0,
          workItemId: activeWork.workItem.workItemId,
        },
      ]);
      expect(
        yield* sql`SELECT work_item_id FROM exodus_matter_work_requests WHERE matter_id = ${matterB.matterId}`,
      ).toEqual([]);
      expect(yield* queryMatterWorkControl(operatorPrincipal, matterA.matterId)).toMatchObject({
        kind: "workControl",
        items: [
          expect.objectContaining({
            workItemId: activeWork.workItem.workItemId,
            attemptId: activeWork.attempt.attemptId,
            control: "allowed",
          }),
        ],
      });
      expect(yield* queryMatterWorkControl(operatorPrincipal, matterB.matterId)).toEqual({
        kind: "workControl",
        items: [],
      });

      // Pause Matter A while Matter B stays active -> new child step must be rejected without creating work or dispatch rows.
      yield* changeMatter(operatorPrincipal, {
        action: "status",
        matterId: matterA.matterId,
        expectedVersion: matterA.version,
        requestId: RequestId.make("req-wf-pause-matter-a"),
        status: "paused",
      });
      expect(yield* queryMatterWorkControl(operatorPrincipal, matterA.matterId)).toMatchObject({
        kind: "workControl",
        items: [
          expect.objectContaining({
            workItemId: activeWork.workItem.workItemId,
            control: "blocked",
          }),
        ],
      });
      yield* sql`
        INSERT INTO workflow_steps (run_id, name, kind, status, started_at)
        VALUES ('wf-matter-child', 'worker-step-paused', 'agent', 'running', ${now})
      `;
      const pausedResult = yield* Effect.result(
        startStepWorker("req-wf-matter-paused", "wf-matter-child", "worker-step-paused"),
      );
      const pausedOutcome = Result.isFailure(pausedResult)
        ? { kind: "error" as const, error: pausedResult.failure }
        : pausedResult.success.outcome;
      expect(pausedOutcome).toMatchObject({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
      expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toHaveLength(1);
      expect(
        yield* sql`SELECT effect_id FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'`,
      ).toHaveLength(1);

      // Unlinked workflows (both native and deterministic_execution without matterId) keep independent legacy behavior.
      const unlinkedReceipt = yield* startStepWorker(
        "req-wf-unlinked",
        "wf-unlinked-child",
        "worker-step-unlinked",
      );
      if (unlinkedReceipt.outcome.kind !== "success") {
        return yield* Effect.die(
          `Expected unlinked workflow step Worker admission: ${JSON.stringify(unlinkedReceipt.outcome)}`,
        );
      }
      const unlinkedWork = decodeStartWorkerResult(unlinkedReceipt.outcome.value);
      expect(unlinkedWork.workItem.causalRootId).toBe("workflow:wf-unlinked-root");
      expect(unlinkedWork.workItem.causalDepth).toBe(2);
      expect(
        yield* sql`SELECT work_item_id FROM exodus_matter_work_requests WHERE work_item_id = ${unlinkedWork.workItem.workItemId}`,
      ).toEqual([]);

      const plainObsReceipt = yield* startStepWorker(
        "req-wf-plain-obs",
        "wf-plain-obs-child",
        "worker-step-plain",
      );
      if (plainObsReceipt.outcome.kind !== "success") {
        return yield* Effect.die(
          `Expected plain deterministic_execution workflow step Worker admission: ${JSON.stringify(plainObsReceipt.outcome)}`,
        );
      }
      const plainObsWork = decodeStartWorkerResult(plainObsReceipt.outcome.value);
      expect(plainObsWork.workItem.causalRootId).toBe("occ-wf-plain-root");
      expect(plainObsWork.workItem.causalDepth).toBe(2);
      expect(
        yield* sql`SELECT work_item_id FROM exodus_matter_work_requests WHERE work_item_id = ${plainObsWork.workItem.workItemId}`,
      ).toEqual([]);

      expect(
        yield* sql<{
          readonly matterId: string;
          readonly invalidated: number;
          readonly workItemId: string | null;
        }>`
          SELECT matter_id AS matterId, invalidated, work_item_id AS workItemId
          FROM exodus_matter_work_requests
        `,
      ).toEqual([
        {
          matterId: matterA.matterId,
          invalidated: 1,
          workItemId: activeWork.workItem.workItemId,
        },
      ]);
      expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toHaveLength(3);
      expect(
        yield* sql`SELECT effect_id FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'`,
      ).toHaveLength(3);
    }).pipe(Effect.provide(workflowWorkerLayer("work-svc-wf-matter-"))),
);
