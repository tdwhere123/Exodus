// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned Pi artifact at registration.
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { mainError } from "../../../src/conversation/main/mainControl.ts";
import * as mainPreflight from "../../../src/conversation/main/mainSendPreflight.ts";
import {
  MainSendCommand,
  MainSendResult,
  SegmentRestoreCommand,
  SegmentSwitchProjectCommand,
  SegmentSwitchResult,
  type MainSendPayload,
} from "@exodus/contracts/conversation";
import type { ExecutionRun } from "@exodus/contracts/execution";
import {
  RequestId,
  type BotId,
  type EntityVersion,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { ProviderSessionManagerV2 } from "../../../src/execution/sessions/ProviderSessionManager.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { TimelineQuery } from "../../../src/conversation/timeline/timelineQuery.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { ServerActivation } from "../../../src/platform/lifecycle/serverActivation.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { declaredMainTools, mainToolReply, mainToolResult } from "../model/installedMainTools.ts";
import { mainToolAdapters, mainToolsPrincipal } from "./piMainTools.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const mcp = (name: string) => `mcp__exodus__${name}`;
const continueContextTool = mcp("exodus_continue_context");
const hostsListTool = mcp("exodus_hosts_list");
const decodeSend = Schema.decodeUnknownEffect(MainSendResult);
const decodeSwitch = Schema.decodeUnknownEffect(SegmentSwitchResult);

const isTerminalStatus = (status: ExecutionRun["status"]) =>
  status === "completed" ||
  status === "failed" ||
  status === "interrupted" ||
  status === "cancelled";

const organize = Effect.fn("ContextContinuationTest.organize")(function* (id: string) {
  return yield* changeMatter(mainToolsPrincipal, {
    action: "organize",
    requestId: RequestId.make(id),
    draft: {
      text: {
        title: id,
        goal: "Private owner goal",
        decisions: "Private decision",
        progress: "Private notes",
        next: "Private next step",
        questions: [],
      },
      sources: [],
      documentIds: [],
    },
  });
});

const startFixture = Effect.fn("ContextContinuationTest.start")(function* (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
) {
  yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
  const dispatch = yield* makeCommandDispatch(mainToolsPrincipal);
  const sink = yield* EventSinkV2;
  const main = yield* MainService;
  const projections = yield* ProjectionStoreV2;
  const timeline = yield* TimelineQuery;

  const waitForTerminalRun = Effect.fn("ContextContinuationTest.waitForTerminalRun")(function* (
    threadId: ThreadId,
    matches: (run: ExecutionRun) => boolean,
  ) {
    const result = yield* sink.stream({ bounded: true, threadId, afterSequence: 0 }).pipe(
      Stream.filter(
        ({ event }) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          matches(event.payload) &&
          isTerminalStatus(event.payload.status),
      ),
      Stream.runHead,
      Effect.timeout("30 seconds"),
    );
    const { event } = Option.getOrThrow(result);
    if (event.type !== "run.created" && event.type !== "run.updated") {
      return yield* Effect.die("Expected a terminal Main run");
    }
    return event.payload;
  });

  const admitSend = Effect.fn("ContextContinuationTest.admitSend")(function* (
    id: string,
    payload: MainSendPayload,
    expectedVersion: EntityVersion | null = null,
  ) {
    const { outcome } = yield* dispatch({
      command: MainSendCommand,
      requestId: RequestId.make(id),
      expectedVersion,
      payload,
    });
    if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
    return yield* decodeSend(outcome.value);
  });

  const send = Effect.fn("ContextContinuationTest.send")(function* (
    id: string,
    payload: MainSendPayload,
    expectedVersion: EntityVersion | null = null,
  ) {
    const start = pi.endpoint.requestCount;
    const sent = yield* admitSend(id, payload, expectedVersion);
    const run = yield* waitForTerminalRun(
      sent.threadId,
      (candidate) => candidate.userMessageId === sent.messageId,
    );
    expect(run.status).toBe("completed");
    return { ...sent, run, requests: pi.endpoint.requests.slice(start) };
  });

  const requireCurrentBinding = Effect.fn("ContextContinuationTest.requireCurrentBinding")(
    function* (botId: BotId) {
      const state = yield* main.getState(botId);
      assert.isNotNull(state);
      const binding = state.binding;
      assert.isNotNull(binding);
      return binding;
    },
  );

  const switchMatter = Effect.fn("ContextContinuationTest.switchMatter")(function* (
    id: string,
    botId: BotId,
    matterId: string | null,
    expectedVersion: EntityVersion,
  ) {
    const { outcome } = yield* dispatch({
      command: SegmentSwitchProjectCommand,
      requestId: RequestId.make(id),
      expectedVersion,
      payload: { botId, projectId: null, matterId },
    });
    if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
    const decoded = yield* decodeSwitch(outcome.value);
    if (decoded.kind !== "switched") {
      return yield* Effect.die(`Expected switched segment, got ${decoded.kind}`);
    }
    return decoded;
  });

  return {
    admitSend,
    dispatch,
    projections,
    requireCurrentBinding,
    send,
    switchMatter,
    timeline,
    waitForTerminalRun,
  };
});

it.live.each([
  { startup: false, lookup: false, phase: "live settlement" },
  { startup: false, lookup: true, phase: "a completed history search" },
  { startup: true, lookup: false, phase: "startup reconciliation after settlement" },
])(
  "hands off once from Main A to B during $phase, preserves the original receipt and routes follow-ups to B",
  ({ startup, lookup }) =>
    Effect.gen(function* () {
      const activation = yield* Deferred.make<void>();
      if (!startup) yield* Deferred.succeed(activation, undefined);
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const {
          admitSend,
          dispatch,
          projections,
          requireCurrentBinding,
          send,
          timeline,
          waitForTerminalRun,
        } = yield* startFixture(pi);
        const {
          bot: { botId },
        } = yield* (yield* BotService).createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const matterA = yield* organize("matter-alpha");
        const matterB = yield* organize("matter-beta");

        pi.endpoint.enqueue(
          { chunks: [{ text: "BETA-CONTEXT-ANSWER" }] },
          { chunks: [{ text: "ALPHA-CONTEXT-ANSWER" }] },
        );
        const b = yield* send("seed-beta", {
          botId,
          matterId: matterB.matterId,
          text: "BETA-CONTEXT-QUESTION",
        });
        const bindingAfterB = yield* requireCurrentBinding(botId);
        const a = yield* send(
          "seed-alpha",
          { botId, matterId: matterA.matterId, text: "ALPHA-CONTEXT-QUESTION" },
          bindingAfterB.version,
        );
        expect(a.bindingId).not.toBe(b.bindingId);
        expect(a.threadId).not.toBe(b.threadId);
        expect(a.conversationId).toBe(b.conversationId);

        const bindingBeforeHandoff = yield* requireCurrentBinding(botId);
        expect(bindingBeforeHandoff).toMatchObject({
          bindingId: a.bindingId,
          threadId: a.threadId,
          matterId: matterA.matterId,
        });
        const beta = yield* projections.getThreadProjection(b.threadId);
        const bRunsBefore = new Set(beta.runs.map((run) => run.id));
        if (startup) {
          const manager = yield* ProviderSessionManagerV2;
          const session = beta.providerThreads.find(
            (thread) => thread.id === beta.thread.activeProviderThreadId,
          )?.providerSessionId;
          assert.isDefined(session);
          assert.isNotNull(session);
          yield* manager.close(session);
          expect(yield* manager.isLive(session)).toBe(false);
        }

        const handoffStart = pi.endpoint.requestCount;
        const replayOriginal = () =>
          admitSend(
            "continue-via-alpha",
            { botId, text: "CONTINUE-IN-BETA-REQUEST" },
            bindingBeforeHandoff.version,
          );
        const answering = Promise.withResolvers<void>();
        const releaseAnswer = Promise.withResolvers<void>();
        yield* Effect.addFinalizer(() => Effect.sync(() => releaseAnswer.resolve()));
        if (lookup)
          pi.endpoint.enqueue(
            mainToolReply("find-beta", mcp("exodus_history_search"), {
              query: "BETA-CONTEXT-QUESTION",
            }),
          );
        pi.endpoint.enqueue(
          mainToolReply(
            "continue-to-beta",
            continueContextTool,
            lookup ? { topic: "BETA" } : { bindingId: b.bindingId },
          ),
          {
            beforeReply: () => {
              answering.resolve();
              return releaseAnswer.promise;
            },
            chunks: [{ text: "BETA-CONTINUED-ANSWER" }],
          },
        );
        const handoffSent = yield* replayOriginal();
        expect(handoffSent).toMatchObject({
          bindingId: a.bindingId,
          threadId: a.threadId,
          conversationId: a.conversationId,
          bindingCreated: false,
        });

        const runA = yield* waitForTerminalRun(
          a.threadId,
          (candidate) => candidate.userMessageId === handoffSent.messageId,
        );
        expect(runA.status).toBe("completed");
        const waitForAnswer = Effect.promise(() => answering.promise).pipe(
          Effect.timeout("20 seconds"),
        );
        if (startup) {
          expect((yield* requireCurrentBinding(botId)).bindingId).toBe(a.bindingId);
          expect(yield* replayOriginal()).toEqual(handoffSent);
          using preflight = vi
            .spyOn(mainPreflight, "prepareMainSend")
            .mockReturnValueOnce(
              Effect.fail(mainError("internal_fault", { _tag: "internal_fault" })),
            );
          yield* Deferred.succeed(activation, undefined);
          yield* waitForAnswer;
          const keys = preflight.mock.calls.map((args) => args[3]?.requestId);
          expect(keys[0]).toBeDefined();
          expect(keys).toEqual([keys[0], keys[0]]);
        } else yield* waitForAnswer;
        expect(yield* replayOriginal()).toEqual(handoffSent);
        releaseAnswer.resolve();
        const runB = yield* waitForTerminalRun(
          b.threadId,
          (candidate) => !bRunsBefore.has(candidate.id),
        );
        expect(runB.status).toBe("completed");
        expect(yield* replayOriginal()).toEqual(handoffSent);

        const handoffRequests = pi.endpoint.requests.slice(handoffStart);
        expect(handoffRequests).toHaveLength(lookup ? 3 : 2);
        if (lookup) {
          const history = mainToolResult(handoffRequests[1]!.body, "find-beta");
          expect(history).toContain('"totalHits":0');
          expect(history).not.toContain(b.bindingId);
        }
        const targetRequest = handoffRequests.at(-1)!;
        // Built-in continuation must be directly exposed on A without tool_search.
        expect(declaredMainTools(handoffRequests[0]!.body)).toContain(continueContextTool);
        expect(declaredMainTools(targetRequest.body)).not.toContain(continueContextTool);
        expect(handoffRequests[0]!.rawBody).toContain("ALPHA-CONTEXT-QUESTION");
        expect(handoffRequests[0]!.rawBody).toContain("ALPHA-CONTEXT-ANSWER");
        expect(handoffRequests[0]!.rawBody).toContain("CONTINUE-IN-BETA-REQUEST");
        expect(handoffRequests[0]!.rawBody).not.toContain("BETA-CONTEXT-");

        expect(targetRequest.rawBody).toContain("BETA-CONTEXT-QUESTION");
        expect(targetRequest.rawBody).toContain("BETA-CONTEXT-ANSWER");
        expect(targetRequest.rawBody).toContain("CONTINUE-IN-BETA-REQUEST");
        expect(targetRequest.rawBody).not.toContain("ALPHA-CONTEXT-");

        const bindingAfterHandoff = yield* requireCurrentBinding(botId);
        expect(bindingAfterHandoff).toMatchObject({
          bindingId: b.bindingId,
          threadId: b.threadId,
          conversationId: b.conversationId,
          matterId: matterB.matterId,
        });
        expect(bindingAfterHandoff.version).toBeGreaterThan(bindingBeforeHandoff.version);

        const projectionA = yield* projections.getThreadProjection(a.threadId);
        const projectionB = yield* projections.getThreadProjection(b.threadId);
        expect(
          projectionA.messages
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
        ).toEqual(["ALPHA-CONTEXT-ANSWER"]);
        expect(
          projectionB.messages
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
        ).toEqual(["BETA-CONTEXT-ANSWER", "BETA-CONTINUED-ANSWER"]);

        const userTimelineHits = yield* timeline.searchHistory(
          { conversationId: a.conversationId, query: "CONTINUE-IN-BETA-REQUEST" },
          mainToolsPrincipal,
        );
        expect(userTimelineHits.hits.filter((hit) => hit.itemType === "user_message")).toHaveLength(
          1,
        );
        const replyTimelineHits = yield* timeline.searchHistory(
          { conversationId: a.conversationId, query: "BETA-CONTINUED-ANSWER" },
          mainToolsPrincipal,
        );
        const replyHits = replyTimelineHits.hits.filter(
          (hit) => hit.itemType === "assistant_message",
        );
        expect(replyHits).toHaveLength(1);
        expect(replyHits[0]).toMatchObject({
          bindingId: b.bindingId,
          threadId: b.threadId,
        });
        const window = yield* timeline.windowAround(
          {
            conversationId: a.conversationId,
            bindingId: b.bindingId,
            turnItemId: replyHits[0]!.turnItemId,
            beforeCount: 50,
          },
          mainToolsPrincipal,
        );
        expect(window.items.filter((row) => row.contextTransferFrom !== undefined)).toMatchObject([
          { bindingId: b.bindingId, contextTransferFrom: a.bindingId, runId: runB.id },
        ]);

        const aRunsAfterHandoff = projectionA.runs.length;
        pi.endpoint.enqueue({ chunks: [{ text: "BETA-FOLLOWUP-ANSWER" }] });
        const followUp = yield* send(
          "followup-beta",
          { botId, text: "BETA-FOLLOWUP-QUESTION" },
          bindingAfterHandoff.version,
        );
        expect(followUp).toMatchObject({
          bindingId: b.bindingId,
          threadId: b.threadId,
          conversationId: b.conversationId,
          bindingCreated: false,
        });
        expect(followUp.requests).toHaveLength(1);
        const followUpBody = followUp.requests[0]!.rawBody;
        expect(followUpBody).toContain("BETA-CONTEXT-QUESTION");
        expect(followUpBody).toContain("BETA-CONTEXT-ANSWER");
        expect(followUpBody).toContain("CONTINUE-IN-BETA-REQUEST");
        expect(followUpBody).toContain("BETA-CONTINUED-ANSWER");
        expect(followUpBody).toContain("BETA-FOLLOWUP-QUESTION");
        expect(followUpBody).not.toContain("ALPHA-CONTEXT-");
        expect((yield* projections.getThreadProjection(a.threadId)).runs).toHaveLength(
          aRunsAfterHandoff,
        );

        const requestCount = pi.endpoint.requestCount;
        const restored = yield* dispatch({
          command: SegmentRestoreCommand,
          requestId: RequestId.make("return-to-alpha"),
          expectedVersion: (yield* requireCurrentBinding(botId)).version,
          payload: { botId, bindingId: a.bindingId },
        });
        expect(restored.outcome.kind).not.toBe("error");
        expect(yield* requireCurrentBinding(botId)).toMatchObject({
          bindingId: a.bindingId,
          matterId: matterA.matterId,
        });
        expect(pi.endpoint.requestCount).toBe(requestCount);

        if (lookup) {
          const origin = yield* requireCurrentBinding(botId);
          const anchor = { conversationId: b.conversationId, messageId: b.messageId };
          pi.endpoint.enqueue(
            mainToolReply("wrong-topic", mcp("exodus_history_search"), {
              topic: "CONTEXT",
              query: "BETA",
            }),
            mainToolReply("compare", mcp("exodus_history_search"), {
              topic: "BETA",
              query: "BETA",
            }),
            mainToolReply("expand", mcp("exodus_history_context"), { topic: "BETA", ...anchor }),
            mainToolReply("without-topic", mcp("exodus_history_context"), anchor),
            { chunks: [{ text: "Compared here" }] },
          );
          const comparison = yield* send(
            "compare",
            { botId, text: "Compare BETA here" },
            origin.version,
          );
          const result = (index: number, call: string) =>
            mainToolResult(comparison.requests[index]!.body, call);
          expect(result(1, "wrong-topic")).not.toContain("BETA-CONTEXT-");
          expect(result(2, "compare")).toContain("BETA-CONTEXT-QUESTION");
          expect(result(2, "compare")).not.toContain("ALPHA-CONTEXT-");
          expect(result(3, "expand")).toContain("BETA-CONTEXT-ANSWER");
          expect(result(4, "without-topic")).not.toContain("BETA-CONTEXT-");
          expect((yield* requireCurrentBinding(botId)).bindingId).toBe(origin.bindingId);
        }

        for (const request of pi.endpoint.requests) {
          expect(request.rawBody).not.toContain("Private owner goal");
          expect(request.rawBody).not.toContain("Private notes");
        }
      }).pipe(
        Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })),
        Effect.provideService(ServerActivation, Deferred.await(activation)),
      );
    }).pipe(Effect.provide(piTestServices)),
);

it.live.each([false, true])(
  "refuses cross-Bot bindings, parallel tools (continue first: %s), and handoffs whose Main pointer already moved",
  (continueFirst) =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const {
          admitSend,
          projections,
          requireCurrentBinding,
          send,
          switchMatter,
          waitForTerminalRun,
        } = yield* startFixture(pi);
        const bots = yield* BotService;
        const selection = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;
        const { bot: maple } = yield* bots.createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: selection,
        });
        const { bot: birch } = yield* bots.createBot({
          name: "Birch",
          identityColor: "sage",
          defaultModel: selection,
        });
        const matterA = yield* organize("guard-matter-alpha");
        const matterB = yield* organize("guard-matter-beta");

        pi.endpoint.enqueue(
          { chunks: [{ text: "MAPLE-BETA-ANSWER" }] },
          { chunks: [{ text: "MAPLE-ALPHA-ANSWER" }] },
          { chunks: [{ text: "BIRCH-PRIVATE-ANSWER" }] },
        );
        const mapleB = yield* send("seed-maple-beta", {
          botId: maple.botId,
          matterId: matterB.matterId,
          text: "MAPLE-BETA-QUESTION",
        });
        const mapleAfterB = yield* requireCurrentBinding(maple.botId);
        const mapleA = yield* send(
          "seed-maple-alpha",
          { botId: maple.botId, matterId: matterA.matterId, text: "MAPLE-ALPHA-QUESTION" },
          mapleAfterB.version,
        );
        const birchMain = yield* send("seed-birch-main", {
          botId: birch.botId,
          text: "BIRCH-PRIVATE-QUESTION",
        });

        const birchRunsBefore = (yield* projections.getThreadProjection(birchMain.threadId)).runs
          .length;
        const mapleBRunsBefore = (yield* projections.getThreadProjection(mapleB.threadId)).runs
          .length;

        // 1. Cross-Bot binding rejection: another Bot's Main binding cannot be targeted.
        const bindingBeforeCrossBot = yield* requireCurrentBinding(maple.botId);
        pi.endpoint.enqueue(
          mainToolReply("cross-bot-continue", continueContextTool, {
            bindingId: birchMain.bindingId,
          }),
          { chunks: [{ text: "MAPLE-STAYED-ON-ALPHA-CROSS-BOT" }] },
        );
        const crossBotTurn = yield* send(
          "cross-bot-attempt",
          { botId: maple.botId, text: "Try to continue Birch's segment" },
          bindingBeforeCrossBot.version,
        );
        expect(crossBotTurn).toMatchObject({
          bindingId: mapleA.bindingId,
          threadId: mapleA.threadId,
        });
        expect(crossBotTurn.requests).toHaveLength(2);
        expect(declaredMainTools(crossBotTurn.requests[0]!.body)).toContain(continueContextTool);
        const crossBotToolOutput = mainToolResult(
          crossBotTurn.requests[1]!.body,
          "cross-bot-continue",
        );
        expect(crossBotToolOutput.length).toBeGreaterThan(0);
        expect(crossBotToolOutput).not.toContain("BIRCH-PRIVATE-");
        for (const request of crossBotTurn.requests) {
          expect(request.rawBody).not.toContain("BIRCH-PRIVATE-");
        }
        expect(yield* requireCurrentBinding(maple.botId)).toMatchObject({
          bindingId: mapleA.bindingId,
          threadId: mapleA.threadId,
          matterId: matterA.matterId,
          version: bindingBeforeCrossBot.version,
        });
        expect((yield* projections.getThreadProjection(birchMain.threadId)).runs).toHaveLength(
          birchRunsBefore,
        );

        // 2. Parallel tool batch: sibling tool call prevents automatic cross-segment handoff.
        const bindingBeforeParallel = yield* requireCurrentBinding(maple.botId);
        const list = { id: "parallel-hosts", name: hostsListTool, arguments: {} };
        const handoff = {
          id: "parallel-continue",
          name: continueContextTool,
          arguments: { bindingId: mapleB.bindingId },
        };
        pi.endpoint.enqueue(
          {
            chunks: [
              {
                toolCalls: continueFirst ? [handoff, list] : [list, handoff],
              },
            ],
          },
          { chunks: [{ text: "MAPLE-STAYED-ON-ALPHA-PARALLEL" }] },
        );
        const parallelTurn = yield* send(
          "parallel-tool-attempt",
          { botId: maple.botId, text: "Inspect hosts and continue Beta in parallel" },
          bindingBeforeParallel.version,
        );
        expect(parallelTurn).toMatchObject({
          bindingId: mapleA.bindingId,
          threadId: mapleA.threadId,
        });
        expect(parallelTurn.requests).toHaveLength(2);
        expect(yield* requireCurrentBinding(maple.botId)).toMatchObject({
          bindingId: mapleA.bindingId,
          threadId: mapleA.threadId,
          matterId: matterA.matterId,
          version: bindingBeforeParallel.version,
        });

        // Follow-up on Maple drains the serial outbox and proves focus stayed on A.
        pi.endpoint.enqueue({ chunks: [{ text: "MAPLE-STILL-ON-ALPHA" }] });
        const afterParallel = yield* send(
          "followup-after-parallel",
          { botId: maple.botId, text: "Confirm we are still in Alpha" },
          bindingBeforeParallel.version,
        );
        expect(afterParallel).toMatchObject({
          bindingId: mapleA.bindingId,
          threadId: mapleA.threadId,
          bindingCreated: false,
        });
        expect(afterParallel.requests).toHaveLength(1);
        expect((yield* projections.getThreadProjection(mapleB.threadId)).runs).toHaveLength(
          mapleBRunsBefore,
        );

        // 3. Stale pointer safety: switching Main while A is in flight blocks handoff to B.
        const inFlight = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const bindingBeforeStale = yield* requireCurrentBinding(maple.botId);
        const staleStart = pi.endpoint.requestCount;
        pi.endpoint.enqueue(
          {
            beforeReply: () => {
              inFlight.resolve();
              return release.promise;
            },
            chunks: [
              {
                toolCalls: [
                  {
                    id: "stale-pointer-continue",
                    name: continueContextTool,
                    arguments: { bindingId: mapleB.bindingId },
                  },
                ],
              },
            ],
          },
          { chunks: [{ text: "SAFE-FALLBACK-REPLY" }] },
        );
        const { staleSent, switched } = yield* Effect.gen(function* () {
          const sent = yield* admitSend(
            "stale-pointer-attempt",
            { botId: maple.botId, text: "Attempt continuation while Main switches" },
            bindingBeforeStale.version,
          );
          yield* Effect.promise(() => inFlight.promise).pipe(Effect.timeout("30 seconds"));
          const next = yield* switchMatter(
            "switch-daily-mid-turn",
            maple.botId,
            null,
            bindingBeforeStale.version,
          );
          return { staleSent: sent, switched: next };
        }).pipe(Effect.ensuring(Effect.sync(() => release.resolve())));
        expect(switched.binding.bindingId).not.toBe(mapleA.bindingId);
        expect(switched.binding.bindingId).not.toBe(mapleB.bindingId);
        expect(switched.binding.version).toBeGreaterThan(bindingBeforeStale.version);

        const staleRun = yield* waitForTerminalRun(
          staleSent.threadId,
          (candidate) => candidate.userMessageId === staleSent.messageId,
        );
        expect(["completed", "cancelled"]).toContain(staleRun.status);
        const staleRequests = pi.endpoint.requestCount - staleStart;
        expect(staleRequests).toBeGreaterThanOrEqual(1);
        expect(staleRequests).toBeLessThanOrEqual(2);
        if (staleRequests === 2) {
          pi.endpoint.enqueue({ chunks: [{ text: "SAFE-FALLBACK-REPLY" }] });
        }

        const afterStaleSwitch = yield* send(
          "followup-after-stale-switch",
          { botId: maple.botId, text: "Follow up in the newly selected daily segment" },
          switched.binding.version,
        );
        expect(afterStaleSwitch).toMatchObject({
          bindingId: switched.binding.bindingId,
          threadId: switched.binding.threadId,
          bindingCreated: false,
        });
        expect(afterStaleSwitch.requests).toHaveLength(1);
        // Both old segments mention MAPLE. A more specific phrase supplied
        // only by the model must not narrow the user's ambiguous request.
        for (const topic of ["MAPLE", "MAPLE-BETA"]) {
          pi.endpoint.enqueue(mainToolReply("topic-" + topic, continueContextTool, { topic }), {
            chunks: [{ text: "Which conversation?" }],
          });
          const clarification = yield* send(
            "ambiguous-" + topic,
            { botId: maple.botId, text: "Continue MAPLE please" },
            switched.binding.version,
          );
          expect(clarification.requests).toHaveLength(2);
          const output = mainToolResult(clarification.requests[1]!.body, "topic-" + topic);
          expect(output).not.toContain(mapleB.bindingId);
          expect(output).not.toContain("MAPLE-BETA-QUESTION");
        }
        expect(yield* requireCurrentBinding(maple.botId)).toMatchObject({
          bindingId: switched.binding.bindingId,
          threadId: switched.binding.threadId,
          version: switched.binding.version,
        });
        expect((yield* projections.getThreadProjection(mapleB.threadId)).runs).toHaveLength(
          mapleBRunsBefore,
        );
      }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
    }).pipe(Effect.provide(piTestServices)),
);

it.live.each(["before request", "after settlement"])(
  "keeps a held target out of automatic admission when paused %s",
  (timing) =>
    Effect.gen(function* () {
      const activation = yield* Deferred.make<void>();
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSinkV2;
        const { send, dispatch, requireCurrentBinding, projections, timeline } =
          yield* startFixture(pi);
        const {
          bot: { botId },
        } = yield* (yield* BotService).createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const matter = yield* organize("paused-target");
        pi.endpoint.enqueue({ chunks: [{ text: "B answer" }] }, { chunks: [{ text: "A answer" }] });
        const b = yield* send("start-B", {
          botId,
          matterId: matter.matterId,
          text: "Beta question",
        });
        const a = yield* send(
          "start-A",
          { botId, matterId: null, text: "Everyday question" },
          (yield* requireCurrentBinding(botId)).version,
        );
        const current = yield* requireCurrentBinding(botId);
        const pause = JSON.stringify({
          version: 1,
          hold: {
            reason: "user_stop",
            runId: b.run.id,
            interruptCommandId: "stop-B",
            steerClear: { status: "reconciled", messageIds: [] },
          },
        });
        const hold = sql`UPDATE exodus_threads SET payload_json=json_set(payload_json,'$.queuePause',json(${pause}))
        WHERE thread_id=${b.threadId}`;
        if (timing === "before request") {
          yield* hold;
          yield* Deferred.succeed(activation, undefined);
        }
        pi.endpoint.enqueue(
          mainToolReply("resume-beta", continueContextTool, { bindingId: b.bindingId }),
          { chunks: [{ text: "This conversation is paused." }] },
        );
        const turn = yield* send(
          "request-handoff",
          { botId, text: "Continue Beta" },
          current.version,
        );
        if (timing === "before request") {
          expect(turn.requests).toHaveLength(2);
          expect(mainToolResult(turn.requests[1]!.body, "resume-beta")).toContain("Cannot resume");
          expect(yield* sql`SELECT 1 FROM exodus_main_context_transfers`).toHaveLength(0);
        } else {
          expect(turn.requests).toHaveLength(1);
          yield* hold;
          const afterSequence = yield* sink.latestSequence();
          yield* Deferred.succeed(activation, undefined);
          const notice = yield* sink.stream({ threadId: a.threadId, afterSequence }).pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "turn-item.updated" &&
                event.payload.type === "user_message" &&
                event.payload.messageId === turn.messageId &&
                event.payload.contextTransferStoppedTo === b.bindingId,
            ),
            Stream.runHead,
            Effect.timeout("10 seconds"),
          );
          const { event } = Option.getOrThrow(notice);
          if (event.type !== "turn-item.updated")
            return yield* Effect.die("Missing stopped handoff update");
          const window = yield* timeline.windowAround(
            {
              conversationId: a.conversationId,
              bindingId: a.bindingId,
              turnItemId: event.payload.id,
            },
            mainToolsPrincipal,
          );
          expect(window.items.find((row) => row.messageId === turn.messageId)?.item).toMatchObject({
            contextTransferStoppedTo: b.bindingId,
            text: "Continue Beta",
          });
          expect(yield* sql`SELECT status FROM exodus_main_context_transfers`).toEqual([
            { status: "stopped" },
          ]);
        }
        expect((yield* requireCurrentBinding(botId)).bindingId).toBe(a.bindingId);
        if (timing === "after settlement") {
          const restore = yield* dispatch({
            command: SegmentRestoreCommand,
            requestId: RequestId.make("manual-beta"),
            expectedVersion: current.version,
            payload: { botId, bindingId: b.bindingId },
          });
          expect(restore.outcome.kind).not.toBe("error");
          expect((yield* requireCurrentBinding(botId)).bindingId).toBe(b.bindingId);
        }
        expect((yield* projections.getThreadProjection(b.threadId)).runs).toHaveLength(1);
      }).pipe(
        Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })),
        Effect.provideService(ServerActivation, Deferred.await(activation)),
      );
    }).pipe(Effect.provide(piTestServices)),
);
