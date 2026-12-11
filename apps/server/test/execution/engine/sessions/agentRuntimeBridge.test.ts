import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type OrchestrationV2AppThread } from "@exodus/contracts/execution";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import {
  CheckpointId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  AgentRuntimeDriver,
  AgentRuntimeEvent,
  AgentRuntimeSession,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as TestProviderHost from "@exodus/provider-testing/TestProviderHost";
import { openAgentRuntimeSession } from "../../../../src/execution/engine/sessions/bridge/openAgentRuntimeSession.ts";
import type { ProviderAdapterV2Event } from "../../../../src/execution/engine/policy/runtime/providerRuntimeEvents.ts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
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
const appThread: OrchestrationV2AppThread = {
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

const testLayer = Layer.mergeAll(
  IdAllocator.layer,
  TestProviderHost.layer({
    cwd: process.cwd(),
    settings: DEFAULT_SERVER_SETTINGS,
    runBackgroundWork: false,
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

describe("AgentRuntimeBridge", () => {
  it.layer(testLayer)("bridges AgentRuntimeDriver directly into execution engine runtime", (it) => {
    it.effect(
      "translates session lifecycle, status_notice, tools, unknown usage (never 0), compact, and rollback",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const idAllocator = yield* IdAllocator.IdAllocatorV2;
            const eventQueue = yield* Queue.unbounded<AgentRuntimeEvent>();
            const responded: Array<unknown> = [];
            const startedTurns: Array<{ readonly turnId: string; readonly prompt: string }> = [];

            const fakeSession: AgentRuntimeSession = {
              sessionId: providerSessionId,
              nativeSessionId: Effect.succeed("/tmp/bridge-sess.jsonl"),
              events: Stream.fromQueue(eventQueue),
              startTurn: (input) =>
                Effect.sync(() => {
                  startedTurns.push({ turnId: input.turnId, prompt: input.prompt });
                  return {
                    turnId: input.turnId,
                    startedAt: DateTime.nowUnsafe(),
                    disposition: "started",
                    modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
                  };
                }),
              steer: () => Effect.succeed({ status: "queued" }),
              abort: () => Effect.void,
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
                modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
                runtimePolicy: {
                  cwd: process.cwd(),
                  runtimeMode: "full-access",
                  interactionMode: "default",
                },
              },
            });
            assert.isTrue(runtime.backgroundTasksEndWithProcess);

            const adapted: Array<ProviderAdapterV2Event> = [];
            const sawPreReq = yield* Deferred.make<void>();
            const sawTerminal = yield* Deferred.make<void>();
            yield* Stream.runForEach(runtime.events, (ev) =>
              Effect.sync(() => {
                adapted.push(ev);
                if (ev.type === "runtime_request.updated")
                  Deferred.doneUnsafe(sawPreReq, Exit.void);
                if (ev.type === "turn.terminal") Deferred.doneUnsafe(sawTerminal, Exit.void);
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
              ): e is Extract<
                ProviderAdapterV2Event,
                { readonly type: "runtime_request.updated" }
              > => e.type === "runtime_request.updated",
            )!;
            yield* runtime.respondToRuntimeRequest({
              requestId: preReq.runtimeRequest.id,
              decision: "accept",
            });
            assert.strictEqual(responded.length, 1);

            const ensured = yield* runtime.ensureThread({
              threadId,
              modelSelection: { instanceId, model: "anthropic/claude-sonnet-4-5" },
              runtimePolicy: {
                cwd: process.cwd(),
                runtimeMode: "full-access",
                interactionMode: "default",
              },
            });
            yield* runtime.startTurn({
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
            assert.strictEqual(startedTurns[0]?.prompt, "Run checks");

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
            for (const id of ["host-deny", "runtime-cancel", "runtime-expire", "host-cancel"]) {
              const requests = adapted.flatMap((ev) =>
                ev.type === "runtime_request.updated" &&
                ev.runtimeRequest.nativeRequestRef?.nativeId === id
                  ? [ev.runtimeRequest]
                  : [],
              );
              const pending = requests[0]!;
              const terminal = expectedSystemClosures.get(id);
              assert.deepEqual(
                requests.map((r) => r.status),
                terminal ? ["pending", terminal] : ["pending"],
              );
              const nodes = adapted.flatMap((ev) =>
                ev.type === "node.updated" && ev.node.id === pending.nodeId ? [ev.node.status] : [],
              );
              const items = adapted.flatMap((ev) =>
                ev.type === "turn_item.updated" && ev.turnItem.nodeId === pending.nodeId
                  ? [ev.turnItem.status]
                  : [],
              );
              assert.deepEqual(nodes, terminal ? ["waiting", "cancelled"] : ["waiting"]);
              assert.deepEqual(items, terminal ? ["waiting", "cancelled"] : ["waiting"]);
            }

            const turnUpd = adapted.find(
              (
                e,
              ): e is Extract<ProviderAdapterV2Event, { readonly type: "provider_turn.updated" }> =>
                e.type === "provider_turn.updated" && e.providerTurn.status === "completed",
            )!;
            assert.isUndefined(turnUpd.providerTurn.tokenUsage);
            assert.strictEqual(turnUpd.providerTurn.turnTokenUsage?.usageStatus, "partial");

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
  });
});
