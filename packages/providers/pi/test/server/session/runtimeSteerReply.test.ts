import { assert, describe, it } from "@effect/vitest";
import { BindingId, MessageId, RunId } from "@exodus/contracts/protocol/identity";
import type { AgentRuntimeEvent } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import { PiCompactionPromptQueue } from "../../../src/server/execution/promptLifecycle.ts";
import { PiSteerQueue } from "../../../src/server/execution/steerQueue.ts";
import { PiRpcError, type PiRpcRecord } from "../../../src/server/protocol/rpc.ts";
import {
  dispatchRpcEvent,
  type PendingPromptSend,
  type PiRuntimeSessionCtx,
} from "../../../src/server/session/runtimeEvents.ts";
import { createPiSessionOps } from "../../../src/server/session/runtimeOperations.ts";

const input = {
  turnId: "run-1",
  messageId: "message-1",
  mode: "steer",
  prompt: "Use the shorter wording",
} as const;

const setup = Effect.gen(function* () {
  const events = yield* Queue.unbounded<AgentRuntimeEvent>();
  const sent = yield* Deferred.make<PiRpcRecord>();
  const pendingPrompts: Array<PendingPromptSend> = [];
  const ctx = {
    openInput: { sessionId: "test-steer" },
    activeTurn: { turnId: input.turnId },
    host: { resolveAttachmentPath: () => null },
    fileSystem: {},
    pendingPrompts,
    promptSeq: 0,
    events,
    steerQueue: new PiSteerQueue(),
    compactionPrompts: new PiCompactionPromptQueue(),
    connection: {
      send: (record: PiRpcRecord) => Deferred.succeed(sent, record).pipe(Effect.asVoid),
    },
  } as unknown as PiRuntimeSessionCtx;
  const session = createPiSessionOps(ctx);
  const reply = (fields: PiRpcRecord) =>
    dispatchRpcEvent(ctx, { type: "response", command: "prompt", ...fields });
  return { ctx, events, session, sent, reply };
});

describe("regular-text steer admission", () => {
  it.effect(
    "keeps late receipts bound to the original turn without changing its successor's queue",
    () =>
      Effect.gen(function* () {
        for (const disposition of ["queued", "handled"] as const) {
          const { ctx, session, sent, events, reply } = yield* setup;
          const steer = yield* session.steer(input).pipe(Effect.forkChild);
          const { id } = yield* Deferred.await(sent);
          ctx.activeTurn = { ...ctx.activeTurn!, turnId: "next" };
          yield* reply({ id, success: true, data: { disposition } });
          assert.deepEqual(yield* Fiber.join(steer), { status: disposition });
          assert.include(yield* Queue.take(events), { turnId: input.turnId, status: disposition });
          assert.deepEqual(ctx.steerQueue.remaining(), []);
          assert.match((yield* Effect.flip(session.steer(input))).message, /no longer active/);
          assert.isEmpty(ctx.pendingPrompts);
        }
      }),
  );

  it.effect("waits through local send and unmatched replies for native queue admission", () =>
    Effect.gen(function* () {
      const { session, sent, events, reply } = yield* setup;
      const steer = yield* session.steer(input).pipe(Effect.forkChild);
      const { id } = yield* Deferred.await(sent);
      assert.isString(id);
      yield* reply({ success: true, data: { disposition: "queued" } });
      yield* reply({ id: "other-request", success: true, data: { disposition: "queued" } });
      assert.isUndefined(steer.pollUnsafe());
      assert.strictEqual(yield* Queue.size(events), 0);

      yield* reply({ id, success: true, data: { disposition: "queued" } });
      assert.deepStrictEqual(yield* Fiber.join(steer), { status: "queued" });
      assert.include(yield* Queue.take(events), {
        type: "steer.updated",
        status: "queued",
        messageId: input.messageId,
      });
    }),
  );

  it.effect("does not claim a started, handled, or malformed reply queued the steer", () =>
    Effect.gen(function* () {
      for (const disposition of ["started", "handled", undefined]) {
        const { session, sent, events, reply } = yield* setup;
        const steer = yield* session.steer(input).pipe(Effect.forkChild);
        const { id } = yield* Deferred.await(sent);
        yield* reply({ id, success: true, data: { disposition } });
        assert.deepStrictEqual(yield* Fiber.join(steer), {
          status: disposition === "handled" ? "handled" : "unknown",
        });
        if (disposition === "handled") {
          assert.include(yield* Queue.take(events), {
            status: "handled",
            messageId: input.messageId,
          });
        } else assert.strictEqual(yield* Queue.size(events), 0);
      }
    }),
  );

  it.effect("distinguishes an explicit rejection from an unacknowledged prompt", () =>
    Effect.gen(function* () {
      const rejected = yield* setup;
      const rejectedSteer = yield* Effect.flip(rejected.session.steer(input)).pipe(
        Effect.forkChild,
      );
      const { id } = yield* Deferred.await(rejected.sent);
      yield* rejected.reply({ id, success: false, error: "Input refused" });
      assert.match((yield* Fiber.join(rejectedSteer)).message, /Pi rejected the steer/);
      assert.strictEqual(yield* Queue.size(rejected.events), 0);

      const uncertain = yield* setup;
      const unacknowledged = yield* uncertain.session.steer(input).pipe(Effect.forkChild);
      const later = yield* Deferred.await(uncertain.sent);
      yield* TestClock.adjust("15 seconds");
      assert.deepStrictEqual(yield* Fiber.join(unacknowledged), { status: "unknown" });
      assert.strictEqual(yield* Queue.size(uncertain.events), 0);

      yield* uncertain.reply({ id: later.id, success: true, data: { disposition: "queued" } });
      assert.include(yield* Queue.take(uncertain.events), {
        status: "queued",
        messageId: input.messageId,
      });
    }),
  );

  it.effect("never interrupts an active prompt by steering a native compact command", () =>
    Effect.gen(function* () {
      const { session, sent, ctx } = yield* setup;
      const rejected = yield* Effect.flip(
        session.steer({ ...input, prompt: " /COMPACT keep notes" }),
      );
      assert.match(rejected.message, /separate turn/);
      assert.isFalse(yield* Deferred.isDone(sent));
      assert.strictEqual(ctx.activeTurn?.turnId, input.turnId);
    }),
  );

  it.effect("keeps command dispatch non-blocking and preserves send failure", () =>
    Effect.gen(function* () {
      const command = yield* setup;
      assert.deepStrictEqual(yield* command.session.steer({ ...input, prompt: "/choose" }), {
        status: "unknown",
      });
      assert.strictEqual(yield* Queue.size(command.events), 0);

      const failed = yield* setup;
      const session = createPiSessionOps({
        ...failed.ctx,
        connection: {
          ...failed.ctx.connection,
          send: () => Effect.fail(new PiRpcError({ operation: "write" })),
        },
      });
      assert.match((yield* Effect.flip(session.steer(input))).message, /Failed to send steer/);
      assert.strictEqual(failed.ctx.pendingPrompts.length, 0);
    }),
  );
});

const stoppingAtRegistration = Effect.fnUntraced(function* (prompt: string) {
  const { ctx } = yield* setup;
  const entered = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const sent: string[] = [];
  const finished: string[] = [];
  const clearing = yield* Deferred.make<PiRpcRecord>();
  const identity = {
    runId: RunId.make("run"),
    bindingId: BindingId.make("binding"),
    bindingGeneration: 1,
  };
  const runtime: PiRuntimeSessionCtx = {
    ...ctx,
    openInput: { ...ctx.openInput, executionIdentity: identity },
    activeTurn: null,
    idleMaintenance: null,
    permit: {
      runIdentity: identity,
      barrierEndpoint: "local-test",
      barrierToken: "test",
      armContext: () =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as("delivery"),
        ),
      finishContext: (id) =>
        Effect.sync(() => {
          finished.push(id);
        }),
    },
    connection: {
      ...ctx.connection,
      send: (record) =>
        Effect.suspend(() => {
          sent.push(String(record.type));
          if (record.type !== "clear_queue") return Effect.void;
          return Deferred.succeed(clearing, record).pipe(Effect.asVoid);
        }),
    },
  };
  const session = createPiSessionOps(runtime);
  const task = yield* session
    .startTurn({
      turnId: input.turnId,
      prompt,
      contextAssembly: {
        assemblyId: "assembly",
        stablePrefix: "prefix",
        currentRequest: prompt,
      },
    })
    .pipe(Effect.result, Effect.forkChild);
  yield* Deferred.await(entered);
  const aborting = yield* session
    .abort({ turnId: input.turnId, reason: "interrupt" })
    .pipe(Effect.forkChild);
  const clearRequest = yield* Deferred.await(clearing);

  const acknowledge = Effect.suspend(
    () =>
      runtime.steerQueue.acceptClearReply(
        {
          id: clearRequest.id,
          command: "clear_queue",
          success: true,
          data: { steering: [], followUp: [] },
        },
        () => runtime.pendingPrompts.length > 0,
      ) ?? Effect.die("missing clear request"),
  );
  const releaseStart = Effect.gen(function* () {
    yield* Deferred.succeed(release, undefined);
    const result = yield* Fiber.join(task);
    assert.strictEqual(result._tag, "Failure");
    assert.deepStrictEqual(finished, ["delivery"]);
    assert.isNull(runtime.activeTurn);
    assert.isEmpty(runtime.pendingPrompts);
  });
  return { runtime, session, aborting, acknowledge, releaseStart, sent };
});

describe("turn cancellation during startup", () => {
  it.effect("does not send a prompt or compact after Stop while registering run context", () =>
    Effect.gen(function* () {
      for (const prompt of ["hello", "/compact"]) {
        const { acknowledge, aborting, releaseStart, sent } = yield* stoppingAtRegistration(prompt);
        yield* acknowledge;
        const receipt = yield* Fiber.join(aborting);
        assert.strictEqual(receipt?.status, "cleared");
        yield* releaseStart;
        assert.deepStrictEqual(sent, ["clear_queue", "abort"]);
      }
    }),
  );

  it.effect(
    "does not send a late unscoped abort to a successor after waiting for clear_queue",
    () =>
      Effect.gen(function* () {
        const { runtime, session, acknowledge, aborting, releaseStart, sent } =
          yield* stoppingAtRegistration("first");
        yield* releaseStart;
        yield* session.startTurn({
          turnId: "next",
          prompt: "second",
          contextAssembly: {
            assemblyId: "second",
            stablePrefix: "prefix",
            currentRequest: "second",
          },
        });
        yield* acknowledge;
        const receipt = yield* Fiber.join(aborting);
        assert.strictEqual(receipt?.status, "unknown");
        assert.deepStrictEqual(sent, ["clear_queue", "prompt"]);
        yield* session.abort({ turnId: input.turnId, reason: "interrupt" });
        assert.strictEqual(runtime.activeTurn?.turnId, "next");
        assert.strictEqual(runtime.activeTurn?.abortRequested, false);
        assert.deepStrictEqual(sent, ["clear_queue", "prompt"]);
      }),
  );
});

describe("repeated Stop clear_queue on a live Pi session", () => {
  it.effect(
    "sends clear_queue and returns unread steers across 3 consecutive Stops without destroying the session",
    () =>
      Effect.gen(function* () {
        const events = yield* Queue.unbounded<AgentRuntimeEvent>();
        const sentRecords: Array<PiRpcRecord> = [];
        let pendingSend: Deferred.Deferred<PiRpcRecord> | undefined;
        let closed = false;
        const pendingPrompts: Array<PendingPromptSend> = [];
        const ctx = {
          openInput: { sessionId: "test-repeated-stop" },
          activeTurn: { turnId: "run-1", abortRequested: false },
          host: { resolveAttachmentPath: () => null },
          fileSystem: {},
          pendingPrompts,
          promptSeq: 0,
          events,
          steerQueue: new PiSteerQueue(),
          compactionPrompts: new PiCompactionPromptQueue(),
          connection: {
            send: (record: PiRpcRecord) =>
              Effect.suspend(() => {
                sentRecords.push(record);
                const waiter = pendingSend;
                pendingSend = undefined;
                return waiter ? Deferred.succeed(waiter, record).pipe(Effect.asVoid) : Effect.void;
              }),
            close: Effect.sync(() => {
              closed = true;
            }),
          },
        } as unknown as PiRuntimeSessionCtx;
        const session = createPiSessionOps(ctx);

        const nextSent = () =>
          Effect.gen(function* () {
            const d = yield* Deferred.make<PiRpcRecord>();
            pendingSend = d;
            return d;
          });

        const stops = [
          { turnId: "run-1", messageId: "steer-msg-1", prompt: "First unread steer" },
          { turnId: "run-2", messageId: "steer-msg-2", prompt: "Second unread steer" },
          { turnId: "run-3", messageId: "steer-msg-3", prompt: "Third unread steer" },
        ] as const;

        for (const step of stops) {
          ctx.activeTurn = {
            turnId: step.turnId,
            abortRequested: false,
          } as PiRuntimeSessionCtx["activeTurn"];

          const promptSent = yield* nextSent();
          const steerFiber = yield* session
            .steer({
              turnId: step.turnId,
              messageId: step.messageId,
              mode: "steer",
              prompt: step.prompt,
            })
            .pipe(Effect.forkChild);
          const promptRecord = yield* Deferred.await(promptSent);
          yield* dispatchRpcEvent(ctx, {
            type: "queue_update",
            steering: [step.prompt],
            followUp: [],
          });
          yield* dispatchRpcEvent(ctx, {
            type: "response",
            command: "prompt",
            id: promptRecord["id"],
            success: true,
            data: { disposition: "queued" },
          });
          assert.deepStrictEqual(yield* Fiber.join(steerFiber), { status: "queued" });

          const clearSent = yield* nextSent();
          const abortFiber = yield* session
            .abort({ turnId: step.turnId, reason: "interrupt" })
            .pipe(Effect.forkChild);
          const clearRecord = yield* Deferred.await(clearSent);
          assert.strictEqual(clearRecord["type"], "clear_queue");
          assert.isString(clearRecord["id"]);

          yield* dispatchRpcEvent(ctx, {
            type: "response",
            command: "clear_queue",
            id: clearRecord["id"],
            success: true,
            data: { steering: [step.prompt], followUp: [] },
          });
          const clearReceipt = yield* Fiber.join(abortFiber);
          assert.deepStrictEqual(clearReceipt, {
            status: "cleared",
            unreadMessageIds: [MessageId.make(step.messageId)],
          });
          assert.isFalse(closed);
        }

        const clearQueueCommands = sentRecords.filter((r) => r["type"] === "clear_queue");
        assert.strictEqual(clearQueueCommands.length, 3);
        assert.strictEqual(new Set(clearQueueCommands.map((r) => r["id"])).size, 3);
        assert.isFalse(closed);
      }),
  );

  it.effect(
    "resets clearing state after a clear_queue timeout so a subsequent Stop still sends clear_queue",
    () =>
      Effect.gen(function* () {
        const sent: Array<PiRpcRecord> = [];
        let replyWaiter: Deferred.Deferred<PiRpcRecord> | undefined;
        const steerQueue = new PiSteerQueue();
        const connection = {
          send: (record: PiRpcRecord) =>
            Effect.suspend(() => {
              sent.push(record);
              const waiter = replyWaiter;
              replyWaiter = undefined;
              return waiter ? Deferred.succeed(waiter, record).pipe(Effect.asVoid) : Effect.void;
            }),
        } as unknown as PiRuntimeSessionCtx["connection"];

        const timedOutFiber = yield* steerQueue.clear(connection, "stop-1").pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        assert.deepStrictEqual(yield* Fiber.join(timedOutFiber), { status: "unknown" });

        replyWaiter = yield* Deferred.make<PiRpcRecord>();
        const secondFiber = yield* steerQueue.clear(connection, "stop-2").pipe(Effect.forkChild);
        const secondRecord = yield* Deferred.await(replyWaiter);
        assert.strictEqual(secondRecord["type"], "clear_queue");
        yield* (
          steerQueue.acceptClearReply(
            {
              id: secondRecord["id"],
              command: "clear_queue",
              success: true,
              data: { steering: [], followUp: [] },
            },
            () => false,
          ) ?? Effect.die("expected active clear request")
        );
        assert.deepStrictEqual(yield* Fiber.join(secondFiber), {
          status: "cleared",
          unreadMessageIds: [],
        });
        assert.strictEqual(sent.filter((r) => r["type"] === "clear_queue").length, 2);
      }),
  );
});
