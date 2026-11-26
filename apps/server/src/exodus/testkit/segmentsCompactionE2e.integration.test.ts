// @effect-diagnostics nodeBuiltinImport:off - fail at suite registration if pinned Pi is absent.
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  type MessageId,
  PI_DRIVER_KIND,
  ProjectId,
  ProviderThreadId,
  RpcScopeAuthorization,
  RunId,
  ThreadId,
  type ServerProvider,
} from "@exodus/contracts";
import {
  ChapterCreateMarkCommand,
  type CommandEnvelope,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_WS_METHODS,
  ExodusRpcGroup,
  GrantBotProjectCommand,
  RequestId,
  RestartSummaryConfirmationCardL1,
  RevokeBotProjectCommand,
  SegmentSwitchResult,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as CheckpointDiffQuery from "../../checkpointing/CheckpointDiffQuery.ts";
import * as ServerRuntimeStartup from "../../host/startup/serverRuntimeStartup.ts";
import * as Orchestrator from "../../orchestration-v2/commands/Orchestrator.ts";
import * as EffectWorker from "../../orchestration-v2/effects/EffectWorker.ts";
import * as ThreadViewers from "../../orchestration-v2/live/ThreadViewers.ts";
import * as ProjectionStore from "../../orchestration-v2/projection/ProjectionStore.ts";
import * as IdleCompactionService from "../../orchestration-v2/reactions/IdleCompactionService.ts";
import * as ThreadSearch from "../../orchestration-v2/streams/ThreadSearch.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as ServerSettings from "../../settings/serverSettings.ts";
import { makeOrchestrationHandlers } from "../../ws/handlers/orchestrationHandlers.ts";
import * as BotService from "../bots/BotService.ts";
import { ChapterService } from "../chapters/chapterService.ts";
import {
  readCompactionRecordsByBinding,
  readHandoffEvidenceByBinding,
} from "../chapters/chapterStore.ts";
import { MainService } from "../main/MainService.ts";
import { persistCompactionRecord } from "../segments/compactionSink.ts";
import { mainMessageSourceId } from "../sources/mainMessageSources.ts";
import { productionPiLayer } from "./executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";
import type { ModelReply } from "./localModelEndpoint.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const decodeSwitch = Schema.decodeUnknownSync(SegmentSwitchResult);
const decodeCard = Schema.decodeUnknownSync(RestartSummaryConfirmationCardL1);

const SUMMARY_TEXT = "COMPACTED_SUMMARY_PROJECT_A_WAL_DECISION: database uses WAL mode.";

const readyProvider = (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
): ServerProvider => ({
  instanceId: pi.instanceId,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: "2026-11-26T00:00:00.000Z",
  models: [{ slug: pi.model, name: "Local fixture model", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

const waitForCompletedRun = Effect.fn("SegmentsCompactionE2e.waitForCompletedRun")(function* (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  send: { readonly threadId: ThreadId; readonly messageId: MessageId },
) {
  const payload = Option.getOrThrow(
    yield* orchestrator
      .streamStoredEventsFrom({
        threadId: send.threadId,
        afterSequence: 0,
        eventType: "run.updated",
      })
      .pipe(
        Stream.filterMap(({ event }) =>
          event.type === "run.updated" &&
          event.payload.userMessageId === send.messageId &&
          ["completed", "interrupted", "failed", "cancelled"].includes(event.payload.status)
            ? Result.succeed(event.payload)
            : Result.failVoid,
        ),
        Stream.runHead,
        Effect.timeout("20 seconds"),
      ),
  );
  expect(payload.status).toBe("completed");
  return payload;
});

const makeRpcClient = Effect.fn("SegmentsCompactionE2e.makeRpcClient")(function* () {
  const handlers = yield* makeOrchestrationHandlers();
  const group = ExodusRpcGroup.middleware(RpcScopeAuthorization);
  const layer = group.toLayer({
    [EXODUS_WS_METHODS.subscribeProjection]: handlers[EXODUS_WS_METHODS.subscribeProjection],
    [EXODUS_WS_METHODS.dispatchCommand]: handlers[EXODUS_WS_METHODS.dispatchCommand],
    [EXODUS_WS_METHODS.queryEvidence]: handlers[EXODUS_WS_METHODS.queryEvidence],
    [EXODUS_PERSONA_QUERY_METHODS.current]: handlers[EXODUS_PERSONA_QUERY_METHODS.current],
    [EXODUS_PERSONA_QUERY_METHODS.history]: handlers[EXODUS_PERSONA_QUERY_METHODS.history],
    [EXODUS_TIMELINE_QUERY_METHODS.ruler]: handlers[EXODUS_TIMELINE_QUERY_METHODS.ruler],
    [EXODUS_TIMELINE_QUERY_METHODS.windowAround]:
      handlers[EXODUS_TIMELINE_QUERY_METHODS.windowAround],
    [EXODUS_TIMELINE_QUERY_METHODS.search]: handlers[EXODUS_TIMELINE_QUERY_METHODS.search],
    [EXODUS_RICH_CONTENT_QUERY_METHODS.list]: handlers[EXODUS_RICH_CONTENT_QUERY_METHODS.list],
    [EXODUS_RICH_CONTENT_QUERY_METHODS.replay]: handlers[EXODUS_RICH_CONTENT_QUERY_METHODS.replay],
    [EXODUS_OBSERVATION_QUERY_METHODS.snapshot]:
      handlers[EXODUS_OBSERVATION_QUERY_METHODS.snapshot],
    [EXODUS_OBSERVATION_QUERY_METHODS.subscribe]:
      handlers[EXODUS_OBSERVATION_QUERY_METHODS.subscribe],
    [EXODUS_USAGE_QUERY_METHODS.query]: handlers[EXODUS_USAGE_QUERY_METHODS.query],
    [EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]:
      handlers[EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact],
    [EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]:
      handlers[EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob],
    [EXODUS_MILESTONE_DEEP_LINK_METHODS.open]: handlers[EXODUS_MILESTONE_DEEP_LINK_METHODS.open],
  });
  return yield* RpcTest.makeClient(group).pipe(
    Effect.provide(
      Layer.merge(
        layer,
        RpcAuthorization.layer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
      ),
    ),
  );
});

const makeRuntimeTestLayer = (pi: Effect.Success<ReturnType<typeof makePiTestHarness>>) =>
  Layer.mergeAll(
    ProjectionStore.layer,
    ThreadViewers.layer,
    ServerSettings.layerTest({
      providerInstances: { [pi.instanceId]: { driver: "pi", enabled: true } },
    }),
    Layer.mock(ThreadSearch.ThreadSearch)({}),
    Layer.mock(CheckpointDiffQuery.CheckpointDiffQuery)({}),
    Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({}),
  ).pipe(Layer.provideMerge(productionPiLayer(pi, { provider: readyProvider(pi) })));

const setupCompactedProjectA = Effect.fn("SegmentsCompactionE2e.setupCompactedProjectA")(function* (
  replies: ReadonlyArray<ModelReply>,
) {
  const pi = yield* makePiTestHarness({
    modelOptions: {
      promptCache: { short: 45 },
      cost: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 100_000 },
    },
    replies,
  });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.writeFileString(
    path.join(pi.agentDir, "settings.json"),
    JSON.stringify({
      compaction: { enabled: false, keepRecentTokens: 10 },
      cacheWarming: "off",
    }),
  );
  return pi;
});

it.live(
  "persists live Pi idle compaction, anchors timeline hints, and delivers authorized summaries across handoff",
  () =>
    Effect.gen(function* () {
      const pi = yield* setupCompactedProjectA([
        { chunks: [{ text: "PROJECT_A_RUN1_WAL_DECISION: database uses WAL mode." }] },
        {
          chunks: [{ text: "PROJECT_A_RUN2_ACK: ready." }],
          promptTokens: 50_000,
        },
        { chunks: [{ text: SUMMARY_TEXT }] },
        { chunks: [{ text: "RESTARTED_CONTINUATION_REPLY" }] },
      ]);
      const fs = yield* FileSystem.FileSystem;

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        const rpc = yield* makeRpcClient();
        const bots = yield* BotService.BotService;
        const main = yield* MainService;
        const projects = yield* ProjectService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const chapters = yield* ChapterService;
        const sql = yield* SqlClient.SqlClient;

        const cwdA = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-e2e-project-a-" });
        const projectA = ProjectId.make("e2e-project-a");
        yield* projects.create({
          commandId: CommandId.make("create-e2e-project-a"),
          projectId: projectA,
          workspaceRoot: cwdA,
          title: "Project A",
        });

        const { bot } = yield* bots.createBot({
          name: "Continuity E2E",
          identityColor: "green",
          defaultModel: {
            instanceId: pi.instanceId,
            model: pi.model,
            effort: "off",
          },
        });

        const dispatch = Effect.fn("SegmentsCompactionE2e.dispatch")(function* (
          requestId: string,
          expectedVersion: number | null,
          command: string,
          payload: Readonly<Record<string, CommandEnvelope["payload"]>>,
        ) {
          const requestsBefore = pi.endpoint.requestCount;
          const receipt = yield* rpc[EXODUS_WS_METHODS.dispatchCommand]({
            requestId: RequestId.make(requestId),
            expectedVersion,
            command,
            payload,
          });
          expect(pi.endpoint.requestCount).toBe(requestsBefore);
          if (receipt.outcome.kind !== "success") {
            return yield* Effect.die(receipt.outcome.error);
          }
          return receipt.outcome.value;
        });

        yield* dispatch("grant-project-a", null, GrantBotProjectCommand, {
          botId: bot.botId,
          projectId: projectA,
          reason: "Allow Project A execution",
          actor: { kind: "user" },
        });

        const switchA = decodeSwitch(
          yield* dispatch("enter-project-a", null, "segment.switchProject", {
            botId: bot.botId,
            projectId: projectA,
          }),
        );
        assert(switchA.kind === "switched");
        const bindingA = switchA.binding;
        const conversationId = bindingA.conversationId;

        const send1 = (yield* main.send({
          requestId: RequestId.make("e2e-send-1"),
          botId: bot.botId,
          text: "Choose journal mode for Project A",
        })).result;
        const run1 = yield* waitForCompletedRun(orchestrator, send1);

        const send2 = (yield* main.send({
          requestId: RequestId.make("e2e-send-2"),
          botId: bot.botId,
          text: "Confirm the Project A storage choice",
        })).result;
        const run2 = yield* waitForCompletedRun(orchestrator, send2);
        expect(pi.endpoint.requests).toHaveLength(2);

        const idleCompaction = yield* IdleCompactionService.make.pipe(
          Effect.provide(
            ServerSettings.layerTest({
              idleCompaction: "beforeCacheExpires",
              providerInstances: { [pi.instanceId]: { driver: "pi", enabled: true } },
            }),
          ),
        );
        yield* idleCompaction.compactWhenDue(bindingA.threadId, run2.id);

        expect(pi.endpoint.requests).toHaveLength(3);
        const threadAfterCompaction = yield* orchestrator.getThreadProjection(bindingA.threadId);
        expect(threadAfterCompaction.runs).toHaveLength(2);
        expect(threadAfterCompaction.runs.map((run) => run.id)).toEqual([run1.id, run2.id]);
        expect(threadAfterCompaction.messages.some((msg) => msg.text === "/compact")).toBe(false);

        const compactions = yield* readCompactionRecordsByBinding(
          sql,
          conversationId,
          bindingA.bindingId,
        );
        expect(compactions).toHaveLength(1);
        const [compactionA] = compactions;
        assert(compactionA !== undefined);
        expect(compactionA.threadId).toBe(bindingA.threadId);
        expect(compactionA.settledRunId).toBe(run2.id);
        expect(compactionA.coveredRunOrdinalFrom).toBe(1);
        expect(compactionA.coveredRunOrdinalTo).toBe(1);
        expect(compactionA.summaryText).toContain(SUMMARY_TEXT);
        assert(compactionA.beforeTokenCount !== null && compactionA.afterTokenCount !== null);
        expect(compactionA.beforeTokenCount).toBeGreaterThanOrEqual(50_000);
        expect(compactionA.afterTokenCount).toBeLessThan(compactionA.beforeTokenCount);
        expect(compactionA.constituentSources).toEqual(
          expect.arrayContaining([{ sourceId: mainMessageSourceId(send1.messageId), revision: 1 }]),
        );

        assert(compactionA.sessionFile !== null);
        const sessionJsonl = yield* fs.readFileString(compactionA.sessionFile);
        expect(sessionJsonl).toContain(`"id":"${compactionA.piEntryId}"`);
        expect(sessionJsonl).toContain(`"firstKeptEntryId":"${compactionA.firstKeptEntryId}"`);

        const completedAt = yield* DateTime.now;
        const duplicatePersist = yield* persistCompactionRecord({
          threadId: bindingA.threadId,
          settledRunId: run2.id,
          providerThreadId: compactionA.providerThreadId,
          sessionFile: compactionA.sessionFile,
          entryId: compactionA.piEntryId,
          firstKeptEntryId: compactionA.firstKeptEntryId,
          summaryText: compactionA.summaryText,
          beforeTokenCount: compactionA.beforeTokenCount,
          afterTokenCount: compactionA.afterTokenCount,
          coveredRunOrdinalFrom: compactionA.coveredRunOrdinalFrom,
          coveredRunOrdinalTo: compactionA.coveredRunOrdinalTo,
          completedAt,
        });
        expect(duplicatePersist).toEqual({ persisted: false, reason: "duplicate_entry" });

        const unboundPersist = yield* persistCompactionRecord({
          threadId: ThreadId.make("unbound-thread-id"),
          settledRunId: RunId.make("unbound-run-id"),
          providerThreadId: ProviderThreadId.make("unbound-provider-thread"),
          sessionFile: compactionA.sessionFile,
          entryId: "unbound-entry",
          firstKeptEntryId: "unbound-kept",
          summaryText: "Ignored unbound summary",
          beforeTokenCount: 100,
          afterTokenCount: 20,
          coveredRunOrdinalFrom: 1,
          coveredRunOrdinalTo: 1,
          completedAt,
        });
        expect(unboundPersist).toEqual({ persisted: false, reason: "unbound_thread" });

        const anchors = yield* chapters.listConversationAnchors(conversationId);
        const compactionHints = anchors.filter((anchor) => anchor.kind === "compaction_hint");
        expect(compactionHints).toHaveLength(1);
        const [compactionHint] = compactionHints;
        assert(compactionHint !== undefined);
        expect(compactionHint.metadata).toEqual({
          compactionId: compactionA.compactionId,
          piEntryId: compactionA.piEntryId,
          beforeTokenCount: compactionA.beforeTokenCount,
          afterTokenCount: compactionA.afterTokenCount,
          summaryPreview: expect.stringContaining(SUMMARY_TEXT),
        });

        const requestsBeforeTimeline = pi.endpoint.requestCount;
        const ruler = yield* rpc[EXODUS_TIMELINE_QUERY_METHODS.ruler]({ conversationId });
        expect(pi.endpoint.requestCount).toBe(requestsBeforeTimeline);
        expect(ruler.anchors).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ kind: "project_switch", projectId: projectA }),
            expect.objectContaining({
              anchorId: compactionHint.anchorId,
              kind: "compaction_hint",
              metadata: compactionHint.metadata,
            }),
          ]),
        );

        const windowAroundHint = yield* rpc[EXODUS_TIMELINE_QUERY_METHODS.windowAround]({
          conversationId,
          anchorId: compactionHint.anchorId,
          beforeCount: 4,
          afterCount: 4,
        });
        expect(pi.endpoint.requestCount).toBe(requestsBeforeTimeline);
        expect(windowAroundHint.anchor?.anchorId).toBe(compactionHint.anchorId);
        expect(windowAroundHint.items.length).toBeGreaterThanOrEqual(2);

        const searchResult = yield* rpc[EXODUS_TIMELINE_QUERY_METHODS.search]({
          conversationId,
          query: "WAL",
        });
        expect(pi.endpoint.requestCount).toBe(requestsBeforeTimeline);
        expect(searchResult.hits.length).toBeGreaterThanOrEqual(1);

        const firstItem = windowAroundHint.items[0];
        assert(firstItem !== undefined);
        yield* dispatch("create-user-mark", null, ChapterCreateMarkCommand, {
          conversationId,
          bindingId: firstItem.bindingId,
          turnItemId: firstItem.turnItemId,
          title: "SQLite decision",
        });
        const rulerAfterMark = yield* rpc[EXODUS_TIMELINE_QUERY_METHODS.ruler]({ conversationId });
        expect(rulerAfterMark.anchors).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ kind: "user_mark", title: "SQLite decision" }),
          ]),
        );

        const pointerBeforeRestart = yield* sql<{
          readonly binding_id: string;
          readonly version: number;
        }>`
          SELECT binding_id, version
          FROM exodus_current_bindings
          WHERE conversation_id = ${conversationId}
        `;
        expect(pointerBeforeRestart).toEqual([
          { binding_id: bindingA.bindingId, version: bindingA.version },
        ]);

        const previewCard = decodeCard(
          yield* dispatch("preview-restart-with-summary", bindingA.version, "segment.restart", {
            botId: bot.botId,
            mode: "with_summary",
          }),
        );
        expect(previewCard.compactionId).toBe(compactionA.compactionId);
        expect(previewCard.compactionSummaryPreview).toContain(SUMMARY_TEXT);
        expect(pi.endpoint.requestCount).toBe(3);

        const restarted = decodeSwitch(
          yield* dispatch(
            "confirm-restart-with-summary",
            bindingA.version,
            "segment.confirmRestartSummary",
            {
              botId: bot.botId,
              sourceBindingId: previewCard.sourceBindingId,
              compactionId: previewCard.compactionId,
              includeRecentHistory: false,
            },
          ),
        );
        assert(restarted.kind === "switched");
        expect(restarted.binding.bindingId).not.toBe(bindingA.bindingId);
        expect(restarted.binding.threadId).not.toBe(bindingA.threadId);
        expect(restarted.handoffId).not.toBeNull();
        expect(pi.endpoint.requestCount).toBe(3);

        const restartedSend = (yield* main.send({
          requestId: RequestId.make("e2e-send-restarted"),
          botId: bot.botId,
          text: "Continue from compacted summary",
        })).result;
        const restartedRun = yield* waitForCompletedRun(orchestrator, restartedSend);
        expect(pi.endpoint.requests).toHaveLength(4);
        expect(JSON.stringify(pi.endpoint.requests[3]?.body)).toContain(SUMMARY_TEXT);

        const restartedEvidence = yield* readHandoffEvidenceByBinding(
          sql,
          restarted.binding.bindingId,
        );
        expect(restartedEvidence).toHaveLength(1);
        expect(restartedEvidence[0]).toMatchObject({
          handoffId: restarted.handoffId,
          sourceBindingId: bindingA.bindingId,
          compactionId: compactionA.compactionId,
          targetRunId: restartedRun.id,
          droppedMixedSummary: false,
          summaryDroppedReason: null,
          deliveredAt: expect.any(String),
          includedSources: expect.arrayContaining([
            { sourceId: mainMessageSourceId(send1.messageId), revision: 1 },
          ]),
        });
      }).pipe(Effect.provide(makeRuntimeTestLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "drops persisted live compaction summary when a constituent project grant is revoked before destination execution",
  () =>
    Effect.gen(function* () {
      const pi = yield* setupCompactedProjectA([
        { chunks: [{ text: "PROJECT_A_RUN1_WAL_DECISION: database uses WAL mode." }] },
        {
          chunks: [{ text: "PROJECT_A_RUN2_ACK: ready." }],
          promptTokens: 50_000,
        },
        { chunks: [{ text: SUMMARY_TEXT }] },
        { chunks: [{ text: "PERSONAL_SPACE_REPLY" }] },
      ]);
      const fs = yield* FileSystem.FileSystem;

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        const rpc = yield* makeRpcClient();
        const bots = yield* BotService.BotService;
        const main = yield* MainService;
        const projects = yield* ProjectService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sql = yield* SqlClient.SqlClient;

        const cwdA = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-e2e-neg-a-" });
        const projectA = ProjectId.make("e2e-neg-project-a");
        yield* projects.create({
          commandId: CommandId.make("create-e2e-neg-project-a"),
          projectId: projectA,
          workspaceRoot: cwdA,
          title: "Neg Project A",
        });

        const { bot } = yield* bots.createBot({
          name: "Negative Control E2E",
          identityColor: "sage",
          defaultModel: {
            instanceId: pi.instanceId,
            model: pi.model,
            effort: "off",
          },
        });

        const dispatch = Effect.fn("SegmentsCompactionE2e.negDispatch")(function* (
          requestId: string,
          expectedVersion: number | null,
          command: string,
          payload: Readonly<Record<string, CommandEnvelope["payload"]>>,
        ) {
          const receipt = yield* rpc[EXODUS_WS_METHODS.dispatchCommand]({
            requestId: RequestId.make(requestId),
            expectedVersion,
            command,
            payload,
          });
          if (receipt.outcome.kind !== "success") {
            return yield* Effect.die(receipt.outcome.error);
          }
          return receipt.outcome.value;
        });

        yield* dispatch("neg-grant-project-a", null, GrantBotProjectCommand, {
          botId: bot.botId,
          projectId: projectA,
          reason: "Allow Project A execution before revocation",
          actor: { kind: "user" },
        });

        const switchA = decodeSwitch(
          yield* dispatch("neg-enter-project-a", null, "segment.switchProject", {
            botId: bot.botId,
            projectId: projectA,
          }),
        );
        assert(switchA.kind === "switched");
        const bindingA = switchA.binding;

        const send1 = (yield* main.send({
          requestId: RequestId.make("e2e-neg-send-1"),
          botId: bot.botId,
          text: "First Project A prompt",
        })).result;
        yield* waitForCompletedRun(orchestrator, send1);

        const send2 = (yield* main.send({
          requestId: RequestId.make("e2e-neg-send-2"),
          botId: bot.botId,
          text: "Second Project A prompt",
        })).result;
        const run2 = yield* waitForCompletedRun(orchestrator, send2);

        const idleCompaction = yield* IdleCompactionService.make.pipe(
          Effect.provide(
            ServerSettings.layerTest({
              idleCompaction: "beforeCacheExpires",
              providerInstances: { [pi.instanceId]: { driver: "pi", enabled: true } },
            }),
          ),
        );
        yield* idleCompaction.compactWhenDue(bindingA.threadId, run2.id);
        expect(pi.endpoint.requests).toHaveLength(3);

        const compactions = yield* readCompactionRecordsByBinding(
          sql,
          bindingA.conversationId,
          bindingA.bindingId,
        );
        expect(compactions).toHaveLength(1);
        const [compactionA] = compactions;
        assert(compactionA !== undefined);

        const personal = decodeSwitch(
          yield* dispatch("neg-switch-personal", bindingA.version, "segment.switchProject", {
            botId: bot.botId,
            projectId: null,
          }),
        );
        assert(personal.kind === "switched");
        expect(personal.handoffId).not.toBeNull();

        yield* dispatch("neg-revoke-project-a", 1, RevokeBotProjectCommand, {
          botId: bot.botId,
          projectId: projectA,
          reason: "Revoke Project A before first Personal Space turn",
          actor: { kind: "user" },
        });

        const personalSend = (yield* main.send({
          requestId: RequestId.make("e2e-neg-send-personal"),
          botId: bot.botId,
          text: "Answer in personal space without revoked summary",
        })).result;
        const personalRun = yield* waitForCompletedRun(orchestrator, personalSend);
        expect(pi.endpoint.requests).toHaveLength(4);
        expect(JSON.stringify(pi.endpoint.requests[3]?.body)).not.toContain(SUMMARY_TEXT);

        const personalEvidence = yield* readHandoffEvidenceByBinding(
          sql,
          personal.binding.bindingId,
        );
        expect(personalEvidence).toHaveLength(1);
        expect(personalEvidence[0]).toMatchObject({
          handoffId: personal.handoffId,
          sourceBindingId: bindingA.bindingId,
          compactionId: compactionA.compactionId,
          targetRunId: personalRun.id,
          droppedMixedSummary: true,
          summaryDroppedReason: "project_grant_revoked",
          deliveredAt: expect.any(String),
        });
      }).pipe(Effect.provide(makeRuntimeTestLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
