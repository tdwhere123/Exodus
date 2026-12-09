// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify the pinned fixture before registering tests.
import * as NodeFS from "node:fs";
import { it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId as NativeMessageId,
  NodeId,
  ProjectId,
  type ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  BindingId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceId,
  type AutomationGrantId,
} from "@exodus/contracts/protocol/identity";
import {
  BotArchiveCommand,
  BotPermanentDeleteCommand,
  BotRestoreCommand,
} from "@exodus/contracts/bot";
import { GrantBotProjectCommand, type ExecutionCallerContext } from "@exodus/contracts/access";
import { MessageId } from "@exodus/contracts/conversation";
import { StartWorkerResult, WorkCancelCommand } from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import { createAttachmentId } from "../../../src/content/attachment/attachmentStore.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { OrchestratorV2 } from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/engine/effects/EffectWorker.ts";
import * as EffectOutbox from "../../../src/execution/engine/journal/EffectOutbox.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { listAllBots, readBotById } from "../../../src/bot/identity/botStore.ts";
import * as Lifecycle from "../../../src/bot/lifecycle/lifecycleService.ts";
import {
  listDeletionStepsForJobInTx,
  readDeletionJobInTx,
} from "../../../src/bot/lifecycle/lifecycleStore.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import {
  makeObservationExecution,
  ObservationExecutionAdmission,
} from "../../../src/automation/delivery/observationExecution.ts";
import { grantObservationWorker } from "../../automation/delivery/observationWorker.testkit.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  listObservationRulesInTx,
  readCursorInTx,
  readSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { recordScheduledObservationInTx } from "../../../src/automation/delivery/webhookObservation.ts";
import * as Recovery from "../../../src/composition/startup/exodusRecoveryService.ts";
import { nativeRejectionPrefix } from "../../../src/execution/recovery/nativeEffectRecovery.ts";
import * as Barriers from "../../../src/execution/recovery/startupBarriers.ts";
import { createRoomInTx } from "../../../src/conversation/room/crud/roomStore.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { createFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import { readWorkItemInTx, recordAttemptTerminalInTx } from "../../../src/work/item/workStore.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeWorkerStart = Schema.decodeUnknownEffect(StartWorkerResult);

type LifecycleRecoveryCommandTag =
  | typeof BotArchiveCommand
  | typeof BotRestoreCommand
  | typeof BotPermanentDeleteCommand
  | "room.changeCoordinator"
  | typeof WorkCancelCommand;

const command = <K extends LifecycleRecoveryCommandTag>(
  requestId: string,
  name: K,
  payload: CommandEnvelope<K>["payload"],
): CommandEnvelope<K> =>
  ({
    requestId: RequestId.make(requestId),
    command: name,
    payload,
  }) as CommandEnvelope<K>;

const observation = Effect.fn("LifecycleRecoveryFixture.observation")(function* (
  name: string,
  projectId: ProjectId,
  caller: ExecutionCallerContext,
  exclusive: boolean,
  options?: {
    readonly offlineCatchup?: boolean;
    readonly grantId?: AutomationGrantId;
    readonly subscription?: Partial<Omit<ObservationSubscription, "version">>;
  },
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const sub = yield* createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make(name),
    sourceKind: "webhook",
    targetKey: name,
    credentialScopeKey: "project:test",
    filterDigest: "all",
    ownerKind: "project",
    ownerId: projectId,
    projectId,
    exclusiveBotId: exclusive ? caller.botId : null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt: now,
    updatedAt: now,
    ...options?.subscription,
  });
  yield* createRuleInTx({
    ruleId: ObservationRuleId.make(`rule:${name}`),
    subscriptionId: sub.subscriptionId,
    executorKind: "bot_worker",
    responsibleBotId: caller.botId,
    targetProjectId: projectId,
    workflowName: null,
    creatorKind: "user",
    grantId: options?.grantId ?? null,
    grantRevision: options?.grantId === undefined ? null : Revision.make(1),
    action: {
      schemaVersion: 1,
      executorKind: "bot_worker",
      subject: "Inspect recovered observation",
      params: {},
      toolIds: [],
      audience: { kind: "bot_private", botId: caller.botId },
    },
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs: 0,
    offlineCatchupEnabled: options?.offlineCatchup ?? false,
    maxWakesPerWindow: 1,
    quotaWindowMs: 60_000,
    status: "active",
    createdAt: options?.subscription?.createdAt ?? now,
    updatedAt: options?.subscription?.updatedAt ?? now,
  });
  return sub;
});

it.live("routes Main archive and restore through lifecycle admission without waking Pi", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness();
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const bots = yield* BotService;
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const primary = (yield* bots.createBot({ name: "Primary", identityColor: "sage" })).bot;
      expect(
        (yield* dispatch(
          command("archive-sole-main", BotArchiveCommand, {
            botId: primary.botId,
          }),
        )).outcome.kind,
      ).toBe("success");
      expect(yield* listAllBots()).toMatchObject([{ lifecycle: "archived", isMain: false }]);
      expect(
        (yield* dispatch(
          command("restore-sole-main", BotRestoreCommand, {
            botId: primary.botId,
          }),
        )).outcome.kind,
      ).toBe("success");
      expect(yield* readBotById(primary.botId)).toMatchObject({
        lifecycle: "active",
        isMain: false,
      });
      yield* bots.setMainBot({ botId: primary.botId });
      const sibling = (yield* bots.createBot({ name: "Sibling", identityColor: "blue" })).bot;
      expect(
        (yield* dispatch(
          command("no-successor", BotArchiveCommand, {
            botId: primary.botId,
          }),
        )).outcome.kind,
      ).toBe("error");
      const { room } = (yield* createRoomInTx({
        name: "Coordination",
        coordinatorBotId: primary.botId,
        memberBotIds: [sibling.botId],
      })).result;
      expect(
        (yield* dispatch(
          command("still-coordinator", BotArchiveCommand, {
            botId: primary.botId,
            successorMainBotId: sibling.botId,
          }),
        )).outcome.kind,
      ).toBe("error");
      expect(
        (yield* dispatch(
          command("transfer-coordinator", "room.changeCoordinator", {
            roomId: room.roomId,
            coordinatorBotId: sibling.botId,
            expectedRevision: room.revision,
          }),
        )).outcome.kind,
      ).toBe("success");
      expect(
        (yield* dispatch(
          command("with-successor", BotArchiveCommand, {
            botId: primary.botId,
            successorMainBotId: sibling.botId,
          }),
        )).outcome.kind,
      ).toBe("success");
      expect(yield* readBotById(sibling.botId)).toMatchObject({
        lifecycle: "active",
        isMain: true,
      });
      expect(
        (yield* dispatch(
          command("restore-primary", BotRestoreCommand, {
            botId: primary.botId,
          }),
        )).outcome.kind,
      ).toBe("success");
      expect(yield* readBotById(primary.botId)).toMatchObject({
        lifecycle: "active",
        isMain: false,
      });
      const sql = yield* SqlClient.SqlClient;
      expect(yield* sql`SELECT coordinator_bot_id AS coordinator FROM exodus_rooms`).toEqual([
        { coordinator: sibling.botId },
      ]);
      expect(pi.endpoint.requests).toHaveLength(0);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "resumes private cleanup after an active Pi session is fenced while shared sources remain",
  () =>
    Effect.gen(function* () {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        replies: [
          { chunks: [{ text: "The fixture acknowledged the first turn." }] },
          {
            chunks: [{ text: "This turn is held by the fixture." }],
            beforeReply: () => {
              entered.resolve();
              return release.promise;
            },
          },
        ],
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => release.resolve()));
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const bots = yield* BotService;
        const main = yield* MainService;
        const auth = yield* SourceAuthorization;
        const orchestrator = yield* OrchestratorV2;
        const sql = yield* SqlClient.SqlClient;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig;
        expect(config.stateDir).toBe(path.join(config.baseDir, "userdata"));
        const sessionsDir = path.join(config.baseDir, "pi", "agent", "sessions");
        yield* fs.makeDirectory(sessionsDir, { recursive: true });
        yield* Effect.gen(function* () {
          const dispatch = yield* makeCommandDispatch(operatorPrincipal);
          const model = {
            instanceId: pi.instanceId,
            model: "local-contract/baseline",
            effort: "off",
          } as const;
          const primary = (yield* bots.createBot({
            name: "Private Bot",
            identityColor: "sage",
            defaultModel: model,
          })).bot;
          const sibling = (yield* bots.createBot({
            name: "Sibling",
            identityColor: "blue",
            defaultModel: model,
          })).bot;
          const daemon = yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
          const first = (yield* main.send({
            botId: primary.botId,
            text: "Settle a first Pi turn.",
          })).result;
          const settled = yield* orchestrator
            .streamStoredEventsFrom({
              threadId: first.threadId,
              afterSequence: 0,
              eventType: "run.updated",
            })
            .pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.userMessageId === first.messageId &&
                  ["completed", "failed", "interrupted", "cancelled"].includes(
                    event.payload.status,
                  ),
              ),
              Stream.runHead,
              Effect.timeout("15 seconds"),
            );
          const settledEvent = Option.getOrThrow(settled).event;
          expect(settledEvent.type === "run.updated" && settledEvent.payload.status).toBe(
            "completed",
          );
          const active = (yield* main.send({
            botId: primary.botId,
            text: "Leave this Pi turn active.",
          })).result;
          yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("15 seconds"));
          const projection = yield* orchestrator.getThreadProjection(active.threadId);
          const turn = projection.runs.find((run) => run.userMessageId === active.messageId);
          expect(turn?.status).toBe("running");
          const caller = yield* auth.readLiveCallerByThread(active.threadId);
          if (caller === undefined || turn === undefined)
            return yield* Effect.die("Expected a live Main binding and run");
          const sessionFile = projection.providerThreads.find(
            (thread) => thread.id === turn.providerThreadId,
          )?.nativeThreadRef?.nativeId;
          if (sessionFile == null) return yield* Effect.die("Pi did not expose its session file");
          expect(yield* fs.exists(sessionFile)).toBe(true);
          const userFile = path.join(pi.cwd, "user-project.jsonl");
          yield* fs.writeFileString(userFile, "project file");
          const escapedSession = path.join(sessionsDir, "escaped.jsonl");
          yield* fs.symlink(userFile, escapedSession);
          const projects = yield* ProjectService;
          const projectId = ProjectId.make("shared-project");
          yield* projects.create({
            projectId,
            workspaceRoot: pi.cwd,
            title: "Shared project",
            commandId: CommandId.make("create-shared-project"),
          });
          const privateSource = yield* lookupFormalSource(
            SourceId.make(`main-message:${first.messageId}`),
          );
          if (privateSource === undefined)
            return yield* Effect.die("Expected the private Main source");
          expect((yield* auth.authorizeSourceRead(caller, privateSource)).decision).toBe("allow");

          const now = DateTime.formatIso(yield* DateTime.now);
          const { room } = (yield* createRoomInTx({
            name: "Shared Room",
            coordinatorBotId: sibling.botId,
            memberBotIds: [primary.botId],
          })).result;
          const roomSource = SourceId.make("room:lifecycle");
          const roomMessage = MessageId.make("room-message:lifecycle");
          yield* createFormalSource({
            sourceId: roomSource,
            revision: Revision.make(1),
            owner: { kind: "room", roomId: room.roomId },
            locator: { kind: "room_message", roomId: room.roomId, messageId: roomMessage },
            author: { kind: "bot", botId: primary.botId },
            publicationStatus: "committed",
            digest: "room-fact",
            createdAt: now,
          });
          yield* sql`
          INSERT INTO exodus_room_messages (message_id, room_id, seq, author_kind, author_bot_id,
            source_id, revision, publication_status, body_text, created_at, updated_at)
          VALUES (${roomMessage}, ${room.roomId}, 1, 'bot', ${primary.botId},
            ${roomSource}, 1, 'committed', 'Room fact', ${now}, ${now})
        `;
          const shared = yield* observation("shared", projectId, caller, false);
          const exclusive = yield* observation("private", projectId, caller, true);
          yield* sql`
          INSERT INTO exodus_ui_views (view_id, author_kind, author_bot_id, origin_binding_id,
            conversation_id, source_version, components_json, status, created_at, updated_at)
          VALUES ('private-view', 'bot', ${primary.botId}, ${caller.bindingId},
            ${caller.conversationId}, 1, '[]', 'active', ${now}, ${now})
        `;
          const htmlId = createAttachmentId(active.threadId, "html");
          const htmlFile = path.join(config.attachmentsDir, `${htmlId}.html`);
          yield* fs.writeFileString(htmlFile, "<p>Managed private HTML</p>");
          yield* sql`
            INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json,
              project_id, thread_id, workspace_strategy_json, model_selection_json,
              runtime_mode, interaction_mode, created_by, creation_source,
              created_at, updated_at, last_run_status, run_count)
            VALUES ('owned-schedule', 'Owned schedule', 'Run later', 0, '{}',
              ${projectId}, ${active.threadId}, '{}', '{}', 'full-access', 'default',
              'user', 'web', ${now}, ${now}, 'never', 0)
          `;
          yield* sql`
          CREATE TRIGGER fail_persona_cleanup BEFORE UPDATE ON exodus_persona_pointers
          WHEN OLD.owner_kind = 'bot'
          BEGIN SELECT RAISE(ABORT, 'Injected persona cleanup fault'); END
        `;
          const request = command("delete-primary", BotPermanentDeleteCommand, {
            botId: primary.botId,
            successorMainBotId: sibling.botId,
          });
          expect((yield* dispatch(request)).outcome.kind).toBe("success");
          const failed = yield* readDeletionJobInTx({ botId: primary.botId });
          expect(failed).toMatchObject({
            status: "failed_retryable",
            lastError: expect.stringContaining("Injected persona cleanup fault"),
          });
          if (failed === undefined) return yield* Effect.die("Expected a persisted cleanup job");
          expect(yield* readBotById(primary.botId)).toMatchObject({
            lifecycle: "deleting",
            isMain: false,
          });
          expect((yield* auth.authorizeSourceRead(caller, privateSource)).decision).toBe("deny");
          expect(
            (yield* dispatch(
              command("restore-deleting", BotRestoreCommand, {
                botId: primary.botId,
              }),
            )).outcome,
          ).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
          expect(
            (yield* Effect.result(main.send({ botId: primary.botId, text: "Must not reach Pi." })))
              ._tag,
          ).toBe("Failure");
          expect(
            yield* Effect.promise(() => pi.endpoint.requests[1]!.disconnected).pipe(
              Effect.timeout("15 seconds"),
            ),
          ).toBe(true);
          release.resolve();
          yield* Fiber.interrupt(daemon);
          yield* sql`DROP TRIGGER fail_persona_cleanup`;
          // The Pi harness writes to an isolated session root. Put the persisted
          // fixture file where the production server manages Pi sessions.
          const managedSession = path.join(sessionsDir, path.basename(sessionFile));
          yield* fs.copyFile(sessionFile, managedSession);
          yield* sql`
            UPDATE orchestration_v2_projection_provider_threads
            SET payload_json = json_set(payload_json, '$.nativeThreadRef.nativeId', ${managedSession})
            WHERE provider_thread_id = ${turn.providerThreadId}
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_provider_threads (
              provider_thread_id, thread_id, provider, driver, status, updated_at, payload_json
            )
            SELECT 'escaped-session', thread_id, provider, driver, 'unloaded', updated_at,
              json_set(payload_json, '$.id', 'escaped-session', '$.status', 'unloaded',
                '$.nativeThreadRef.nativeId', ${escapedSession})
            FROM orchestration_v2_projection_provider_threads
            WHERE provider_thread_id = ${turn.providerThreadId}
          `;
          yield* sql`
            CREATE TRIGGER fail_scheduled_cleanup BEFORE DELETE ON scheduled_tasks
            WHEN OLD.task_id = 'owned-schedule'
            BEGIN SELECT RAISE(ABORT, 'Injected scheduled cleanup fault'); END
          `;
          const lifecycle = yield* Lifecycle.LifecycleService;
          const interrupted = yield* lifecycle.runDeletionJob(failed.jobId);
          expect(interrupted?.job.lastError).toContain("Injected scheduled cleanup fault");
          expect(
            yield* sql`
            SELECT 1 AS deleted FROM orchestration_v2_projection_threads
            WHERE thread_id = ${active.threadId} AND deleted_at IS NOT NULL
          `,
          ).toEqual([{ deleted: 1 }]);
          const cleanupEffect = sql`
            SELECT status, outcome_code FROM orchestration_v2_effect_outbox
            WHERE thread_id = ${active.threadId} AND effect_type = 'scheduled-tasks.cleanup'
          `;
          expect(yield* cleanupEffect).toEqual([{ status: "pending", outcome_code: null }]);
          expect(
            yield* sql`SELECT task_id FROM scheduled_tasks WHERE thread_id = ${active.threadId}`,
          ).toEqual([{ task_id: "owned-schedule" }]);
          yield* sql`DROP TRIGGER fail_scheduled_cleanup`;

          const recovered = yield* Effect.flatMap(Recovery.ExodusRecoveryService, (service) =>
            service.recoverOnStartup(),
          ).pipe(Effect.provide(Recovery.layer.pipe(Layer.provide(Barriers.layer))));
          expect(
            recovered.deletionJobs,
            (yield* readDeletionJobInTx({ jobId: failed.jobId }))?.lastError ?? "",
          ).toEqual([{ botId: primary.botId, jobId: failed.jobId, status: "completed" }]);
          expect(
            (yield* listDeletionStepsForJobInTx(failed.jobId)).map(({ attempts }) => attempts),
          ).toEqual([1, 1, 1, 2, 2, 1, 1, 1]);
          expect(yield* cleanupEffect).toEqual([{ status: "pending", outcome_code: null }]);
          expect(
            yield* sql`SELECT task_id FROM scheduled_tasks WHERE thread_id = ${active.threadId}`,
          ).toEqual([]);
          expect(yield* fs.exists(managedSession), managedSession).toBe(false);
          expect(yield* fs.exists(escapedSession)).toBe(true);
          expect(yield* fs.exists(htmlFile)).toBe(false);
          expect(yield* readBotById(primary.botId)).toMatchObject({ lifecycle: "deleted" });
          expect(yield* readBotById(sibling.botId)).toMatchObject({
            lifecycle: "active",
            isMain: true,
          });
          expect(
            yield* sql`SELECT owner_id AS owner FROM exodus_persona_versions WHERE owner_kind = 'bot'`,
          ).toEqual([{ owner: sibling.botId }]);
          expect(yield* sql`SELECT view_id FROM exodus_ui_views`).toEqual([]);
          expect(
            yield* sql`SELECT author_bot_id AS author, body_text AS text FROM exodus_room_messages`,
          ).toEqual([{ author: primary.botId, text: "Room fact" }]);
          expect(yield* readSubscriptionInTx(exclusive.subscriptionId)).toMatchObject({
            status: "deleted",
          });
          expect(yield* readSubscriptionInTx(shared.subscriptionId)).toMatchObject({
            status: "active",
          });
          expect(yield* listObservationRulesInTx(shared.subscriptionId)).toEqual([]);
          yield* sql.withTransaction(
            recordScheduledObservationInTx({
              subscription: shared,
              dedupeKey: "fact-after-deletion",
              occurredAt: now,
              now,
              relayReceivedAt: null,
              summaryTitle: "Shared observation after deletion",
              group: "live",
              payload: {},
            }),
          );
          expect(
            yield* sql`SELECT summary_title AS summary FROM exodus_observation_events`,
          ).toEqual([{ summary: "Shared observation after deletion" }]);
          expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
          expect(yield* fs.readFileString(userFile)).toBe("project file");
          expect(pi.endpoint.requests).toHaveLength(2);
        });
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

const provisionObservationMain = Effect.fn("LifecycleRecoveryFixture.provisionObservationMain")(
  function* (pi: Effect.Success<ReturnType<typeof makePiTestHarness>>) {
    const bots = yield* BotService;
    const projects = yield* ProjectService;
    const dispatch = yield* makeCommandDispatch(operatorPrincipal);
    const orchestrator = yield* OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const projectId = ProjectId.make("boot-observation");
    const threadId = ThreadId.make("boot-main");
    const bindingId = BindingId.make("boot-binding");
    const now = DateTime.formatIso(yield* DateTime.now);
    const model = "local-contract/baseline";
    yield* projects.create({
      commandId: CommandId.make("boot-project"),
      projectId,
      title: "Observed project",
      workspaceRoot: pi.cwd,
    });
    const { bot, mainConversation } = yield* bots.createBot({
      name: "Active observer",
      identityColor: "green",
      defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
    });
    expect(
      (yield* dispatch({
        requestId: RequestId.make("boot-grant"),
        command: GrantBotProjectCommand,
        expectedVersion: null,
        payload: {
          botId: bot.botId,
          projectId,
          reason: "Observe the project during the recovery fixture",
        },
      })).outcome.kind,
    ).toBe("success");
    yield* sql`
      INSERT INTO exodus_execution_bindings (binding_id, conversation_id, bot_id, kind,
        generation, project_id, cwd, thread_id, status, version, created_at, updated_at)
      VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main',
        1, ${projectId}, ${pi.cwd}, ${threadId}, 'valid', 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_current_bindings (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
      VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main', 1, ${now})
    `;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("boot-main-thread"),
      threadId,
      projectId,
      title: "Observation Main",
      modelSelection: { instanceId: pi.instanceId, model },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    return {
      botId: bot.botId,
      projectId,
      threadId,
      conversationId: mainConversation.conversationId,
      bindingId,
      kind: "bot_main",
      generation: 1,
    } satisfies ExecutionCallerContext;
  },
);

const seedRuntimeRequests = Effect.fn("LifecycleRecoveryFixture.seedRuntimeRequests")(function* (
  threadId: ThreadId,
) {
  const sink = yield* EventSinkV2;
  const now = yield* DateTime.now;
  const approvalId = RuntimeRequestId.make("lost-approval");
  const questionId = RuntimeRequestId.make("durable-question");
  const questionNodeId = NodeId.make("question-node");
  const live = { type: "live", providerSessionId: ProviderSessionId.make("lost-session") } as const;
  yield* sink.write({
    events: [
      ...(
        [
          ["permission", approvalId, NodeId.make("approval-node")],
          ["user_input", questionId, questionNodeId],
        ] as const
      ).map(([kind, id, nodeId]) => ({
        id: EventId.make(`event:${id}`),
        type: "runtime-request.updated" as const,
        threadId,
        nodeId,
        occurredAt: now,
        payload: {
          id,
          nodeId,
          kind,
          status: "pending" as const,
          providerTurnId: null,
          nativeRequestRef: null,
          createdAt: now,
          resolvedAt: null,
          responseCapability: live,
        },
      })),
      {
        id: EventId.make("durable-question-card"),
        type: "turn-item.updated",
        threadId,
        nodeId: questionNodeId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("question-card"),
          threadId,
          runId: null,
          nodeId: questionNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          type: "user_input_request",
          requestId: questionId,
          status: "pending",
          title: null,
          questions: [
            {
              id: "next",
              question: "Which source?",
              header: "Source",
              multiSelect: false,
              required: true,
              options: [{ label: "Project", description: "Use the project source" }],
            },
          ],
          startedAt: now,
          completedAt: null,
          updatedAt: now,
        },
      },
    ],
  });
  return { approvalId, questionId };
});

const seedInterruptedWork = Effect.fn("LifecycleRecoveryFixture.seedInterruptedWork")(function* (
  caller: Awaited<Effect.Success<ReturnType<typeof provisionObservationMain>>>,
  providerInstanceId: ProviderInstanceId,
) {
  const main = yield* MainService;
  const work = yield* WorkService;
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const seedRunId = RunId.make("run:seed-interrupted-work");
  const makeSeedRunPayload = (status: "running" | "completed") =>
    JSON.stringify({
      id: seedRunId,
      threadId: caller.threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "local-contract/baseline" },
      providerThreadId: null,
      userMessageId: "msg:seed-interrupted-work",
      rootNodeId: "node-seed-work",
      activeAttemptId: null,
      status,
      requestedAt: now,
      startedAt: now,
      completedAt: status === "completed" ? now : null,
      checkpointId: null,
      contextHandoffId: null,
    });
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
    ) VALUES (
      ${seedRunId}, ${caller.threadId}, 1, 'pi', 'running', ${now},
      ${makeSeedRunPayload("running")}, ${providerInstanceId}
    )
  `;
  const start = Effect.fn("LifecycleRecoveryFixture.startWorker")(function* (label: string) {
    const receipt = yield* work.startWorker(
      {
        requestId: RequestId.make(label),
        payload: {
          origin: {
            bindingId: caller.bindingId,
            conversationId: caller.conversationId,
            messageId: null,
            initiator: { kind: "bot", botId: caller.botId },
            audience: { kind: "bot_private", botId: caller.botId },
          },
          responsibleBotId: caller.botId,
          projectId: caller.projectId,
          goal: label,
          completionCondition: "Return a result",
          prompt: label,
        },
      },
      { kind: "bot", caller, runId: seedRunId },
    );
    if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
    return yield* decodeWorkerStart(receipt.outcome.value);
  });
  const cancelled = yield* start("Cancel before dispatch");
  const failed = yield* start("Interrupted after native rejection");
  yield* sql`
    UPDATE orchestration_v2_projection_runs
    SET status = 'completed', completed_at = ${now}, payload_json = ${makeSeedRunPayload("completed")}
    WHERE run_id = ${seedRunId}
  `;
  expect(
    (yield* main.dispatch(
      command("cancel-before-boot", WorkCancelCommand, {
        workItemId: cancelled.workItem.workItemId,
        expectedVersion: cancelled.workItem.version,
      }),
    )).outcome.kind,
  ).toBe("success");
  yield* sql`
    UPDATE orchestration_v2_effect_outbox SET status = 'failed', outcome_code = 'failed', last_error = ${nativeRejectionPrefix}
    WHERE thread_id = ${failed.childThreadId} AND effect_type = 'exodus.native.dispatch'
  `;
  return { cancelled, failed };
});

it.live(
  "keeps startup dispatch parked through recovery and starts only one authorized offline Worker",
  () =>
    Effect.gen(function* () {
      const received = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [{ text: "Observed the shared sources." }],
            beforeReply: () => {
              received.resolve();
              return Promise.resolve();
            },
          },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      const registered = yield* Deferred.make<void>();
      const liveRegistry = yield* Deferred.make<Barriers.StartupBarrierRegistry["Service"]>();
      const parked = Deferred.succeed(registered, undefined).pipe(
        Effect.andThen(Deferred.await(liveRegistry)),
        Effect.flatMap((barriers) => barriers.awaitReady),
      );
      const ingress = Layer.mock(Barriers.StartupBarrierRegistry)({
        awaitReady: parked,
        assertBarriersLoaded: () => {
          throw new Error("Use the persisted barrier registry");
        },
        isBlocked: () => {
          throw new Error("Use the persisted barrier registry");
        },
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const registry = yield* Barriers.StartupBarrierRegistry;
        yield* Deferred.succeed(liveRegistry, registry);
        const main = yield* MainService;
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const bots = yield* BotService;
        const orchestrator = yield* OrchestratorV2;
        const caller = yield* provisionObservationMain(pi);
        const lostRequests = yield* seedRuntimeRequests(caller.threadId);
        const work = yield* seedInterruptedWork(caller, pi.instanceId);
        expect(
          (yield* dispatch(
            command("archive-with-active-work", BotArchiveCommand, {
              botId: caller.botId,
            }),
          )).outcome.kind,
        ).toBe("error");
        const archived = (yield* bots.createBot({
          name: "Archived Bot",
          identityColor: "sage",
          defaultModel: {
            instanceId: pi.instanceId,
            model: "local-contract/baseline",
            effort: "off",
          },
        })).bot;
        const { result: blocked } = yield* main.send({
          botId: archived.botId,
          text: "Blocked ghost wake",
        });
        expect(
          (yield* dispatch(
            command("archive-ghost-owner", BotArchiveCommand, {
              botId: archived.botId,
            }),
          )).outcome.kind,
        ).toBe("success");
        yield* sql`UPDATE orchestration_v2_effect_outbox
        SET status = 'pending', outcome_code = NULL, completed_at = NULL, last_error = NULL WHERE thread_id = ${blocked.threadId}`;

        const now = yield* DateTime.now;
        const beforeBoot = DateTime.formatIso(DateTime.subtract(now, { minutes: 2 }));
        const { grantId } = yield* grantObservationWorker({
          id: "grant:startup-observation",
          botId: caller.botId,
          projectId: caller.projectId,
          triggers: ["schedule", "webhook"],
          allowOfflineCatchup: true,
        });
        const defaultSchedule = yield* observation(
          "default-schedule",
          caller.projectId,
          caller,
          false,
          {
            grantId,
            subscription: {
              sourceKind: "schedule",
              schedule: { type: "interval", everyMs: 60_000 },
              nextDueAt: beforeBoot,
              createdAt: beforeBoot,
              updatedAt: beforeBoot,
            },
          },
        );
        const shared = yield* observation("shared-catchup", caller.projectId, caller, false, {
          offlineCatchup: true,
          grantId,
          subscription: { createdAt: beforeBoot, updatedAt: beforeBoot },
        });
        const snapshot = yield* observation("project-snapshot", caller.projectId, caller, false, {
          subscription: {
            sourceKind: "pull_request",
            createdAt: beforeBoot,
            updatedAt: beforeBoot,
          },
        });
        yield* sql`INSERT INTO exodus_observation_cursors (subscription_id, cursor_value, coverage_mode,
        covered_from_at, covered_through_at, last_sync_at, version)
        VALUES (${snapshot.subscriptionId}, 'snapshot', 'latest_snapshot', ${beforeBoot}, ${beforeBoot}, ${beforeBoot}, 1)`;
        const offline = yield* Effect.forEach(["earlier", "later"], (key) =>
          sql.withTransaction(
            recordScheduledObservationInTx({
              subscription: shared,
              dedupeKey: key,
              occurredAt: beforeBoot,
              now: beforeBoot,
              relayReceivedAt: null,
              summaryTitle: `Shared source ${key}`,
              payload: { raw: "PRIVATE_EVENT_BODY_EXCLUDED" },
              group: key,
            }),
          ),
        );
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        yield* outbox.enqueue([
          {
            id: "native-unproven",
            commandId: CommandId.make("unproven-dispatch"),
            threadId: caller.threadId,
            request: {
              type: "exodus.native.dispatch",
              create: null,
              message: {
                type: "message.dispatch",
                messageId: NativeMessageId.make("lost-native"),
                text: "Do not resend unproven effects",
                attachments: [],
                createdBy: "user",
                creationSource: "web",
                dispatchMode: { type: "start_immediately" },
              },
            },
          },
        ]);
        yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'running', attempt_count = 1
        WHERE effect_id = 'native-unproven'`;
        yield* Deferred.await(registered).pipe(Effect.timeout("5 seconds"));
        expect(pi.endpoint.requests).toHaveLength(0);
        expect(yield* readCursorInTx(defaultSchedule.subscriptionId)).toBeUndefined();
        expect(
          yield* sql`SELECT status, outcome_code FROM orchestration_v2_effect_outbox WHERE thread_id = ${blocked.threadId}`,
        ).toEqual([{ status: "pending", outcome_code: null }]);

        const report = yield* Effect.flatMap(Recovery.ExodusRecoveryService, (service) =>
          service.recoverOnStartup(),
        ).pipe(Effect.provide(Recovery.layer));
        expect(report.barriers.archivedBotIds.has(archived.botId)).toBe(true);
        expect(report.barriers.cancelledEffects).toBeGreaterThan(0);
        expect(report.unknownEffectsHeld).toBe(1);
        expect(
          yield* sql`
          SELECT status, outcome_code FROM orchestration_v2_effect_outbox WHERE effect_id = 'native-unproven'
        `,
        ).toEqual([{ status: "cancelled", outcome_code: "unknown_native_effect" }]);
        expect(report.observationRecovery.cursorCounts).toEqual([
          { coverageMode: "full_catchup", count: 1 },
          { coverageMode: "history_gap", count: 1 },
          { coverageMode: "latest_snapshot", count: 1 },
        ]);
        expect(yield* readSubscriptionInTx(shared.subscriptionId)).toMatchObject({
          status: "active",
        });
        const defaultDeliveries = yield* sql<{ status: string }>`
          SELECT status FROM exodus_observation_deliveries
          WHERE subscription_id = ${defaultSchedule.subscriptionId} AND channel = 'worker_execution'
        `;
        expect(defaultDeliveries.length).toBeGreaterThan(0);
        expect([...new Set(defaultDeliveries.map(({ status }) => status))]).toEqual([
          "suppressed_offline",
        ]);
        const recovered = yield* orchestrator.getThreadProjection(caller.threadId);
        expect(
          recovered.runtimeRequests.find(({ id }) => id === lostRequests.approvalId),
        ).toMatchObject({
          status: "expired",
          responseCapability: { type: "not_resumable" },
        });
        expect(
          recovered.runtimeRequests.find(({ id }) => id === lostRequests.questionId),
        ).toMatchObject({
          status: "pending",
          responseCapability: { type: "message" },
        });
        const cancelled = yield* readWorkItemInTx(work.cancelled.workItem.workItemId);
        expect(cancelled).toMatchObject({ status: "cancelled", result: null });
        const late = yield* recordAttemptTerminalInTx({
          attemptId: work.cancelled.attempt.attemptId,
          outcome: "failed",
          result: null,
        }).pipe(Effect.result);
        expect(Result.isFailure(late) && late.failure).toEqual({ _tag: "target_invalidated" });
        expect(yield* readWorkItemInTx(work.cancelled.workItem.workItemId)).toEqual(cancelled);
        expect(yield* readWorkItemInTx(work.failed.workItem.workItemId)).toMatchObject({
          status: "waiting",
          waitingReason: "failed",
        });
        expect(pi.endpoint.requests).toHaveLength(0);

        yield* registry.markReady;
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        yield* makeObservationExecution(yield* ObservationExecutionAdmission)
          .drain()
          .pipe(Effect.provide(ServerSettings.layerTest()));
        expect(
          yield* sql`SELECT status FROM exodus_observation_deliveries
        WHERE subscription_id = ${shared.subscriptionId} AND channel = 'worker_execution'
        ORDER BY status`,
        ).toEqual([{ status: "admitted" }, { status: "suppressed_offline" }]);
        yield* Effect.promise(() => received.promise).pipe(Effect.timeout("15 seconds"));
        expect(pi.endpoint.requests).toHaveLength(1);
        const prompt = pi.endpoint.requests[0]!.rawBody;
        for (const { event } of offline) expect(prompt).toContain(event.sourceRef.sourceId);
        expect(prompt).not.toContain("PRIVATE_EVENT_BODY_EXCLUDED");
        expect(prompt).not.toContain("Blocked ghost wake");
        expect(prompt).not.toContain("Do not resend unproven effects");
        expect((yield* orchestrator.getThreadProjection(caller.threadId)).runs).toEqual(
          recovered.runs,
        );
      }).pipe(
        Effect.provide(
          Layer.merge(EffectOutbox.layer, Barriers.layer).pipe(
            Layer.provideMerge(productionPiLayer(pi).pipe(Layer.provide(ingress))),
          ),
        ),
      );
    }).pipe(Effect.provide(piTestServices)),
);
