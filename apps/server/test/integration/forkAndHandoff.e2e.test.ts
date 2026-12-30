import { EventSinkV2 } from "../../src/execution/commit/EventSink.ts";
import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  BindingId,
  ConversationId,
  RequestId,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  CompactionId,
  ForkCreateResult,
  ForkBringBackConclusionCommand,
  ForkCreateSummaryContinuationCommand,
  ForkUpdateModelOverrideCommand,
  type MainSendResult,
} from "@exodus/contracts/conversation";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { GrantBotProjectCommand } from "@exodus/contracts/access";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { ProjectService } from "../../src/workspace/project/store/ProjectService.ts";
import { runDaemonWithOptions } from "../../src/execution/effects/EffectWorker.ts";
import { makePiTestHarness, piTestServices } from "../testkit/pi/piTestHarness.ts";
import { productionPiLayer } from "../testkit/execution/executionRuntime.testkit.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../src/access/disclosure/SourceAuthorization.ts";
import * as BotService from "../../src/bot/identity/BotService.ts";
import { insertCompactionRecordInTx } from "../../src/conversation/chapter/chapterStore.ts";
import * as ForkService from "../../src/conversation/fork/forkService.ts";
import {
  hasUnsafeHandoffReplay,
  persistHandoffIntentInTx,
} from "../../src/conversation/handoff/handoffEvidence.ts";
import {
  prepareSegmentHandoffDelivery,
  selectSegmentHandoffInTx,
} from "../../src/conversation/handoff/handoffService.ts";
import { mainMessageSourceId } from "../../src/source/reader/mainMessageSources.ts";
import { MainService } from "../../src/conversation/main/MainService.ts";
import { readExecutionSnapshot } from "../../src/execution/binding/executionSnapshots.ts";
import {
  DEFAULT_MODEL_A,
  makeReadyProvider,
  JOURNEY_TIME,
  JourneyHarness,
  PROJECT_ALPHA,
  PROJECT_BETA,
  dispatchAsHuman,
  grantBotProjectInTx,
  makeJourneyLayer,
  seedProject,
  sha256Hex,
} from "./journeyTestkit.ts";
import { ProjectionStoreV2 } from "../../src/execution/projection/ProjectionStore.ts";

const rev1 = Revision.make(1);
const decodeCreateResult = Schema.decodeUnknownSync(ForkCreateResult);
const baseline = {
  instanceId: ProviderInstanceId.make("pi-local-contract"),
  model: "local-contract/baseline",
  effort: "off",
};
const conclusionText = "Conclusion: isolate physical admission per cgroup slice.";

const forkRuntime = Layer.unwrap(
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({
      replies: [
        { chunks: [{ text: "Completed origin turn." }] },
        { chunks: [{ text: "Completed post-cut turn." }] },
        { chunks: [{ text: conclusionText }] },
      ],
    });
    return productionPiLayer(pi, {
      provider: makeReadyProvider({
        instanceId: pi.instanceId,
        models: [baseline.model, pi.model].map((slug) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: null,
        })),
      }),
    });
  }),
).pipe(Layer.provideMerge(piTestServices));

const completedRun = Effect.fn("ForkJourney.completedRun")(function* (
  threadId: ThreadId,
  messageId: MessageId,
) {
  const found = yield* (yield* EventSinkV2)
    .stream({ bounded: true, threadId, afterSequence: 0 })
    .pipe(
      Stream.filter(
        ({ event }) =>
          (event.type === "run.updated" || event.type === "run.created") &&
          event.payload.userMessageId === messageId &&
          ["completed", "failed", "cancelled", "interrupted"].includes(event.payload.status),
      ),
      Stream.runHead,
      Effect.timeout("40 seconds"),
    );
  const { event } = Option.getOrThrow(found);
  assert(event.type === "run.created" || event.type === "run.updated");
  expect(event.payload.status).toBe("completed");
  return event.payload;
});

const establishForkCut = Effect.fn("ForkJourney.establishForkCut")(function* (
  first: MainSendResult,
) {
  const main = yield* MainService;
  const cut = yield* completedRun(first.threadId, first.messageId);
  // Pi locates the end of the cut by the next user entry in the same session.
  const next = yield* main.send({
    botId: first.botId,
    text: "Post-cut message excluded from Fork",
  });
  yield* completedRun(next.result.threadId, next.result.messageId);
  return cut;
});

it.live(
  "creates same-identity native and summary Forks with ancestry proof, rejects Room origins, and freezes per-Fork model overrides",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const forks = yield* ForkService.ForkService;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;
      yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const fs = yield* FileSystem.FileSystem;
      const projectRootA = yield* fs.makeTempDirectoryScoped();

      const projects = yield* ProjectService;
      for (const [projectId, workspaceRoot] of [
        [PROJECT_ALPHA, projectRootA],
        [PROJECT_BETA, yield* fs.makeTempDirectoryScoped()],
      ] as const) {
        yield* projects.create({
          commandId: CommandId.make(`fork:create:${projectId}`),
          projectId,
          workspaceRoot,
          title: projectId,
        });
      }

      const { bot, mainConversation } = yield* bots.createBot({
        name: "Fork Explorer",
        identityColor: "sage",
        defaultModel: baseline,
      });
      for (const projectId of [PROJECT_ALPHA, PROJECT_BETA]) {
        const grant = yield* dispatchAsHuman({
          command: GrantBotProjectCommand,
          requestId: RequestId.make(`fork:grant:${projectId}`),
          expectedVersion: null,
          payload: {
            botId: bot.botId,
            projectId,
            reason: "Allow Fork in project",
          },
        });
        expect(grant.outcome.kind).toBe("success");
      }

      const switched = yield* dispatchAsHuman({
        command: "segment.switchProject",
        requestId: RequestId.make("fork:select-alpha"),
        expectedVersion: null,
        payload: { botId: bot.botId, projectId: PROJECT_ALPHA },
      });
      expect(switched.outcome).toMatchObject({ kind: "success", value: { kind: "switched" } });
      const sendRes = yield* main.send({
        requestId: RequestId.make("journey:fork:main-send"),
        botId: bot.botId,
        text: "Baseline discussion before native fork",
      });
      const mainCaller = yield* auth.readLiveCallerByThread(sendRes.result.threadId);
      expect(mainCaller).toBeDefined();

      const cut = yield* establishForkCut(sendRes.result);
      const originCutRunId = cut.id;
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
          ${projectRootA}, ${ThreadId.make("thread:room-reject")}, 'valid', 1,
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
        modelOverride: { ...baseline, model: "local-contract/deliberate" },
      });
      assert(nativeFork.result.kind === "created");
      expect(nativeFork.result.fork.botId).toBe(bot.botId);
      expect(nativeFork.result.fork.modelOverride).toEqual({
        ...baseline,
        model: "local-contract/deliberate",
      });
      const receipts = yield* sql`
        SELECT 1 FROM exodus_command_receipts
        WHERE command_type = 'thread.fork' AND aggregate_id = ${nativeFork.result.fork.threadId} AND status = 'accepted'
      `;
      expect(receipts).toHaveLength(1);

      // Summary continuation across projects + per-Fork model override frozen into execution snapshot.
      const originSourceId = mainMessageSourceId(sendRes.result.messageId);
      const compactionId = CompactionId.make("comp:fork-summary-1");
      yield* insertCompactionRecordInTx(sql, {
        compactionId,
        conversationId: mainConversation.conversationId,
        bindingId: sendRes.result.bindingId,
        threadId: sendRes.result.threadId,
        settledRunId: originCutRunId,
        providerThreadId: cut.providerThreadId!,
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
        command: ForkCreateSummaryContinuationCommand,
        payload: {
          originConversationId: mainConversation.conversationId,
          originBindingId: sendRes.result.bindingId,
          targetProjectId: PROJECT_BETA,
          title: "Project Beta Continuation Fork",
          confirmedCompactionId: compactionId,
        },
      } satisfies CommandEnvelope);
      assert(summaryForkReceipt.outcome.kind === "success");
      const summary = decodeCreateResult(summaryForkReceipt.outcome.value);
      assert(summary.kind === "created");

      const override = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:fork-model-override"),
        command: ForkUpdateModelOverrideCommand,
        payload: {
          forkConversationId: summary.fork.forkConversationId,
          modelOverride: { ...baseline, model: "local-contract/deliberate" },
          expectedVersion: summary.fork.version,
        },
      });
      expect(override.outcome.kind).toBe("success");
      const forkSend = yield* forks.sendMessage({
        requestId: RequestId.make("journey:fork-send-1"),
        forkConversationId: summary.fork.forkConversationId,
        text: "Execute under Beta override model",
      });
      assert(forkSend.result.kind === "accepted");
      const summaryRun = yield* completedRun(summary.fork.threadId, forkSend.result.messageId);
      const forkSnapshot = yield* readExecutionSnapshot({ snapshotId: forkSend.result.snapshotId });
      expect(forkSnapshot?.modelSelection).toMatchObject({
        ...baseline,
        model: "local-contract/deliberate",
      });
      expect(forkSnapshot?.bindingId).toBe(summary.fork.bindingId);
      expect(summaryRun.modelSelection).toMatchObject({ model: "local-contract/deliberate" });
      const forkState = yield* forks.getFork(summary.fork.forkConversationId);
      expect(forkState?.effectiveModel).toEqual({
        ...baseline,
        model: "local-contract/deliberate",
      });
      expect(mainCaller?.botId).toBe(bot.botId);
    }).pipe(Effect.scoped, Effect.provide(forkRuntime)),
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

      // A directory at a file locator makes the host read fail, unlike a valid row with an empty body.
      const dirAsFilePath = path.join(harness.paths.projectRootA, "not-a-regular-file");
      yield* fs.makeDirectory(dirAsFilePath, { recursive: true });

      const rows = [
        {
          id: missingId,
          kind: "thread_message",
          scope: originCaller!.threadId,
          nativeId: "msg-none",
          rev: 1,
          digest: sha256Hex("absent"),
          ownerKind: "bot_private",
          ownerId: bot.botId,
        },
        {
          id: emptyUnreadableId,
          kind: "thread_message",
          scope: originCaller!.threadId,
          nativeId: "msg-empty",
          rev: 1,
          digest: sha256Hex(""),
          ownerKind: "bot_private",
          ownerId: bot.botId,
        },
        {
          id: dirFaultFileId,
          kind: "project_file",
          scope: PROJECT_ALPHA,
          nativeId: "not-a-regular-file",
          rev: 1,
          digest: sha256Hex("dir"),
          ownerKind: "project",
          ownerId: PROJECT_ALPHA,
        },
        {
          id: revDriftId,
          kind: "thread_message",
          scope: originCaller!.threadId,
          nativeId: "msg-rev-2",
          rev: 2,
          digest: sha256Hex("rev 2"),
          ownerKind: "bot_private",
          ownerId: bot.botId,
        },
        {
          id: digestDriftId,
          kind: "thread_message",
          scope: originCaller!.threadId,
          nativeId: "msg-tampered",
          rev: 1,
          digest: sha256Hex("expected"),
          ownerKind: "bot_private",
          ownerId: bot.botId,
        },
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
        INSERT INTO exodus_messages (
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
        { sourceId: dirFaultFileId, reason: "internal_fault" },
        { sourceId: revDriftId, reason: "revision_mismatch" },
        { sourceId: digestDriftId, reason: "digest_mismatch" },
      ]);

      // Corrupt SQL snapshot lookup inside delivery preparation to confirm internal_fault isolation.
      const faultySqlAuth = {
        ...auth,
        authorizeSourceRead: () => Effect.fail({ _tag: "internal_fault" } as const),
      } satisfies SourceAuthorization.SourceAuthorization["Service"];
      yield* persistHandoffIntentInTx({
        conversationId: mainConversation.conversationId,
        sourceBindingId: originCaller!.bindingId,
        targetBindingId: targetCaller!.bindingId,
        reason: "restart_with_summary",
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

it.live(
  "atomically writes fork bring-back conclusions into exodus_domain_events while preserving causal lineage and guarding unsafe handoff replays",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const forks = yield* ForkService.ForkService;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;
      yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const fs = yield* FileSystem.FileSystem;
      const projectRootA = yield* fs.makeTempDirectoryScoped();

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: projectRootA,
      });
      const { bot, mainConversation } = yield* bots.createBot({
        name: "BringBack Strategist",
        identityColor: "sage",
        defaultModel: baseline,
      });
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });

      const first = yield* main.send({
        requestId: RequestId.make("journey:bringback:main-init"),
        botId: bot.botId,
        text: "Start Main timeline",
      });
      const cutRunId = (yield* establishForkCut(first.result)).id;
      const forked = yield* forks.createNative({
        originConversationId: mainConversation.conversationId,
        originBindingId: first.result.bindingId,
        originCutRunId: cutRunId,
        title: "Conclusion Branch",
      });
      assert(forked.result.kind === "created");
      const fork = forked.result.fork;
      const sent = yield* forks.sendMessage({
        forkConversationId: fork.forkConversationId,
        text: "Report the verified conclusion",
      });
      assert(sent.result.kind === "accepted");
      const forkRun = yield* completedRun(fork.threadId, sent.result.messageId);
      const projectionReads = yield* ProjectionStoreV2;
      const projection = yield* projectionReads.getThreadProjection(fork.threadId);
      const reply = projection.messages.find(
        (message) =>
          message.runId === forkRun.id && message.role === "assistant" && !message.streaming,
      );
      assert(reply !== undefined);
      expect(reply.text).toBe(conclusionText);
      const citedSourceId = SourceId.make(`main-reply:${reply.id}`);
      const before = yield* projectionReads.getThreadProjection(first.result.threadId);
      const bringBackReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:bringback:commit"),
        command: ForkBringBackConclusionCommand,
        payload: {
          forkConversationId: forked.result.fork.forkConversationId,
          citedSource: { sourceId: citedSourceId, revision: rev1 },
          note: "Bring back verified conclusion",
        },
      });
      expect(bringBackReceipt.outcome.kind).toBe("success");

      // Verify atomic bring-back row + passive system_notice in native exodus_domain_events (no active wake).
      const [bringBackRow] = yield* sql<{
        readonly forkConversationId: string;
        readonly targetConversationId: string;
        readonly bringBackId: string;
        readonly citedSourceId: string;
      }>`
        SELECT fork_conversation_id AS forkConversationId,
               target_conversation_id AS targetConversationId,
               bring_back_id AS bringBackId, cited_source_id AS citedSourceId
        FROM exodus_fork_bring_backs
        WHERE fork_conversation_id = ${forked.result.fork.forkConversationId}
      `;
      expect(bringBackRow).toMatchObject({
        forkConversationId: forked.result.fork.forkConversationId,
        targetConversationId: mainConversation.conversationId,
        citedSourceId,
      });

      const nativeNoticeEvents = yield* sql<{
        readonly eventType: string;
        readonly itemType: string | null;
        readonly runId: string | null;
      }>`
        SELECT event_type AS eventType, json_extract(payload_json, '$.type') AS itemType,
               json_extract(payload_json, '$.runId') AS runId
        FROM exodus_domain_events
        WHERE stream_id = ${first.result.threadId}
          AND event_id IN (
            ${`fork-citation-message:${bringBackRow!.bringBackId}`},
            ${`fork-citation-notice:${bringBackRow!.bringBackId}`}
          )
        ORDER BY sequence ASC
      `;
      expect(nativeNoticeEvents).toEqual([
        { eventType: "message.updated", itemType: null, runId: null },
        { eventType: "turn-item.updated", itemType: "system_notice", runId: null },
      ]);

      const after = yield* projectionReads.getThreadProjection(first.result.threadId);
      expect(after.runs.map((run) => run.id)).toEqual(before.runs.map((run) => run.id));

      // A source withdrawn after delivery must prevent replay of the recorded handoff.
      const { bot: victimBot, mainConversation: otherMain } = yield* bots.createBot({
        name: "Other Bot",
        identityColor: "rose",
        defaultModel: baseline,
      });
      const otherConv = otherMain.conversationId;
      const otherBinding = BindingId.make("bind:unsafe-handoff-check");
      const otherThread = ThreadId.make("thread:unsafe-handoff-check");
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id,
          status, version, created_at, updated_at
        ) VALUES (
          ${otherBinding}, ${otherConv}, ${victimBot.botId}, 'bot_main', 1,
          ${projectRootA}, ${otherThread}, 'valid', 1, ${JOURNEY_TIME}, ${JOURNEY_TIME}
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
      yield* sql`UPDATE exodus_handoff_evidence SET target_run_id = 'run:replayed',
        included_sources_json = json_array(json_object('sourceId', ${citedSourceId}, 'revision', 1))
        WHERE target_binding_id = ${otherBinding}`;
      expect(yield* hasUnsafeHandoffReplay(otherBinding)).toBe(false);
      yield* sql`UPDATE exodus_source_refs SET deleted_at = ${JOURNEY_TIME}, revision = revision + 1
        WHERE source_id = ${citedSourceId}`;
      const unsafe = yield* hasUnsafeHandoffReplay(otherCaller!.bindingId);
      expect(unsafe).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(forkRuntime)),
);
