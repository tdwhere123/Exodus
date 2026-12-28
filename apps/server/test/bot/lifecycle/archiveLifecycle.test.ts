import { assert, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import {
  MessageId as NativeMessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  BotArchiveCommand,
  BotDeletionJobId,
  BotRestoreCommand,
  type BotArchiveResult,
  type BotRestoreResult,
} from "@exodus/contracts/bot";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { MessageId } from "@exodus/contracts/conversation";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as ManagedProjectFolders from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { layerSourceAuthorizationWithFolders } from "../../access/session/Authorization.testkit.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import {
  createBotInTx,
  readBotById,
  updateBotAvatarInTx,
} from "../../../src/bot/identity/botStore.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  listDueSubscriptionsInTx,
  listObservationRulesInTx,
  nextBotlessScheduleDueAt,
  readSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { makeScheduledObservation } from "../../../src/automation/delivery/scheduledObservation.ts";
import { makeProjectionSubscription } from "../../../src/transport/ws/streams/ProjectionStream.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { createRoomInTx } from "../../../src/conversation/room/crud/roomStore.ts";
import { createFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import { createWorkItemWithInitialAttemptInTx } from "../../../src/work/item/workStore.ts";
import { layerBotLifecycleParticipants } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import {
  BotArchiveBlockedError,
  archiveBotInTx,
  buildArchiveLifecycleCommandWrite,
  inspectArchiveImpactInTx,
  restoreBotInTx,
} from "../../../src/bot/lifecycle/archiveLifecycle.ts";
import {
  listDeletionBarrierBotIdsInTx,
  listDeletionStepsForJobInTx,
  listIncompleteDeletionJobsInTx,
} from "../../../src/bot/lifecycle/lifecycleStore.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const projectId = ProjectId.make("proj-lifecycle");
const providerInstanceId = ProviderInstanceId.make("pi");
const isBotArchiveBlockedError = Schema.is(BotArchiveBlockedError);

const makeTestLayer = () =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-lifecycle-test-" });
      const foldersLayer = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/fixture",
      });
      const configLayer = Layer.mock(ServerConfig.ServerConfig)({
        stateDir,
        settings: DEFAULT_SERVER_SETTINGS,
      } as unknown as ServerConfig.ServerConfig["Service"]);
      const dbLayer = Sqlite.layerFromPath(path.join(stateDir, "state.sqlite"));
      return Layer.mergeAll(
        layerSourceAuthorizationWithFolders(foldersLayer),
        admissionLayer,
        PersonaDocuments.layer,
        layerBotLifecycleParticipants,
      ).pipe(
        Layer.provideMerge(EventStore.layer),
        Layer.provideMerge(dbLayer),
        Layer.provideMerge(configLayer),
      );
    }),
  ).pipe(Layer.provideMerge(NodeServices.layer));

function commandEnvelope<K extends typeof BotArchiveCommand | typeof BotRestoreCommand>(
  requestId: string,
  command: K,
  payload: Omit<CommandEnvelope<K>["payload"], "expectedVersion">,
  expectedVersion: number | null = null,
): CommandEnvelope<K> {
  return {
    requestId: RequestId.make(requestId),
    command,
    payload: {
      ...payload,
      ...(expectedVersion === null ? {} : { expectedVersion: EntityVersion.make(expectedVersion) }),
    },
  } as CommandEnvelope<K>;
}

function dispatchLifecycle<
  E extends CommandEnvelope<typeof BotArchiveCommand | typeof BotRestoreCommand>,
>(envelope: E) {
  return Effect.gen(function* () {
    const admission = yield* CommandAdmission;
    return yield* admission.admit(envelope, buildArchiveLifecycleCommandWrite(envelope));
  });
}

const seedBinding = Effect.fn("LifecycleTest.seedBinding")(function* (input: {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly kind: "bot_main" | "room_member" | "bot_fork" | "ephemeral_worker";
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, invalidation_reason, version, created_at, updated_at
    ) VALUES (
      ${input.bindingId}, ${input.conversationId}, ${input.botId}, ${input.kind}, 1,
      ${input.projectId}, '/workspace', ${input.threadId}, 'valid', NULL, 1, ${timestamp}, ${timestamp}
    )
  `;
});

it.effect(
  "requires successor for multi-Bot Main archive, transfers isMain atomically, and emits projection deltas",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const subscribe = yield* makeProjectionSubscription();

      const first = yield* sql.withTransaction(
        createBotInTx({ name: "Orchid", identityColor: "sage" }),
      );
      const second = yield* sql.withTransaction(
        createBotInTx({ name: "Cedar", identityColor: "blue" }),
      );
      const mainBot = first.result.bot;
      const otherBot = second.result.bot;
      assert.isTrue(mainBot.isMain);
      assert.isFalse(otherBot.isMain);

      const impact = yield* inspectArchiveImpactInTx(mainBot.botId);
      assert.isTrue(impact.isMain);
      assert.isFalse(impact.isSoleActiveBot);
      assert.isFalse(impact.returnsToOnboarding);
      assert.isFalse(impact.canArchive);
      assert.deepStrictEqual(impact.blockers, [
        { kind: "main_bot_successor_required", candidateBotIds: [otherBot.botId] },
      ]);

      const blockedDirect = yield* Effect.flip(
        archiveBotInTx({ botId: mainBot.botId, expectedVersion: mainBot.version }),
      );
      assert.isTrue(isBotArchiveBlockedError(blockedDirect));
      if (isBotArchiveBlockedError(blockedDirect)) {
        assert.deepStrictEqual(blockedDirect.blockers, [
          { kind: "main_bot_successor_required", candidateBotIds: [otherBot.botId] },
        ]);
      }

      const blockedReceipt = yield* dispatchLifecycle(
        commandEnvelope("req-archive-no-successor", BotArchiveCommand, { botId: mainBot.botId }, 1),
      );
      assert.deepStrictEqual(blockedReceipt.outcome, {
        kind: "error",
        error: { _tag: "target_invalidated" },
      });

      const selfSuccessorErr = yield* Effect.flip(
        archiveBotInTx({
          botId: mainBot.botId,
          successorMainBotId: mainBot.botId,
        }),
      );
      expect(selfSuccessorErr._tag).toBe("target_invalidated");

      const staleVersionReceipt = yield* dispatchLifecycle(
        commandEnvelope(
          "req-archive-stale-version",
          BotArchiveCommand,
          { botId: mainBot.botId, successorMainBotId: otherBot.botId },
          99,
        ),
      );
      assert.deepStrictEqual(staleVersionReceipt.outcome, {
        kind: "error",
        error: { _tag: "version_conflict", expectedVersion: 99, actualVersion: 1 },
      });

      const archiveReceipt = yield* dispatchLifecycle(
        commandEnvelope(
          "req-archive-main-ok",
          BotArchiveCommand,
          { botId: mainBot.botId, successorMainBotId: otherBot.botId },
          1,
        ),
      );
      assert.equal(archiveReceipt.outcome.kind, "success");
      if (archiveReceipt.outcome.kind !== "success") return yield* Effect.die("Expected success");
      const archived = archiveReceipt.outcome.value as unknown as BotArchiveResult;
      assert.equal(archived.bot.botId, mainBot.botId);
      assert.equal(archived.bot.lifecycle, "archived");
      assert.isFalse(archived.bot.isMain);
      assert.equal(archived.promotedMainBotId, otherBot.botId);
      assert.isFalse(archived.returnedToOnboarding);

      const updatedOther = yield* readBotById(otherBot.botId);
      assert.isTrue(updatedOther?.isMain);
      assert.equal(updatedOther?.version, 2);

      // Zero outbox effects emitted on archive.
      assert.deepStrictEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_effect_outbox`, [
        { count: 0 },
      ]);

      // Projection snapshot reflects both archived bot and promoted Main Bot.
      const streamItems = yield* subscribe({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
      );
      const bots = streamItems
        .filter((item) => item.kind === "snapshot")
        .flatMap(({ snapshot }) => snapshot.bots);
      const mainSnapshot = bots.find((b) => b.botId === mainBot.botId);
      const otherSnapshot = bots.find((b) => b.botId === otherBot.botId);
      expect(mainSnapshot).toMatchObject({ lifecycle: "archived", isMain: false, version: 2 });
      expect(otherSnapshot).toMatchObject({ lifecycle: "active", isMain: true, version: 2 });
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "rejects Room Coordinator, active WorkItem, and pending RecipientDelivery blockers atomically",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const first = yield* sql.withTransaction(
        createBotInTx({ name: "Mint", identityColor: "sage" }),
      );
      const second = yield* sql.withTransaction(
        createBotInTx({ name: "Birch", identityColor: "amber" }),
      );
      const botA = first.result.bot;
      const botB = second.result.bot;
      const convA = first.result.mainConversation.conversationId;
      const bindA = BindingId.make("bind-bot-a-main");
      yield* seedBinding({
        bindingId: bindA,
        conversationId: convA,
        botId: botA.botId,
        kind: "bot_main",
        projectId: null,
        threadId: ThreadId.make("thread-bot-a-main"),
      });

      const createdRoom = yield* sql.withTransaction(
        createRoomInTx({
          name: "Blockers Room",
          coordinatorBotId: botA.botId,
          memberBotIds: [botB.botId],
          projectId: null,
        }),
      );
      const room = createdRoom.result.room;
      const roomConvId = createdRoom.result.conversation.conversationId;
      const roomBindA = BindingId.make("bind-bot-a-room");
      yield* seedBinding({
        bindingId: roomBindA,
        conversationId: roomConvId,
        botId: botA.botId,
        kind: "room_member",
        projectId: null,
        threadId: ThreadId.make("thread-bot-a-room"),
      });

      const activeWorkItemId = WorkItemId.make("work-active-1");
      const activeWorkerBindId = BindingId.make("bind-worker-active");
      const activeWorkerThreadId = ThreadId.make("thread-worker-active");
      yield* seedBinding({
        bindingId: activeWorkerBindId,
        conversationId: convA,
        botId: botA.botId,
        kind: "ephemeral_worker",
        projectId: null,
        threadId: activeWorkerThreadId,
      });
      yield* createWorkItemWithInitialAttemptInTx({
        workItemId: activeWorkItemId,
        goal: "Run check",
        completionCondition: "Check done",
        origin: {
          conversationId: convA,
          bindingId: bindA,
          messageId: null,
          initiator: { kind: "bot", botId: botA.botId },
          audience: { kind: "bot_private", botId: botA.botId },
        },
        responsibleBotId: botA.botId,
        projectId: null,
        bindingId: activeWorkerBindId,
        childThreadId: activeWorkerThreadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
      });

      // Completed and cancelled WorkItems must NOT block archiving.
      const completedWorkId = WorkItemId.make("work-done-1");
      const doneWorkerBindId = BindingId.make("bind-worker-done");
      const doneWorkerThreadId = ThreadId.make("thread-worker-done");
      yield* seedBinding({
        bindingId: doneWorkerBindId,
        conversationId: convA,
        botId: botA.botId,
        kind: "ephemeral_worker",
        projectId: null,
        threadId: doneWorkerThreadId,
      });
      yield* createWorkItemWithInitialAttemptInTx({
        workItemId: completedWorkId,
        goal: "Finished check",
        completionCondition: "Done",
        origin: {
          conversationId: convA,
          bindingId: bindA,
          messageId: null,
          initiator: { kind: "bot", botId: botA.botId },
          audience: { kind: "bot_private", botId: botA.botId },
        },
        responsibleBotId: botA.botId,
        projectId: null,
        bindingId: doneWorkerBindId,
        childThreadId: doneWorkerThreadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
      });
      yield* sql`UPDATE exodus_work_items SET status = 'completed' WHERE work_item_id = ${completedWorkId}`;

      // Seed a Room message + SourceRef + pending (unknown) delivery + settled (cancelled) delivery.
      const roomMsgId = MessageId.make("room-msg-1");
      const roomSrcId = SourceId.make("source-room-msg-1");
      yield* createFormalSource({
        sourceId: roomSrcId,
        revision: Revision.make(1),
        owner: { kind: "room", roomId: room.roomId },
        locator: { kind: "room_message", roomId: room.roomId, messageId: roomMsgId },
        digest: "digest-1",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: timestamp,
      });
      yield* sql`
        INSERT INTO exodus_room_messages (
          message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
          publication_status, reply_to_message_id, mentions_json, body_text, created_at, updated_at
        ) VALUES (
          ${roomMsgId}, ${room.roomId}, 1, 'user', NULL, ${roomSrcId}, 1,
          'committed', NULL, '[]', 'Hello room', ${timestamp}, ${timestamp}
        )
      `;
      const pendingDeliveryId = DeliveryId.make("delivery-pending-unknown");
      yield* sql`
        INSERT INTO exodus_recipient_deliveries (
          delivery_id, room_id, message_id, message_revision, recipient_bot_id,
          binding_id, binding_generation, command_id, status, frozen_input_json,
          retry_count, version, created_at, updated_at
        ) VALUES (
          ${pendingDeliveryId}, ${room.roomId}, ${roomMsgId}, 1, ${botA.botId},
          ${roomBindA}, 1, 'cmd-pending-1', 'unknown', '{"modelSelection":{"instanceId":"pi","model":"fixture","effort":null},"sources":[]}',
          0, 1, ${timestamp}, ${timestamp}
        )
      `;

      const settledMsgId = MessageId.make("room-msg-2");
      const settledSrcId = SourceId.make("source-room-msg-2");
      yield* createFormalSource({
        sourceId: settledSrcId,
        revision: Revision.make(1),
        owner: { kind: "room", roomId: room.roomId },
        locator: { kind: "room_message", roomId: room.roomId, messageId: settledMsgId },
        digest: "digest-2",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: timestamp,
      });
      yield* sql`
        INSERT INTO exodus_room_messages (
          message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
          publication_status, reply_to_message_id, mentions_json, body_text, created_at, updated_at
        ) VALUES (
          ${settledMsgId}, ${room.roomId}, 2, 'user', NULL, ${settledSrcId}, 1,
          'committed', NULL, '[]', 'Cancelled msg', ${timestamp}, ${timestamp}
        )
      `;
      yield* sql`
        INSERT INTO exodus_recipient_deliveries (
          delivery_id, room_id, message_id, message_revision, recipient_bot_id,
          binding_id, binding_generation, command_id, status, frozen_input_json,
          retry_count, version, created_at, updated_at
        ) VALUES (
          'delivery-settled-cancelled', ${room.roomId}, ${settledMsgId}, 1, ${botA.botId},
          ${roomBindA}, 1, 'cmd-cancelled-1', 'cancelled', '{"modelSelection":{"instanceId":"pi","model":"fixture","effort":null},"sources":[]}',
          0, 1, ${timestamp}, ${timestamp}
        )
      `;

      const impact = yield* inspectArchiveImpactInTx(botA.botId);
      assert.isFalse(impact.canArchive);
      assert.deepStrictEqual(impact.blockers, [
        { kind: "main_bot_successor_required", candidateBotIds: [botB.botId] },
        { kind: "room_coordinator_assigned", roomId: room.roomId },
        { kind: "active_work_item", workItemId: activeWorkItemId },
        { kind: "pending_room_delivery", deliveryId: pendingDeliveryId, roomId: room.roomId },
      ]);

      // Even with a valid successorMainBotId, the other three blockers reject archive atomically.
      const blockedErr = yield* Effect.flip(
        archiveBotInTx({ botId: botA.botId, successorMainBotId: botB.botId }),
      );
      assert.isTrue(isBotArchiveBlockedError(blockedErr));
      if (isBotArchiveBlockedError(blockedErr)) {
        assert.deepStrictEqual(blockedErr.blockers, [
          { kind: "room_coordinator_assigned", roomId: room.roomId },
          { kind: "active_work_item", workItemId: activeWorkItemId },
          { kind: "pending_room_delivery", deliveryId: pendingDeliveryId, roomId: room.roomId },
        ]);
      }

      // Neither Bot status, Main Bot assignment, nor bindings changed on rollback.
      assert.equal((yield* readBotById(botA.botId))?.lifecycle, "active");
      assert.isTrue((yield* readBotById(botA.botId))?.isMain);
      assert.isFalse((yield* readBotById(botB.botId))?.isMain);
      const [validBindCount] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM exodus_execution_bindings
        WHERE bot_id = ${botA.botId} AND status = 'valid'
      `;
      assert.equal(validBindCount?.count, 4);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "allows archiving the sole active Main Bot to return to onboarding when zero blockers remain",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const created = yield* sql.withTransaction(
        createBotInTx({ name: "SoleMain", identityColor: "sage" }),
      );
      const soleBot = created.result.bot;

      const impact = yield* inspectArchiveImpactInTx(soleBot.botId);
      assert.isTrue(impact.isMain);
      assert.isTrue(impact.isSoleActiveBot);
      assert.isTrue(impact.returnsToOnboarding);
      assert.isTrue(impact.canArchive);
      assert.deepStrictEqual(impact.blockers, []);

      // If the sole Main Bot still has an active WorkItem, it is blocked even without other Bots.
      const blockerWorkId = WorkItemId.make("work-sole-blocker");
      const convId = created.result.mainConversation.conversationId;
      const bindId = BindingId.make("bind-sole-main");
      yield* seedBinding({
        bindingId: bindId,
        conversationId: convId,
        botId: soleBot.botId,
        kind: "bot_main",
        projectId: null,
        threadId: ThreadId.make("thread-sole-main"),
      });
      const soleWorkerBindId = BindingId.make("bind-sole-worker");
      const soleWorkerThreadId = ThreadId.make("thread-sole-worker");
      yield* seedBinding({
        bindingId: soleWorkerBindId,
        conversationId: convId,
        botId: soleBot.botId,
        kind: "ephemeral_worker",
        projectId: null,
        threadId: soleWorkerThreadId,
      });
      yield* createWorkItemWithInitialAttemptInTx({
        workItemId: blockerWorkId,
        goal: "Pending task",
        completionCondition: "Done",
        origin: {
          conversationId: convId,
          bindingId: bindId,
          messageId: null,
          initiator: { kind: "bot", botId: soleBot.botId },
          audience: { kind: "bot_private", botId: soleBot.botId },
        },
        responsibleBotId: soleBot.botId,
        projectId: null,
        bindingId: soleWorkerBindId,
        childThreadId: soleWorkerThreadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
      });

      const blockedImpact = yield* inspectArchiveImpactInTx(soleBot.botId);
      assert.isTrue(blockedImpact.returnsToOnboarding);
      assert.isFalse(blockedImpact.canArchive);
      assert.deepStrictEqual(blockedImpact.blockers, [
        { kind: "active_work_item", workItemId: blockerWorkId },
      ]);

      // Settle the WorkItem so sole active Main Bot can archive cleanly to onboarding.
      yield* sql`UPDATE exodus_work_items SET status = 'completed' WHERE work_item_id = ${blockerWorkId}`;

      const receipt = yield* dispatchLifecycle(
        commandEnvelope("req-archive-sole-main", BotArchiveCommand, { botId: soleBot.botId }, 1),
      );
      assert.equal(receipt.outcome.kind, "success");
      if (receipt.outcome.kind !== "success") return yield* Effect.die("Expected success");
      const result = receipt.outcome.value as unknown as BotArchiveResult;
      assert.equal(result.bot.lifecycle, "archived");
      assert.isFalse(result.bot.isMain);
      assert.isNull(result.promotedMainBotId);
      assert.isTrue(result.returnedToOnboarding);

      const [activeCount] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM exodus_bots WHERE lifecycle = 'active'
      `;
      assert.equal(activeCount?.count, 0);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "pauses Bot-owned observation rules and exclusive subscriptions on archive while preserving shared observations",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const first = yield* sql.withTransaction(
        createBotInTx({ name: "Observer", identityColor: "sage" }),
      );
      const second = yield* sql.withTransaction(
        createBotInTx({ name: "Peer", identityColor: "blue" }),
      );
      const targetBot = first.result.bot;
      const peerBot = second.result.bot;

      const exclusiveSubId = ObservationSubscriptionId.make("sub-exclusive");
      const sharedSubId = ObservationSubscriptionId.make("sub-shared");
      yield* createSubscriptionInTx({
        subscriptionId: exclusiveSubId,
        sourceKind: "webhook",
        targetKey: "repo:exclusive",
        credentialScopeKey: "bot:exclusive",
        filterDigest: "all",
        ownerKind: "bot_private",
        ownerId: targetBot.botId,
        projectId: null,
        exclusiveBotId: targetBot.botId,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      yield* createSubscriptionInTx({
        subscriptionId: sharedSubId,
        sourceKind: "webhook",
        targetKey: "repo:shared",
        credentialScopeKey: "project:shared",
        filterDigest: "all",
        ownerKind: "project",
        ownerId: projectId,
        projectId,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      });

      const exclusiveRuleId = ObservationRuleId.make("rule-exclusive");
      const sharedTargetRuleId = ObservationRuleId.make("rule-shared-target");
      const sharedPeerRuleId = ObservationRuleId.make("rule-shared-peer");
      yield* createRuleInTx({
        ruleId: exclusiveRuleId,
        subscriptionId: exclusiveSubId,
        executorKind: "bot_worker",
        responsibleBotId: targetBot.botId,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect observation",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId: targetBot.botId },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        targetProjectId: null,
        workflowName: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 5,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      yield* createRuleInTx({
        ruleId: sharedTargetRuleId,
        subscriptionId: sharedSubId,
        executorKind: "bot_worker",
        responsibleBotId: targetBot.botId,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect observation",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId: targetBot.botId },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        targetProjectId: projectId,
        workflowName: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 5,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      yield* createRuleInTx({
        ruleId: sharedPeerRuleId,
        subscriptionId: sharedSubId,
        executorKind: "bot_worker",
        responsibleBotId: peerBot.botId,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect observation",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId: peerBot.botId },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        targetProjectId: projectId,
        workflowName: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 5,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      });

      const impact = yield* inspectArchiveImpactInTx(targetBot.botId);
      assert.isFalse(impact.canArchive);
      // Observation rules and exclusive subscriptions are reported in impact, NOT in blockers.
      assert.deepStrictEqual(impact.blockers, [
        { kind: "main_bot_successor_required", candidateBotIds: [peerBot.botId] },
      ]);
      assert.deepStrictEqual(impact.exclusiveSubscriptionIds, [exclusiveSubId]);
      assert.deepStrictEqual(impact.activeObservationRuleIds, [
        exclusiveRuleId,
        sharedTargetRuleId,
      ]);

      // Executing via CommandAdmission proves savepoint nesting with pauseBotObservationRulesInTx works cleanly.
      const receipt = yield* dispatchLifecycle(
        commandEnvelope(
          "req-archive-observations",
          BotArchiveCommand,
          { botId: targetBot.botId, successorMainBotId: peerBot.botId },
          1,
        ),
      );
      assert.equal(receipt.outcome.kind, "success");
      if (receipt.outcome.kind !== "success") return yield* Effect.die("Expected success");
      const archived = receipt.outcome.value as unknown as BotArchiveResult;
      assert.deepStrictEqual(archived.pausedExclusiveSubscriptionIds, [exclusiveSubId]);
      assert.deepStrictEqual(archived.pausedRuleIds, [exclusiveRuleId, sharedTargetRuleId]);

      assert.equal((yield* readSubscriptionInTx(exclusiveSubId))?.status, "paused");
      assert.equal((yield* readSubscriptionInTx(sharedSubId))?.status, "active");

      const sharedRules = yield* listObservationRulesInTx(sharedSubId);
      assert.deepStrictEqual(
        sharedRules.map((rule) => [rule.ruleId, rule.status]),
        [
          [sharedPeerRuleId, "active"],
          [sharedTargetRuleId, "paused"],
        ],
      );
      const exclusiveRules = yield* listObservationRulesInTx(exclusiveSubId);
      assert.deepStrictEqual(
        exclusiveRules.map((rule) => [rule.ruleId, rule.status]),
        [[exclusiveRuleId, "paused"]],
      );
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "invalidates all bindings on archive so SourceAuthorization denies immediately, and restores safely without reclaiming Main, Coordinator, WorkItems, or observation rules",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const auth = yield* SourceAuthorization;

      const first = yield* sql.withTransaction(
        createBotInTx({ name: "Archivable", identityColor: "sage" }),
      );
      const bot = first.result.bot;
      const mainConvId = first.result.mainConversation.conversationId;
      const mainBindId = BindingId.make("bind-auth-main");
      const mainThreadId = ThreadId.make("thread-auth-main");
      yield* seedBinding({
        bindingId: mainBindId,
        conversationId: mainConvId,
        botId: bot.botId,
        kind: "bot_main",
        projectId,
        threadId: mainThreadId,
      });

      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO exodus_bot_project_grants (
          bot_id, project_id, status, revision, created_at, updated_at
        ) VALUES (${bot.botId}, ${projectId}, 'active', 1, ${now}, ${now})
      `;

      const runId = RunId.make("run-archive-auth");
      const caller = {
        bindingId: mainBindId,
        conversationId: mainConvId,
        botId: bot.botId,
        kind: "bot_main" as const,
        generation: 1,
        projectId,
        threadId: mainThreadId,
      };
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        caller,
        modelSelection: { instanceId: providerInstanceId, model: "local/fixture", effort: "off" },
      });

      const privateSource = {
        sourceId: SourceId.make("source-bot-private"),
        revision: Revision.make(1),
        owner: { kind: "bot_private" as const, botId: bot.botId },
        locator: {
          kind: "thread_message" as const,
          threadId: mainThreadId,
          messageId: NativeMessageId.make("msg-1"),
        },
        digest: "digest-private",
        author: { kind: "user" as const },
        publicationStatus: "committed" as const,
        createdAt: timestamp,
        deletedAt: null,
      };
      yield* createFormalSource(privateSource);

      // Before archive, authorization succeeds for both source read and execution permit.
      assert.deepStrictEqual(yield* auth.authorizeSourceRead(caller, privateSource), {
        decision: "allow",
        subject: "exodus",
      });
      assert.deepStrictEqual(
        yield* auth.authorizeExecution({
          threadId: mainThreadId,
          providerInstanceId,
          execution: { runId, bindingId: mainBindId, bindingGeneration: 1 },
        }),
        { decision: "allow", subject: "exodus" },
      );

      // Also attach a paused observation rule and a cancelled WorkItem to prove restore leaves them untouched.
      const subId = ObservationSubscriptionId.make("sub-bot-restore");
      const ruleId = ObservationRuleId.make("rule-bot-restore");
      yield* createSubscriptionInTx({
        subscriptionId: subId,
        sourceKind: "webhook",
        targetKey: "repo:restore",
        credentialScopeKey: "bot:restore",
        filterDigest: "all",
        ownerKind: "bot_private",
        ownerId: bot.botId,
        projectId: null,
        exclusiveBotId: bot.botId,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      yield* createRuleInTx({
        ruleId,
        subscriptionId: subId,
        executorKind: "bot_worker",
        responsibleBotId: bot.botId,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect observation",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId: bot.botId },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        targetProjectId: null,
        workflowName: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 5,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      });

      const cancelledWorkId = WorkItemId.make("work-cancelled-before-archive");
      const cancelledWorkerBindId = BindingId.make("bind-worker-cancelled");
      const cancelledWorkerThreadId = ThreadId.make("thread-worker-cancelled");
      yield* seedBinding({
        bindingId: cancelledWorkerBindId,
        conversationId: mainConvId,
        botId: bot.botId,
        kind: "ephemeral_worker",
        projectId: null,
        threadId: cancelledWorkerThreadId,
      });
      yield* createWorkItemWithInitialAttemptInTx({
        workItemId: cancelledWorkId,
        goal: "Cancelled work",
        completionCondition: "Cancelled",
        origin: {
          conversationId: mainConvId,
          bindingId: mainBindId,
          messageId: null,
          initiator: { kind: "bot", botId: bot.botId },
          audience: { kind: "bot_private", botId: bot.botId },
        },
        responsibleBotId: bot.botId,
        projectId: null,
        bindingId: cancelledWorkerBindId,
        childThreadId: cancelledWorkerThreadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
      });
      yield* sql`UPDATE exodus_work_items SET status = 'cancelled' WHERE work_item_id = ${cancelledWorkId}`;

      // Archive sole active Main Bot.
      const archived = yield* archiveBotInTx({ botId: bot.botId, expectedVersion: bot.version });
      assert.isTrue(archived.result.returnedToOnboarding);
      assert.isAbove(archived.changes.length, 1);

      // All valid bindings are invalidated and SourceAuthorization denies immediately.
      const [bindingRow] = yield* sql<{
        readonly status: string;
        readonly invalidationReason: string | null;
      }>`
        SELECT status, invalidation_reason AS invalidationReason
        FROM exodus_execution_bindings WHERE binding_id = ${mainBindId}
      `;
      assert.deepStrictEqual(bindingRow, {
        status: "invalidated",
        invalidationReason: "bot_archived",
      });
      assert.deepStrictEqual(yield* auth.authorizeSourceRead(caller, privateSource), {
        decision: "deny",
        reason: "binding_invalidated",
      });
      assert.deepStrictEqual(
        yield* auth.authorizeExecution({
          threadId: mainThreadId,
          providerInstanceId,
          execution: { runId, bindingId: mainBindId, bindingGeneration: 1 },
        }),
        { decision: "deny", reason: "binding_invalidated" },
      );
      assert.isUndefined(yield* auth.readLiveCallerByThread(mainThreadId));

      // Restoring an already-active Bot or stale version fails cleanly.
      const staleRestore = yield* dispatchLifecycle(
        commandEnvelope("req-restore-stale", BotRestoreCommand, { botId: bot.botId }, 1),
      );
      assert.deepStrictEqual(staleRestore.outcome, {
        kind: "error",
        error: { _tag: "version_conflict", expectedVersion: 1, actualVersion: 2 },
      });

      // Restore the archived Bot even when no other Main Bot exists -> still never reclaims Main!
      const restoreReceipt = yield* dispatchLifecycle(
        commandEnvelope("req-restore-ok", BotRestoreCommand, { botId: bot.botId }, 2),
      );
      assert.equal(restoreReceipt.outcome.kind, "success");
      if (restoreReceipt.outcome.kind !== "success") return yield* Effect.die("Expected success");
      const restored = restoreReceipt.outcome.value as unknown as BotRestoreResult;
      assert.equal(restored.bot.lifecycle, "active");
      assert.isFalse(restored.bot.isMain);
      assert.equal(restored.bot.version, 3);
      assert.isFalse(restored.reclaimedMain);
      assert.deepStrictEqual(restored.reclaimedCoordinatorRooms, []);
      assert.deepStrictEqual(restored.reopenedRuleIds, []);

      // Restoring an already-active Bot fails cleanly.
      const restoreActiveErr = yield* Effect.flip(restoreBotInTx({ botId: bot.botId }));
      expect(restoreActiveErr._tag).toBe("target_invalidated");

      // Invalidated bindings stay invalidated; observation rules/subscriptions stay paused; cancelled WorkItems stay cancelled; 0 outbox effects.
      const [bindingAfterRestore] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_execution_bindings WHERE binding_id = ${mainBindId}
      `;
      assert.equal(bindingAfterRestore?.status, "invalidated");
      assert.equal((yield* readSubscriptionInTx(subId))?.status, "paused");
      assert.deepStrictEqual(
        (yield* listObservationRulesInTx(subId)).map((rule) => rule.status),
        ["paused"],
      );
      const [workAfterRestore] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_work_items WHERE work_item_id = ${cancelledWorkId}
      `;
      assert.equal(workAfterRestore?.status, "cancelled");
      assert.deepStrictEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_effect_outbox`, [
        { count: 0 },
      ]);

      // Deleting / deletion-barrier Bots cannot be inspected, archived, or restored, and deletion job store reads work cleanly.
      const deleting = yield* sql.withTransaction(
        createBotInTx({ name: "Deleting", identityColor: "red" }),
      );
      const deletingBot = deleting.result.bot;
      yield* sql`
        UPDATE exodus_bots
        SET lifecycle = 'deleting', deletion_barrier_at = ${timestamp}, is_main = 0, version = version + 1
        WHERE bot_id = ${deletingBot.botId}
      `;
      const jobId = BotDeletionJobId.make("job-deleting-1");
      yield* sql`
        INSERT INTO exodus_bot_deletion_jobs (
          job_id, bot_id, barrier_at, status, last_error, started_at, updated_at, completed_at, version
        ) VALUES (
          ${jobId}, ${deletingBot.botId}, ${timestamp}, 'cleaning', NULL, ${timestamp}, ${timestamp}, NULL, 1
        )
      `;
      yield* sql`
        INSERT INTO exodus_bot_deletion_steps (
          job_id, step_kind, status, attempts, detail_json, last_error, updated_at, completed_at
        ) VALUES (
          ${jobId}, 'stop_active_runs', 'completed', 1, '{"stopped":0}', NULL, ${timestamp}, ${timestamp}
        )
      `;

      expect((yield* Effect.flip(inspectArchiveImpactInTx(deletingBot.botId)))._tag).toBe(
        "target_invalidated",
      );
      expect((yield* Effect.flip(restoreBotInTx({ botId: deletingBot.botId })))._tag).toBe(
        "target_invalidated",
      );
      assert.deepStrictEqual(yield* listDeletionBarrierBotIdsInTx(), [deletingBot.botId]);
      const incompleteJobs = yield* listIncompleteDeletionJobsInTx();
      assert.equal(incompleteJobs.length, 1);
      assert.equal(incompleteJobs[0]?.jobId, jobId);
      const steps = yield* listDeletionStepsForJobInTx(jobId);
      assert.equal(steps.length, 1);
      assert.deepStrictEqual(steps[0]?.detail, { stopped: 0 });
      assert.equal(EntityVersion.make(1), incompleteJobs[0]?.version);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "counts, pauses, and unschedules bot_private scheduled subscriptions with NULL exclusiveBotId on archive",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-26T00:01:00.000Z"));
      yield* TestClock.setTime(now);
      const primary = yield* sql.withTransaction(
        createBotInTx({ name: "PrimaryMain", identityColor: "cobalt" }),
      );
      const target = yield* sql.withTransaction(
        createBotInTx({ name: "PrivateSched", identityColor: "amber" }),
      );
      assert.isTrue(primary.result.bot.isMain);
      assert.isFalse(target.result.bot.isMain);
      const subId = ObservationSubscriptionId.make("sub-bot-private-null-exclusive");
      const ruleId = ObservationRuleId.make("rule-bot-private-null-exclusive");
      yield* createSubscriptionInTx({
        subscriptionId: subId,
        sourceKind: "schedule",
        targetKey: "bot-private:daily-digest",
        credentialScopeKey: `bot:${target.result.bot.botId}`,
        filterDigest: "all",
        ownerKind: "bot_private",
        ownerId: target.result.bot.botId,
        projectId: null,
        exclusiveBotId: null,
        schedule: { type: "interval", everyMs: 60_000 },
        nextDueAt: timestamp,
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      yield* createRuleInTx({
        ruleId,
        subscriptionId: subId,
        executorKind: "bot_worker",
        responsibleBotId: target.result.bot.botId,
        targetProjectId: null,
        workflowName: null,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Run private digest",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId: target.result.bot.botId },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 5,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      });

      const impact = yield* inspectArchiveImpactInTx(target.result.bot.botId);
      assert.isTrue(impact.canArchive);
      assert.deepStrictEqual(impact.exclusiveSubscriptionIds, [subId]);
      assert.deepStrictEqual(impact.activeObservationRuleIds, [ruleId]);

      const receipt = yield* dispatchLifecycle(
        commandEnvelope(
          "req-archive-bot-private-null-excl",
          BotArchiveCommand,
          { botId: target.result.bot.botId },
          1,
        ),
      );
      assert.equal(receipt.outcome.kind, "success");
      if (receipt.outcome.kind !== "success") return yield* Effect.die("Expected success");
      const archived = receipt.outcome.value as unknown as BotArchiveResult;
      assert.deepStrictEqual(archived.pausedExclusiveSubscriptionIds, [subId]);
      assert.deepStrictEqual(archived.pausedRuleIds, [ruleId]);

      const pausedSub = yield* readSubscriptionInTx(subId);
      assert.equal(pausedSub?.status, "paused");
      assert.isNull(pausedSub?.nextDueAt);
      assert.deepStrictEqual(
        (yield* listObservationRulesInTx(subId)).map((rule) => rule.status),
        ["paused"],
      );
      const due = yield* listDueSubscriptionsInTx("2026-11-26T00:05:00.000Z", {
        limit: 10,
        botlessScheduleOnly: true,
      });
      assert.isFalse(due.some((entry) => entry.subscriptionId === subId));
      assert.isNull(yield* nextBotlessScheduleDueAt());
      yield* makeScheduledObservation().runDueWork();
      assert.deepStrictEqual(
        yield* sql`SELECT event_id FROM exodus_observation_events WHERE subscription_id = ${subId}`,
        [],
      );
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "releases archived looks and refuses conflicting restores without changing the archived Bot",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const create = (avatar: string) =>
        sql.withTransaction(createBotInTx({ name: "Mira", identityColor: "sage", avatar }));
      const occupied = {
        _tag: "configuration_unavailable",
        message: "This Bot portrait is already in use.",
      };
      const main = (yield* create(" MIRA ")).result.bot;
      expect(main.avatar).toBe("mira");
      expect(yield* Effect.flip(create("look1:mira:0000002"))).toMatchObject(occupied);
      const second = (yield* create("look1:mira:1000003")).result.bot;
      const update = (avatar: string) =>
        sql.withTransaction(
          updateBotAvatarInTx({ botId: second.botId, expectedVersion: second.version, avatar }),
        );
      expect(yield* Effect.flip(update("mira"))).toMatchObject(occupied);
      const updated = (yield* update("look1:mira:1000001")).bot;
      const archived = yield* archiveBotInTx({
        botId: updated.botId,
        expectedVersion: updated.version,
      });
      const replacement = (yield* create("look1:mira:1000002")).result.bot;
      const request = { botId: second.botId };
      const version = archived.result.bot.version;
      const denied = yield* dispatchLifecycle(
        commandEnvelope("req-restore-conflict", BotRestoreCommand, request, version),
      );
      expect(denied.outcome).toMatchObject({ kind: "error", error: occupied });
      expect(yield* readBotById(second.botId)).toMatchObject({ lifecycle: "archived", version });
      yield* archiveBotInTx({ botId: replacement.botId, expectedVersion: replacement.version });
      const restored = yield* dispatchLifecycle(
        commandEnvelope("req-restore-free", BotRestoreCommand, request, version),
      );
      expect(restored.outcome.kind).toBe("success");
      expect(yield* readBotById(second.botId)).toMatchObject({
        lifecycle: "active",
        avatar: updated.avatar,
      });
    }).pipe(Effect.provide(makeTestLayer())),
);
