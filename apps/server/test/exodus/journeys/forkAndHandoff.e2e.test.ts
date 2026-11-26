import { expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProviderThreadId, RunId, ThreadId } from "@exodus/contracts";
import {
  BindingId,
  CompactionId,
  ConversationId,
  EntityVersion,
  ExecutionSnapshotId,
  ForkBringBackConclusionCommand,
  ForkCreateSummaryContinuationCommand,
  ForkUpdateModelOverrideCommand,
  RequestId,
  Revision,
  RoomId,
  SourceId,
  type CommandEnvelope,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../../src/exodus/authorization/SourceAuthorization.ts";
import * as BotService from "../../../src/exodus/bots/BotService.ts";
import { insertCompactionRecordInTx } from "../../../src/exodus/chapters/chapterStore.ts";
import * as ForkService from "../../../src/exodus/fork/forkService.ts";
import {
  hasUnsafeHandoffReplay,
  persistHandoffIntentInTx,
} from "../../../src/exodus/handoff/handoffEvidence.ts";
import {
  prepareSegmentHandoffDelivery,
  selectSegmentHandoffInTx,
} from "../../../src/exodus/handoff/handoffService.ts";
import { MainService } from "../../../src/exodus/main/MainService.ts";
import { readExecutionSnapshot } from "../../../src/exodus/runtime/executionSnapshots.ts";
import {
  DEFAULT_MODEL_A,
  DEFAULT_MODEL_B,
  DEFAULT_PI_INSTANCE,
  JOURNEY_TIME,
  JourneyHarness,
  PROJECT_ALPHA,
  PROJECT_BETA,
  dispatchAsHuman,
  grantBotProjectInTx,
  makeJourneyLayer,
  recordNativeCommandReceipt,
  seedNativeThread,
  seedProject,
  sha256Hex,
} from "./journeyTestkit.ts";

const rev1 = Revision.make(1);
const v1 = EntityVersion.make(1);

it.effect(
  "creates same-identity native and summary Forks with ancestry proof, rejects Room origins, and freezes per-Fork model overrides",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const forks = yield* ForkService.ForkService;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
      });
      yield* seedProject({
        projectId: PROJECT_BETA,
        workspaceRoot: harness.paths.projectRootB,
      });

      const { bot, mainConversation } = yield* bots.createBot({
        name: "Fork Explorer",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_BETA });

      // Establish Main binding on Project Alpha + settled cut run.
      const sendRes = yield* main.send({
        requestId: RequestId.make("journey:fork:main-send"),
        botId: bot.botId,
        text: "Baseline discussion before native fork",
      });
      const mainCaller = yield* auth.readLiveCallerByThread(sendRes.result.threadId);
      expect(mainCaller).toBeDefined();

      const originCutRunId = RunId.make("run:fork:cut-1");
      yield* seedNativeThread({
        threadId: sendRes.result.threadId,
        projectId: PROJECT_ALPHA,
        cwd: sendRes.result.projectId === null ? harness.paths.scratchDir : harness.paths.projectRootA,
        activeProviderThreadId: "provider-thread-cut-1",
      });
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, provider_thread_id, status,
          requested_at, completed_at, payload_json, provider_instance_id
        ) VALUES (
          ${originCutRunId}, ${sendRes.result.threadId}, 1, 'pi', 'provider-thread-cut-1',
          'completed', ${JOURNEY_TIME}, ${JOURNEY_TIME}, '{}', ${DEFAULT_PI_INSTANCE}
        )
      `;

      // Room bindings are explicitly refused for native forks and summary continuations.
      const roomConv = ConversationId.make("conv:fork-room-reject");
      const roomBind = BindingId.make("bind:fork-room-reject");
      yield* sql`
        INSERT INTO exodus_conversations (
          conversation_id, kind, room_id, version, created_at, updated_at
        ) VALUES (${roomConv}, 'room', ${RoomId.make("room:fork-reject")}, 1, ${JOURNEY_TIME}, ${JOURNEY_TIME})
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${roomBind}, ${roomConv}, ${bot.botId}, 'room_member', 1, NULL,
          ${harness.paths.scratchDir}, ${ThreadId.make("thread:room-reject")}, 'valid', 1,
          ${JOURNEY_TIME}, ${JOURNEY_TIME}
        )
      `;
      const roomForkAttempt = yield* forks.createNative({
        originConversationId: roomConv,
        originBindingId: roomBind,
        originCutRunId,
      });
      expect(roomForkAttempt.result.kind).toBe("room_fork_not_supported");

      // Native fork dispatches strict native fork command and activates a Fork binding.
      const nativeFork = yield* forks.createNative({
        originConversationId: mainConversation.conversationId,
        originBindingId: sendRes.result.bindingId,
        originCutRunId,
        title: "Strict Native Side-Branch",
        modelOverride: DEFAULT_MODEL_B,
      });
      expect(nativeFork.result.kind).toBe("created");
      if (nativeFork.result.kind !== "created") return;
      expect(nativeFork.result.fork.botId).toBe(bot.botId);
      expect(nativeFork.result.fork.modelOverride).toEqual(DEFAULT_MODEL_B);
      expect(harness.dispatchedCommands.some((cmd) => cmd.type === "thread.fork")).toBe(true);

      // Summary continuation across projects + per-Fork model override frozen into execution snapshot.
      const originMsgId = MessageId.make("msg:fork-origin-1");
      const originSourceId = SourceId.make("src:fork-origin-1");
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES (
          ${originSourceId}, 'bot_private', ${bot.botId}, 'thread_message', ${sendRes.result.threadId},
          ${originMsgId}, 'user', NULL, 1, ${sha256Hex("Verified summary constituent")},
          'committed', ${JOURNEY_TIME}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          ${originMsgId}, ${sendRes.result.threadId}, 'user', 0, ${JOURNEY_TIME}, ${JOURNEY_TIME},
          ${JSON.stringify({ id: originMsgId, threadId: sendRes.result.threadId, role: "user", text: "Verified summary constituent" })}
        )
      `;
      const compactionId = CompactionId.make("comp:fork-summary-1");
      yield* insertCompactionRecordInTx(sql, {
        compactionId,
        conversationId: mainConversation.conversationId,
        bindingId: sendRes.result.bindingId,
        threadId: sendRes.result.threadId,
        settledRunId: originCutRunId,
        providerThreadId: ProviderThreadId.make("provider-thread-cut-1"),
        sessionFile: null,
        piEntryId: "entry-fork-comp-1",
        firstKeptEntryId: null,
        summaryText: "Forked branch preserves Main history summary.",
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 1,
        constituentSources: [{ sourceId: originSourceId, revision: rev1 }],
        beforeTokenCount: 1800,
        afterTokenCount: 220,
        createdAt: JOURNEY_TIME,
      });

      const summaryForkReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:fork-summary-create"),
        expectedVersion: null,
        command: ForkCreateSummaryContinuationCommand,
        payload: {
          originConversationId: mainConversation.conversationId,
          originBindingId: sendRes.result.bindingId,
          targetProjectId: PROJECT_BETA,
          title: "Project Beta Continuation Fork",
          confirmedCompactionId: compactionId,
        },
      } satisfies CommandEnvelope);
      expect(summaryForkReceipt.outcome.kind).toBe("success");
      const summaryVal = summaryForkReceipt.outcome as {
        readonly kind: "success";
        readonly value: {
          readonly kind: "created";
          readonly fork: {
            readonly forkConversationId: ConversationId;
            readonly bindingId: BindingId;
            readonly threadId: ThreadId;
            readonly modelOverride: unknown;
          };
        };
      };
      expect(summaryVal.value.kind).toBe("created");

      // Update Fork model override and verify Fork send freezes that override instead of Main's default.
      yield* dispatchAsHuman({
        requestId: RequestId.make("journey:fork-model-override"),
        expectedVersion: v1,
        command: ForkUpdateModelOverrideCommand,
        payload: {
          forkConversationId: summaryVal.value.fork.forkConversationId,
          modelOverride: DEFAULT_MODEL_B,
          expectedVersion: v1,
        },
      });
      const forkSend = yield* forks.sendMessage({
        requestId: RequestId.make("journey:fork-send-1"),
        forkConversationId: summaryVal.value.fork.forkConversationId,
        text: "Execute under Beta override model",
      });
      const forkSnapshot = yield* readExecutionSnapshot({ snapshotId: forkSend.result.snapshotId });
      expect(forkSnapshot?.modelSelection).toMatchObject(DEFAULT_MODEL_B);
      expect(forkSnapshot?.bindingId).toBe(summaryVal.value.fork.bindingId);
      const forkState = yield* forks.getFork(summaryVal.value.fork.forkConversationId);
      expect(forkState?.effectiveModel).toEqual(DEFAULT_MODEL_B);
      expect(mainCaller?.botId).toBe(bot.botId);
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "distinguishes source_unavailable, source_unreadable, revision_mismatch, digest_mismatch, and internal_fault during handoff preparation",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
      });
      const { bot, mainConversation } = yield* bots.createBot({
        name: "Handoff Auditor",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });

      const first = yield* main.send({
        requestId: RequestId.make("journey:handoff-init"),
        botId: bot.botId,
        text: "Seed origin segment",
      });
      const originCaller = yield* auth.readLiveCallerByThread(first.result.threadId);
      expect(originCaller).toBeDefined();

      const targetBindingId = BindingId.make("bind:handoff-target-2");
      const targetThreadId = ThreadId.make("thread:handoff-target-2");
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${targetBindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main', 2,
          ${PROJECT_ALPHA}, ${harness.paths.projectRootA}, ${targetThreadId}, 'valid', 1,
          ${JOURNEY_TIME}, ${JOURNEY_TIME}
        )
      `;
      const targetCaller = yield* auth.readLiveCallerByThread(targetThreadId);
      expect(targetCaller).toBeDefined();

      // Seed formal sources covering missing body, empty unreadable, directory/internal_fault, rev drift, digest drift.
      const missingId = SourceId.make("src:handoff-missing-body");
      const emptyUnreadableId = SourceId.make("src:handoff-empty");
      const dirFaultFileId = SourceId.make("src:handoff-dir-fault");
      const revDriftId = SourceId.make("src:handoff-rev-drift");
      const digestDriftId = SourceId.make("src:handoff-digest-drift");

      // Create a directory at a project_file path to trigger a non-ENOENT filesystem error -> source_unreadable/internal_fault.
      const dirAsFilePath = path.join(harness.paths.projectRootA, "not-a-regular-file");
      yield* fs.makeDirectory(dirAsFilePath, { recursive: true });

      const rows = [
        { id: missingId, kind: "thread_message", scope: originCaller!.threadId, nativeId: "msg-none", rev: 1, digest: sha256Hex("absent"), ownerKind: "bot_private", ownerId: bot.botId },
        { id: emptyUnreadableId, kind: "thread_message", scope: originCaller!.threadId, nativeId: "msg-empty", rev: 1, digest: sha256Hex(""), ownerKind: "bot_private", ownerId: bot.botId },
        { id: dirFaultFileId, kind: "project_file", scope: PROJECT_ALPHA, nativeId: "not-a-regular-file", rev: 1, digest: sha256Hex("dir"), ownerKind: "project", ownerId: PROJECT_ALPHA },
        { id: revDriftId, kind: "thread_message", scope: originCaller!.threadId, nativeId: "msg-rev-2", rev: 2, digest: sha256Hex("rev 2"), ownerKind: "bot_private", ownerId: bot.botId },
        { id: digestDriftId, kind: "thread_message", scope: originCaller!.threadId, nativeId: "msg-tampered", rev: 1, digest: sha256Hex("expected"), ownerKind: "bot_private", ownerId: bot.botId },
      ] as const;
      for (const item of rows) {
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at
          ) VALUES (
            ${item.id}, ${item.ownerKind}, ${item.ownerId}, ${item.kind}, ${item.scope}, ${item.nativeId},
            'bot', ${bot.botId}, ${item.rev}, ${item.digest}, 'committed', ${JOURNEY_TIME}
          )
        `;
      }
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES
          ('msg-empty', ${originCaller!.threadId}, 'assistant', 0, ${JOURNEY_TIME}, ${JOURNEY_TIME}, '{"text":""}'),
          ('msg-rev-2', ${originCaller!.threadId}, 'assistant', 0, ${JOURNEY_TIME}, ${JOURNEY_TIME}, '{"text":"rev 2"}'),
          ('msg-tampered', ${originCaller!.threadId}, 'assistant', 0, ${JOURNEY_TIME}, ${JOURNEY_TIME}, '{"text":"actual-different"}')
      `;

      const selection = yield* selectSegmentHandoffInTx({
        caller: targetCaller!,
        source: originCaller!,
        authorization: auth,
        includeRecent: false,
        compactionId: null,
        explicitSources: [
          { sourceId: SourceId.make("src:never-created"), revision: rev1 },
          { sourceId: missingId, revision: rev1 },
          { sourceId: emptyUnreadableId, revision: rev1 },
          { sourceId: dirFaultFileId, revision: rev1 },
          { sourceId: revDriftId, revision: rev1 },
          { sourceId: digestDriftId, revision: rev1 },
        ],
      });
      expect(
        selection.excluded.map(({ source, reason }) => ({ sourceId: source.sourceId, reason })),
      ).toEqual([
        { sourceId: SourceId.make("src:never-created"), reason: "source_unavailable" },
        { sourceId: missingId, reason: "source_unavailable" },
        { sourceId: emptyUnreadableId, reason: "source_unreadable" },
        { sourceId: dirFaultFileId, reason: "source_unreadable" },
        { sourceId: revDriftId, reason: "revision_mismatch" },
        { sourceId: digestDriftId, reason: "digest_mismatch" },
      ]);

      // Corrupt SQL snapshot lookup inside delivery preparation to confirm internal_fault isolation.
      const faultySqlAuth = {
        ...auth,
        authorizeSourceRead: () => Effect.die(new Error("Synthetic auth fault")),
      } as unknown as SourceAuthorization.SourceAuthorization["Service"];
      yield* persistHandoffIntentInTx({
        conversationId: mainConversation.conversationId,
        sourceBindingId: originCaller!.bindingId,
        targetBindingId: targetCaller!.bindingId,
        reason: "manual",
        selection: {
          compaction: null,
          summaryDroppedReason: null,
          excluded: [],
          plan: {
            constituentSources: [],
            references: [
              {
                sourceId: emptyUnreadableId,
                revision: rev1,
                digest: sha256Hex(""),
                category: "explicit_reference",
              },
            ],
          },
        },
        now: JOURNEY_TIME,
      });
      const prepared = yield* prepareSegmentHandoffDelivery(
        targetCaller!,
        RunId.make("run:handoff-fault-check"),
        { snapshotId: ExecutionSnapshotId.make("snap:handoff-fault"), createdAt: JOURNEY_TIME },
      ).pipe(Effect.provideService(SourceAuthorization.SourceAuthorization, faultySqlAuth));
      expect(prepared.handoffs[0]?.excluded[0]?.reason).toBe("internal_fault");
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "atomically writes fork bring-back conclusions into orchestration_events while preserving causal lineage and guarding unsafe handoff replays",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const forks = yield* ForkService.ForkService;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
      });
      const { bot, mainConversation } = yield* bots.createBot({
        name: "BringBack Strategist",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });

      const first = yield* main.send({
        requestId: RequestId.make("journey:bringback:main-init"),
        botId: bot.botId,
        text: "Start Main timeline",
      });
      const cutRunId = RunId.make("run:bringback:origin");
      yield* seedNativeThread({
        threadId: first.result.threadId,
        projectId: PROJECT_ALPHA,
        cwd: harness.paths.scratchDir,
        activeProviderThreadId: "pi-bringback-origin",
      });
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, provider_thread_id, status,
          requested_at, completed_at, payload_json, provider_instance_id
        ) VALUES (
          ${cutRunId}, ${first.result.threadId}, 1, 'pi', 'pi-bringback-origin',
          'completed', ${JOURNEY_TIME}, ${JOURNEY_TIME}, '{}', ${DEFAULT_PI_INSTANCE}
        )
      `;

      const forked = yield* forks.createNative({
        originConversationId: mainConversation.conversationId,
        originBindingId: first.result.bindingId,
        originCutRunId: cutRunId,
        title: "Conclusion Branch",
      });
      expect(forked.result.kind).toBe("created");
      if (forked.result.kind !== "created") return;

      // Seed a cited formal assistant message authored in the Fork thread.
      const citedMsgId = MessageId.make("msg:fork-conclusion-1");
      const citedSourceId = SourceId.make("src:fork-conclusion-1");
      const conclusionText = "Conclusion: isolate physical admission per cgroup slice.";
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          ${citedMsgId}, ${forked.result.fork.threadId}, 'assistant', 0, ${JOURNEY_TIME}, ${JOURNEY_TIME},
          ${JSON.stringify({ id: citedMsgId, threadId: forked.result.fork.threadId, role: "assistant", text: conclusionText })}
        )
      `;
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES (
          ${citedSourceId}, 'bot_private', ${bot.botId}, 'thread_message', ${forked.result.fork.threadId},
          ${citedMsgId}, 'bot', ${bot.botId}, 1, ${sha256Hex(conclusionText)}, 'committed', ${JOURNEY_TIME}
        )
      `;

      const bringBackReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:bringback:commit"),
        expectedVersion: null,
        command: ForkBringBackConclusionCommand,
        payload: {
          forkConversationId: forked.result.fork.forkConversationId,
          citedSource: { sourceId: citedSourceId, revision: rev1 },
          note: "Bring back verified conclusion",
        },
      });
      expect(bringBackReceipt.outcome.kind).toBe("success");

      // Verify atomic bring-back row + passive system_notice in native orchestration_events (no active wake).
      const [bringBackRow] = yield* sql<{
        readonly forkConversationId: string;
        readonly targetConversationId: string;
        readonly createdSourceId: string;
      }>`
        SELECT fork_conversation_id AS forkConversationId,
               target_conversation_id AS targetConversationId,
               created_source_id AS createdSourceId
        FROM exodus_fork_bring_backs
        WHERE fork_conversation_id = ${forked.result.fork.forkConversationId}
      `;
      expect(bringBackRow).toMatchObject({
        forkConversationId: forked.result.fork.forkConversationId,
        targetConversationId: mainConversation.conversationId,
      });

      const nativeNoticeEvents = yield* sql<{ readonly eventType: string; readonly payloadJson: string }>`
        SELECT event_type AS eventType, payload_json AS payloadJson
        FROM orchestration_events
        WHERE stream_id = ${first.result.threadId}
          AND event_type IN ('message.updated', 'turn-item.updated')
        ORDER BY sequence ASC
      `;
      expect(nativeNoticeEvents.length).toBeGreaterThanOrEqual(2);
      expect(nativeNoticeEvents.some((ev) => ev.payloadJson.includes("system_notice"))).toBe(true);

      // Verify unsafe handoff replay check flags cross-conversation handoff belonging to another Bot/conversation.
      const victimBot = (
        yield* bots.createBot({ name: "Other Bot", identityColor: "rose", defaultModel: DEFAULT_MODEL_A })
      ).bot;
      const otherConv = ConversationId.make("conv:unsafe-handoff-check");
      const otherBinding = BindingId.make("bind:unsafe-handoff-check");
      const otherThread = ThreadId.make("thread:unsafe-handoff-check");
      yield* sql`
        INSERT INTO exodus_conversations (
          conversation_id, kind, bot_id, version, created_at, updated_at
        ) VALUES (${otherConv}, 'main', ${victimBot.botId}, 1, ${JOURNEY_TIME}, ${JOURNEY_TIME})
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id,
          status, version, created_at, updated_at
        ) VALUES (
          ${otherBinding}, ${otherConv}, ${victimBot.botId}, 'bot_main', 1,
          ${harness.paths.scratchDir}, ${otherThread}, 'valid', 1, ${JOURNEY_TIME}, ${JOURNEY_TIME}
        )
      `;
      const otherCaller = yield* auth.readLiveCallerByThread(otherThread);
      expect(otherCaller).toBeDefined();

      yield* persistHandoffIntentInTx({
        conversationId: otherConv,
        sourceBindingId: first.result.bindingId,
        targetBindingId: otherBinding,
        reason: "restart_with_summary",
        selection: {
          compaction: null,
          summaryDroppedReason: null,
          excluded: [],
          plan: {
            constituentSources: [],
            references: [
              {
                sourceId: citedSourceId,
                revision: rev1,
                digest: sha256Hex(conclusionText),
                category: "explicit_reference",
              },
            ],
          },
        },
        now: JOURNEY_TIME,
      });
      const unsafe = yield* hasUnsafeHandoffReplay(otherCaller!);
      expect(unsafe).toBe(true);
      yield* recordNativeCommandReceipt({
        commandId: CommandId.make("cmd:bringback:check"),
        threadId: otherThread,
        commandType: "message.dispatch",
        status: "accepted",
      });
    }).pipe(Effect.provide(makeJourneyLayer())),
);
