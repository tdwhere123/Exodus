import { layerRichContentSources, layerSnapshotPersonaVersions } from "../../../src/composition/runtime/runtimeLayer.ts";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId as NativeMessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  ConversationId,
  BindingId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import {
  BotDeletionStepKinds,
  BotPermanentDeleteCommand,
  BotRestoreCommand,
  BotResumeDeletionCleanupCommand,
  type LifecycleCommand,
} from "@exodus/contracts/bot";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { MessageId } from "@exodus/contracts/conversation";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { createAttachmentId } from "../../../src/content/attachment/attachmentStore.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import * as EventSink from "../../../src/execution/engine/commit/EventSink.ts";
import * as NativeEvents from "../../../src/execution/engine/journal/EventStore.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { layerSourceAuthorizationWithFolders } from "../../access/session/Authorization.testkit.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { createBotInTx, readBotById } from "../../../src/bot/identity/botStore.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  readSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import * as Persona from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { personaRootFromStateDir } from "../../../src/bot/persona/storage/PersonaFiles.ts";
import { RichContentService } from "../../../src/content/rich/richContentService.ts";
import { createRoomInTx } from "../../../src/conversation/room/crud/roomStore.ts";
import {
  associateExecutionRun,
  freezeExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { createFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { LifecycleService, layer } from "../../../src/bot/lifecycle/lifecycleService.ts";
import {
  listDeletionStepsForJobInTx,
  readDeletionJobInTx,
} from "../../../src/bot/lifecycle/lifecycleStore.ts";
import { establishDeletionBarrierInTx } from "../../../src/bot/lifecycle/permanentDeletion.ts";
import { layerBotLifecycleParticipants } from "../../../src/composition/runtime/botLifecycleParticipants.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const providerInstanceId = ProviderInstanceId.make("pi");

const testLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig;
    const folders = Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/fixture",
      isScratchProject: () => Effect.succeed(true),
    });
    const authorization = layerSourceAuthorizationWithFolders(folders);
    const native = EventSink.layer.pipe(
      Layer.provideMerge(Layer.merge(NativeEvents.layer, ProjectionStore.layer)),
    );
    const domains = Layer.mergeAll(
      admissionLayer,
      layerBotLifecycleParticipants,
      native,
      IdAllocator.layer,
      RichContentService.layer.pipe(
        Layer.provide(layerRichContentSources),
        Layer.provideMerge(authorization),
      ),
    ).pipe(
      Layer.provideMerge(layerSnapshotPersonaVersions.pipe(Layer.provideMerge(Persona.layer))),
    );
    return layer.pipe(
      Layer.provideMerge(domains),
      Layer.provideMerge(EventStore.layer),
      Layer.provideMerge(Sqlite.layerFromPath(dbPath)),
    );
  }),
).pipe(
  Layer.provideMerge(ServerConfig.layerTest("/fixture", { prefix: "exodus-delete-test-" })),
  Layer.provideMerge(NodeServices.layer),
);

const envelope = <K extends LifecycleCommand["command"]>(
  requestId: string,
  command: K,
  payload: CommandEnvelope<K>["payload"],
): CommandEnvelope<K> =>
  ({
    requestId: RequestId.make(requestId),
    command,
    payload,
  }) as CommandEnvelope<K>;

const seedBinding = Effect.fn("PermanentDeletionTest.seedBinding")(function* (input: {
  readonly botId: BotId;
  readonly conversationId: ConversationId;
  readonly kind: ExecutionCallerContext["kind"];
  readonly name: string;
  readonly cwd: string;
}) {
  const { botId, conversationId, kind, name, cwd } = input;
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSink.EventSinkV2;
  const bindingId = BindingId.make(`binding-${name}`);
  const threadId = ThreadId.make(`thread-${name}`);
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at
    ) VALUES (${bindingId}, ${conversationId}, ${botId}, ${kind}, 1, ${cwd}, ${threadId}, 'valid', 1, ${timestamp}, ${timestamp})
  `;
  const now = yield* DateTime.now;
  yield* sink.write({
    events: [
      {
        id: EventId.make(`created-${name}`),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          id: threadId,
          title: name,
          projectId: ProjectId.make("test-project"),
          createdBy: "user",
          creationSource: "web",
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "local-fixture" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          deletedAt: null,
          settledOverride: null,
          settledAt: null,
          snoozedUntil: null,
          snoozedAt: null,
          lastVisitedAt: null,
        },
      },
    ],
  });
  return {
    botId,
    conversationId,
    kind,
    bindingId,
    threadId,
    generation: 1,
    projectId: null,
  } satisfies ExecutionCallerContext;
});

const seedObservation = Effect.fn("PermanentDeletionTest.seedObservation")(function* (
  name: string,
  caller: ExecutionCallerContext,
  exclusive: boolean,
) {
  const projectId = ProjectId.make("test-project");
  const subscriptionId = ObservationSubscriptionId.make(name);
  yield* createSubscriptionInTx({
    subscriptionId,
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
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  return subscriptionId;
});

const seedRule = Effect.fn("PermanentDeletionTest.seedRule")(function* (
  name: string,
  subscriptionId: ObservationSubscriptionId,
  caller: ExecutionCallerContext,
) {
  yield* createRuleInTx({
    ruleId: ObservationRuleId.make(name),
    subscriptionId,
    executorKind: "bot_worker",
    responsibleBotId: caller.botId,
    targetProjectId: ProjectId.make("test-project"),
    workflowName: null,
    creatorKind: "user",
    grantId: null,
    grantRevision: null,
    action: {
      schemaVersion: 1,
      executorKind: "bot_worker",
      subject: `Observe ${name}`,
      params: {},
      toolIds: [],
      audience: { kind: "bot_private", botId: caller.botId },
    },
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs: 0,
    offlineCatchupEnabled: false,
    maxWakesPerWindow: 1,
    quotaWindowMs: 60_000,
    status: "active",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
});

const seedView = Effect.fn("PermanentDeletionTest.seedView")(function* (
  name: string,
  caller: ExecutionCallerContext,
  roomId: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_ui_views (
      view_id, author_kind, author_bot_id, origin_binding_id, conversation_id, room_id,
      source_version, components_json, status, created_at, updated_at
    ) VALUES (
      ${name}, 'bot', ${caller.botId}, ${caller.bindingId}, ${caller.conversationId}, ${roomId},
      1, '[]', 'active', ${timestamp}, ${timestamp}
    )
  `;
  yield* sql`
    INSERT INTO exodus_ui_action_receipts (
      action_id, view_id, source_version, payload_digest, action_kind, payload_json, result_json, created_at
    ) VALUES (${`action-${name}`}, ${name}, 1, 'digest', 'choice_submit', '{}', '{}', ${timestamp})
  `;
});

it.effect(
  "commits the barrier before cleanup and resumes a failed persona step without touching shared data",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig;
      const auth = yield* SourceAuthorization;
      const lifecycle = yield* LifecycleService;
      const persona = yield* Persona.PersonaDocuments;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const external = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-external-project-" });
      const userFile = path.join(external, "project.jsonl");
      yield* fs.writeFileString(userFile, "untouched project data");
      assert.equal(config.stateDir, path.join(config.baseDir, "userdata"));
      const sessionsDir = path.join(config.baseDir, "pi", "agent", "sessions");
      yield* fs.makeDirectory(sessionsDir, { recursive: true });
      yield* fs.makeDirectory(path.join(config.stateDir, "avatars"));
      const avatar = path.join(config.stateDir, "avatars", "first.png");
      yield* fs.writeFileString(avatar, "avatar");

      const { result: a } = yield* createBotInTx(
        { name: "A", identityColor: "blue", avatar },
        undefined,
      );
      const { result: b } = yield* createBotInTx({ name: "B", identityColor: "green" }, undefined);
      const botA = a.bot.botId;
      const botB = b.bot.botId;
      const main = yield* seedBinding({
        botId: botA,
        conversationId: a.mainConversation.conversationId,
        kind: "bot_main",
        name: "main-a",
        cwd: external,
      });
      const sibling = yield* seedBinding({
        botId: botB,
        conversationId: b.mainConversation.conversationId,
        kind: "bot_main",
        name: "main-b",
        cwd: external,
      });
      const worker = yield* seedBinding({
        ...main,
        kind: "ephemeral_worker",
        name: "worker",
        cwd: external,
      });
      const forkConversation = ConversationId.make("private-fork");
      yield* sql`
      INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
      VALUES (${forkConversation}, 'fork', ${botA}, 1, ${timestamp}, ${timestamp})
    `;
      const fork = yield* seedBinding({
        ...main,
        conversationId: forkConversation,
        kind: "bot_fork",
        name: "fork",
        cwd: external,
      });
      yield* sql`
      INSERT INTO exodus_forks (
        fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
        mode, binding_id, title, status, version, created_at, updated_at
      ) VALUES (
        ${forkConversation}, ${botA}, ${main.conversationId}, ${main.bindingId}, ${main.threadId},
        'summary_continuation', ${fork.bindingId}, 'Private fork', 'active', 1, ${timestamp}, ${timestamp}
      )
    `;
      yield* sql`
      INSERT INTO exodus_current_bindings (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
      VALUES
        (${main.bindingId}, ${main.conversationId}, ${botA}, 'bot_main', 1, ${timestamp}),
        (${sibling.bindingId}, ${sibling.conversationId}, ${botB}, 'bot_main', 1, ${timestamp})
    `;
      const {
        result: { room },
      } = yield* createRoomInTx({
        name: "Shared Room",
        coordinatorBotId: botB,
        memberBotIds: [botA],
      });
      const roomActor = yield* seedBinding({
        botId: botA,
        conversationId: room.conversationId,
        kind: "room_member",
        name: "room-a",
        cwd: external,
      });
      yield* createFormalSource({
        sourceId: SourceId.make("room-source"),
        revision: Revision.make(1),
        owner: { kind: "room", roomId: room.roomId },
        locator: {
          kind: "room_message",
          roomId: room.roomId,
          messageId: MessageId.make("room-message"),
        },
        digest: "room-digest",
        author: { kind: "bot", botId: botA },
        publicationStatus: "committed",
        createdAt: timestamp,
      });
      yield* sql`
      INSERT INTO exodus_room_messages (
        message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
        publication_status, body_text, created_at, updated_at
      ) VALUES (
        'room-message', ${room.roomId}, 1, 'bot', ${botA}, 'room-source', 1,
        'committed', 'Retained message', ${timestamp}, ${timestamp}
      )
    `;
      const privateSource = {
        sourceId: SourceId.make("private-source"),
        revision: Revision.make(1),
        owner: { kind: "bot_private", botId: botA },
        locator: {
          kind: "thread_message",
          threadId: main.threadId,
          messageId: NativeMessageId.make("private-message"),
        },
        digest: "private-digest",
        author: { kind: "bot", botId: botA },
        publicationStatus: "committed",
        createdAt: timestamp,
        deletedAt: null,
      } as const;
      yield* createFormalSource(privateSource);
      assert.equal((yield* auth.authorizeSourceRead(main, privateSource)).decision, "allow");

      yield* persona.ensurePublicBaseline();
      yield* persona.editAboutMe({ expectedRevision: null, content: "Shared profile" });
      yield* persona.seedInitialAgreement(botA, "Private persona", null);
      yield* persona.seedInitialAgreement(botB, "Sibling persona", null);
      const personaFiles = yield* sql<{ ownerId: string; relativePath: string }>`
      SELECT owner_id AS ownerId, relative_path AS relativePath FROM exodus_persona_versions
    `;
      const personaRoot = personaRootFromStateDir(path, config.stateDir);

      yield* seedView("private-view", main);
      yield* seedView("shared-view", roomActor, room.roomId);
      yield* seedView("sibling-view", sibling);
      const exclusive = yield* seedObservation("exclusive", main, true);
      const shared = yield* seedObservation("shared", main, false);
      yield* seedRule("exclusive-rule", exclusive, main);
      yield* seedRule("private-shared-rule", shared, main);
      yield* seedRule("sibling-rule", shared, sibling);

      const removeFiles: Array<string> = [avatar];
      const keepFiles: Array<string> = [userFile];
      for (const binding of [main, fork, worker, roomActor, sibling]) {
        const isPrivate = [main, fork, worker].includes(binding);
        const ownedFiles = isPrivate ? removeFiles : keepFiles;
        const sessionFile = path.join(sessionsDir, `${binding.threadId}.jsonl`);
        const htmlId = createAttachmentId(binding.threadId, "html")!;
        const htmlFile = path.join(config.attachmentsDir, `${htmlId}.html`);
        yield* fs.writeFileString(sessionFile, "Pi session");
        yield* fs.writeFileString(htmlFile, "<p>render</p>");
        ownedFiles.push(sessionFile, htmlFile);
        yield* sql`
        INSERT INTO orchestration_v2_projection_provider_threads (
          provider_thread_id, thread_id, provider, driver, status, updated_at, payload_json
        ) VALUES (
          ${`provider-${binding.threadId}`}, ${binding.threadId}, 'pi', 'pi', 'unloaded', ${timestamp},
          ${JSON.stringify({ nativeThreadRef: { nativeId: sessionFile } })}
        )
      `;
      }
      const redirect = path.join(sessionsDir, "linked.jsonl");
      yield* fs.symlink(userFile, redirect);
      yield* sql`
      INSERT INTO orchestration_v2_projection_provider_threads (
        provider_thread_id, thread_id, provider, driver, status, updated_at, payload_json
      ) VALUES
        ('external', ${main.threadId}, 'pi', 'pi', 'unloaded', ${timestamp}, ${JSON.stringify({ nativeThreadRef: { nativeId: userFile } })}),
        ('symlink', ${main.threadId}, 'pi', 'pi', 'unloaded', ${timestamp}, ${JSON.stringify({ nativeThreadRef: { nativeId: redirect } })})
    `;
      const fileId = createAttachmentId(main.threadId, "png")!;
      const privateAttachment = path.join(config.attachmentsDir, `${fileId}.png`);
      yield* fs.writeFileString(privateAttachment, "image attachment");
      removeFiles.push(privateAttachment);
      yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES ('private-message', ${main.threadId}, 'user', 0, ${timestamp}, ${timestamp},
        ${JSON.stringify({ attachments: [{ id: fileId }] })})
    `;

      const runId = RunId.make("private-run");
      yield* sql`
      INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id) VALUES (
        'private-execution', ${JSON.stringify({
          snapshotId: "private-execution",
          bindingId: main.bindingId,
          bindingGeneration: 1,
          t3ThreadId: main.threadId,
          personaVersionRefs: {
            publicBaselineVersion: null,
            aboutMeVersion: null,
            selfAgreementVersion: 1,
            selfHabitsVersion: null,
          },
        })}, ${runId}
      )
    `;
      const snapshotId = ExecutionSnapshotId.make("room-execution");
      assert.isTrue(
        yield* freezeExecutionSnapshot({
          snapshotId,
          bindingId: roomActor.bindingId,
          bindingGeneration: roomActor.generation,
          conversationId: roomActor.conversationId,
          projectId: null,
          t3ThreadId: roomActor.threadId,
          workspaceIdentity: {
            cwdSource: "override",
            cwd: external,
            trackedRoots: [],
            extraRoots: [],
          },
          modelSelection: { instanceId: providerInstanceId, model: "local/fixture", effort: "off" },
          allowedToolIds: [],
          allowedSkillIds: [],
          toolPolicyRevision: Revision.make(1),
          createdAt: timestamp,
        }),
      );
      yield* associateExecutionRun({
        snapshotId,
        threadId: roomActor.threadId,
        runId: RunId.make("room-run"),
      });
      assert.deepStrictEqual(
        yield* sql`
        SELECT json_extract(snapshot_json, '$.personaVersionRefs.selfAgreementVersion') AS agreement
        FROM exodus_execution_snapshots WHERE snapshot_id = ${snapshotId}
      `,
        [{ agreement: 1 }],
      );
      yield* sql`
      INSERT INTO exodus_execution_adoptions (run_id, adoption_json)
      VALUES (${runId}, ${JSON.stringify({ runId })})
    `;
      yield* sql`
      INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, revision, created_at, updated_at)
      VALUES (${botA}, 'test-project', 'active', 1, ${timestamp}, ${timestamp})
    `;
      yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
      ) VALUES (
        'user-private-src', 'user_private', 'user', 'environment_event', 'sub:up', 'evt:up',
        'system', NULL, 1, 'up-digest', 'committed', ${timestamp}, NULL
      )
    `;
      yield* sql`
      INSERT INTO exodus_command_receipts (
        request_id, receipt_id, command, request_digest, payload_hash,
        outcome_json, attempt_id, native_commands_json, created_at
      ) VALUES
        ('req-del-ag', 'rec-del-ag', 'automation.putGrant', 'd1', 'p1', '{"kind":"success","value":{}}', NULL, '[]', ${timestamp}),
        ('req-del-dg', 'rec-del-dg', 'disclosure.grant', 'd2', 'p2', '{"kind":"success","value":{}}', NULL, '[]', ${timestamp})
    `;
      yield* sql`
      INSERT INTO exodus_automation_grants (
        grant_id, bot_id, project_id, ceiling_json, revision, revoked_at,
        command_request_id, created_at, updated_at
      ) VALUES (
        'grant-del-a', ${botA}, 'test-project',
        ${JSON.stringify({
          schemaVersion: 1,
          sourceSelectors: [{ ownerKind: "project", projectId: ProjectId.make("test-project") }],
          triggers: ["webhook"],
          allowedActions: [
            {
              schemaVersion: 1,
              executorKind: "bot_worker",
              toolIds: [],
              audience: { kind: "bot_private", botId: botA },
            },
          ],
          allowedToolIds: [],
          runtimeCeiling: { maxRuntimeMode: "approval-required" },
          allowedAudiences: [{ kind: "bot_private", botId: botA }],
          minIntervalMs: 0,
          quotaWindowMs: 60_000,
          maxRunsPerWindow: 1,
          maxCostUnitsPerWindow: null,
          maxConcurrency: 1,
          maxDepth: 0,
          maxFanOut: 1,
          allowWebhook: true,
          allowOfflineCatchup: false,
        })},
        1, NULL, 'req-del-ag', ${timestamp}, ${timestamp}
      )
    `;
      yield* sql`
      INSERT INTO exodus_source_disclosure_grants (
        disclosure_id, target_bot_id, rule_id, source_id, source_revision,
        subscription_id, expires_at, revoked_at, revision, command_request_id,
        created_at, updated_at
      ) VALUES (
        'disc-del-a', ${botA}, 'private-shared-rule', 'user-private-src', 1,
        NULL, NULL, NULL, 1, 'req-del-dg', ${timestamp}, ${timestamp}
      )
    `;
      yield* sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
        event_ids_json, source_refs_json, status, created_at, updated_at
      ) VALUES (
        'del-shared-hist', ${shared}, 'private-shared-rule', 1, 'worker_execution',
        'del-shared-hist', '[]', '[]', 'admitted', ${timestamp}, ${timestamp}
      )
    `;
      yield* sql`
      UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'bot_archived'
      WHERE binding_id = ${fork.bindingId}
    `;
      yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status, available_at, created_at, updated_at
      ) VALUES
        ('private-pending', 'pending', ${main.threadId}, 'test.fixture', '{}', 'pending', ${timestamp}, ${timestamp}, ${timestamp}),
        ('room-running', 'running', ${roomActor.threadId}, 'test.fixture', '{}', 'running', ${timestamp}, ${timestamp}, ${timestamp}),
        ('sibling-pending', 'sibling', ${sibling.threadId}, 'test.fixture', '{}', 'pending', ${timestamp}, ${timestamp}, ${timestamp})
    `;

      const missingSuccessor = yield* lifecycle.dispatch(
        envelope("missing-successor", BotPermanentDeleteCommand, { botId: botA }),
      );
      assert.equal(missingSuccessor.outcome.kind, "error");
      const blockedCoordinator = yield* Effect.flip(establishDeletionBarrierInTx({ botId: botB }));
      assert.deepStrictEqual(
        blockedCoordinator._tag === "bot_archive_blocked" ? blockedCoordinator.blockers : [],
        [{ kind: "room_coordinator_assigned", roomId: room.roomId }],
      );
      assert.isUndefined(yield* readDeletionJobInTx({ botId: botA }));
      assert.isTrue((yield* readBotById(botA))?.isMain);

      yield* sql`
      CREATE TRIGGER fail_persona_cleanup BEFORE UPDATE ON exodus_persona_pointers
      WHEN OLD.owner_kind = 'bot'
      BEGIN SELECT RAISE(ABORT, 'Injected persona cleanup fault'); END
    `;
      const request = envelope("permanent-delete", BotPermanentDeleteCommand, {
        botId: botA,
        successorMainBotId: botB,
      });
      const sequence = yield* eventStore.latestExodusSequence;
      const admitted = yield* lifecycle.dispatch(request);
      assert.equal(admitted.outcome.kind, "success");
      const failed = yield* readDeletionJobInTx({ botId: botA });
      if (failed === undefined) return yield* Effect.die("Deletion job is missing");
      const steps = yield* listDeletionStepsForJobInTx(failed.jobId);
      assert.equal(failed.status, "failed_retryable");
      assert.include(failed.lastError ?? "", "Injected persona cleanup fault");
      assert.deepStrictEqual(
        steps.map(({ stepKind }) => stepKind),
        [...BotDeletionStepKinds],
      );
      assert.deepStrictEqual(
        steps.map(({ status, attempts }) => [status, attempts]),
        [
          ["completed", 1],
          ["completed", 1],
          ["completed", 1],
          ["failed", 1],
          ["pending", 0],
          ["pending", 0],
          ["pending", 0],
          ["pending", 0],
        ],
      );
      const barrierBot = yield* readBotById(botA);
      assert.equal(barrierBot?.lifecycle, "deleting");
      assert.equal(barrierBot?.deletionBarrierAt, failed.barrierAt);
      assert.isTrue((yield* readBotById(botB))?.isMain);
      assert.equal((yield* auth.authorizeSourceRead(main, privateSource)).decision, "deny");
      assert.equal(
        (yield* auth.authorizeExecution({
          threadId: main.threadId,
          providerInstanceId,
          execution: { runId, bindingId: main.bindingId, bindingGeneration: 1 },
        })).decision,
        "deny",
      );
      const restore = yield* lifecycle.dispatch(
        envelope("restore-deleting", BotRestoreCommand, { botId: botA }),
      );
      assert.deepStrictEqual(restore.outcome, {
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
      assert.equal(
        (yield* establishDeletionBarrierInTx({ botId: botA })).result.job.jobId,
        failed.jobId,
      );
      assert.deepStrictEqual(
        yield* sql`
      SELECT effect_id AS id, status FROM orchestration_v2_effect_outbox ORDER BY effect_id
    `,
        [
          { id: "private-pending", status: "cancelled" },
          { id: "room-running", status: "running" },
          { id: "sibling-pending", status: "pending" },
        ],
      );
      assert.deepStrictEqual(
        yield* sql`
      SELECT DISTINCT invalidation_reason AS reason FROM exodus_execution_bindings WHERE bot_id = ${botA}
    `,
        [{ reason: "bot_deleted" }],
      );
      assert.deepStrictEqual(
        yield* sql`
      SELECT status FROM exodus_bot_project_grants WHERE bot_id = ${botA}
    `,
        [{ status: "revoked" }],
      );
      const barrierEvents = yield* eventStore.readExodusEventsPage({
        afterSequence: sequence,
        throughSequence: yield* eventStore.latestExodusSequence,
        limit: 20,
      });
      assert.deepStrictEqual(
        barrierEvents.map(
          ({ event }) => event.change.kind === "upsert" && event.change.entity.entity,
        ),
        ["bot", "bot", "binding", "binding", "binding", "binding", "grant"],
      );
      assert.isTrue(barrierEvents.every(({ event }) => event.requestId === request.requestId));

      yield* sql`DROP TRIGGER fail_persona_cleanup`;
      const [resumed] = yield* lifecycle.resumeIncompleteDeletionJobs();
      assert.equal(resumed?.job.status, "completed", resumed?.job.lastError ?? undefined);
      assert.deepStrictEqual(resumed?.steps.slice(0, 3), steps.slice(0, 3));
      assert.deepStrictEqual(
        resumed?.steps.map(({ attempts }) => attempts),
        [1, 1, 1, 2, 1, 1, 1, 1],
      );
      assert.deepStrictEqual(
        resumed?.steps.map(({ status }) => status),
        Array(8).fill("completed"),
      );
      assert.deepStrictEqual(yield* lifecycle.dispatch(request), admitted);
      assert.equal(
        (yield* lifecycle.dispatch(
          envelope("resume-complete", BotResumeDeletionCleanupCommand, {
            botId: botA,
            jobId: failed.jobId,
          }),
        )).outcome.kind,
        "success",
      );
      assert.equal(
        (yield* lifecycle.dispatch(
          envelope("resume-wrong-bot", BotResumeDeletionCleanupCommand, {
            botId: botB,
            jobId: failed.jobId,
          }),
        )).outcome.kind,
        "error",
      );
      assert.deepStrictEqual(yield* lifecycle.resumeIncompleteDeletionJobs(), []);

      assert.deepStrictEqual(
        yield* sql`
      SELECT view_id AS id FROM exodus_ui_views ORDER BY view_id
    `,
        [{ id: "shared-view" }, { id: "sibling-view" }],
      );
      assert.deepStrictEqual(
        yield* sql`
      SELECT view_id AS id FROM exodus_ui_action_receipts ORDER BY view_id
    `,
        [{ id: "shared-view" }, { id: "sibling-view" }],
      );
      for (const file of removeFiles) assert.isFalse(yield* fs.exists(file), file);
      for (const file of keepFiles) assert.isTrue(yield* fs.exists(file), file);
      assert.equal(yield* fs.readFileString(userFile), "untouched project data");
      for (const { ownerId, relativePath } of personaFiles) {
        assert.equal(
          yield* fs.exists(path.join(personaRoot, relativePath)),
          ownerId !== botA,
          relativePath,
        );
      }
      assert.deepStrictEqual(
        yield* sql`
      SELECT owner_id AS ownerId FROM exodus_persona_versions WHERE owner_kind = 'bot'
    `,
        [{ ownerId: botB }],
      );
      assert.equal((yield* readSubscriptionInTx(exclusive))?.status, "deleted");
      assert.equal((yield* readSubscriptionInTx(shared))?.status, "active");
      assert.deepStrictEqual(
        yield* sql`
      SELECT rule_id AS id, status FROM exodus_observation_rules ORDER BY rule_id
    `,
        [
          { id: "private-shared-rule", status: "unbound" },
          { id: "sibling-rule", status: "active" },
        ],
      );
      assert.deepStrictEqual(
        yield* sql`
      SELECT count(*) AS cnt FROM exodus_automation_grants WHERE bot_id = ${botA} AND revoked_at IS NULL
    `,
        [{ cnt: 0 }],
      );
      assert.deepStrictEqual(
        yield* sql`
      SELECT count(*) AS cnt FROM exodus_source_disclosure_grants WHERE target_bot_id = ${botA} AND revoked_at IS NULL
    `,
        [{ cnt: 0 }],
      );
      assert.deepStrictEqual(
        yield* sql`
      SELECT author_bot_id AS author, body_text AS text, publication_status AS status FROM exodus_room_messages
    `,
        [{ author: botA, text: "Retained message", status: "committed" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT deleted_at AS deletedAt FROM exodus_source_refs WHERE source_id = 'room-source'`,
        [{ deletedAt: null }],
      );
      assert.deepStrictEqual(
        yield* sql`
      SELECT status FROM exodus_room_members WHERE bot_id = ${botB} AND room_id = ${room.roomId}
    `,
        [{ status: "active" }],
      );
      assert.deepStrictEqual(yield* sql`SELECT status FROM exodus_forks`, [{ status: "archived" }]);
      assert.deepStrictEqual(yield* sql`SELECT binding_id AS id FROM exodus_current_bindings`, [
        { id: sibling.bindingId },
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT snapshot_id AS id FROM exodus_execution_snapshots`,
        [],
      );
      assert.deepStrictEqual(yield* sql`SELECT * FROM exodus_execution_adoptions`, []);
      for (const binding of [main, fork, worker]) {
        assert.isNotNull((yield* projections.getThread(binding.threadId)).deletedAt);
      }
      for (const binding of [roomActor, sibling]) {
        assert.isNull((yield* projections.getThread(binding.threadId)).deletedAt);
      }
      const deleted = yield* readBotById(botA);
      assert.equal(deleted?.lifecycle, "deleted");
      assert.equal(deleted?.deletionBarrierAt, failed.barrierAt);
      assert.isNull(deleted?.avatar);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("clears the sole Main Bot and returns the same durable job on repeat deletion", () =>
  Effect.gen(function* () {
    const lifecycle = yield* LifecycleService;
    const { result } = yield* createBotInTx({ name: "Only", identityColor: "blue" }, undefined);
    const botId = result.bot.botId;
    assert.isTrue((yield* lifecycle.inspectArchiveImpact(botId)).returnsToOnboarding);
    const first = yield* lifecycle.dispatch(envelope("sole", BotPermanentDeleteCommand, { botId }));
    assert.equal(first.outcome.kind, "success");
    const job = yield* readDeletionJobInTx({ botId });
    assert.equal(job?.status, "completed", job?.lastError ?? undefined);
    const again = yield* establishDeletionBarrierInTx({
      botId,
      expectedVersion: result.bot.version,
    });
    assert.deepStrictEqual(again.result.job, job);
    assert.deepStrictEqual(again.changes, []);
    assert.isFalse((yield* readBotById(botId))?.isMain);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "completes permanent Bot deletion when the Bot owns a retained revoked observation rule",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const lifecycle = yield* LifecycleService;
      const { result } = yield* createBotInTx(
        { name: "RevokedRuleBot", identityColor: "amber" },
        undefined,
      );
      const botId = result.bot.botId;
      const main = yield* seedBinding({
        botId,
        conversationId: result.mainConversation.conversationId,
        kind: "bot_main",
        name: "revoked-rule-main",
        cwd: "/tmp",
      });
      const sharedSub = yield* seedObservation("shared-revoked-rule-sub", main, false);
      yield* seedRule("retained-revoked-rule", sharedSub, main);
      // Attach a settled delivery so cleanup retains the rule row rather than hard-deleting it.
      yield* sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
        event_ids_json, source_refs_json, status, created_at, updated_at
      ) VALUES (
        'del-retained-revoked-rule', ${sharedSub}, 'retained-revoked-rule', 1, 'worker_execution',
        'k-retained', '[]', '[]', 'admitted', ${timestamp}, ${timestamp}
      )
    `;
      yield* sql`
      UPDATE exodus_observation_rules
      SET status = 'revoked', updated_at = ${timestamp}
      WHERE rule_id = 'retained-revoked-rule'
    `;
      const response = yield* lifecycle.dispatch(
        envelope("delete-with-revoked-rule", BotPermanentDeleteCommand, { botId }),
      );
      assert.equal(response.outcome.kind, "success");
      const job = yield* readDeletionJobInTx({ botId });
      assert.equal(job?.status, "completed", job?.lastError ?? undefined);
      assert.deepStrictEqual(
        yield* sql`SELECT rule_id AS id, status FROM exodus_observation_rules WHERE rule_id = 'retained-revoked-rule'`,
        [{ id: "retained-revoked-rule", status: "revoked" }],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(testLayer)),
);
