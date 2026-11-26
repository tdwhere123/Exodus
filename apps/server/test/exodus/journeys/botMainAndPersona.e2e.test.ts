import { expect, it } from "@effect/vitest";
import {
  OrchestrationV2ConversationMessageJson,
  PositiveInt,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts";
import {
  CreateBotsToolName,
  EditAboutMeCommand,
  PERSONA_DOCUMENT_MAX_BYTES,
  RequestId,
  ResetPersonaDocumentCommand,
  RevertPersonaDocumentCommand,
  Revision,
  SegmentSwitchProjectCommand,
  SourceId,
  deriveBotSkillId,
  type BotBatchCreateResultCard,
  type ExecutionCallerContext,
} from "@exodus/contracts/exodus";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../src/config.ts";
import { IdleCompactionSink } from "../../../src/orchestration-v2/reactions/IdleCompactionService.ts";
import * as SourceAuthorization from "../../../src/exodus/authorization/SourceAuthorization.ts";
import * as BotService from "../../../src/exodus/bots/BotService.ts";
import { readConversationAnchorsInTx } from "../../../src/exodus/chapters/chapterStore.ts";
import { MainService } from "../../../src/exodus/main/MainService.ts";
import * as PersonaDocuments from "../../../src/exodus/persona/PersonaDocuments.ts";
import { blobRelativePath, PERSONA_DIRECTORY } from "../../../src/exodus/persona/PersonaFiles.ts";
import { freezeExecutionSnapshot, readExecutionSnapshot } from "../../../src/exodus/runtime/executionSnapshots.ts";
import { seedExecutionRun } from "../testkit/executionHttpTestkit.ts";
import {
  DEFAULT_MODEL_A,
  DEFAULT_MODEL_B,
  DEFAULT_PI_INSTANCE,
  JOURNEY_TIME,
  JourneyHarness,
  PROJECT_ALPHA,
  dispatchAsHuman,
  grantBotProjectInTx,
  makeJourneyLayer,
  makeReadyProvider,
  makeRequestId,
  recordNativeCommandReceipt,
  seedNativeThread,
  seedProject,
  sha256Hex,
} from "./journeyTestkit.ts";

const rev1 = Revision.make(1);
const rev2 = Revision.make(2);
const pos1 = PositiveInt.make(1);
const encodeMsgJson = Schema.encodeEffect(Schema.fromJsonString(OrchestrationV2ConversationMessageJson));

it.effect(
  "creates bots and retries batch creation with external persona staging, strict model readiness, and scoped skill freshness",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const docs = yield* PersonaDocuments.PersonaDocuments;
      const main = yield* MainService;
      const harness = yield* JourneyHarness;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
        title: "Alpha Project",
      });

      const created = yield* bots.createBot({
        name: "Primary Sage",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
        personaSeed: "Prefer direct technical reasoning and concise status notes.",
        requestId: RequestId.make("journey:create-primary"),
      });
      expect(created.bot.isMain).toBe(true);
      expect(created.personaSeedRevision).toBe(rev1);
      const seededDoc = yield* docs.readDocument({
        kind: "self_agreement",
        botId: created.bot.botId,
      });
      expect(seededDoc.content).toBe("Prefer direct technical reasoning and concise status notes.");
      expect(seededDoc.triggerSource).toBe("seed");

      // Establish a real Main thread + Run with a human source message so batch creation is authorized.
      const initialSend = yield* main.send({
        requestId: RequestId.make("journey:main-seed-batch"),
        botId: created.bot.botId,
        text: "Spawn two helper bots.",
      });
      const liveCaller: ExecutionCallerContext = {
        bindingId: initialSend.result.bindingId,
        conversationId: initialSend.result.conversationId,
        botId: created.bot.botId,
        kind: "bot_main",
        generation: initialSend.result.bindingGeneration,
        projectId: null,
        threadId: initialSend.result.threadId,
      };
      const batchRunId = RunId.make("run:journey:batch");
      const now = DateTime.makeUnsafe(JOURNEY_TIME);
      const msgJson = yield* encodeMsgJson({
        id: initialSend.result.messageId,
        threadId: initialSend.result.threadId,
        createdBy: "user",
        creationSource: "web",
        role: "user",
        text: "Spawn two helper bots.",
        streaming: false,
        createdAt: now,
        updatedAt: now,
        attachments: [],
        runId: null,
        nodeId: null,
      });
      const msgSourceId = SourceId.make(`main-user:${initialSend.result.messageId}`);
      yield* sql`
        INSERT OR IGNORE INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          active_provider_thread_id, created_at, updated_at, archived_at, deleted_at,
          payload_json, provider_instance_id
        ) VALUES (
          ${initialSend.result.threadId}, ${PROJECT_ALPHA}, 'Main', 'pi', 'full-access',
          'default', NULL, ${JOURNEY_TIME}, ${JOURNEY_TIME}, NULL, NULL, '{}', ${DEFAULT_PI_INSTANCE}
        )
      `;
      yield* sql`
        INSERT OR IGNORE INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          ${initialSend.result.messageId}, ${initialSend.result.threadId}, 'user', 0,
          ${JOURNEY_TIME}, ${JOURNEY_TIME}, ${msgJson}
        )
      `;
      yield* sql`
        INSERT OR IGNORE INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES (
          ${msgSourceId}, 'bot_private', ${created.bot.botId}, 'thread_message',
          ${initialSend.result.threadId}, ${initialSend.result.messageId}, 'user', NULL,
          1, ${sha256Hex("Spawn two helper bots.")}, 'committed', ${JOURNEY_TIME}
        )
      `;
      yield* seedExecutionRun({
        caller: liveCaller,
        runId: batchRunId,
        ordinal: 1,
        cwd: harness.paths.projectRootA,
        modelSelection: { instanceId: DEFAULT_PI_INSTANCE, model: DEFAULT_MODEL_A.model, effort: "medium" },
        allowedToolIds: [CreateBotsToolName],
      });
      const resolvedCaller = yield* auth.readLiveCallerByThread(initialSend.result.threadId);
      expect(resolvedCaller).toBeDefined();

      const batchReqId = RequestId.make("journey:batch-req-1");
      const batchResult: BotBatchCreateResultCard = yield* bots.batchCreateBots({
        batchRequestId: batchReqId,
        credential: {
          threadId: initialSend.result.threadId,
          providerInstanceId: DEFAULT_PI_INSTANCE,
          execution: {
            runId: batchRunId,
            bindingId: initialSend.result.bindingId,
            bindingGeneration: initialSend.result.bindingGeneration,
          },
        },
        sourceRef: msgSourceId,
        items: [
          {
            itemKey: "helper-ok",
            name: "Cedar Helper",
            identityColor: "blue",
            defaultModel: { instanceId: DEFAULT_PI_INSTANCE, model: "default", effort: "off" },
            personaSeed: "Focus on review.",
          },
          {
            itemKey: "helper-too-big",
            name: "Oversized Helper",
            identityColor: "amber",
            personaSeed: "x".repeat(PERSONA_DOCUMENT_MAX_BYTES + 16),
          },
        ],
      });
      expect(batchResult.status).toBe("partial_failure");
      expect(batchResult.canRetryFailed).toBe(true);
      expect(batchResult.items[0]?.status).toBe("succeeded");
      expect(batchResult.items[1]).toMatchObject({
        itemKey: "helper-too-big",
        status: "failed",
        error: { code: "persona_seed_too_large" },
      });

      const retried = yield* bots.retryFailedBatch({
        batchRequestId: batchReqId,
        actor: { kind: "user" },
        items: [
          {
            itemKey: "helper-ok",
            name: "Cedar Helper",
            identityColor: "blue",
            personaSeed: "Focus on review.",
          },
          {
            itemKey: "helper-too-big",
            name: "Birch Fixed",
            identityColor: "amber",
            defaultModel: { instanceId: DEFAULT_PI_INSTANCE, model: "custom/unannotated", effort: "high" },
            personaSeed: "Fixed compact seed.",
          },
        ],
      });
      expect(retried.status).toBe("succeeded");
      expect(retried.succeededCount).toBe(2);

      // Canonical readiness: rejects placeholder "default", enforces non-reasoning vs missing metadata.
      const cedarItem = batchResult.items[0];
      expect(cedarItem?.status).toBe("succeeded");
      if (cedarItem?.status !== "succeeded") return;
      const placeholderReadiness = yield* bots.getModelReadiness(cedarItem.botId);
      expect(placeholderReadiness).toMatchObject({ status: "unready", reason: "model_unavailable" });

      yield* bots.updateDefaultModel({
        botId: cedarItem.botId,
        defaultModel: { instanceId: DEFAULT_PI_INSTANCE, model: "local/no-thinking", effort: "high" },
      });
      expect(yield* bots.getModelReadiness(cedarItem.botId)).toMatchObject({
        status: "unready",
        reason: "model_unavailable",
      });

      yield* bots.updateDefaultModel({
        botId: cedarItem.botId,
        defaultModel: { instanceId: DEFAULT_PI_INSTANCE, model: "local/no-thinking", effort: null },
      });
      expect(yield* bots.getModelReadiness(cedarItem.botId)).toMatchObject({
        status: "ready",
        model: { model: "local/no-thinking", effort: "off" },
      });

      const birchItem = retried.items[1];
      expect(birchItem?.status).toBe("succeeded");
      if (birchItem?.status !== "succeeded") return;
      expect(yield* bots.getModelReadiness(birchItem.botId)).toMatchObject({
        status: "ready",
        model: { model: "custom/unannotated", effort: "high" },
      });

      // Scoped skills freshness + no project skill leak when projectId is null.
      const nowMs = yield* Clock.currentTimeMillis;
      harness.setProviders([
        makeReadyProvider({
          catalogDigest: "cat-1",
          loadedCatalogDigest: "cat-1",
          skills: [
            { name: "global-plan", scope: "global", path: "/skills/global/plan/SKILL.md", enabled: true },
            { name: "proj-lint", scope: "project", path: "/repo/.agents/skills/lint/SKILL.md", enabled: true },
          ],
          workspaceSnapshots: [
            {
              cwd: harness.paths.projectRootA,
              catalogDigest: "ws-1",
              loadedCatalogDigest: "ws-stale",
              slashCommandsPending: true,
              models: makeReadyProvider().models,
              skills: [
                { name: "global-plan", scope: "user", path: "/skills/global/plan/SKILL.md", enabled: true },
                { name: "proj-lint", scope: "project", path: "/repo/.agents/skills/lint/SKILL.md", enabled: true },
              ],
              refreshedAt: new Date(nowMs - 600_000).toISOString(),
            },
          ],
        }),
      ]);
      const projectlessSkills = yield* bots.listAvailableSkills({
        botId: created.bot.botId,
        projectId: null,
      });
      expect(projectlessSkills.freshness).toBe("fresh");
      expect(projectlessSkills.entries.map((entry) => entry.name)).toEqual(["global-plan"]);

      const staleProjectSkills = yield* bots.listAvailableSkills({
        botId: created.bot.botId,
        projectId: PROJECT_ALPHA,
        cwd: harness.paths.projectRootA,
      });
      expect(staleProjectSkills.freshness).toBe("stale");
      expect(staleProjectSkills.entries.map((entry) => entry.name).sort()).toEqual([
        "global-plan",
        "proj-lint",
      ]);

      const projSkillId = deriveBotSkillId({
        scope: "project",
        projectId: PROJECT_ALPHA,
        path: "/repo/.agents/skills/lint/SKILL.md",
      });
      yield* bots.setSkillEnabled({
        botId: created.bot.botId,
        skillId: projSkillId,
        enabled: false,
        actor: { kind: "user" },
      });
      const afterToggle = yield* bots.listAvailableSkills({
        botId: created.bot.botId,
        projectId: PROJECT_ALPHA,
        cwd: harness.paths.projectRootA,
      });
      const disabledEntry = afterToggle.entries.find((entry) => entry.skillId === projSkillId);
      expect(disabledEntry?.enabled).toBe(false);
      expect(disabledEntry?.effective).toBe(false);
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "preserves continuous Main timeline across segment switches, compaction, model updates, pre-action reservations, and binding-wide Stop vs queue holds",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const compaction = yield* IdleCompactionSink;
      const harness = yield* JourneyHarness;
      const sql = yield* SqlClient.SqlClient;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
        title: "Alpha Segment",
      });
      const { bot, mainConversation } = yield* bots.createBot({
        name: "Timeline Sage",
        identityColor: "green",
        defaultModel: DEFAULT_MODEL_A,
      });

      const firstSend = yield* main.send({
        requestId: RequestId.make("journey:main-send-1"),
        botId: bot.botId,
        text: "Start projectless conversation",
      });
      expect(firstSend.result.projectId).toBeNull();
      expect(firstSend.result.bindingGeneration).toBe(pos1);

      // Persist an idle compaction record and verify chapter anchor stays attached to Main conversation.
      const settledRunId = RunId.make("run:journey:compacted");
      yield* seedNativeThread({
        threadId: firstSend.result.threadId,
        projectId: PROJECT_ALPHA,
        cwd: harness.paths.projectRootA,
      });
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, provider_thread_id, status,
          requested_at, completed_at, payload_json, provider_instance_id
        ) VALUES (
          ${settledRunId}, ${firstSend.result.threadId}, 1, 'pi', 'pi-thread-comp',
          'completed', ${JOURNEY_TIME}, ${JOURNEY_TIME}, '{}', ${DEFAULT_PI_INSTANCE}
        )
      `;
      yield* compaction.persistCompleted({
        threadId: firstSend.result.threadId,
        settledRunId,
        providerThreadId: ProviderThreadId.make("pi-thread-comp"),
        sessionFile: `${harness.paths.stateDir}/compaction-session.json`,
        entryId: "entry-compact-1",
        firstKeptEntryId: null,
        summary: "User agreed on local-first workflow architecture.",
        tokensBefore: 2400,
        tokensAfter: 320,
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 1,
      });
      const anchors = yield* readConversationAnchorsInTx(sql, mainConversation.conversationId);
      expect(anchors.some((anchor) => anchor.kind === "compaction")).toBe(true);

      // Grant project access and switch segment: same conversationId, generation increments.
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });
      const switchReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:switch-alpha"),
        expectedVersion: null,
        command: SegmentSwitchProjectCommand,
        payload: { botId: bot.botId, projectId: PROJECT_ALPHA },
      });
      expect(switchReceipt.outcome.kind).toBe("success");
      const afterSwitch = yield* main.getState(bot.botId);
      expect(afterSwitch?.binding?.projectId).toBe(PROJECT_ALPHA);
      expect(afterSwitch?.binding?.generation).toBe(2);
      expect(afterSwitch?.binding?.conversationId).toBe(mainConversation.conversationId);

      // Unified segment dispatch for main.updateModel updates bot defaultModel cleanly.
      const updatedModel = yield* main.updateModel({
        requestId: RequestId.make("journey:update-model"),
        expectedVersion: bot.version,
        botId: bot.botId,
        defaultModel: DEFAULT_MODEL_B,
      });
      expect(updatedModel.result.bot.defaultModel).toEqual(DEFAULT_MODEL_B);
      expect(updatedModel.result.binding?.generation).toBe(2);

      // Set up binding-wide Stop pause + queued run + pre-action native control reservation.
      const switchedThreadId = afterSwitch!.binding!.threadId;
      const activeRunId = RunId.make("run:journey:active-1");
      const activeAttemptId = RunAttemptId.make("attempt:journey:active-1");
      const queuedRunId = RunId.make("run:journey:queued-1");
      let pauseVersion = 1;
      let held = true;
      let queuedStatus: "queued" | "cancelled" = "queued";
      let queuedRevision = 0;

      const refreshProjection = () => {
        harness.setThreadProjection(switchedThreadId, {
          thread: {
            id: switchedThreadId,
            projectId: PROJECT_ALPHA,
            worktreePath: harness.paths.projectRootA,
            runtimeMode: "full-access",
            queuePause: held ? { hold: { kind: "user_stop", reason: "Stop pressed" }, version: pauseVersion } : null,
          },
          runs: [
            { id: activeRunId, status: "running", ordinal: 2, activeAttemptId, queueRevision: 0 },
            { id: queuedRunId, status: queuedStatus, ordinal: 3, activeAttemptId: null, queueRevision: queuedRevision },
          ],
          attempts: [{ id: activeAttemptId, runId: activeRunId, attemptOrdinal: 1 }],
        });
      };
      refreshProjection();

      // New send without heldQueueDisposition must be blocked while binding-wide Stop hold is active.
      const heldReject = yield* Effect.flip(
        main.send({
          requestId: RequestId.make("journey:send-while-held"),
          botId: bot.botId,
          text: "Should wait for disposition",
        }),
      );
      expect(heldReject.reason).toBe("held_queue_disposition_required");

      harness.setDispatchOverride((command, runDefault) =>
        Effect.gen(function* () {
          const out = yield* runDefault();
          if (command.type === "run.interrupt") {
            yield* recordNativeCommandReceipt({
              commandId: command.commandId,
              threadId: command.threadId,
              commandType: command.type,
              status: "accepted",
            });
          } else if (command.type === "queued-run.edit") {
            queuedRevision += 1;
            refreshProjection();
            yield* recordNativeCommandReceipt({
              commandId: command.commandId,
              threadId: command.threadId,
              commandType: command.type,
              status: "accepted",
            });
          } else if (command.type === "queue.resume" || command.type === "queue.clear") {
            const nextPause = PositiveInt.make(pauseVersion + 1);
            held = false;
            if (command.type === "queue.clear") queuedStatus = "cancelled";
            pauseVersion = nextPause;
            refreshProjection();
            yield* recordNativeCommandReceipt({
              commandId: command.commandId,
              threadId: command.threadId,
              commandType: command.type,
              status: "accepted",
              proof: {
                schemaVersion: 1,
                commandType: command.type,
                target: { kind: "thread", threadId: command.threadId },
                outcome:
                  command.type === "queue.resume"
                    ? { kind: "resumed", resumedRunIds: [queuedRunId] }
                    : { kind: "cleared", cancelledRunIds: [queuedRunId] },
                queueVersion: null,
                pauseVersion: nextPause,
                affectedRunIds: [queuedRunId],
              },
            });
          }
          return out;
        }),
      );

      // Row-local queue edit succeeds independently of the binding-wide Stop hold.
      const editedQueue = yield* main.editQueuedItem({
        requestId: RequestId.make("journey:edit-queued"),
        botId: bot.botId,
        runId: queuedRunId,
        expectedRevision: 0,
        text: "Updated queued prompt",
      });
      expect(editedQueue.result.threadId).toBe(switchedThreadId);

      // Pre-action reservation stopRun commits native command receipt + replays idempotently.
      const stopReqId = RequestId.make("journey:stop-run-req");
      const stopResult = yield* main.stopRun({
        requestId: stopReqId,
        botId: bot.botId,
        runId: activeRunId,
        expectedVersion: activeAttemptId,
        reason: "User interrupted active run",
      });
      expect(stopResult.result.runId).toBe(activeRunId);
      const stopReplay = yield* main.stopRun({
        requestId: stopReqId,
        botId: bot.botId,
        runId: activeRunId,
        expectedVersion: activeAttemptId,
      });
      expect(stopReplay.receipt.receiptId).toBe(stopResult.receipt.receiptId);

      // Resume queue enforces expectedPauseVersion via pre-action reservation & CommandReceiptResultProof.
      const staleResume = yield* Effect.flip(
        main.resumeQueue({
          requestId: RequestId.make("journey:stale-resume"),
          botId: bot.botId,
          expectedPauseVersion: PositiveInt.make(99),
        }),
      );
      expect(staleResume.reason).toBe("version_conflict");

      const resumed = yield* main.resumeQueue({
        requestId: RequestId.make("journey:resume-ok"),
        botId: bot.botId,
        expectedPauseVersion: pos1,
      });
      expect(resumed.result.pauseVersion).toBe(2);
      expect(resumed.result.resumedRunIds).toEqual([queuedRunId]);

      // Clear queue after another hold clears waiting rows cleanly.
      held = true;
      refreshProjection();
      const cleared = yield* main.clearQueue({
        requestId: RequestId.make("journey:clear-ok"),
        botId: bot.botId,
        expectedPauseVersion: PositiveInt.make(2),
      });
      expect(cleared.result.pauseVersion).toBe(3);
      expect(cleared.result.cancelledRunIds).toEqual([queuedRunId]);
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "manages Persona edits, self-writes, revert/reset, pinned snapshot GC retention, orphan cleanup, metadata-only history paging, and tamper detection",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const docs = yield* PersonaDocuments.PersonaDocuments;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      const { bot, mainConversation } = yield* bots.createBot({
        name: "Persona Keeper",
        identityColor: "teal",
        defaultModel: DEFAULT_MODEL_A,
        personaSeed: "Initial agreement text.",
      });

      const edit1 = yield* dispatchAsHuman({
        requestId: makeRequestId("about-edit-1"),
        expectedVersion: null,
        command: EditAboutMeCommand,
        payload: { expectedRevision: null, content: "Human profile v1" },
      });
      expect(edit1.outcome).toMatchObject({
        kind: "success",
        value: { kind: "committed", revision: rev1 },
      });

      const edit2 = yield* dispatchAsHuman({
        requestId: makeRequestId("about-edit-2"),
        expectedVersion: null,
        command: EditAboutMeCommand,
        payload: { expectedRevision: rev1, content: "Human profile v2" },
      });
      expect(edit2.outcome).toMatchObject({
        kind: "success",
        value: { kind: "committed", revision: rev2 },
      });

      // Self-agreement write by Bot + pin into an ExecutionSnapshot so GC preserves pinned blobs.
      const selfWrite1 = yield* docs.updateSelfAgreement({
        botId: bot.botId,
        expectedRevision: rev1,
        change: "Pinned agreement revision two",
      });
      expect(selfWrite1.kind).toBe("committed");
      if (selfWrite1.kind !== "committed") return;

      const selfWrite2 = yield* docs.updateSelfAgreement({
        botId: bot.botId,
        expectedRevision: rev2,
        change: "Newer agreement revision three",
      });
      expect(selfWrite2.kind).toBe("committed");

      const bindingId = "binding:persona-pin" as ExecutionCallerContext["bindingId"];
      const threadId = ThreadId.make("thread:persona-pin");
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id,
          status, version, created_at, updated_at
        ) VALUES (
          ${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main', 1,
          ${harness.paths.scratchDir}, ${threadId}, 'valid', 1, ${JOURNEY_TIME}, ${JOURNEY_TIME}
        )
      `;
      const refs = yield* docs.resolveVersionRefs(bot.botId);
      yield* freezeExecutionSnapshot({
        snapshotId: "snap:persona-pin" as never,
        bindingId,
        bindingGeneration: pos1,
        conversationId: mainConversation.conversationId,
        projectId: null,
        t3ThreadId: threadId,
        workspaceIdentity: {
          cwdSource: "override",
          cwd: harness.paths.scratchDir,
          trackedRoots: [],
          extraRoots: [],
        },
        modelSelection: { instanceId: DEFAULT_PI_INSTANCE, model: DEFAULT_MODEL_A.model, effort: "medium" },
        allowedToolIds: [],
        toolPolicyRevision: pos1,
        allowedSkillIds: [],
        personaVersionRefs: { ...refs, selfAgreementVersion: rev2 },
        createdAt: JOURNEY_TIME,
      });
      const pinned = yield* readExecutionSnapshot({ snapshotId: "snap:persona-pin" as never });
      expect(pinned?.personaVersionRefs.selfAgreementVersion).toBe(rev2);

      // Revert & Reset on self_habits / about_me preserve monotonic versions.
      yield* docs.updateSelfHabits({
        botId: bot.botId,
        expectedRevision: null,
        change: "Habit v1",
      });
      yield* docs.updateSelfHabits({
        botId: bot.botId,
        expectedRevision: rev1,
        change: "Habit v2",
      });
      const revertAbout = yield* dispatchAsHuman({
        requestId: makeRequestId("about-revert"),
        expectedVersion: null,
        command: RevertPersonaDocumentCommand,
        payload: {
          selector: { kind: "about_me" },
          expectedRevision: rev2,
          targetRevision: rev1,
        },
      });
      expect(revertAbout.outcome).toMatchObject({
        kind: "success",
        value: { kind: "committed", revision: Revision.make(3) },
      });

      const resetHabits = yield* dispatchAsHuman({
        requestId: makeRequestId("habits-reset"),
        expectedVersion: null,
        command: ResetPersonaDocumentCommand,
        payload: {
          selector: { kind: "self_habits", botId: bot.botId },
          expectedRevision: rev2,
        },
      });
      expect(resetHabits.outcome).toMatchObject({
        kind: "success",
        value: { kind: "committed", revision: Revision.make(3) },
      });

      // Plant an orphan blob file outside any committed row and verify gcUnreferencedFiles removes only the orphan.
      const orphanBlob = path.join(
        stateDir,
        PERSONA_DIRECTORY,
        blobRelativePath({ kind: "user" }, "about_me", "0".repeat(64)),
      );
      yield* fs.makeDirectory(path.dirname(orphanBlob), { recursive: true });
      yield* fs.writeFileString(orphanBlob, "stale unreferenced content");
      const gcReport = yield* docs.gcUnreferencedFiles();
      expect(gcReport.removed).toBeGreaterThanOrEqual(1);
      expect(yield* fs.exists(orphanBlob)).toBe(false);

      // Paged metadata-only history omits content blobs and supports separate single-revision reads.
      const page1 = yield* docs.readHistory({ kind: "about_me" }, { limit: 2, includeContent: false });
      expect(page1.hasMore).toBe(true);
      expect(page1.entries).toHaveLength(2);
      expect(page1.entries[0]).not.toHaveProperty("content");
      const page2 = yield* docs.readHistory(
        { kind: "about_me" },
        { limit: 2, beforeRevision: page1.nextBeforeRevision, includeContent: false },
      );
      expect(page2.hasMore).toBe(false);
      expect(page2.entries[0]?.revision).toBe(rev1);
      expect(yield* docs.readRevision({ kind: "about_me" }, rev1)).toBe("Human profile v1");

      // Tamper persisted row digest -> PersonaIntegrityError (tampered).
      yield* sql`PRAGMA ignore_check_constraints = ON`;
      yield* sql`UPDATE exodus_persona_versions SET digest = 'corrupt-digest' WHERE document_kind = 'about_me'`;
      const integrityErr = yield* Effect.flip(
        docs.readHistory({ kind: "about_me" }, { includeContent: false }),
      );
      expect(integrityErr).toMatchObject({ _tag: "PersonaIntegrityError", anomaly: "tampered" });
    }).pipe(Effect.provide(makeJourneyLayer())),
);
