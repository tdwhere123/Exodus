// @effect-diagnostics nodeBuiltinImport:off - fail at suite registration if pinned Pi is absent.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
} from "@exodus/contracts/access";
import {
  AuthSessionId,
  CommandId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
  RequestId,
  Revision,
  type MessageId,
} from "@exodus/contracts/protocol/identity";
import {
  AuthorizedExodusCommandRpcGroup,
  AuthorizedExodusQueryRpcGroup,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_WS_METHODS,
} from "@exodus/contracts/protocol/rpc";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  ChapterCreateMarkCommand,
  MainSendCommand,
  MainSendResult,
  RestartSummaryConfirmationCardL1,
  SegmentSwitchResult,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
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

import * as RpcAuthorization from "../../../src/access/session/RpcAuthorization.ts";
import * as CheckpointDiffQuery from "../../../src/workspace/source-control/git/checkpoint/CheckpointDiffQuery.ts";
import * as ServerRuntimeStartup from "../../../src/composition/startup/serverRuntimeStartup.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import * as ThreadViewers from "../../../src/execution/engine/live/ThreadViewers.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as IdleCompactionService from "../../../src/execution/engine/reactions/IdleCompactionService.ts";
import * as ThreadSearch from "../../../src/execution/engine/streams/ThreadSearch.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { HostResources } from "../../../src/host/perception/telemetry/HostResources.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { makeExodusQueryHandlers } from "../../../src/transport/ws/handlers/exodusQueryHandlers.ts";
import { makeExodusCommandHandlers } from "../../../src/transport/ws/handlers/orchestrationHandlers.ts";
import * as BotService from "../../../src/bot/identity/BotService.ts";
import { ChapterService } from "../../../src/conversation/chapter/chapterService.ts";
import {
  readCompactionRecordsByBinding,
  readHandoffEvidenceByBinding,
} from "../../../src/conversation/chapter/chapterStore.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { persistCompactionRecord } from "../../../src/conversation/segment/compactionSink.ts";
import * as UsageAttribution from "../../../src/execution/usage/UsageAttribution.ts";
import { mainMessageSourceId } from "../../../src/source/reader/mainMessageSources.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import type { ModelReply } from "../model/localModelEndpoint.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const decodeSwitch = Schema.decodeUnknownSync(SegmentSwitchResult);
const decodeMainSend = Schema.decodeUnknownSync(MainSendResult);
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

const waitForSettledRun = Effect.fn("SegmentsCompactionE2e.waitForSettledRun")(function* (
  send: { readonly threadId: ThreadId; readonly messageId: MessageId },
  expected: "completed" | "interrupted" | "failed" = "completed",
) {
  const payload = Option.getOrThrow(
    yield* (yield* EventSinkV2)
      .stream({
        bounded: true,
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
  expect(payload.status).toBe(expected);
  return payload;
});

const makeRpcClient = Effect.fn("SegmentsCompactionE2e.makeRpcClient")(function* () {
  const scopes = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];
  const commandHandlers = yield* makeExodusCommandHandlers({
    currentSession: {
      sessionId: AuthSessionId.make("segments-compaction-operator"),
      subject: "human-owner",
      method: "browser-session-cookie",
      scopes,
    },
  });
  const queryHandlers = yield* makeExodusQueryHandlers();
  const group = AuthorizedExodusCommandRpcGroup.merge(AuthorizedExodusQueryRpcGroup);
  const layer = Layer.merge(
    AuthorizedExodusCommandRpcGroup.toLayer(commandHandlers),
    AuthorizedExodusQueryRpcGroup.toLayer(queryHandlers),
  );
  return yield* RpcTest.makeClient(group).pipe(
    Effect.provide(Layer.merge(layer, RpcAuthorization.layer(scopes))),
  );
});

const makeRuntimeTestLayer = (pi: Effect.Success<ReturnType<typeof makePiTestHarness>>) =>
  Layer.mergeAll(
    ProjectionStore.layer,
    ThreadViewers.layer,
    ServerSettings.layerTest({
      providerInstances: { [pi.instanceId]: { driver: "pi", enabled: true } },
    }),
    Layer.mock(HostResources)({}),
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
        { chunks: [{ text: "OPEN_NEW_SEGMENT_REPLY" }] },
      ]);
      const fs = yield* FileSystem.FileSystem;

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        const rpc = yield* makeRpcClient();
        const bots = yield* BotService.BotService;
        const main = yield* MainService;
        const projects = yield* ProjectService;
        const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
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
          envelope: CommandEnvelope,
        ) {
          const requestsBefore = pi.endpoint.requestCount;
          const receipt = yield* rpc[EXODUS_WS_METHODS.dispatchCommand](envelope);
          expect(pi.endpoint.requestCount).toBe(requestsBefore);
          if (receipt.outcome.kind !== "success") {
            return yield* Effect.die(receipt.outcome.error);
          }
          return receipt.outcome.value;
        });

        yield* dispatch({
          requestId: RequestId.make("grant-project-a"),
          expectedVersion: null,
          command: GrantBotProjectCommand,
          payload: {
            botId: bot.botId,
            projectId: projectA,
            reason: "Allow Project A execution",
          },
        });

        const switchA = decodeSwitch(
          yield* dispatch({
            requestId: RequestId.make("enter-project-a"),
            expectedVersion: null,
            command: "segment.switchProject",
            payload: {
              botId: bot.botId,
              projectId: projectA,
            },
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
        const run1 = yield* waitForSettledRun(send1);

        const send2 = (yield* main.send({
          requestId: RequestId.make("e2e-send-2"),
          botId: bot.botId,
          text: "Confirm the Project A storage choice",
        })).result;
        const run2 = yield* waitForSettledRun(send2);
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
        const threadAfterCompaction = yield* projectionReads.getThreadProjection(bindingA.threadId);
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
        yield* dispatch({
          requestId: RequestId.make("create-user-mark"),
          command: ChapterCreateMarkCommand,
          payload: {
            conversationId,
            bindingId: firstItem.bindingId,
            turnItemId: firstItem.turnItemId,
            title: "SQLite decision",
          },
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
          yield* dispatch({
            requestId: RequestId.make("preview-restart-with-summary"),
            expectedVersion: bindingA.version,
            command: "segment.restart",
            payload: {
              botId: bot.botId,
              mode: "with_summary",
            },
          }),
        );
        expect(previewCard.compactionId).toBe(compactionA.compactionId);
        expect(previewCard.compactionSummaryPreview).toContain(SUMMARY_TEXT);
        expect(pi.endpoint.requestCount).toBe(3);

        const restarted = decodeSwitch(
          yield* dispatch({
            requestId: RequestId.make("confirm-restart-with-summary"),
            expectedVersion: bindingA.version,
            command: "segment.confirmRestartSummary",
            payload: {
              botId: bot.botId,
              sourceBindingId: previewCard.sourceBindingId,
              compactionId: previewCard.compactionId,
              includeRecentHistory: false,
            },
          }),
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
        const restartedRun = yield* waitForSettledRun(restartedSend);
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

        const opened = decodeSwitch(
          yield* dispatch({
            requestId: RequestId.make("open-new-segment-from-header"),
            expectedVersion: restarted.binding.version,
            command: "segment.openNew",
            payload: { botId: bot.botId, projectId: projectA },
          }),
        );
        assert(opened.kind === "switched");
        expect(opened.handoffPrepared).toBe(false);
        expect(opened.handoffId).toBeNull();
        expect(opened.binding.threadId).not.toBe(restarted.binding.threadId);
        expect(opened.binding.projectId).toBe(projectA);
        expect(opened.binding.conversationId).toBe(conversationId);

        const sentAfterOpen = (yield* main.send({
          requestId: RequestId.make("send-after-open-new-segment"),
          botId: bot.botId,
          text: "FIRST_FRESH_SEGMENT_TURN: hello.",
        })).result;
        expect(sentAfterOpen.threadId).toBe(opened.binding.threadId);
        yield* waitForSettledRun(sentAfterOpen);
        expect(pi.endpoint.requests).toHaveLength(5);
        const openedRequest = JSON.stringify(pi.endpoint.requests[4]?.body);
        expect(openedRequest).toContain("FIRST_FRESH_SEGMENT_TURN");
        expect(openedRequest).toContain(bot.botId);
        expect(openedRequest).toContain("## self_habits");
        expect(openedRequest).not.toContain("Choose journal mode for Project A");
        expect(openedRequest).not.toContain("Continue from compacted summary");
        expect(openedRequest).not.toContain("RESTARTED_CONTINUATION_REPLY");
        expect(openedRequest).not.toContain(SUMMARY_TEXT);
        expect(yield* readHandoffEvidenceByBinding(sql, opened.binding.bindingId)).toEqual([]);

        const oldTurns = yield* rpc[EXODUS_TIMELINE_QUERY_METHODS.search]({
          conversationId,
          query: "Choose journal mode",
        });
        expect(oldTurns.hits).toEqual(
          expect.arrayContaining([expect.objectContaining({ bindingId: bindingA.bindingId })]),
        );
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
          envelope: CommandEnvelope,
        ) {
          const receipt = yield* rpc[EXODUS_WS_METHODS.dispatchCommand](envelope);
          if (receipt.outcome.kind !== "success") {
            return yield* Effect.die(receipt.outcome.error);
          }
          return receipt.outcome.value;
        });

        yield* dispatch({
          requestId: RequestId.make("neg-grant-project-a"),
          expectedVersion: null,
          command: GrantBotProjectCommand,
          payload: {
            botId: bot.botId,
            projectId: projectA,
            reason: "Allow Project A execution before revocation",
          },
        });

        const switchA = decodeSwitch(
          yield* dispatch({
            requestId: RequestId.make("neg-enter-project-a"),
            expectedVersion: null,
            command: "segment.switchProject",
            payload: {
              botId: bot.botId,
              projectId: projectA,
            },
          }),
        );
        assert(switchA.kind === "switched");
        const bindingA = switchA.binding;

        const send1 = (yield* main.send({
          requestId: RequestId.make("e2e-neg-send-1"),
          botId: bot.botId,
          text: "First Project A prompt",
        })).result;
        yield* waitForSettledRun(send1);

        const send2 = (yield* main.send({
          requestId: RequestId.make("e2e-neg-send-2"),
          botId: bot.botId,
          text: "Second Project A prompt",
        })).result;
        const run2 = yield* waitForSettledRun(send2);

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
          yield* dispatch({
            requestId: RequestId.make("neg-switch-personal"),
            expectedVersion: bindingA.version,
            command: "segment.switchProject",
            payload: {
              botId: bot.botId,
              projectId: null,
            },
          }),
        );
        assert(personal.kind === "switched");
        expect(personal.handoffId).not.toBeNull();

        yield* dispatch({
          requestId: RequestId.make("neg-revoke-project-a"),
          expectedVersion: Revision.make(1),
          command: RevokeBotProjectCommand,
          payload: {
            botId: bot.botId,
            projectId: projectA,
            reason: "Revoke Project A before first Personal Space turn",
          },
        });

        const personalSend = (yield* main.send({
          requestId: RequestId.make("e2e-neg-send-personal"),
          botId: bot.botId,
          text: "Answer in personal space without revoked summary",
        })).result;
        const personalRun = yield* waitForSettledRun(personalSend);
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

const startManualCompaction = Effect.fn("SegmentsCompactionE2e.startManualCompaction")(function* (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
) {
  yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
  const rpc = yield* makeRpcClient();
  const main = yield* MainService;
  const projection = yield* ProjectionStore.ProjectionStoreV2;
  const { bot } = yield* (yield* BotService.BotService).createBot({
    name: "Manual compaction",
    identityColor: "green",
    defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
  });
  for (const text of ["Choose a journal mode.", "Confirm the journal mode."]) {
    const send = yield* main.send({ botId: bot.botId, text });
    yield* waitForSettledRun(send.result);
  }
  const binding = (yield* main.getState(bot.botId))?.binding;
  assert(binding);
  const envelope: CommandEnvelope = {
    requestId: RequestId.make("manual-compact-once"),
    expectedVersion: binding.version,
    command: MainSendCommand,
    payload: { botId: bot.botId, text: "/compact keep the journal mode" },
  };
  const accepted = yield* rpc[EXODUS_WS_METHODS.dispatchCommand](envelope);
  assert(accepted.outcome.kind === "success");
  const send = decodeMainSend(accepted.outcome.value);
  expect(send.bindingId).toBe(binding.bindingId);
  expect(send.bindingCreated).toBe(false);
  const reconnected = yield* makeRpcClient();
  const replay = yield* reconnected[EXODUS_WS_METHODS.dispatchCommand](envelope);
  expect(replay.receiptId).toBe(accepted.receiptId);
  return { main, projection, bot, binding, envelope, accepted, send, reconnected };
});

it.live("deduplicates a Main compaction across reconnects and persists the native result", () =>
  Effect.gen(function* () {
    const pi = yield* setupCompactedProjectA([
      { chunks: [{ text: "Keep our journal in WAL mode." }] },
      { chunks: [{ text: "Confirmed." }], promptTokens: 50_000 },
      { chunks: [{ text: SUMMARY_TEXT }] },
      { chunks: [{ text: SUMMARY_TEXT }] },
    ]);
    yield* Effect.gen(function* () {
      const { main, projection, bot, binding, envelope, accepted, send, reconnected } =
        yield* startManualCompaction(pi);
      const run = yield* waitForSettledRun(send);
      const history = yield* projection.getThreadProjection(binding.threadId);
      expect(history.runs).toHaveLength(3);
      const compactions = history.turnItems.filter(
        (item) => item.runId === run.id && item.type === "compaction",
      );
      expect(compactions).toHaveLength(1);
      expect(compactions[0]).toMatchObject({
        status: "completed",
        summary: expect.stringContaining(SUMMARY_TEXT),
        beforeTokenCount: expect.any(Number),
        afterTokenCount: expect.any(Number),
      });
      const turns = history.providerTurns.filter(
        (turn) => turn.runAttemptId === run.activeAttemptId,
      );
      expect(turns).toHaveLength(1);
      assert(compactions[0]?.type === "compaction");
      expect(turns[0]).toMatchObject({
        status: "completed",
        tokenUsage: { usedTokens: compactions[0].afterTokenCount },
      });
      // Pi may summarize history and a split turn separately. Charge exactly the requests
      // the local endpoint observed, not the size of the retained context or a replay.
      const summaryRequests = pi.endpoint.requests.length - 2;
      expect(summaryRequests).toBeGreaterThan(0);
      const usage = yield* UsageAttribution.UsageAttribution;
      const attributed = yield* usage.queryAttributedUsage({ runId: run.id });
      expect(attributed.entries).toHaveLength(1);
      expect(attributed.entries[0]).toMatchObject({
        botId: bot.botId,
        usageStatus: "complete",
        tokens: { inputTokens: summaryRequests * 10, outputTokens: summaryRequests * 5 },
      });
      const settledReplay = yield* reconnected[EXODUS_WS_METHODS.dispatchCommand](envelope);
      expect(settledReplay.receiptId).toBe(accepted.receiptId);
      expect(yield* usage.queryAttributedUsage({ runId: run.id })).toEqual(attributed);
      expect(pi.endpoint.requests).toHaveLength(summaryRequests + 2);
      expect((yield* main.getState(bot.botId))?.binding?.bindingId).toBe(binding.bindingId);
    }).pipe(
      Effect.provide(UsageAttribution.layer.pipe(Layer.provideMerge(makeRuntimeTestLayer(pi)))),
    );
  }).pipe(Effect.provide(piTestServices)),
);

it.live("keeps the queued chat on the same binding after stopping live manual compaction", () =>
  Effect.gen(function* () {
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const block = () => {
      arrived.resolve();
      return release.promise;
    };
    const pi = yield* setupCompactedProjectA([
      { chunks: [{ text: "Keep our journal in WAL mode." }] },
      { chunks: [{ text: "Confirmed." }], promptTokens: 50_000 },
      { chunks: [{ text: "Resumed" }], beforeReply: block },
      { chunks: [{ text: "Resumed" }], beforeReply: block },
      { chunks: [{ text: "Resumed" }] },
    ]);
    yield* Effect.addFinalizer(() => Effect.sync(() => release.resolve()));
    yield* Effect.gen(function* () {
      const { main, projection, bot, binding, envelope, accepted, send, reconnected } =
        yield* startManualCompaction(pi);
      yield* Effect.promise(() => arrived.promise).pipe(Effect.timeout("18 seconds"));
      const queued = (yield* main.send({ botId: bot.botId, text: "Continue after resume" })).result;
      yield* (yield* EventSinkV2)
        .stream({
          bounded: true,
          threadId: queued.threadId,
          afterSequence: 0,
          eventType: "run.created",
        })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.created" && event.payload.userMessageId === queued.messageId,
          ),
          Stream.runHead,
          Effect.timeout("8 seconds"),
        );
      const active = yield* projection.getThreadProjection(binding.threadId);
      const running = active.runs.find((r) => r.userMessageId === send.messageId);
      const waiting = active.runs.find((r) => r.userMessageId === queued.messageId);
      assert(running?.activeAttemptId);
      expect(running.status).toBe("running");
      assert(waiting?.status === "queued");
      const stop = yield* main.stopRun({
        botId: bot.botId,
        runId: running.id,
        expectedVersion: running.activeAttemptId,
      });
      expect(stop.result.threadId).toBe(binding.threadId);
      const run = yield* waitForSettledRun(send, "interrupted");
      const cancelled = yield* projection.getThreadProjection(binding.threadId);
      const snapshots = cancelled.turnItems.filter(
        (item) => item.runId === run.id && item.type === "compaction",
      );
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]?.status).toBe("cancelled");
      const terminal = cancelled.providerTurns.filter(
        (turn) => turn.runAttemptId === run.activeAttemptId,
      );
      expect(terminal).toHaveLength(1);
      expect(terminal[0]).toMatchObject({ status: "interrupted" });
      expect(terminal[0]?.turnTokenUsage).toBeUndefined();
      expect(cancelled.runs.find((r) => r.id === waiting.id)?.status).toBe("queued");
      const replay = yield* reconnected[EXODUS_WS_METHODS.dispatchCommand](envelope);
      expect(replay.receiptId).toBe(accepted.receiptId);
      const pause = cancelled.thread.queuePause;
      assert(pause?.hold);
      release.resolve();
      const before = pi.endpoint.requests.length;
      const resumed = yield* main.resumeQueue({
        botId: bot.botId,
        expectedPauseVersion: pause.version,
      });
      expect(resumed.result.resumedRunIds).toEqual([waiting.id]);
      yield* waitForSettledRun(queued);
      expect(pi.endpoint.requests).toHaveLength(before + 1);
      expect(JSON.stringify(pi.endpoint.requests.at(-1)?.body)).toContain("Continue after resume");
      expect((yield* main.getState(bot.botId))?.binding?.bindingId).toBe(binding.bindingId);
    }).pipe(Effect.provide(makeRuntimeTestLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);

it.live("reads a refusal after the Main compaction wait times out, without resubmitting", () =>
  Effect.gen(function* () {
    const release = Promise.withResolvers<void>();
    const refused = {
      status: 400,
      message: "Rejected local summary",
      beforeReply: () => release.promise,
    };
    const pi = yield* setupCompactedProjectA([
      { chunks: [{ text: "Use WAL." }] },
      { chunks: [{ text: "Confirmed." }], promptTokens: 50_000 },
      refused,
      refused,
    ]);
    yield* Effect.addFinalizer(() => Effect.sync(() => release.resolve()));
    yield* Effect.gen(function* () {
      const { main, projection, bot, binding, envelope, accepted, send, reconnected } =
        yield* startManualCompaction(pi);
      const timeout = yield* waitForSettledRun(send).pipe(Effect.timeoutOption("20 millis"));
      expect(Option.isNone(timeout)).toBe(true);
      const replay = yield* reconnected[EXODUS_WS_METHODS.dispatchCommand](envelope);
      expect(replay.receiptId).toBe(accepted.receiptId);
      release.resolve();
      const run = yield* waitForSettledRun(send, "failed");
      const history = yield* projection.getThreadProjection(binding.threadId);
      const items = history.turnItems.filter(
        (item) => item.runId === run.id && item.type === "compaction",
      );
      expect(items).toMatchObject([{ status: "failed" }]);
      const turns = history.providerTurns.filter(
        (turn) => turn.runAttemptId === run.activeAttemptId,
      );
      expect(turns).toMatchObject([{ status: "failed" }]);
      expect(turns[0]?.turnTokenUsage).toBeUndefined();
      expect(history.runs).toHaveLength(3);
      const requests = pi.endpoint.requests.length;
      const settledReplay = yield* reconnected[EXODUS_WS_METHODS.dispatchCommand](envelope);
      expect(settledReplay.receiptId).toBe(accepted.receiptId);
      expect(pi.endpoint.requests).toHaveLength(requests);
      expect((yield* main.getState(bot.botId))?.binding?.bindingId).toBe(binding.bindingId);
    }).pipe(Effect.provide(makeRuntimeTestLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);
