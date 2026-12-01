import {
  layerRichContentSources,
  layerSnapshotPersonaVersions,
} from "../../../src/composition/runtime/runtimePorts.ts";
import { assert, it } from "@effect/vitest";
import {
  AutomationReportId,
  EventId,
  MessageId as NativeMessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  ConversationId,
  BindingId,
  ObservationRuleId,
  ObservationDeliveryId,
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
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { createAttachmentId } from "../../../src/content/attachment/attachmentStore.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import * as EventSink from "../../../src/execution/engine/commit/EventSink.ts";
import * as NativeEvents from "../../../src/execution/engine/journal/EventStore.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { readPage as readDomainEventPage } from "../../../src/platform/sqlite/DomainEvents.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { layerSourceAuthorizationWithFolders } from "../../access/session/Authorization.testkit.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { deliverAutomationReportInTx } from "../../../src/automation/delivery/automationReportDelivery.ts";
import { createBotInTx, readBotById } from "../../../src/bot/identity/botStore.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  listDueSubscriptionsInTx,
  nextBotlessScheduleDueAt,
  readSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { makeScheduledObservation } from "../../../src/automation/delivery/scheduledObservation.ts";
import * as ObservationQuery from "../../../src/observation/awareness/observationQuery.ts";
import * as Persona from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { personaRootFromStateDir } from "../../../src/bot/persona/storage/PersonaFiles.ts";
import { RichContentService } from "../../../src/content/rich/richContentService.ts";
import { createRoomInTx } from "../../../src/conversation/room/crud/roomStore.ts";
import {
  associateExecutionRun,
  freezeExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { createFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { readAutomationReportSnapshotPages } from "../../../src/transport/ws/exodus/ProjectionSnapshotPages.ts";
import { makeProjectionSubscription } from "../../../src/transport/ws/exodus/ProjectionStream.ts";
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
      const compactionSession = path.join(sessionsDir, "compaction-only.jsonl");
      yield* fs.writeFileString(compactionSession, "Private compaction session");
      yield* sql`
        INSERT INTO exodus_compaction_records (
          compaction_id, conversation_id, binding_id, thread_id, provider_thread_id, session_file,
          pi_entry_id, summary_text, covered_run_ordinal_from, covered_run_ordinal_to,
          constituent_sources_json, created_at
        ) VALUES (
          'private-compaction', ${main.conversationId}, ${main.bindingId}, ${main.threadId},
          'private-provider-thread', ${compactionSession}, 'private-pi-entry', 'Private summary',
          1, 2, '[]', ${timestamp}
        )
      `;
      yield* sql`
        INSERT INTO exodus_handoff_evidence (
          handoff_id, conversation_id, source_binding_id, target_binding_id, reason,
          compaction_id, created_at
        ) VALUES (
          'private-handoff', ${forkConversation}, ${main.bindingId}, ${fork.bindingId},
          'fork_summary_continuation', 'private-compaction', ${timestamp}
        )
      `;
      yield* sql`
      INSERT INTO exodus_forks (
        fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
        mode, binding_id, handoff_id, title, status, version, created_at, updated_at
      ) VALUES (
        ${forkConversation}, ${botA}, ${main.conversationId}, ${main.bindingId}, ${main.threadId},
        'summary_continuation', ${fork.bindingId}, 'private-handoff', 'Private fork', 'active',
        1, ${timestamp}, ${timestamp}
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
      yield* persona.seedInitialSelfHabits(botA, "Private persona", null);
      yield* persona.seedInitialSelfHabits(botB, "Sibling persona", null);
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

      const removeFiles: Array<string> = [avatar, compactionSession];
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
            selfAgreementVersion: null,
            selfHabitsVersion: 1,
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
        SELECT json_extract(snapshot_json, '$.personaVersionRefs.selfHabitsVersion') AS habits
        FROM exodus_execution_snapshots WHERE snapshot_id = ${snapshotId}
      `,
        [{ habits: 1 }],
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
      assert.deepStrictEqual(
        yield* sql`
          SELECT f.status, f.fork_conversation_id AS forkId, h.handoff_id AS handoffId,
                 c.compaction_id AS compactionId, c.binding_id AS bindingId,
                 c.summary_text AS summaryText, c.session_file AS sessionFile
          FROM exodus_forks AS f
          JOIN exodus_handoff_evidence AS h ON h.handoff_id = f.handoff_id
          JOIN exodus_compaction_records AS c ON c.compaction_id = h.compaction_id
        `,
        [
          {
            status: "archived",
            forkId: forkConversation,
            handoffId: "private-handoff",
            compactionId: "private-compaction",
            bindingId: main.bindingId,
            summaryText: "",
            sessionFile: null,
          },
        ],
      );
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
  "removes private Automation reports from SQLite and connected clients while retaining Room reports",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const lifecycle = yield* LifecycleService;
      const { result: owner } = yield* createBotInTx(
        { name: "Reporter", identityColor: "blue" },
        undefined,
      );
      const { result: successor } = yield* createBotInTx(
        { name: "Coordinator", identityColor: "green" },
        undefined,
      );
      const botId = owner.bot.botId;
      const mainId = owner.mainConversation.conversationId;
      const {
        result: { room },
      } = yield* createRoomInTx({
        name: "Shared reports",
        coordinatorBotId: successor.bot.botId,
        memberBotIds: [botId],
      });
      const caller = yield* seedBinding({
        botId,
        conversationId: mainId,
        kind: "bot_main",
        name: "reporter",
        cwd: "/fixture",
      });
      const subscriptionId = yield* seedObservation("report-subscription", caller, false);
      const ruleId = ObservationRuleId.make("report-rule");
      yield* seedRule(ruleId, subscriptionId, caller);
      yield* sql`
      UPDATE exodus_observation_rules SET report_target_conversation_id = ${mainId}
      WHERE rule_id = ${ruleId}
    `;
      const privateReportId = AutomationReportId.make("private-report");
      const roomReportId = AutomationReportId.make("shared-room-report");
      for (const { reportId, conversationId, owner } of [
        {
          reportId: privateReportId,
          conversationId: mainId,
          owner: { kind: "bot_private", botId },
        },
        {
          reportId: roomReportId,
          conversationId: room.conversationId,
          owner: { kind: "room", roomId: room.roomId },
        },
      ] as const) {
        const sourceId = SourceId.make(`automation-report:${reportId}`);
        yield* createFormalSource({
          sourceId,
          revision: Revision.make(1),
          owner,
          locator: { kind: "automation_report", ruleId, reportId },
          digest: reportId,
          author: { kind: "system" },
          publicationStatus: "committed",
          createdAt: timestamp,
        });
        yield* sql`
        INSERT INTO exodus_observation_deliveries (
          delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
          event_ids_json, source_refs_json, status, created_at, updated_at
        ) VALUES (
          ${reportId}, ${subscriptionId}, ${ruleId}, 1, 'worker_execution', ${reportId},
          '[]', '[]', 'admitted', ${timestamp}, ${timestamp}
        )
      `;
        yield* sql`
        INSERT INTO exodus_automation_reports (
          report_id, rule_id, delivery_id, target_conversation_id, responsible_bot_id,
          author_label, source_id, source_revision, delivery_status, title, summary,
          body_markdown, version, created_at, updated_at
        ) VALUES (
          ${reportId}, ${ruleId}, ${reportId}, ${conversationId}, ${botId}, ${`Author of ${reportId}`},
          ${sourceId}, 1, 'delivered', ${`Title of ${reportId}`},
          ${`Summary of ${reportId}`}, ${`Body of ${reportId}`},
          1, ${timestamp}, ${timestamp}
        )
      `;
      }

      const subscribe = yield* makeProjectionSubscription();
      const initial = yield* subscribe({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
      );
      const reports = Array.from(initial).flatMap((item) =>
        item.kind === "snapshot" ? (item.snapshot.automationReports ?? []) : [],
      );
      assert.deepEqual(
        reports.map(({ reportId }) => reportId),
        [privateReportId, roomReportId],
      );
      const synchronized = initial[initial.length - 1];
      if (synchronized?.kind !== "synchronized")
        return yield* Effect.die("Projection did not synchronize");
      const cursor = synchronized.cursor;
      yield* eventStore.appendExodusEvents(
        reports.map((value) => ({
          eventId: EventId.make(`publish:${value.reportId}`),
          occurredAt: timestamp,
          requestId: null,
          change: { kind: "upsert", entity: { entity: "automation_report", value } },
        })),
      );
      const reportJournal = sql<{ event_id: string; sequence: number; stream_version: number }>`
      SELECT * FROM orchestration_events
      WHERE event_id IN (${`publish:${privateReportId}`}, ${`publish:${roomReportId}`})
      ORDER BY sequence
    `;
      const [privateBefore, roomBefore] = yield* reportJournal;
      assert.isDefined(privateBefore);
      assert.isDefined(roomBefore);

      const connected = yield* Deferred.make<void>();
      const removal = yield* subscribe({ after: cursor }).pipe(
        Stream.tap((item) =>
          item.kind === "synchronized" ? Deferred.succeed(connected, undefined) : Effect.void,
        ),
        Stream.filter(
          (item) =>
            item.kind === "delta" &&
            item.delta.event.change.kind === "remove" &&
            item.delta.event.change.key.entity === "automation_report",
        ),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Deferred.await(connected);
      yield* establishDeletionBarrierInTx({ botId, successorMainBotId: successor.bot.botId });
      const readReportPages = Effect.fn("PermanentDeletionTest.readAutomationReportPages")(
        function* () {
          const reports: Array<unknown> = [];
          yield* readAutomationReportSnapshotPages(sql, 1, (page) =>
            Effect.sync(() => {
              reports.push(...(page.automationReports ?? []));
            }),
          );
          return reports;
        },
      );
      assert.deepEqual(yield* readReportPages(), [reports[1]]);
      assert.lengthOf(yield* sql`SELECT report_id FROM exodus_automation_reports`, 2);

      const [job] = yield* lifecycle.resumeIncompleteDeletionJobs();
      assert.equal(job?.job.status, "completed", job?.job.lastError ?? undefined);
      const [removed] = yield* Fiber.join(removal);
      assert.deepEqual(removed?.kind === "delta" && removed.delta.event.change, {
        kind: "remove",
        key: { entity: "automation_report", reportId: privateReportId },
        version: 2,
      });
      assert.deepEqual(
        yield* sql`
      SELECT sequence FROM orchestration_events
      WHERE instr(payload_json, ${`Title of ${privateReportId}`}) > 0
         OR instr(payload_json, ${`Summary of ${privateReportId}`}) > 0
         OR instr(payload_json, ${`Author of ${privateReportId}`}) > 0
         OR instr(payload_json, ${`Body of ${privateReportId}`}) > 0
    `,
        [],
      );
      const [privateAfter, roomAfter] = yield* reportJournal;
      assert.deepEqual(roomAfter, roomBefore);
      assert.equal(privateAfter?.event_id, privateBefore?.event_id);
      assert.equal(privateAfter?.sequence, privateBefore?.sequence);
      assert.equal(privateAfter?.stream_version, privateBefore?.stream_version);
      const replayed = yield* readDomainEventPage(sql, {
        afterSequence: privateBefore!.sequence - 1,
        throughSequence: roomBefore!.sequence,
        limit: 2,
      });
      const roomReport = reports[1];
      if (roomReport === undefined) return yield* Effect.die("expected room report");
      assert.deepEqual(
        replayed.map(({ event }) => event.change),
        [
          {
            kind: "remove",
            key: { entity: "automation_report", reportId: privateReportId },
            version: 2,
          },
          { kind: "upsert", entity: { entity: "automation_report", value: roomReport } },
        ],
      );
      assert.deepEqual(yield* readReportPages(), [roomReport]);
      const durableReports = yield* sql`
      SELECT r.report_id AS reportId, r.target_conversation_id AS target,
             r.body_markdown AS body, sr.owner_kind AS owner, sr.deleted_at AS deletedAt
      FROM exodus_automation_reports AS r JOIN exodus_source_refs AS sr ON sr.source_id = r.source_id
    `;
      assert.deepEqual(durableReports, [
        {
          reportId: roomReportId,
          target: room.conversationId,
          body: `Body of ${roomReportId}`,
          owner: "room",
          deletedAt: null,
        },
      ]);
      const [privateSource] = yield* sql<{ deletedAt: string | null }>`
      SELECT deleted_at AS deletedAt FROM exodus_source_refs WHERE native_id = ${privateReportId}
    `;
      assert.isString(privateSource?.deletedAt);
      const replay = yield* subscribe({ after: cursor }).pipe(
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
      );
      const replayedReports = Array.from(replay).flatMap((item) => {
        const change = item.kind === "delta" ? item.delta.event.change : undefined;
        return change?.kind === "upsert" && change.entity.entity === "automation_report"
          ? [change.entity.value.reportId]
          : [];
      });
      assert.deepEqual(replayedReports, [roomReportId]);
      assert.deepEqual(
        yield* sql.withTransaction(
          deliverAutomationReportInTx({
            deliveryId: ObservationDeliveryId.make(privateReportId),
            ruleId,
            workItemId: null,
            responsibleBotId: botId,
            title: "Retry",
            summary: "Retry",
            bodyMarkdown: "Retry",
            evidenceRefs: [],
            now: timestamp,
          }),
        ),
        [],
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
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

it.effect(
  "marks bot_private scheduled subscriptions with NULL exclusiveBotId deleted, unschedules them, and emits a projection remove delta on permanent deletion",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const lifecycle = yield* LifecycleService;
      const obsQuery = yield* ObservationQuery.ObservationQuery;
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-26T00:02:00.000Z")),
      );

      const { result } = yield* createBotInTx(
        { name: "PrivateSchedDeleteBot", identityColor: "cobalt" },
        undefined,
      );
      const targetBotId = result.bot.botId;
      const subId = ObservationSubscriptionId.make("sub-bot-private-delete-null-excl");
      const ruleId = ObservationRuleId.make("rule-bot-private-delete-null-excl");
      yield* createSubscriptionInTx({
        subscriptionId: subId,
        sourceKind: "schedule",
        targetKey: "bot-private:scheduled-cleanup",
        credentialScopeKey: `bot:${targetBotId}`,
        filterDigest: "all",
        ownerKind: "bot_private",
        ownerId: targetBotId,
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
        responsibleBotId: targetBotId,
        targetProjectId: null,
        workflowName: null,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Observe scheduled events",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId: targetBotId },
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

      const synchronized = yield* Deferred.make<void>();
      const removed = yield* Deferred.make<void>();
      const streamFiber = yield* obsQuery.subscribeStream({ botId: targetBotId }).pipe(
        Stream.runForEach((item) =>
          Effect.gen(function* () {
            if (item.kind === "synchronized") yield* Deferred.succeed(synchronized, undefined);
            if (
              item.kind === "delta" &&
              item.delta.change.kind === "remove" &&
              item.delta.change.key.entity === "subscription" &&
              item.delta.change.key.subscriptionId === subId
            ) {
              yield* Deferred.succeed(removed, undefined);
            }
          }),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(synchronized);

      // Establish deletion barrier directly first and confirm due-schedule queries immediately ignore the subscription.
      const barrier = yield* establishDeletionBarrierInTx({
        botId: targetBotId,
        expectedVersion: result.bot.version,
      });
      assert.equal(barrier.result.job.botId, targetBotId);
      const deletingBot = yield* readBotById(targetBotId);
      assert.equal(deletingBot?.lifecycle, "deleting");
      assert.isFalse(
        (yield* listDueSubscriptionsInTx("2026-11-26T00:05:00.000Z", {
          limit: 10,
          botlessScheduleOnly: true,
        })).some((entry) => entry.subscriptionId === subId),
      );
      assert.isNull(yield* nextBotlessScheduleDueAt());
      yield* makeScheduledObservation().runDueWork();
      assert.deepStrictEqual(
        yield* sql`SELECT event_id FROM exodus_observation_events WHERE subscription_id = ${subId}`,
        [],
      );

      // Complete permanent deletion via resume cleanup and confirm terminal status + remove delta.
      const resume = yield* lifecycle.dispatch(
        envelope("resume-delete-bot-private", BotResumeDeletionCleanupCommand, {
          botId: targetBotId,
        }),
      );
      assert.equal(resume.outcome.kind, "success");
      const job = yield* readDeletionJobInTx({ botId: targetBotId });
      assert.equal(job?.status, "completed", job?.lastError ?? undefined);
      yield* Deferred.await(removed);
      yield* Fiber.interrupt(streamFiber);

      const deletedSub = yield* readSubscriptionInTx(subId);
      assert.equal(deletedSub?.status, "deleted");
      assert.isNull(deletedSub?.exclusiveBotId);
      assert.isNull(deletedSub?.nextDueAt);
      assert.isFalse(
        (yield* listDueSubscriptionsInTx("2026-11-26T00:05:00.000Z", {
          limit: 10,
          botlessScheduleOnly: true,
        })).some((entry) => entry.subscriptionId === subId),
      );
      assert.isNull(yield* nextBotlessScheduleDueAt());
      yield* makeScheduledObservation().runDueWork();
      assert.deepStrictEqual(
        yield* sql`SELECT event_id FROM exodus_observation_events WHERE subscription_id = ${subId}`,
        [],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(
      Effect.scoped,
      Effect.provide(ObservationQuery.layer.pipe(Layer.provideMerge(testLayer))),
    ),
);
