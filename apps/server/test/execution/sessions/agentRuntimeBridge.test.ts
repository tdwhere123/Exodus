import {
  finishedCommandOutput,
  isSessionInteraction,
} from "../../../src/execution/sessions/runtime/providerSessionTypes.ts";
import { runtimeToolIdentity } from "../../../src/execution/provider/runtimeIdentity.ts";
import { assert, describe, it } from "@effect/vitest";
import { type ExecutionAppThread } from "@exodus/contracts/execution";
import {
  BindingId,
  CheckpointId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  AgentRuntimeSessionError,
  type AgentRuntimeDriver,
  type AgentRuntimeEvent,
  type AgentRuntimeSession,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { openAgentRuntimeSession } from "../../../src/execution/sessions/bridge/openAgentRuntimeSession.ts";
import type { RuntimeSessionEvent } from "../../../src/execution/policy/runtime/providerRuntimeEvents.ts";
import type {
  LiveCommandOutputSink,
  ProviderAdapterV2TurnInput,
} from "../../../src/execution/policy/runtime/providerRuntimeTypes.ts";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const driverKind = ProviderDriverKind.make("pi");
const instanceId = ProviderInstanceId.make("pi");
const threadId = ThreadId.make("thread-bridge-test");
const projectId = ProjectId.make("proj-bridge-1");
const rootNodeId = NodeId.make("node-bridge-root");
const runId = RunId.make("run-bridge-1");
const attemptId = RunAttemptId.make("attempt-bridge-1");
const providerSessionId = ProviderSessionId.make("prov-session-bridge-1");

const nowUnsafe = DateTime.nowUnsafe();
const appThread: ExecutionAppThread = {
  id: threadId,
  projectId,
  title: "Bridge Test",
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  createdAt: nowUnsafe,
  updatedAt: nowUnsafe,
  archivedAt: null,
  deletedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  createdBy: "user",
  creationSource: "web",
};

const openBridge = Effect.fn("test.openBridge")(function* (
  firstFailure?: "reject" | "wrong-session" | "wrong-turn",
  firstAck: Effect.Effect<void> = Effect.void,
  onCommandOutput?: LiveCommandOutputSink,
  release?: () => Effect.Effect<void>,
  onStreamClose: Effect.Effect<void> = Effect.void,
) {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventQueue = yield* Queue.unbounded<
    AgentRuntimeEvent,
    AgentRuntimeSessionError | Cause.Done
  >();
  const responded: Array<unknown> = [];
  const aborted: Array<unknown> = [];
  const steered: Array<unknown> = [];
  const startedTurns: Array<{ readonly turnId: string; readonly prompt: string }> = [];

  let nativeReads = 0;
  const fakeSession: AgentRuntimeSession = {
    sessionId: firstFailure === "wrong-session" ? "elsewhere" : providerSessionId,
    nativeSessionId: Effect.sync(() => {
      nativeReads++;
      return "/tmp/bridge-sess.jsonl";
    }),
    events: Stream.fromQueue(eventQueue).pipe(Stream.ensuring(onStreamClose)),
    startTurn: (input) =>
      Effect.suspend(() => {
        if (firstFailure === "reject") {
          firstFailure = undefined;
          return Effect.fail(
            new AgentRuntimeSessionError({
              driver: driverKind,
              operation: "startTurn",
              detail: "startup rejected",
            }),
          );
        }
        startedTurns.push({ turnId: input.turnId, prompt: input.prompt });
        const turnId = firstFailure === "wrong-turn" ? "other-turn" : input.turnId;
        firstFailure = undefined;
        return Effect.as(startedTurns.length === 1 ? firstAck : Effect.void, {
          turnId,
          startedAt: DateTime.nowUnsafe(),
          disposition: "started" as const,
          modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
        });
      }),
    steer: (input) =>
      Effect.sync(() => {
        steered.push(input);
        return { status: "queued" as const };
      }),
    abort: (input) =>
      Effect.sync(() => {
        aborted.push(input);
      }),
    respondToInteraction: (input) =>
      Effect.sync(() => {
        responded.push(input);
      }),
    compact: () =>
      Effect.succeed({
        summary: "brief",
        tokensBefore: 400,
        firstKeptEntryId: "e1",
        empty: false,
      }),
    forkSession: () =>
      Effect.succeed({
        sessionId: "/tmp/forked.jsonl",
        forkEntryId: "e1",
        cancelled: false,
      }),
    readTranscript: () =>
      Effect.succeed({
        sessionId: "/tmp/bridge-sess.jsonl",
        leafId: "e1",
        activeModel: "anthropic/claude-sonnet-4-5",
        thinkingLevel: "medium",
        entries: [],
      }),
    setModel: () => Effect.succeed({ modelSlug: "anthropic/claude-sonnet-4-5" }),
  };

  const fakeDriver: AgentRuntimeDriver = {
    driverKind,
    instanceId,
    openSession: () => Effect.succeed(fakeSession),
    listCatalog: () => Effect.die("unused"),
    completeText: () => Effect.die("unused"),
  };

  const runtime = yield* openAgentRuntimeSession({
    driver: driverKind,
    instanceId,
    runtimeDriver: fakeDriver,
    idAllocator,
    openInput: {
      providerSessionId,
      threadId,
      ...(onCommandOutput ? { onCommandOutput } : {}),
      ...(release
        ? {
            execution: {
              identity: {
                runId,
                bindingId: BindingId.make("bridge-binding"),
                bindingGeneration: 1,
              },
              projectId,
              allowedToolIds: [],
              skills: [
                {
                  name: "skill",
                  path: "/tmp/skill",
                  piPackage: { adopt: Effect.addFinalizer(() => release()) },
                },
              ],
            },
          }
        : {}),
      modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
      runtimePolicy: {
        cwd: process.cwd(),
        runtimeMode: "full-access",
        interactionMode: "default",
      },
    },
  });

  return {
    runtime,
    eventQueue,
    startedTurns,
    responded,
    steered,
    aborted,
    reads: () => nativeReads,
  };
});

const threadInput = {
  threadId,
  modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
  runtimePolicy: {
    cwd: process.cwd(),
    runtimeMode: "full-access",
    interactionMode: "default",
  },
} as const;
const turnInput = (
  ensured: ProviderAdapterV2TurnInput["providerThread"],
): ProviderAdapterV2TurnInput => ({
  appThread,
  threadId,
  providerThread: ensured,
  rootNodeId,
  runId,
  runOrdinal: 1,
  attemptId,
  providerTurnOrdinal: 1,
  message: {
    messageId: MessageId.make("msg-1"),
    text: "Run checks",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
  },
  modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
  runtimePolicy: {
    cwd: process.cwd(),
    runtimeMode: "full-access",
    interactionMode: "default",
  },
});

describe("AgentRuntimeBridge", () => {
  it.layer(IdAllocator.layer)(
    "bridges AgentRuntimeDriver directly into execution engine runtime",
    (it) => {
      it.effect("reads the selected native session once per thread attachment", () =>
        Effect.gen(function* () {
          const { runtime, reads } = yield* openBridge();
          const providerThread = yield* runtime.ensureThread(threadInput);
          assert.strictEqual(reads(), 1);
          yield* runtime.ensureThread({ ...threadInput, existingProviderThread: providerThread });
          assert.strictEqual(reads(), 2);
          yield* runtime.resumeThread({ providerThread });
          assert.strictEqual(reads(), 3);
          yield* runtime.ensureThread({ ...threadInput, forceNewNativeThread: true });
          assert.strictEqual(reads(), 4);
        }),
      );
      it.effect("drains admission and native tail when the native event stream ends", () =>
        Effect.gen(function* () {
          const { runtime, eventQueue, startedTurns } = yield* openBridge();
          const thread = yield* runtime.ensureThread(threadInput);
          yield* runtime.startTurn(turnInput(thread));
          const turnId = startedTurns[0]!.turnId;
          const timestamp = DateTime.makeUnsafe(
            DateTime.toEpochMillis(runtime.providerSession.updatedAt) + 1,
          );
          yield* Queue.offer(eventQueue, {
            type: "content.updated",
            phase: "delta",
            turnId,
            contentIndex: 0,
            kind: "text",
            delta: "tail",
            text: "tail",
            timestamp,
          });
          yield* Queue.offer(eventQueue, {
            type: "turn.settled",
            turnId,
            timestamp,
            outcome: "completed",
          });
          const messageId = MessageId.make("late");
          yield* Queue.offer(eventQueue, {
            type: "steer.updated",
            turnId,
            messageId,
            timestamp,
            status: "handled",
            steering: [],
            followUp: [],
          });
          yield* Queue.end(eventQueue);
          // Subscription starts after native input is ended; buffered events still drain.
          const seen = yield* Stream.runCollect(runtime.events);
          assert.deepEqual(
            seen.map((event) => event.type),
            ["turn.admitted", "content.updated", "session.status", "turn.settled", "steer.updated"],
          );
          assert.include(seen.at(-1), {
            providerTurnId: ProviderTurnId.make(turnId),
            messageId,
            status: "handled",
          });
          assert.strictEqual(runtime.providerSession.status, "ready");
        }),
      );
      it.effect(
        "drains admitted events and error status before propagating native stream failure",
        () =>
          Effect.gen(function* () {
            const { runtime, eventQueue } = yield* openBridge();
            const thread = yield* runtime.ensureThread(threadInput);
            yield* runtime.startTurn(turnInput(thread));
            yield* Queue.fail(
              eventQueue,
              new AgentRuntimeSessionError({
                driver: driverKind,
                operation: "startTurn",
                detail: "native stream failed",
              }),
            );
            const seen: RuntimeSessionEvent[] = [];
            const exit = yield* Effect.exit(
              Stream.runForEach(runtime.events, (event) =>
                Effect.sync(() => {
                  seen.push(event);
                }),
              ),
            );
            assert.isTrue(Exit.isFailure(exit));
            assert.deepEqual(
              seen.map((event) => event.type),
              ["turn.admitted", "session.status"],
            );
            assert.strictEqual(runtime.providerSession.status, "error");
          }),
      );
      it.effect("closes the replaced native reader without ending or failing its successor", () =>
        Effect.gen(function* () {
          let closed = 0;
          const { runtime, eventQueue, startedTurns } = yield* openBridge(
            undefined,
            Effect.void,
            undefined,
            undefined,
            Effect.sync(() => {
              closed++;
            }),
          );
          yield* runtime.ensureThread(threadInput);
          yield* Queue.offer(eventQueue, {
            type: "interaction.requested",
            requestId: "reader-ready",
            requiresResponse: false,
            kind: "status_notice",
            title: "Ready",
            statusKey: "reader",
            statusText: "ready",
            timestamp: yield* DateTime.now,
          });
          // Observe a translated event so the old reader is acquired before replacement.
          yield* runtime.events.pipe(Stream.runHead);
          const replacement = yield* runtime.ensureThread({
            ...threadInput,
            forceNewNativeThread: true,
          });
          assert.strictEqual(closed, 1);
          yield* runtime.startTurn(turnInput(replacement));
          yield* Queue.offer(eventQueue, {
            type: "turn.settled",
            turnId: startedTurns[0]!.turnId,
            timestamp: yield* DateTime.now,
            outcome: "completed",
          });
          yield* Queue.end(eventQueue);
          const seen = yield* Stream.runCollect(runtime.events);
          assert.strictEqual(closed, 2);
          assert.strictEqual(seen.filter((event) => event.type === "turn.settled").length, 1);
          assert.isFalse(
            seen.some((event) => event.type === "session.status" && event.status === "error"),
          );
        }),
      );
      it.effect(
        "translates session lifecycle, status_notice, tools, unknown usage (never 0), compact, and rollback",
        () =>
          Effect.scoped(
            Effect.gen(function* () {
              const { runtime, eventQueue, startedTurns, responded } = yield* openBridge();

              const adapted: Array<RuntimeSessionEvent> = [];
              const sawPreReq = yield* Deferred.make<void>();
              const sawTerminal = yield* Deferred.make<void>();
              yield* Stream.runForEach(runtime.events, (ev) =>
                Effect.sync(() => {
                  adapted.push(ev);
                  if (ev.type === "interaction.requested")
                    Deferred.doneUnsafe(sawPreReq, Exit.void);
                  if (ev.type === "turn.settled") Deferred.doneUnsafe(sawTerminal, Exit.void);
                }),
              ).pipe(Effect.forkScoped);

              const now = yield* DateTime.now;
              yield* Queue.offer(eventQueue, {
                type: "interaction.requested",
                requestId: "status:mcp",
                timestamp: now,
                kind: "status_notice",
                title: "mcp",
                statusKey: "mcp",
                statusText: "connected",
                requiresResponse: false,
              });
              yield* Queue.offer(eventQueue, {
                type: "interaction.requested",
                requestId: "ui-pre",
                timestamp: now,
                kind: "confirm",
                title: "Allow tool?",
                message: "Confirm",
                requiresResponse: true,
              });
              yield* Deferred.await(sawPreReq);
              assert.strictEqual(runtime.providerSession.extensionStatuses?.length, 1);

              const preReq = adapted.find(
                (
                  e,
                ): e is Extract<RuntimeSessionEvent, { readonly type: "interaction.requested" }> =>
                  e.type === "interaction.requested",
              )!;
              assert.isTrue(isSessionInteraction(preReq));
              assert.strictEqual(preReq.threadId, threadId);
              assert.isNull(preReq.rootNodeId);
              assert.notProperty(preReq, "nodeId");
              assert.notProperty(preReq, "itemId");
              yield* runtime.respondToRuntimeRequest({
                requestId: preReq.runtimeRequestId,
                decision: "accept",
              });
              assert.strictEqual(responded.length, 1);

              const ensured = yield* runtime.ensureThread(threadInput);
              yield* runtime.startTurn(turnInput(ensured));
              assert.strictEqual(startedTurns[0]?.prompt, "Run checks");
              yield* Queue.offer(eventQueue, {
                type: "interaction.resolved",
                requestId: "ui-pre",
                turnId: startedTurns[0]!.turnId,
                timestamp: now,
                status: "responded",
                origin: "response",
              });

              // Put acknowledgements on either side of an unrelated runtime-origin cancellation.
              // Neither ACK (including duplicates or an explicit Cancel) can write over the
              // command-owned receipt, node or turn item, regardless of observer arrival order.
              const expectedSystemClosures = new Map([
                ["runtime-cancel", "cancelled"],
                ["runtime-expire", "expired"],
              ]);
              for (const [id, origin, status] of [
                ["host-deny", "response", "responded"],
                ["runtime-cancel", "runtime", "cancelled"],
                ["runtime-expire", "runtime", "expired"],
                ["host-cancel", "response", "cancelled"],
              ] as const) {
                yield* Queue.offer(eventQueue, {
                  type: "interaction.requested",
                  requestId: id,
                  timestamp: now,
                  turnId: startedTurns[0]!.turnId,
                  kind: "confirm",
                  title: id,
                  requiresResponse: true,
                });
                for (let i = 0; i < 2; i++) {
                  yield* Queue.offer(eventQueue, {
                    type: "interaction.resolved",
                    requestId: id,
                    timestamp: now,
                    turnId: startedTurns[0]!.turnId,
                    origin,
                    status,
                  });
                }
              }
              // Settled with partial usage missing inputTokens -> tokenUsage snapshot omitted (no 0 coercion), turnTokenUsage kept.
              yield* Queue.offer(eventQueue, {
                type: "turn.settled",
                turnId: startedTurns[0]!.turnId,
                timestamp: yield* DateTime.now,
                outcome: "completed",
                assistantText: "All good",
                tokenUsage: {
                  usageScope: "main_agent",
                  usageStatus: "partial",
                  outputTokens: 12,
                  hasSubagents: false,
                },
                activeModel: "anthropic/claude-sonnet-4-5",
              });
              yield* Deferred.await(sawTerminal);
              assert.isTrue(
                Exit.isFailure(
                  yield* Effect.exit(
                    runtime.respondToRuntimeRequest({
                      requestId: preReq.runtimeRequestId,
                      decision: "accept",
                    }),
                  ),
                ),
              );
              for (const id of ["host-deny", "runtime-cancel", "runtime-expire", "host-cancel"]) {
                const requests = adapted
                  .filter(
                    (ev) =>
                      ev.type === "interaction.requested" || ev.type === "interaction.resolved",
                  )
                  .filter((ev) => ev.request.requestId === id);
                const terminal = expectedSystemClosures.get(id);
                for (const request of requests) {
                  assert.strictEqual(request.runId, runId);
                  assert.strictEqual(request.rootNodeId, rootNodeId);
                  assert.notProperty(request, "nodeId");
                  assert.notProperty(request, "itemId");
                }
                assert.deepEqual(
                  requests.map((ev) =>
                    ev.type === "interaction.resolved" ? ev.status : "pending",
                  ),
                  terminal ? ["pending", terminal] : ["pending"],
                );
              }

              const settled = adapted.find(
                (e) => e.type === "turn.settled" && e.origin === "native",
              )!;
              assert.isUndefined(settled.contextUsage);
              assert.strictEqual(settled.tokenUsage?.usageStatus, "partial");
              assert.lengthOf(
                adapted.filter((event) => event.type === "turn.admitted"),
                1,
              );

              const rolled = yield* runtime.rollbackThread({
                providerThread: ensured,
                providerThreadTurns: [],
                target: {
                  type: "thread_start",
                  checkpointId: CheckpointId.make("ckpt-0"),
                  appRunOrdinal: 0,
                },
              });
              assert.strictEqual(
                rolled.providerThread.nativeThreadRef?.nativeId,
                "/tmp/forked.jsonl",
              );
            }),
          ),
      );

      it.effect.each([undefined, 27])(
        "keeps one native compaction reference and enriches only measured context (%s)",
        (usedTokens) =>
          Effect.gen(function* () {
            const { runtime, eventQueue, startedTurns } = yield* openBridge();
            const received = yield* Queue.unbounded<RuntimeSessionEvent>();
            yield* Stream.runForEach(runtime.events, (event) => Queue.offer(received, event)).pipe(
              Effect.forkScoped,
            );
            const input = turnInput(yield* runtime.ensureThread(threadInput));
            yield* runtime.startTurn({ ...input, message: { ...input.message, text: "/compact" } });
            const turnId = startedTurns[0]!.turnId;
            const timestamp = yield* DateTime.now;
            yield* Queue.offer(eventQueue, {
              type: "compaction.updated",
              phase: "started",
              turnId,
              timestamp,
              reason: "manual",
            });
            yield* Queue.offer(eventQueue, {
              type: "compaction.updated",
              phase: "completed",
              turnId,
              timestamp,
              reason: "manual",
              aborted: false,
              willRetry: false,
              summary: "Kept decisions",
            });
            const tokenUsage = {
              usageScope: "main_agent",
              usageStatus: "complete",
              inputTokens: 27,
              outputTokens: 9,
              hasSubagents: false,
            } as const;
            yield* Queue.offer(eventQueue, {
              type: "turn.settled",
              turnId,
              timestamp,
              outcome: "completed",
              tokenUsage,
              ...(usedTokens === undefined ? {} : { contextUsage: { usedTokens } }),
            });
            const items = [];
            while (true) {
              const event = yield* Queue.take(received);
              if (event.type === "compaction.updated") {
                items.push(event);
              }
              if (
                event.type === "turn.settled" &&
                event.origin === "native" &&
                event.outcome === "completed"
              ) {
                assert.deepEqual(event.tokenUsage, tokenUsage);
                if (usedTokens === undefined) assert.isUndefined(event.contextUsage);
                else assert.strictEqual(event.contextUsage?.usedTokens, usedTokens);
                break;
              }
            }
            assert.deepEqual(
              items.map((item) => item.phase),
              usedTokens === undefined
                ? ["started", "completed"]
                : ["started", "completed", "completed"],
            );
            assert.isDefined(items[0]?.ordinal);
            assert.deepEqual(items[0]?.ordinal, items[1]?.ordinal);
            assert.notProperty(items[0], "itemId");
            assert.notProperty(items[0], "nodeId");
            assert.notProperty(items[0], "nativeId");
            assert.isTrue(items[1]?.phase === "completed");
            const completed = items[1];
            assert.isUndefined(
              completed?.phase === "completed" ? completed.tokensAfter : undefined,
            );
            if (usedTokens !== undefined) {
              const enriched = items[2];
              assert.strictEqual(enriched?.ordinal, completed?.ordinal);
              assert.deepEqual(enriched?.timestamp, completed?.timestamp);
              assert.strictEqual(
                enriched?.phase === "completed" ? enriched.contextUsage?.usedTokens : undefined,
                usedTokens,
              );
            }
          }),
      );

      it.effect(
        "rolls back failed admission, rejects concurrent starts and guards against late events and controls",
        () =>
          Effect.gen(function* () {
            const { runtime, eventQueue, startedTurns, responded, steered, aborted } =
              yield* openBridge("reject");
            const providerThread = yield* runtime.ensureThread(threadInput);
            const first = turnInput(providerThread);
            const second = {
              ...first,
              runId: RunId.make("run-bridge-2"),
              runOrdinal: 2,
              attemptId: RunAttemptId.make("attempt-2"),
            };
            const received = yield* Queue.unbounded<RuntimeSessionEvent>();
            const adapted: RuntimeSessionEvent[] = [];
            yield* Stream.runForEach(runtime.events, (event) => Queue.offer(received, event)).pipe(
              Effect.forkScoped,
            );
            const until = Effect.fn("test.until")(function* (
              type: RuntimeSessionEvent["type"],
              phase?: "delta" | "completed",
            ) {
              while (true) {
                const event = yield* Queue.take(received);
                adapted.push(event);
                if (
                  event.type === type &&
                  (event.type !== "content.updated" || event.phase === phase)
                )
                  return;
              }
            });
            const timestamp = yield* DateTime.now;
            assert.isTrue(Exit.isFailure(yield* Effect.exit(runtime.startTurn(first))));
            yield* runtime.startTurn(first);
            const a = ProviderTurnId.make(startedTurns[0]!.turnId);
            assert.isTrue(Exit.isFailure(yield* Effect.exit(runtime.startTurn(second))));
            assert.strictEqual(startedTurns.length, 1);
            yield* Queue.offer(eventQueue, {
              type: "turn.settled",
              turnId: a,
              timestamp,
              outcome: "completed",
            });
            yield* until("turn.settled");
            yield* runtime.startTurn(second);
            const b = ProviderTurnId.make(startedTurns[1]!.turnId);
            const request = {
              type: "interaction.requested",
              kind: "confirm",
              requestId: "native",
              title: "Allow?",
              turnId: b,
              timestamp,
              requiresResponse: true,
            } as const;
            yield* Queue.offerAll(eventQueue, [
              {
                type: "content.updated",
                phase: "delta",
                turnId: a,
                timestamp,
                kind: "text",
                contentIndex: 0,
                delta: "stale",
                text: "stale",
              },
              {
                type: "tool.started",
                turnId: a,
                timestamp,
                toolCallId: "tool",
                toolName: "read",
                args: {},
              },
              { ...request, turnId: a },
              request,
              request,
              {
                type: "interaction.resolved",
                turnId: a,
                timestamp,
                requestId: request.requestId,
                origin: "runtime",
                status: "cancelled",
              },
              {
                type: "turn.settled",
                turnId: a,
                timestamp,
                outcome: "failed",
                errorMessage: "late",
              },
              {
                type: "content.updated",
                phase: "delta",
                turnId: b,
                timestamp,
                kind: "text",
                contentIndex: 0,
                delta: "fresh",
                text: "fresh",
              },
            ]);
            yield* until("content.updated", "delta");
            const pending = adapted.flatMap((ev) =>
              ev.type === "interaction.requested" ? [ev] : [],
            );
            assert.deepEqual(
              pending.map((req) => [req.providerTurnId, req.type]),
              [[b, "interaction.requested"]],
            );
            assert.deepEqual(
              adapted.flatMap((ev) =>
                ev.type === "content.updated" && ev.phase === "delta" ? [ev.delta] : [],
              ),
              ["fresh"],
            );
            const fresh = adapted.find((ev) => ev.type === "content.updated");
            assert.strictEqual(fresh?.ordinal, 2);
            yield* Queue.offerAll(eventQueue, [
              {
                type: "tool.started",
                turnId: b,
                timestamp,
                toolCallId: "fresh-tool",
                toolName: "read",
                args: {},
              },
              {
                type: "compaction.updated",
                phase: "started",
                turnId: b,
                timestamp,
                reason: "threshold",
              },
              {
                type: "compaction.updated",
                phase: "completed",
                turnId: b,
                timestamp,
                reason: "threshold",
                aborted: false,
                willRetry: false,
              },
              {
                type: "content.updated",
                phase: "delta",
                turnId: b,
                timestamp,
                contentIndex: 1,
                kind: "reasoning",
                delta: "Thinking",
                text: "Thinking",
              },
              {
                type: "content.updated",
                phase: "completed",
                turnId: b,
                timestamp,
                contentIndex: 0,
                kind: "text",
                text: "fresh final",
              },
            ]);
            yield* until("content.updated", "completed");
            assert.deepEqual(
              adapted.flatMap((ev) => {
                if (ev.type === "content.updated" || ev.type === "compaction.updated")
                  return [[ev.phase, ev.ordinal]];
                if (ev.type === "tool.started") return [["tool", ev.ordinal]];
                return [];
              }),
              [
                ["delta", 2],
                ["tool", 3],
                ["started", 4],
                ["completed", 4],
                ["delta", 5],
                ["completed", 2],
              ],
            );
            assert.isFalse(isSessionInteraction(pending[0]!));
            const response = {
              requestId: pending[0]!.runtimeRequestId,
              decision: "accept",
            } as const;
            yield* runtime.respondToRuntimeRequest(response);
            assert.strictEqual(responded.length, 1);
            assert.isTrue(
              Exit.isFailure(
                yield* Effect.exit(
                  runtime.interruptTurn({
                    providerThread,
                    providerTurnId: a,
                    requestRuntimeRestart: true,
                  }),
                ),
              ),
            );
            assert.isTrue(
              Exit.isFailure(
                yield* Effect.exit(runtime.steerTurn({ ...first, providerTurnId: a })),
              ),
            );
            assert.deepEqual([aborted.length, steered.length], [0, 0]);
            assert.deepEqual(yield* runtime.steerTurn({ ...second, providerTurnId: b }), {
              status: "queued",
            });
            yield* runtime.interruptTurn({ providerThread, providerTurnId: b });
            assert.deepEqual([aborted.length, steered.length], [1, 1]);
            yield* Queue.offerAll(eventQueue, [
              {
                type: "interaction.resolved",
                turnId: b,
                timestamp,
                requestId: request.requestId,
                origin: "response",
                status: "responded",
              },
              { type: "turn.settled", turnId: b, timestamp, outcome: "failed" },
            ]);
            yield* until("turn.settled");
            assert.isTrue(
              Exit.isFailure(yield* Effect.exit(runtime.respondToRuntimeRequest(response))),
            );
            assert.deepEqual(
              adapted.flatMap((ev) =>
                ev.type === "turn.settled" ? [[ev.providerTurnId, ev.outcome]] : [],
              ),
              [
                [a, "completed"],
                [b, "interrupted"],
              ],
            );
            assert.deepEqual(
              adapted.flatMap((ev) => (ev.type === "turn.admitted" ? [ev.providerTurnId] : [])),
              [a, a, b],
            );
            assert.strictEqual(runtime.providerSession.status, "ready");
          }),
      );
      it.effect(
        "writes native command deltas once before settlement and drops output after runtime replacement",
        () =>
          Effect.gen(function* () {
            const writes: Array<{
              readonly output: Parameters<LiveCommandOutputSink>[0];
              readonly isCurrent: () => boolean;
            }> = [];
            const { runtime, eventQueue, startedTurns } = yield* openBridge(
              undefined,
              Effect.void,
              (output, isCurrent) =>
                Effect.sync(() => {
                  if (isCurrent()) writes.push({ output, isCurrent });
                }),
            );
            const terminals = yield* Queue.unbounded<{
              readonly turnId: ProviderTurnId;
              readonly chunks: ReadonlyArray<string>;
            }>();
            const completed = yield* Queue.unbounded<{
              readonly id: string;
              readonly output: string;
            }>();
            yield* Stream.runForEach(runtime.events, (event) => {
              if (event.type === "turn.settled") {
                return Queue.offer(terminals, {
                  turnId: event.providerTurnId,
                  chunks: writes.map(({ output }) => output.chunk),
                });
              }
              if (event.type === "tool.started") assert.isUndefined(finishedCommandOutput(event));
              if (event.type === "tool.completed" && !event.isError) {
                assert.notProperty(event, "itemId");
                assert.notProperty(event, "nodeId");
                assert.notProperty(event, "parentItemId");
                assert.deepEqual(finishedCommandOutput(event), {
                  threadId,
                  itemId: runtimeToolIdentity(event).itemId,
                });
                assert.deepEqual(
                  finishedCommandOutput({ ...event, isError: true, interrupted: true }),
                  {
                    threadId,
                    itemId: runtimeToolIdentity(event).itemId,
                  },
                );
                return Queue.offer(completed, {
                  id: runtimeToolIdentity(event).itemId,
                  output: event.outputText ?? "",
                });
              }
              return Effect.void;
            }).pipe(Effect.forkScoped);
            const providerThread = yield* runtime.ensureThread(threadInput);
            const first = turnInput(providerThread);
            yield* runtime.startTurn(first);
            const a = ProviderTurnId.make(startedTurns[0]!.turnId);
            const timestamp = yield* DateTime.now;
            const tool = { timestamp, toolCallId: "shared-call", toolName: "bash" };
            yield* Queue.offerAll(eventQueue, [
              { ...tool, type: "tool.started", turnId: a, args: { command: "printf first" } },
              { ...tool, type: "tool.delta", turnId: a, delta: "first" },
              { ...tool, type: "tool.completed", turnId: a, isError: false, outputText: "first" },
              { type: "turn.settled", turnId: a, timestamp, outcome: "completed" },
            ]);
            const firstItem = yield* Queue.take(completed);
            assert.deepEqual(yield* Queue.take(terminals), { turnId: a, chunks: ["first"] });
            const firstWrite = writes[0]!;
            assert.deepEqual(firstWrite.output, { threadId, itemId: firstItem.id, chunk: "first" });
            assert.equal(firstItem.output, "first");
            assert.isFalse(firstWrite.isCurrent());

            const replacement = yield* runtime.ensureThread({
              ...threadInput,
              forceNewNativeThread: true,
            });
            yield* runtime.startTurn({
              ...turnInput(replacement),
              runId: RunId.make("tool-output-next"),
              attemptId: RunAttemptId.make("tool-output-next-attempt"),
              runOrdinal: 2,
              providerTurnOrdinal: 2,
            });
            const b = ProviderTurnId.make(startedTurns[1]!.turnId);
            yield* Queue.offerAll(eventQueue, [
              { ...tool, type: "tool.started", turnId: b, args: { command: "printf second" } },
              { ...tool, type: "tool.delta", turnId: a, delta: "late" },
              { ...tool, type: "tool.delta", turnId: b, delta: "second" },
              { ...tool, type: "tool.completed", turnId: b, isError: false, outputText: "second" },
              { type: "turn.settled", turnId: b, timestamp, outcome: "completed" },
            ]);
            const secondItem = yield* Queue.take(completed);
            assert.equal(secondItem.output, "second");
            assert.notEqual(secondItem.id, firstItem.id);
            assert.deepEqual(writes[1]?.output, {
              threadId,
              itemId: secondItem.id,
              chunk: "second",
            });
            assert.deepEqual(yield* Queue.take(terminals), {
              turnId: b,
              chunks: ["first", "second"],
            });
            assert.isFalse(firstWrite.isCurrent());
            assert.equal(writes.length, 2);
          }),
      );
      it.effect("forwards a native failure to commit without emitting a legacy terminal", () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { runtime, eventQueue, startedTurns } = yield* openBridge();
            const received = yield* Queue.unbounded<RuntimeSessionEvent>();
            yield* Stream.runForEach(runtime.events, (event) => Queue.offer(received, event)).pipe(
              Effect.forkScoped,
            );
            const providerThread = yield* runtime.ensureThread(threadInput);
            yield* runtime.startTurn(turnInput(providerThread));
            const turnId = startedTurns[0]!.turnId;
            const native: AgentRuntimeEvent = {
              type: "turn.settled",
              turnId,
              timestamp: yield* DateTime.now,
              outcome: "failed",
              errorMessage: "Provider disconnected",
            };
            yield* Queue.offer(eventQueue, native);
            const adapted: Array<RuntimeSessionEvent> = [];
            for (;;) {
              const event = yield* Queue.take(received);
              adapted.push(event);
              if (event.type !== "turn.settled" || event.origin !== "native") continue;
              assert.equal(event.turnId, native.turnId);
              assert.equal(event.errorMessage, native.errorMessage);
              assert.strictEqual(event.timestamp, native.timestamp);
              assert.equal(event.providerTurnId, ProviderTurnId.make(turnId));
              break;
            }
            assert.equal(adapted.filter((event) => event.type === "turn.settled").length, 1);
            yield* runtime.startTurn({
              ...turnInput(providerThread),
              runId: RunId.make("after-native-failure"),
              runOrdinal: 2,
              providerTurnOrdinal: 2,
            });
            assert.equal(startedTurns.length, 2);
          }),
        ),
      );
      it.effect(
        "refuses mismatched native identities and drops requests when a process is replaced",
        () =>
          Effect.gen(function* () {
            assert.isTrue(Exit.isFailure(yield* Effect.exit(openBridge("wrong-session"))));
            const { runtime, eventQueue, startedTurns, responded } =
              yield* openBridge("wrong-turn");
            const providerThread = yield* runtime.ensureThread(threadInput);
            const first = turnInput(providerThread);
            assert.isTrue(
              Exit.isFailure(
                yield* Effect.exit(
                  runtime.startTurn({
                    ...first,
                    providerThread: {
                      ...providerThread,
                      providerSessionId: ProviderSessionId.make("old-session"),
                    },
                  }),
                ),
              ),
            );
            assert.strictEqual(startedTurns.length, 0);
            assert.isTrue(Exit.isFailure(yield* Effect.exit(runtime.startTurn(first))));
            const requests =
              yield* Queue.unbounded<
                Extract<RuntimeSessionEvent, { type: "interaction.requested" }>
              >();
            yield* Stream.runForEach(runtime.events, (event) =>
              event.type === "interaction.requested"
                ? Queue.offer(requests, event).pipe(Effect.asVoid)
                : Effect.void,
            ).pipe(Effect.forkScoped);
            const request = {
              type: "interaction.requested",
              requestId: "reused",
              requiresResponse: true,
              title: "Proceed?",
              kind: "confirm",
              timestamp: yield* DateTime.now,
            } as const;
            yield* Queue.offer(eventQueue, request);
            const old = yield* Queue.take(requests);
            const replacement = yield* runtime.ensureThread({
              ...threadInput,
              forceNewNativeThread: true,
            });
            yield* runtime.startTurn(turnInput(replacement));
            yield* Queue.offer(eventQueue, request);
            const current = yield* Queue.take(requests);
            assert.isNull(current.providerTurnId);
            assert.notStrictEqual(current.runtimeRequestId, old.runtimeRequestId);
            assert.isTrue(
              Exit.isFailure(
                yield* Effect.exit(
                  runtime.respondToRuntimeRequest({
                    requestId: old.runtimeRequestId,
                    decision: "accept",
                  }),
                ),
              ),
            );
            yield* runtime.respondToRuntimeRequest({
              requestId: current.runtimeRequestId,
              decision: "decline",
            });
            assert.strictEqual(responded.length, 1);
          }),
      );
      it.effect("keeps the native package until the forked runtime also closes", () =>
        Effect.gen(function* () {
          let released = 0;
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { runtime } = yield* openBridge(undefined, Effect.void, undefined, () =>
                Effect.sync(() => {
                  released++;
                }),
              );
              const sourceProviderThread = yield* runtime.ensureThread(threadInput);
              yield* runtime.forkThread({
                sourceProviderThread,
                targetThreadId: ThreadId.make("child"),
                targetProviderThreadId: ProviderThreadId.make("native-child"),
                strictNativeFork: true,
              });
              assert.strictEqual(released, 0);
            }),
          );
          assert.strictEqual(released, 1);
        }),
      );
      it.effect(
        "starts strict and side-chat forks on their reserved child row, not a file-derived ID",
        () =>
          Effect.scoped(
            Effect.gen(function* () {
              for (const strictNativeFork of [true, false]) {
                const { runtime, startedTurns } = yield* openBridge();
                const sourceProviderThread = yield* runtime.ensureThread(threadInput);
                const childId = ThreadId.make("child");
                const reservedId = ProviderThreadId.make("reserved-child-row");
                const loaded = yield* runtime.forkThread({
                  sourceProviderThread,
                  targetThreadId: childId,
                  targetProviderThreadId: reservedId,
                  strictNativeFork,
                });
                // commitTurnStart preserves the ID reserved before the native session exists.
                const child = { ...loaded, id: reservedId };
                const input = {
                  ...turnInput(child),
                  appThread: { ...appThread, id: childId },
                  threadId: childId,
                };
                yield* runtime.startTurn(input);
                assert.strictEqual(loaded.id, reservedId);
                assert.strictEqual(startedTurns.length, 1);
              }
            }),
          ),
      );
      it.effect(
        "Stop can see a starting turn; its late ACK cannot reopen it or displace a successor",
        () =>
          Effect.gen(function* () {
            const entered = yield* Deferred.make<void>();
            const ack = yield* Deferred.make<void>();
            const { runtime, eventQueue, startedTurns, aborted } = yield* openBridge(
              undefined,
              Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(ack))),
            );
            const providerThread = yield* runtime.ensureThread(threadInput);
            const input = turnInput(providerThread);
            const observed = yield* Queue.unbounded<RuntimeSessionEvent>();
            const seen: RuntimeSessionEvent[] = [];
            const drained = yield* Stream.runForEach(runtime.events, (event) =>
              Queue.offer(observed, event),
            ).pipe(Effect.forkScoped);
            const until = Effect.fn("test.observe")(function* (type: RuntimeSessionEvent["type"]) {
              while (true) {
                const event = yield* Queue.take(observed);
                seen.push(event);
                if (event.type === type) return event;
              }
            });
            const starting = yield* runtime.startTurn(input).pipe(Effect.forkScoped);
            yield* Deferred.await(entered);
            const ownership = yield* until("turn.admitted");
            if (ownership.type !== "turn.admitted") return assert.fail("missing turn");
            const a = ownership.providerTurnId;
            assert.strictEqual(a, startedTurns[0]!.turnId);
            assert.isUndefined(starting.pollUnsafe());
            yield* runtime.interruptTurn({ providerThread, providerTurnId: a });
            const timestamp = yield* DateTime.now;
            yield* Queue.offer(eventQueue, {
              type: "turn.settled",
              turnId: a,
              timestamp,
              outcome: "failed",
            });
            yield* until("turn.settled");
            yield* runtime.startTurn({
              ...input,
              runId: RunId.make("next"),
              attemptId: RunAttemptId.make("next-attempt"),
              runOrdinal: 2,
            });
            const b = ProviderTurnId.make(startedTurns[1]!.turnId);
            yield* Queue.offer(eventQueue, {
              type: "content.updated",
              phase: "delta",
              turnId: b,
              contentIndex: 0,
              kind: "text",
              delta: "B",
              text: "B",
              timestamp,
            });
            yield* until("content.updated");
            yield* Deferred.succeed(ack, undefined);
            yield* Fiber.join(starting);
            assert.isTrue(
              Exit.isFailure(
                yield* Effect.exit(
                  runtime.interruptTurn({
                    providerThread,
                    providerTurnId: a,
                    requestRuntimeRestart: true,
                  }),
                ),
              ),
            );
            yield* runtime.interruptTurn({
              providerThread,
              providerTurnId: b,
              requestRuntimeRestart: true,
            });
            yield* Queue.offer(eventQueue, {
              type: "turn.settled",
              turnId: b,
              timestamp,
              outcome: "failed",
            });
            yield* until("turn.settled");
            yield* Fiber.join(drained);
            assert.deepEqual(aborted, [
              { turnId: a, reason: "interrupt" },
              { turnId: b, reason: "shutdown" },
            ]);
            assert.deepEqual(
              seen.flatMap((e) =>
                e.type === "turn.admitted"
                  ? [[e.providerTurnId, "running"]]
                  : e.type === "turn.settled"
                    ? [[e.providerTurnId, e.outcome]]
                    : [],
              ),
              [
                [a, "running"],
                [a, "interrupted"],
                [b, "running"],
                [b, "interrupted"],
              ],
            );
            assert.strictEqual(runtime.providerSession.status, "stopped");
            assert.isTrue(Exit.isFailure(yield* Effect.exit(runtime.startTurn(input))));
            assert.isTrue(
              Exit.isFailure(
                yield* Effect.exit(
                  runtime.ensureThread({ ...threadInput, forceNewNativeThread: true }),
                ),
              ),
            );
          }),
      );
    },
  );
});
