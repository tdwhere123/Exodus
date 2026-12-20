import { assert, it } from "@effect/vitest";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import {
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { makeBindingQueue } from "../../../src/execution/kernel/queue/queueProgress.ts";

const now = DateTime.makeUnsafe("2026-12-19T00:00:00.000Z");
const threadId = ThreadId.make("thread:kernel-queue");
const providerId = ProviderInstanceId.make("pi");

function queued(ordinal: number): OrchestrationV2Run {
  return {
    id: RunId.make(`run:${ordinal}`),
    userMessageId: MessageId.make(`message:${ordinal}`),
    rootNodeId: NodeId.make(`node:${ordinal}`),
    activeAttemptId: RunAttemptId.make(`attempt:${ordinal}`),
    providerThreadId: ProviderThreadId.make("provider-thread:queue"),
    threadId,
    ordinal,
    providerInstanceId: providerId,
    modelSelection: { instanceId: providerId, model: "fixture" },
    status: "queued",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

function harness(runs: ReadonlyArray<OrchestrationV2Run>) {
  // Only the projection fields consumed by queue policy are needed by this port test.
  let projection = {
    thread: { id: threadId, archivedAt: null, deletedAt: null, worktreePath: "/tmp" },
    runs,
    messages: runs.map((run) => ({ id: run.userMessageId })),
    nodes: runs.map((run) => ({ id: run.rootNodeId, checkpointScopeId: null })),
    attempts: runs.map((run) => ({ id: run.activeAttemptId })),
    providerThreads: [{ id: ProviderThreadId.make("provider-thread:queue") }],
    checkpointScopes: [],
    turnItems: [],
    providerSessions: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const started: Array<RunId> = [];
  const released: Array<RunId> = [];
  const requeued: Array<ReadonlyArray<RunId> | undefined> = [];
  let outcome: "started" | "blocked" | "failed" = "started";
  let enabled = true;
  const queue = makeBindingQueue({
    canStartQueuedRun: () => Effect.succeed(true),
    readProjection: () => Effect.sync(() => projection),
    isStaleWake: () => Effect.succeed(false),
    providerEnabled: () => Effect.sync(() => enabled),
    hold: (held) =>
      Effect.sync(() => {
        const ids = new Set(held.map((run) => run.id));
        projection = {
          ...projection,
          runs: projection.runs.map((run) => (ids.has(run.id) ? { ...run, queueHeld: true } : run)),
        };
      }),
    cancelStale: () => Effect.void,
    start: (_projection, run) =>
      Effect.sync(() => {
        started.push(run.id);
        const result = outcome;
        if (result !== "blocked") {
          projection = {
            ...projection,
            runs: projection.runs.map((entry) =>
              entry.id === run.id
                ? { ...entry, status: result === "failed" ? "failed" : "starting" }
                : entry,
            ),
          };
        }
        outcome = "started";
        return result;
      }),
    releaseUnattendedHolds: (_threadId, runId) =>
      Effect.sync(() => {
        released.push(runId);
      }),
    requeueUnreadSteers: (_threadId, runIds) =>
      Effect.sync(() => {
        requeued.push(runIds);
      }),
  });
  return {
    queue,
    started,
    released,
    requeued,
    setOutcome: (value: typeof outcome) => {
      outcome = value;
    },
    disableProvider: () => {
      enabled = false;
    },
    update: (value: Partial<OrchestrationV2ThreadProjection>) => {
      projection = { ...projection, ...value };
    },
  };
}

it.effect("continues from a failed queue claim without waiting for a terminal event", () =>
  Effect.gen(function* () {
    const first = queued(1);
    const second = queued(2);
    const h = harness([second, first]);
    h.setOutcome("failed");
    yield* h.queue.catchUpBeforeSend(threadId);
    assert.deepEqual(h.started, [first.id, second.id]);
  }),
);

it.effect("stops the drain when provider preparation is blocked", () =>
  Effect.gen(function* () {
    const h = harness([queued(1), queued(2)]);
    h.setOutcome("blocked");
    yield* h.queue.catchUpBeforeSend(threadId);
    assert.deepEqual(h.started, [RunId.make("run:1")]);
  }),
);

it.effect("keeps an unreadable queue head as a fence", () =>
  Effect.gen(function* () {
    const h = harness([queued(1), queued(2)]);
    h.update({ messages: [] });
    yield* h.queue.catchUpBeforeSend(threadId);
    assert.deepEqual(h.started, []);
  }),
);

it.effect("does not replace a replayed target after its start fails", () =>
  Effect.gen(function* () {
    const first = queued(1);
    const second = queued(2);
    const h = harness([first, second]);
    h.setOutcome("failed");
    yield* h.queue.startReleased(threadId, new Set([first.id, second.id]), true);
    assert.deepEqual(h.started, [first.id]);
  }),
);

it.effect("holds a disabled provider without attempting its queued start", () =>
  Effect.gen(function* () {
    const h = harness([queued(1), queued(2)]);
    h.disableProvider();
    yield* h.queue.catchUpBeforeSend(threadId);
    assert.deepEqual(h.started, []);
  }),
);

it.effect("applies the completion release policy on both terminal and pre-send advancement", () =>
  Effect.gen(function* () {
    const completed = { ...queued(1), status: "completed", completedAt: now } as const;
    const terminal = harness([completed, queued(2)]);
    const send = harness([completed, queued(2)]);
    yield* terminal.queue.advanceAfterTerminal(threadId, completed);
    yield* send.queue.catchUpBeforeSend(threadId);
    assert.deepEqual(terminal.released, [completed.id]);
    assert.deepEqual(send.released, terminal.released);
    assert.deepEqual(send.started, terminal.started);
  }),
);

it.effect("does not bypass missing claim records to start a successor", () =>
  Effect.gen(function* () {
    const h = harness([queued(1), queued(2)]);
    h.update({ nodes: [] });
    yield* h.queue.catchUpBeforeSend(threadId);
    assert.deepEqual(h.started, []);
  }),
);

it.effect("leaves a paused queue untouched", () =>
  Effect.gen(function* () {
    const h = harness([queued(1), queued(2)]);
    h.update({
      thread: {
        id: threadId,
        archivedAt: null,
        deletedAt: null,
        queuePause: { hold: { runId: RunId.make("run:stopped") } },
      } as OrchestrationV2ThreadProjection["thread"],
    });
    yield* h.queue.catchUpBeforeSend(threadId);
    assert.deepEqual(h.started, []);
  }),
);
