import { ProjectionStoreV2 } from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  TurnItemId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2Run } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { PiProviderCapabilitiesV2 } from "../../../testkit/execution/testProviderCapabilities.ts";
import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import * as ProviderRuntimeRecoveryService from "../../../../src/execution/engine/reactions/ProviderRuntimeRecoveryService.ts";
import * as ThreadCommandExecutor from "../../../../src/execution/engine/commit/ThreadCommandExecutor.ts";
import {
  alternateInstanceId,
  driver,
  layerTest,
  modelSelection,
  seedProject,
} from "../runtimeLayer.testkit.ts";
import { ThreadManagementService } from "../../../../src/execution/engine/threads/ThreadManagementService.ts";

// Observe the committed transition; never use fixture code to advance the queue.
const waitForQueuedRunStart = Effect.fn("QueueLifecycleTest.waitForQueuedRunStart")(function* (
  threadId: ThreadId,
  runId: RunId,
  afterSequence: number,
) {
  const events = yield* EventSink.EventSinkV2;
  yield* events.stream({ threadId, afterSequence, eventType: "run.updated" }).pipe(
    Stream.filter(
      ({ event }) =>
        event.type === "run.updated" &&
        event.payload.id === runId &&
        event.payload.status === "starting",
    ),
    Stream.runHead,
  );
});

it.layer(layerTest)("OrchestrationV2LayerLive lifecycle - run queue", (it) => {
  it.effect.each([false, true])(
    "promotes only one queued run after each terminal run (notification: %s)",
    (automatic) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(`runtime-layer-serialized-queue-thread-${automatic}`);

        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-serialized-queue-create-${automatic}`),
          threadId,
          projectId: ProjectId.make(`runtime-layer-serialized-queue-project-${automatic}`),
          title: "Serialized queue",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-serialized-queue-active-${automatic}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-serialized-queue-active-${automatic}`),
          text: "Active",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: automatic ? "agent" : "user",
          creationSource: automatic ? "provider" : "web",
          ...(automatic
            ? {
                notification: {
                  source: { kind: "monitor" as const },
                  outcome: "updated" as const,
                  summary: "Monitor updated",
                  detail: "Build is green",
                },
              }
            : {}),
          commandId: CommandId.make(`runtime-layer-serialized-queue-first-${automatic}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-serialized-queue-first-${automatic}`),
          text: "First queued",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-serialized-queue-second-${automatic}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-serialized-queue-second-${automatic}`),
          text: "Second queued",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });

        const before = yield* projectionReads.getThreadProjection(threadId);
        const activeRun = before.runs.find((run) => run.status === "starting");
        const queuedRuns = before.runs
          .filter((run) => run.status === "queued")
          .toSorted((left, right) => left.ordinal - right.ordinal);
        const firstQueuedRun = queuedRuns[0];
        const secondQueuedRun = queuedRuns[1];
        assert.isDefined(activeRun);
        assert.isDefined(firstQueuedRun);
        assert.isDefined(secondQueuedRun);
        assert.isFalse(
          before.turnItems.some(
            (item) =>
              item.type === "user_message" &&
              (item.messageId === firstQueuedRun.userMessageId ||
                item.messageId === secondQueuedRun.userMessageId),
          ),
          "queued messages must not exist as turn items before dispatch",
        );

        const promotedRunIds = yield* Queue.unbounded<RunId>();
        const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({
          threadId: threadId,
        });
        yield* eventSink.stream({ threadId, afterSequence }).pipe(
          Stream.runForEach((stored) =>
            stored.event.type === "run.updated" && stored.event.payload.status === "starting"
              ? Queue.offer(promotedRunIds, stored.event.payload.id)
              : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Effect.yieldNow;

        const activeCompletedAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`runtime-layer-serialized-queue-active-completed-${automatic}`),
              type: "run.updated",
              threadId,
              runId: activeRun.id,
              ...(activeRun.rootNodeId === null ? {} : { nodeId: activeRun.rootNodeId }),
              providerInstanceId: activeRun.providerInstanceId,
              occurredAt: activeCompletedAt,
              payload: {
                ...activeRun,
                status: "completed",
                completedAt: activeCompletedAt,
              },
            },
          ],
        });

        assert.equal(yield* Queue.take(promotedRunIds), firstQueuedRun.id);
        const afterFirstPromotion = yield* projectionReads.getThreadProjection(threadId);
        assert.equal(
          afterFirstPromotion.runs.find((run) => run.id === firstQueuedRun.id)?.status,
          "starting",
        );
        assert.equal(
          afterFirstPromotion.runs.find((run) => run.id === secondQueuedRun.id)?.status,
          "queued",
        );
        const promotedMessageItem = afterFirstPromotion.turnItems.find(
          (item) =>
            item.runId === firstQueuedRun.id &&
            (item.type === "user_message" || item.type === "notification"),
        );
        assert.isDefined(promotedMessageItem);
        if (automatic) {
          assert.equal(promotedMessageItem.type, "notification");
          assert.equal(
            afterFirstPromotion.messages.find(
              (message) => message.id === firstQueuedRun.userMessageId,
            )?.text,
            "First queued",
          );
          assert.equal(
            afterFirstPromotion.messages.find(
              (message) => message.id === firstQueuedRun.userMessageId,
            )?.notification?.summary,
            "Monitor updated",
          );
          assert.isFalse(
            afterFirstPromotion.turnItems.some(
              (item) =>
                item.type === "user_message" && item.messageId === firstQueuedRun.userMessageId,
            ),
          );
        } else {
          assert.equal(promotedMessageItem.type, "user_message");
        }
        assert.isTrue(
          promotedMessageItem.startedAt !== null &&
            DateTime.toEpochMillis(promotedMessageItem.startedAt) >=
              DateTime.toEpochMillis(activeCompletedAt),
        );

        const promotedFirst = afterFirstPromotion.runs.find((run) => run.id === firstQueuedRun.id);
        assert.isDefined(promotedFirst);
        const firstCompletedAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`runtime-layer-serialized-queue-first-completed-${automatic}`),
              type: "run.updated",
              threadId,
              runId: promotedFirst.id,
              ...(promotedFirst.rootNodeId === null ? {} : { nodeId: promotedFirst.rootNodeId }),
              providerInstanceId: promotedFirst.providerInstanceId,
              occurredAt: firstCompletedAt,
              payload: {
                ...promotedFirst,
                status: "completed",
                completedAt: firstCompletedAt,
              },
            },
          ],
        });

        assert.equal(yield* Queue.take(promotedRunIds), secondQueuedRun.id);
        const afterSecondPromotion = yield* projectionReads.getThreadProjection(threadId);
        assert.equal(
          afterSecondPromotion.runs.find((run) => run.id === firstQueuedRun.id)?.status,
          "completed",
        );
        assert.equal(
          afterSecondPromotion.runs.find((run) => run.id === secondQueuedRun.id)?.status,
          "starting",
        );
      }),
  );

  it.effect.each(["usage_limit", "provider_error"] as const)(
    "handles a queued message after a %s failure",
    (failureClass) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ProjectionStoreV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(`runtime-layer-failed-queue-${failureClass}`);

        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          title: "Failed queue",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        for (const index of [0, 1]) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${threadId}:message:${index}`),
            threadId,
            messageId: MessageId.make(`${threadId}:message:${index}`),
            text: index === 0 ? "Active" : "Queued",
            attachments: [],
            modelSelection,
            dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
          });
        }

        const before = yield* projectionReads.getThreadProjection(threadId);
        const activeRun = before.runs.find((run) => run.status === "starting");
        const queuedRun = before.runs.find((run) => run.status === "queued");
        assert.isDefined(activeRun);
        assert.isDefined(queuedRun);
        assert.isNotNull(activeRun.rootNodeId);

        const promotedRunIds = yield* Queue.unbounded<RunId>();
        const heldRunIds = yield* Queue.unbounded<RunId>();
        const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({
          threadId: threadId,
        });
        yield* eventSink.stream({ threadId, afterSequence }).pipe(
          Stream.runForEach((stored) =>
            stored.event.type !== "run.updated"
              ? Effect.void
              : stored.event.payload.status === "starting"
                ? Queue.offer(promotedRunIds, stored.event.payload.id)
                : stored.event.payload.queueHeld === true
                  ? Queue.offer(heldRunIds, stored.event.payload.id)
                  : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Effect.yieldNow;

        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:error`),
              type: "turn-item.updated",
              threadId,
              runId: activeRun.id,
              nodeId: activeRun.rootNodeId,
              providerInstanceId: activeRun.providerInstanceId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`${threadId}:error`),
                type: "error",
                threadId,
                runId: activeRun.id,
                nodeId: activeRun.rootNodeId,
                providerThreadId: activeRun.providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 2,
                status: "failed",
                title: "Provider failure",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                failure: {
                  class: failureClass,
                  message: "Provider failed.",
                  code: "provider_failed",
                  retryable: null,
                  ...(failureClass === "usage_limit"
                    ? { resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })) }
                    : {}),
                },
              },
            },
            {
              id: EventId.make(`${threadId}:failed`),
              type: "run.updated",
              threadId,
              runId: activeRun.id,
              nodeId: activeRun.rootNodeId,
              providerInstanceId: activeRun.providerInstanceId,
              occurredAt: now,
              payload: { ...activeRun, status: "failed", completedAt: now },
            },
          ],
        });

        if (failureClass === "provider_error") {
          assert.equal(yield* Queue.take(heldRunIds), queuedRun.id);
          const held = yield* projectionReads.getThreadProjection(threadId);
          assert.equal(held.runs.find((run) => run.id === queuedRun.id)?.status, "queued");
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make(`${threadId}:resume`),
            threadId,
          });
          assert.equal(yield* Queue.take(promotedRunIds), queuedRun.id);
          return;
        }
        yield* TestClock.adjust("0 millis");
        const after = yield* projectionReads.getThreadProjection(threadId);
        assert.equal(after.runs.find((run) => run.id === queuedRun.id)?.status, "queued");
        assert.isFalse(after.turnItems.some((item) => item.runId === queuedRun.id));
        const shell = (yield* projectionReads.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        );
        assert.equal(shell?.latestRunId, activeRun.id);
        assert.equal(shell?.status, "failed");
        assert.equal(shell?.lastErrorClass, "usage_limit");
      }),
  );

  // A thread fed by agent messages, with helpers to end its runs as a provider would.
  const queueTestThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Dispatcher",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      const send = (key: string, createdBy: "user" | "agent", start: boolean) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy,
          creationSource: createdBy === "user" ? "web" : "server",
          commandId: CommandId.make(`${threadId}:message:${key}`),
          threadId,
          messageId: MessageId.make(`${threadId}:message:${key}`),
          text: key,
          attachments: [],
          modelSelection,
          dispatchMode: { type: start ? "start_immediately" : "queue_after_active" },
        });
      const runFor = (key: string) =>
        Effect.map(projectionReads.getThreadProjection(threadId), ({ runs }) => {
          const run = runs.find(
            (candidate) => candidate.userMessageId === MessageId.make(`${threadId}:message:${key}`),
          );
          assert.isDefined(run);
          return run;
        });
      const startedRunIds = yield* Queue.unbounded<RunId>();
      // Run updates in commit order; the run-update listener handles them in this order too.
      const runUpdates: Array<OrchestrationV2Run> = [];
      yield* eventSink
        .stream({
          threadId,
          afterSequence: yield* (yield* EventSink.EventSinkV2).latestSequence({
            threadId: threadId,
          }),
        })
        .pipe(
          Stream.runForEach((stored) => {
            if (stored.event.type !== "run.updated") return Effect.void;
            runUpdates.push(stored.event.payload);
            return stored.event.payload.status === "starting"
              ? Queue.offer(startedRunIds, stored.event.payload.id)
              : Effect.void;
          }),
          Effect.forkScoped,
        );
      yield* Effect.yieldNow;
      const releasedAfter = (key: string, completedKey: string) =>
        Effect.gen(function* () {
          const [run, completed] = [yield* runFor(key), yield* runFor(completedKey)];
          const released = runUpdates.findIndex(
            (update) => update.id === run.id && update.queueHeld === false,
          );
          const completion = runUpdates.findIndex(
            (update) => update.id === completed.id && update.status === "completed",
          );
          assert.isAbove(released, completion, `${key} was released before ${completedKey} ended`);
        });
      const end = (
        key: string,
        status: "completed" | "failed",
        revision = "",
        patch: Partial<OrchestrationV2Run> = {},
      ) =>
        Effect.gen(function* () {
          const run = yield* runFor(key);
          assert.isNotNull(run.rootNodeId);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              ...(status === "failed"
                ? [
                    {
                      id: EventId.make(`${threadId}:${key}:error`),
                      type: "turn-item.updated" as const,
                      threadId,
                      runId: run.id,
                      nodeId: run.rootNodeId,
                      providerInstanceId: run.providerInstanceId,
                      occurredAt: now,
                      payload: {
                        id: TurnItemId.make(`${threadId}:${key}:error`),
                        type: "error" as const,
                        threadId,
                        runId: run.id,
                        nodeId: run.rootNodeId,
                        providerThreadId: run.providerThreadId,
                        providerTurnId: null,
                        nativeItemRef: null,
                        parentItemId: null,
                        ordinal: 2,
                        status: "failed" as const,
                        title: "Provider failure",
                        startedAt: now,
                        completedAt: now,
                        updatedAt: now,
                        failure: {
                          class: "provider_error" as const,
                          message: "Provider failed.",
                          code: "provider_failed",
                          retryable: null,
                        },
                      },
                    },
                  ]
                : []),
              {
                id: EventId.make(`${threadId}:${key}:${status}${revision}`),
                type: "run.updated",
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId,
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: { ...run, status, startedAt: now, completedAt: now, ...patch },
              },
            ],
          });
        });

      // The run-update listener places failure holds after the terminal event commits.
      const awaitHeld = (key: string) =>
        Effect.gen(function* () {
          const run = yield* runFor(key);
          yield* eventSink.stream({ threadId, afterSequence: 0, eventType: "run.updated" }).pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "run.updated" &&
                stored.event.payload.id === run.id &&
                stored.event.payload.queueHeld === true,
            ),
            Stream.runHead,
          );
        });
      return { send, runFor, end, startedRunIds, releasedAfter, awaitHeld };
    });

  it.effect("releases held agent messages once a later run completes, not the user's", () =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-layer-failed-queue-agent-messages");
      const { send, runFor, end, startedRunIds, releasedAfter, awaitHeld } =
        yield* queueTestThread(threadId);
      yield* send("earlier", "agent", true);
      yield* end("earlier", "completed");
      yield* send("active", "agent", true);
      yield* send("issue", "agent", false);
      yield* send("user", "user", false);
      yield* end("active", "failed");
      yield* awaitHeld("issue");
      assert.isTrue((yield* runFor("issue")).queueHeld);
      // Delivery bookkeeping rewrites an older completed run; the thread has not moved on.
      yield* end("earlier", "completed", ":bookkeeping");
      // A scheduled tick finds the thread idle and starts past the held queue.
      yield* send("tick", "agent", true);
      assert.equal((yield* runFor("tick")).status, "starting");
      yield* end("tick", "completed");
      assert.equal(yield* Queue.take(startedRunIds), (yield* runFor("issue")).id);
      yield* releasedAfter("issue", "tick");
      const user = yield* runFor("user");
      assert.equal(user.status, "queued");
      assert.isTrue(user.queueHeld);

      // A run that finishes despite a stop request does not release what the stop held.
      yield* send("after-stop", "agent", false);
      assert.isTrue((yield* runFor("after-stop")).queueHeld);
      const issue = yield* runFor("issue");
      assert.isNotNull(issue.rootNodeId);
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:issue:interrupt-request`),
            type: "turn-item.updated",
            threadId,
            runId: issue.id,
            nodeId: issue.rootNodeId,
            providerInstanceId: issue.providerInstanceId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`${threadId}:issue:interrupt-request`),
              type: "run_interrupt_request",
              threadId,
              runId: issue.id,
              nodeId: issue.rootNodeId,
              providerThreadId: issue.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "completed",
              title: "Interrupt requested",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              message: "Stopped by user",
            },
          },
        ],
      });
      yield* end("issue", "completed");
      // The next completed run releases it, which also shows the listener handled the stopped one.
      yield* send("probe", "agent", true);
      assert.equal((yield* runFor("probe")).status, "starting");
      yield* end("probe", "completed");
      assert.equal(yield* Queue.take(startedRunIds), (yield* runFor("after-stop")).id);
      yield* releasedAfter("after-stop", "probe");
    }),
  );

  it.effect("keeps held agent messages while the thread's worktree setup is unresolved", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const eventSink = yield* EventSink.EventSinkV2;
      const dispatcherId = ThreadId.make("runtime-layer-held-queue-worktree");
      const dispatcher = yield* queueTestThread(dispatcherId);
      const witness = yield* queueTestThread(ThreadId.make("runtime-layer-held-queue-witness"));
      yield* dispatcher.send("setup", "agent", true);
      yield* dispatcher.send("issue", "agent", false);
      yield* dispatcher.end("setup", "failed", "", {
        workspacePreparation: { type: "worktree", baseRef: "main" },
        startedAt: null,
      });
      yield* dispatcher.awaitHeld("issue");
      assert.isTrue((yield* dispatcher.runFor("issue")).queueHeld);
      yield* dispatcher.send("tick", "agent", true);
      assert.equal((yield* dispatcher.runFor("tick")).status, "starting");
      yield* witness.send("active", "agent", true);
      yield* witness.send("queued", "agent", false);
      // The failed setup never produced the thread's worktree.
      const { thread } = yield* projectionReads.getThreadProjection(dispatcherId);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${dispatcherId}:worktree-missing`),
            type: "thread.metadata-updated",
            threadId: dispatcherId,
            occurredAt: yield* DateTime.now,
            payload: { ...thread, worktreePath: null },
          },
        ],
      });
      yield* dispatcher.end("tick", "completed");
      // One listener handles every thread's completions in order, so the witness starting
      // means the tick's completion was handled too.
      yield* witness.end("active", "completed");
      assert.equal(yield* Queue.take(witness.startedRunIds), (yield* witness.runFor("queued")).id);
      assert.isTrue((yield* dispatcher.runFor("issue")).queueHeld);
      const resume = yield* orchestrator
        .dispatch({
          type: "queue.resume",
          commandId: CommandId.make(`${dispatcherId}:resume`),
          threadId: dispatcherId,
        })
        .pipe(Effect.flip);
      assert.include(String(resume.cause), "Retry worktree setup");
      assert.isTrue((yield* dispatcher.runFor("issue")).queueHeld);
    }),
  );

  it.effect.each(["a new message", "the held queue"] as const)(
    "starts %s in the project checkout after a failed turn whose worktree was set up",
    (next) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const threadId = ThreadId.make(`runtime-layer-worktree-left-for-checkout:${next}`);
        const checkoutRoot = `${process.cwd()}/src`;
        yield* seedProject({
          projectId: ProjectId.make(`${threadId}:project`),
          title: "Checkout",
          workspaceRoot: checkoutRoot,
          defaultModelSelection: null,
          createdAt: "2026-01-01T00:00:00.000Z",
        });
        const { send, runFor, end, awaitHeld } = yield* queueTestThread(threadId);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:message:first`),
          threadId,
          messageId: MessageId.make(`${threadId}:message:first`),
          text: "first",
          attachments: [],
          modelSelection,
          dispatchMode: {
            type: "defer_start",
            workspaceStrategy: { type: "worktree", baseRef: "main" },
          },
        });
        const first = yield* runFor("first");
        yield* orchestrator.dispatch({
          type: "prepared-run.release",
          commandId: CommandId.make(`${threadId}:release`),
          threadId,
          runId: first.id,
        });
        yield* send("queued", "user", false);
        yield* end("first", "failed");
        yield* awaitHeld("queued");
        // The user switches the thread to the project checkout.
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`${threadId}:checkout`),
          threadId,
          worktreePath: null,
        });
        if (next === "a new message") {
          yield* send("second", "user", true);
          assert.equal((yield* runFor("second")).status, "starting");
          return;
        }
        yield* orchestrator.dispatch({
          type: "queue.resume",
          commandId: CommandId.make(`${threadId}:resume`),
          threadId,
        });
        const queued = yield* runFor("queued");
        assert.equal(queued.status, "starting");
        const projection = yield* projectionReads.getThreadProjection(threadId);
        const rootNode = projection.nodes.find((node) => node.id === queued.rootNodeId);
        assert.equal(
          projection.checkpointScopes.find((scope) => scope.id === rootNode?.checkpointScopeId)
            ?.cwd,
          checkoutRoot,
        );
      }),
  );

  it.effect("keeps queued user selections and pauses only the limited provider", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-layer-queue-provider-limit");
      const queuedSelection = {
        instanceId: alternateInstanceId,
        model: "gpt-5.5",
        options: [{ id: "reasoningEffort", value: "high" }],
      };
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        createdBy: "user",
        creationSource: "web",
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Limited queue",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      const selections = [modelSelection, modelSelection, queuedSelection];
      for (const [index, selection] of selections.entries()) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:${index}`),
          threadId,
          messageId: MessageId.make(`${threadId}:${index}`),
          text: `Prompt ${index}`,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          modelSelection: selection,
          dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
        });
      }
      const [active, limited, available] = (yield* projectionReads.getThreadProjection(threadId))
        .runs;
      assert.isDefined(active);
      assert.isDefined(limited);
      assert.isDefined(available);
      const now = yield* DateTime.now;
      const afterSequence = yield* eventSink.latestSequence({ threadId });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:error`),
            type: "turn-item.updated",
            threadId,
            runId: active.id,
            nodeId: active.rootNodeId!,
            providerInstanceId: active.providerInstanceId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`${threadId}:error`),
              type: "error",
              threadId,
              runId: active.id,
              nodeId: active.rootNodeId!,
              providerThreadId: active.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Usage limit",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "usage_limit",
                message: "Usage limit reached",
                code: "usage_limit",
                retryable: null,
              },
            },
          },
          {
            id: EventId.make(`${threadId}:failed`),
            type: "run.updated",
            threadId,
            runId: active.id,
            providerInstanceId: active.providerInstanceId,
            occurredAt: now,
            payload: { ...active, status: "failed", completedAt: now },
          },
          {
            id: EventId.make(`${threadId}:other-session`),
            type: "provider-session.attached",
            threadId,
            providerInstanceId: alternateInstanceId,
            occurredAt: now,
            payload: {
              id: ProviderSessionId.make(`${threadId}:other-session`),
              driver,
              providerInstanceId: alternateInstanceId,
              status: "error",
              cwd: process.cwd(),
              model: queuedSelection.model,
              capabilities: PiProviderCapabilitiesV2,
              createdAt: now,
              updatedAt: now,
              lastError: "Unrelated session error on the other provider",
            },
          },
        ],
      });
      yield* waitForQueuedRunStart(threadId, available.id, afterSequence);
      const after = yield* projectionReads.getThreadProjection(threadId);
      const blocked = after.runs.find((run) => run.id === limited.id);
      const started = after.runs.find((run) => run.id === available.id);
      assert.equal(blocked?.status, "queued");
      assert.deepEqual(blocked?.modelSelection, modelSelection);
      assert.equal(started?.status, "starting");
      assert.deepEqual(started?.modelSelection, queuedSelection);
      assert.deepEqual(after.thread.modelSelection, queuedSelection);
    }),
  );

  it.effect.each(["the first ordinary send arrives after reset", "the user resumes"] as const)(
    "holds a limited provider's queue through another provider's turn until %s",
    (release) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(`runtime-layer-queue-limit-switch-${release}`);
        const switchedSelection = { instanceId: alternateInstanceId, model: "gpt-5.5" };
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          createdBy: "user",
          creationSource: "web",
          projectId: ProjectId.make(`${threadId}:project`),
          title: "Limit switch",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        const send = (
          name: string,
          selection: typeof modelSelection | typeof switchedSelection,
          type: "start_immediately" | "queue_after_active",
        ) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`${threadId}:${name}`),
            threadId,
            messageId: MessageId.make(`${threadId}:${name}`),
            text: name,
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            modelSelection: selection,
            dispatchMode: { type },
          });
        yield* send("limited", modelSelection, "start_immediately");
        yield* send("queued", modelSelection, "queue_after_active");
        const [limited, queued] = (yield* projectionReads.getThreadProjection(threadId)).runs;
        assert.isDefined(limited);
        assert.isDefined(queued);
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:error`),
              type: "turn-item.updated",
              threadId,
              runId: limited.id,
              nodeId: limited.rootNodeId!,
              providerInstanceId: limited.providerInstanceId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`${threadId}:error`),
                type: "error",
                threadId,
                runId: limited.id,
                nodeId: limited.rootNodeId!,
                providerThreadId: limited.providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 2,
                status: "failed",
                title: "Usage limit",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                failure: {
                  class: "usage_limit",
                  message: "Usage limit reached",
                  code: "usage_limit",
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
                },
              },
            },
            {
              id: EventId.make(`${threadId}:failed`),
              type: "run.updated",
              threadId,
              runId: limited.id,
              providerInstanceId: limited.providerInstanceId,
              occurredAt: now,
              payload: { ...limited, status: "failed", completedAt: now },
            },
          ],
        });

        // A message on another provider starts ahead of the held queue and
        // completes there.
        yield* send("switch", switchedSelection, "start_immediately");
        const switched = (yield* projectionReads.getThreadProjection(threadId)).runs.find(
          (run) => run.userMessageId === MessageId.make(`${threadId}:switch`),
        );
        assert.equal(switched?.status, "starting");
        const stillLimited = (yield* projectionReads.getThreadProjection(threadId)).runs.find(
          (run) => run.id === queued.id,
        );
        assert.equal(stillLimited?.status, "queued");
        assert.notEqual(stillLimited?.queueHeld, true);
        assert.deepEqual(stillLimited?.modelSelection, queued.modelSelection);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:switch:completed`),
              type: "run.updated",
              threadId,
              runId: switched!.id,
              providerInstanceId: switched!.providerInstanceId,
              occurredAt: now,
              payload: { ...switched!, status: "completed", completedAt: now },
            },
          ],
        });

        yield* TestClock.adjust("0 millis");
        const held = yield* projectionReads.getThreadProjection(threadId);
        assert.equal(held.runs.find((run) => run.id === queued.id)?.status, "queued");

        if (release === "the first ordinary send arrives after reset") {
          yield* TestClock.adjust("61 minutes");
          // The first ordinary send after reset must honour the previously queued turn.
          yield* send("after-reset", switchedSelection, "queue_after_active");
        } else {
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make(`${threadId}:resume`),
            threadId,
          });
        }
        const reset = yield* projectionReads.getThreadProjection(threadId);
        const resumed = reset.runs.find((run) => run.id === queued.id);
        assert.equal(resumed?.status, "starting");
        assert.deepEqual(resumed?.modelSelection, modelSelection);
        if (release === "the first ordinary send arrives after reset") {
          const following = reset.runs.find(
            (run) => run.userMessageId === MessageId.make(`${threadId}:after-reset`),
          );
          assert.equal(following?.status, "queued");
        }
      }),
  );

  it.effect.each([
    ["server", modelSelection],
    ["provider", modelSelection],
  ] as const)(
    "delivers a queued monitor update from %s after conversation selection %j",
    ([creationSource, currentSelection]) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(
          `runtime-layer-queue-current-conversation-${creationSource}-${currentSelection.instanceId}`,
        );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          createdBy: "user",
          creationSource: "web",
          title: "Current conversation",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        for (const type of ["start_immediately", "queue_after_active"] as const) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`${threadId}:${type}`),
            messageId: MessageId.make(`${threadId}:${type}`),
            threadId,
            text: type,
            attachments: [],
            createdBy: "agent",
            creationSource,
            dispatchMode: { type },
            ...(type === "queue_after_active"
              ? {
                  notification: {
                    source: { kind: "monitor" as const },
                    outcome: "updated" as const,
                    summary: "PR update",
                  },
                }
              : {}),
          });
        }
        const before = yield* projectionReads.getThreadProjection(threadId);
        const [active, queued] = before.runs;
        assert.isDefined(active);
        assert.isDefined(queued);
        const now = yield* DateTime.now;
        const current = {
          ...before.providerThreads[0]!,
          id: ProviderThreadId.make(`${threadId}:current`),
          updatedAt: now,
        };
        yield* orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`${threadId}:select-current`),
          threadId,
          modelSelection: currentSelection,
        });
        const afterSequence = yield* eventSink.latestSequence({ threadId });
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:completed`),
              type: "run.updated",
              threadId,
              runId: active.id,
              occurredAt: now,
              payload: { ...active, status: "completed", completedAt: now },
            },
            {
              id: EventId.make(`${threadId}:conversation`),
              type: "provider-thread.updated",
              threadId,
              occurredAt: now,
              payload: current,
            },
          ],
        });
        const expectedThreadId =
          creationSource === "provider" ? queued.providerThreadId : current.id;
        yield* waitForQueuedRunStart(threadId, queued.id, afterSequence);
        const after = yield* projectionReads.getThreadProjection(threadId);
        const delivered = after.runs.find((run) => run.id === queued.id)!;
        assert.equal(delivered.status, "starting");
        assert.deepEqual(delivered.modelSelection, modelSelection);
        assert.equal(delivered.providerInstanceId, modelSelection.instanceId);
        assert.equal(
          after.attempts.find((attempt) => attempt.id === delivered.activeAttemptId)
            ?.providerInstanceId,
          modelSelection.instanceId,
        );
        assert.equal(delivered.providerThreadId, expectedThreadId);
        assert.equal(after.thread.activeProviderThreadId, expectedThreadId);
        assert.equal(
          after.attempts.find((attempt) => attempt.id === delivered.activeAttemptId)
            ?.providerThreadId,
          expectedThreadId,
        );
        const root = after.nodes.find((node) => node.id === delivered.rootNodeId)!;
        assert.equal(root.providerThreadId, expectedThreadId);
        assert.equal(
          after.checkpointScopes.find((scope) => scope.id === root.checkpointScopeId)
            ?.providerThreadId,
          expectedThreadId,
        );
      }),
  );

  it.effect.each([
    { ...modelSelection, model: "gpt-5.5", options: [{ id: "reasoningEffort", value: "high" }] },
  ])(
    "keeps a delegated completion's admitted selection after the picker changes: %j",
    (newerSelection) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(
          `runtime-layer-queued-delegated-completion-selection-${newerSelection.instanceId}`,
        );
        const taskId = NodeId.make(`${threadId}:task`);
        const completionMessageId = MessageId.make(`${threadId}:completion`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          createdBy: "user",
          creationSource: "web",
          title: "Delegated completion selection",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:active`),
          threadId,
          messageId: MessageId.make(`${threadId}:active`),
          text: "Delegate a task",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const active = (yield* projectionReads.getThreadProjection(threadId)).runs[0]!;
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:cohort`),
              type: "run.updated",
              threadId,
              runId: active.id,
              occurredAt: now,
              payload: {
                ...active,
                delegatedCompletion: {
                  disposition: "open",
                  nextGeneration: 2,
                  delivery: { messageId: completionMessageId, generation: 1, taskIds: [taskId] },
                },
              },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:completion`),
          threadId,
          messageId: completionMessageId,
          text: "Delegated task finished",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
          delegatedCompletion: { parentRunId: active.id, generation: 1, taskIds: [taskId] },
        });
        yield* orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`${threadId}:select-newer`),
          threadId,
          modelSelection: newerSelection,
        });
        const waiting = yield* projectionReads.getThreadProjection(threadId);
        const completionRun = waiting.runs.find((run) => run.userMessageId === completionMessageId);
        assert.isDefined(completionRun);
        const afterSequence = yield* eventSink.latestSequence({ threadId });
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:completed`),
              type: "run.updated",
              threadId,
              runId: active.id,
              occurredAt: now,
              payload: {
                ...waiting.runs.find((run) => run.id === active.id)!,
                status: "completed",
                completedAt: now,
              },
            },
          ],
        });
        yield* waitForQueuedRunStart(threadId, completionRun.id, afterSequence);
        const after = yield* projectionReads.getThreadProjection(threadId);
        const delivered = after.runs.find((run) => run.userMessageId === completionMessageId)!;
        assert.equal(delivered.status, "starting");
        assert.deepEqual(delivered.modelSelection, modelSelection);
        assert.equal(
          after.attempts.find((attempt) => attempt.id === delivered.activeAttemptId)
            ?.providerInstanceId,
          modelSelection.instanceId,
        );
        assert.deepEqual(after.thread.modelSelection, modelSelection);
      }),
  );

  it.effect("keeps a model picked ahead of a queued agent message that names none", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-layer-queued-agent-message-model-pick");
      const pickedSelection = { ...modelSelection, model: "gpt-5.5" };
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        createdBy: "user",
        creationSource: "web",
        title: "Queued model pick",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      for (const [key, selection] of [
        ["active", modelSelection],
        ["picked", pickedSelection],
      ] as const) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:${key}`),
          threadId,
          messageId: MessageId.make(`${threadId}:${key}`),
          text: key,
          attachments: [],
          modelSelection: selection,
          dispatchMode: { type: key === "active" ? "start_immediately" : "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
      }
      // What exodus_thread_send dispatches: no model of its own.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:agent`),
        threadId,
        messageId: MessageId.make(`${threadId}:agent`),
        text: "Message from another thread",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      const [active, picked, agent] = (yield* projectionReads.getThreadProjection(threadId)).runs;
      assert.isDefined(active);
      assert.isDefined(picked);
      assert.isDefined(agent);
      const now = yield* DateTime.now;
      for (const runId of [active.id, picked.id]) {
        const current = yield* projectionReads.getThreadProjection(threadId);
        const afterSequence = yield* eventSink.latestSequence({ threadId });
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${runId}:completed`),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: now,
              payload: {
                ...current.runs.find((run) => run.id === runId)!,
                status: "completed",
                completedAt: now,
              },
            },
          ],
        });
        yield* waitForQueuedRunStart(
          threadId,
          runId === active.id ? picked.id : agent.id,
          afterSequence,
        );
      }
      const after = yield* projectionReads.getThreadProjection(threadId);
      const delivered = after.runs.find((run) => run.id === agent.id)!;
      assert.equal(delivered.status, "starting");
      assert.deepEqual(delivered.modelSelection, pickedSelection);
      assert.deepEqual(after.thread.modelSelection, pickedSelection);
    }),
  );

  it.effect(
    "keeps a queued agent message on its admitted model when the thread pick changes while it waits",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make("runtime-layer-queued-agent-message-later-pick");
        const pickedSelection = { ...modelSelection, model: "gpt-5.5" };
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          createdBy: "user",
          creationSource: "web",
          title: "Pick while an agent message waits",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:active`),
          threadId,
          messageId: MessageId.make(`${threadId}:active`),
          text: "active",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:agent`),
          threadId,
          messageId: MessageId.make(`${threadId}:agent`),
          text: "Message from another thread",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "mcp",
        });
        yield* orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`${threadId}:pick`),
          threadId,
          modelSelection: pickedSelection,
        });
        const [active, agent] = (yield* projectionReads.getThreadProjection(threadId)).runs;
        assert.isDefined(active);
        assert.isDefined(agent);
        const now = yield* DateTime.now;
        const current = yield* projectionReads.getThreadProjection(threadId);
        const afterSequence = yield* eventSink.latestSequence({ threadId });
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${active.id}:completed`),
              type: "run.updated",
              threadId,
              runId: active.id,
              occurredAt: now,
              payload: {
                ...current.runs.find((run) => run.id === active.id)!,
                status: "completed",
                completedAt: now,
              },
            },
          ],
        });
        yield* waitForQueuedRunStart(threadId, agent.id, afterSequence);
        const after = yield* projectionReads.getThreadProjection(threadId);
        const delivered = after.runs.find((run) => run.id === agent.id)!;
        assert.equal(delivered.status, "starting");
        assert.deepEqual(after.thread.modelSelection, modelSelection);
        assert.deepEqual(delivered.modelSelection, modelSelection);
      }),
  );

  it.effect("keeps a buffered provider wake on its own provider behind a queued pick", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const threadId = ThreadId.make("runtime-layer-buffered-wake-behind-queued-pick");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        createdBy: "user",
        creationSource: "web",
        title: "Buffered wake behind a pick",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      for (const [key, selection] of [
        ["active", modelSelection],
        ["picked", { ...modelSelection, instanceId: alternateInstanceId }],
      ] as const) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:${key}`),
          threadId,
          messageId: MessageId.make(`${threadId}:${key}`),
          text: key,
          attachments: [],
          modelSelection: selection,
          dispatchMode: { type: key === "active" ? "start_immediately" : "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
      }
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:wake`),
        threadId,
        messageId: MessageId.make(`${threadId}:wake`),
        text: "Background activity updated",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "provider",
        notification: {
          source: { kind: "background_task" },
          outcome: "updated",
          summary: "Background activity updated",
        },
      });
      const projection = yield* projectionReads.getThreadProjection(threadId);
      const active = projection.runs.find(
        (run) => run.userMessageId === MessageId.make(`${threadId}:active`),
      );
      const wake = projection.runs.find(
        (run) => run.userMessageId === MessageId.make(`${threadId}:wake`),
      );
      assert.deepEqual(wake?.modelSelection, modelSelection);
      assert.equal(wake?.providerThreadId, active?.providerThreadId);
    }),
  );

  it.effect.each([
    { ...modelSelection, model: "gpt-5.5", options: [{ id: "reasoningEffort", value: "high" }] },
    { instanceId: alternateInstanceId, model: "gpt-5.5" },
  ])(
    "keeps a scheduled delivery's admitted selection after the picker changes: %j",
    (newerSelection) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const threadId = ThreadId.make(
          `runtime-layer-queued-scheduled-selection-${newerSelection.instanceId}-${"options" in newerSelection}`,
        );
        const scheduledMessageId = MessageId.make(`${threadId}:scheduled`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          createdBy: "user",
          creationSource: "web",
          title: "Scheduled delivery selection",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:active`),
          threadId,
          messageId: MessageId.make(`${threadId}:active`),
          text: "Busy",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const active = (yield* projectionReads.getThreadProjection(threadId)).runs[0]!;
        // Scheduled deliveries without an explicit selection follow the thread's queued model.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:scheduled`),
          threadId,
          messageId: scheduledMessageId,
          scheduledTaskId: ScheduledTaskId.make(`${threadId}:task`),
          text: "Scheduled prompt",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        const queued = (yield* projectionReads.getThreadProjection(threadId)).runs.find(
          (run) => run.userMessageId === scheduledMessageId,
        )!;
        assert.equal(queued.status, "queued");
        assert.deepEqual(queued.modelSelection, modelSelection);
        // Stop holds the queue; a thread changes instance only while no run is active.
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`${threadId}:stop`),
          threadId,
          runId: active.id,
        });
        yield* orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`${threadId}:select-newer`),
          threadId,
          modelSelection: newerSelection,
        });
        const pause = (yield* projectionReads.getThreadProjection(threadId)).thread.queuePause!;
        const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({ threadId });
        yield* orchestrator.dispatch({
          type: "queue.resume",
          commandId: CommandId.make(`${threadId}:resume`),
          threadId,
          expectedPauseVersion: pause.version,
        });
        yield* waitForQueuedRunStart(threadId, queued.id, afterSequence);
        const after = yield* projectionReads.getThreadProjection(threadId);
        const delivered = after.runs.find((run) => run.userMessageId === scheduledMessageId)!;
        assert.equal(delivered.status, "starting");
        assert.deepEqual(delivered.modelSelection, queued.modelSelection);
        assert.equal(
          after.attempts.find((attempt) => attempt.id === delivered.activeAttemptId)
            ?.providerInstanceId,
          queued.providerInstanceId,
        );
        assert.deepEqual(after.thread.modelSelection, queued.modelSelection);
        assert.equal(after.thread.providerInstanceId, queued.providerInstanceId);
      }),
  );

  it.effect(
    "starts a queued scheduled delivery that pinned a model on its pin after the thread moved",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const threadId = ThreadId.make("runtime-layer-queued-scheduled-pinned-selection");
        const scheduledMessageId = MessageId.make(`${threadId}:scheduled`);
        const pinnedSelection = { instanceId: modelSelection.instanceId, model: "gpt-5.5" };
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          createdBy: "user",
          creationSource: "web",
          title: "Pinned scheduled selection",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:active`),
          threadId,
          messageId: MessageId.make(`${threadId}:active`),
          text: "Busy",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const active = (yield* projectionReads.getThreadProjection(threadId)).runs[0]!;
        // A task that pins a model names it on the delivery, as a fresh-thread launch seeds it.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:scheduled`),
          threadId,
          messageId: scheduledMessageId,
          scheduledTaskId: ScheduledTaskId.make(`${threadId}:task`),
          modelSelection: pinnedSelection,
          text: "Pinned scheduled prompt",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        const queued = (yield* projectionReads.getThreadProjection(threadId)).runs.find(
          (run) => run.userMessageId === scheduledMessageId,
        )!;
        assert.equal(queued.status, "queued");
        assert.deepEqual(queued.modelSelection, pinnedSelection);
        // Stop holds the queue; a thread changes instance only while no run is active.
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`${threadId}:stop`),
          threadId,
          runId: active.id,
        });
        // The user moves the thread off the pinned model while the delivery is held.
        const movedSelection = { instanceId: alternateInstanceId, model: "gpt-5.5" };
        yield* orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`${threadId}:select-moved`),
          threadId,
          modelSelection: movedSelection,
        });
        const pause = (yield* projectionReads.getThreadProjection(threadId)).thread.queuePause!;
        const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({ threadId });
        yield* orchestrator.dispatch({
          type: "queue.resume",
          commandId: CommandId.make(`${threadId}:resume`),
          threadId,
          expectedPauseVersion: pause.version,
        });
        yield* waitForQueuedRunStart(threadId, queued.id, afterSequence);
        const after = yield* projectionReads.getThreadProjection(threadId);
        const delivered = after.runs.find((run) => run.userMessageId === scheduledMessageId)!;
        assert.equal(delivered.status, "starting");
        // The pin wins: the run starts on the selection the delivery named, not the thread's later pick.
        assert.deepEqual(delivered.modelSelection, pinnedSelection);
        assert.equal(
          after.attempts.find((attempt) => attempt.id === delivered.activeAttemptId)
            ?.providerInstanceId,
          pinnedSelection.instanceId,
        );
        // Pinned tasks keep today's behaviour: the thread follows the run's selection back.
        assert.deepEqual(after.thread.modelSelection, pinnedSelection);
      }),
  );

  it.effect(
    "starts a fresh scheduled delivery on a new provider thread after a provider switch",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const threadId = ThreadId.make("runtime-layer-fresh-scheduled-provider-thread");
        const switchedSelection = { instanceId: alternateInstanceId, model: "gpt-5.5" };
        const scheduledMessageId = MessageId.make(`${threadId}:scheduled`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          createdBy: "user",
          creationSource: "web",
          title: "Fresh scheduled provider thread",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:active`),
          threadId,
          messageId: MessageId.make(`${threadId}:active`),
          text: "Busy",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const active = (yield* projectionReads.getThreadProjection(threadId)).runs[0]!;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:scheduled`),
          threadId,
          messageId: scheduledMessageId,
          scheduledTaskId: ScheduledTaskId.make(`${threadId}:task`),
          text: "Scheduled prompt",
          attachments: [],
          freshContext: true,
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        const queuedProjection = yield* projectionReads.getThreadProjection(threadId);
        const queued = queuedProjection.runs.find(
          (run) => run.userMessageId === scheduledMessageId,
        )!;
        // The queue reserved an unused provider thread on the original instance.
        const reserved = queuedProjection.providerThreads.find(
          (providerThread) => providerThread.id === queued.providerThreadId,
        )!;
        assert.equal(reserved.providerInstanceId, modelSelection.instanceId);
        assert.isNull(reserved.firstRunOrdinal);
        assert.isNull(reserved.nativeThreadRef);
        // Stop holds the queue; a thread changes instance only while no run is active.
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`${threadId}:stop`),
          threadId,
          runId: active.id,
        });
        yield* orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`${threadId}:select-switched`),
          threadId,
          modelSelection: switchedSelection,
        });
        const pause = (yield* projectionReads.getThreadProjection(threadId)).thread.queuePause!;
        const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({ threadId });
        yield* orchestrator.dispatch({
          type: "queue.resume",
          commandId: CommandId.make(`${threadId}:resume`),
          threadId,
          expectedPauseVersion: pause.version,
        });
        yield* waitForQueuedRunStart(threadId, queued.id, afterSequence);

        const after = yield* projectionReads.getThreadProjection(threadId);
        const delivered = after.runs.find((run) => run.userMessageId === scheduledMessageId)!;
        assert.equal(delivered.status, "starting");
        assert.isTrue(delivered.freshContext === true);
        assert.deepEqual(delivered.modelSelection, queued.modelSelection);
        assert.equal(
          after.providerThreads.find(
            (providerThread) => providerThread.id === delivered.providerThreadId,
          )?.providerInstanceId,
          modelSelection.instanceId,
        );
        assert.equal(
          after.providerThreads.find((providerThread) => providerThread.id === reserved.id)
            ?.providerInstanceId,
          modelSelection.instanceId,
        );
      }),
  );

  it.effect("keeps the queue after a user interrupts the active run", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const threadId = ThreadId.make("runtime-layer-interrupted-queue");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Interrupted queue",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      for (const [index, text] of ["Active", "Queued"].entries()) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:message:${index}`),
          threadId,
          messageId: MessageId.make(`${threadId}:message:${index}`),
          text,
          attachments: [],
          modelSelection,
          dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
        });
      }
      const before = yield* projectionReads.getThreadProjection(threadId);
      const activeRun = before.runs[0]!;
      const queuedRun = before.runs[1]!;
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(`${threadId}:interrupt`),
        threadId,
        runId: activeRun.id,
      });

      yield* TestClock.adjust("0 millis");
      const after = yield* projectionReads.getThreadProjection(threadId);
      assert.equal(after.runs.find((run) => run.id === activeRun.id)?.status, "interrupted");
      assert.equal(after.runs.find((run) => run.id === queuedRun.id)?.status, "queued");
      assert.equal(after.thread.queuePause?.hold?.reason, "user_stop");
      assert.isFalse(after.turnItems.some((item) => item.runId === queuedRun.id));
    }),
  );

  it.effect("requires an explicit disposition and resumes older prompts before a new send", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-layer-continuation-before-queue");
      const messageId = (key: string) => MessageId.make(`${threadId}:${key}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Continuation before queue",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      const dispatch = (
        key: string,
        start: boolean,
        heldQueueDisposition?: { action: "resume_then_send"; expectedPauseVersion: number },
      ) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:message:${key}`),
          threadId,
          messageId: messageId(key),
          text: key,
          attachments: [],
          modelSelection,
          dispatchMode: { type: start ? "start_immediately" : "queue_after_active" },
          ...(heldQueueDisposition === undefined ? {} : { heldQueueDisposition }),
        });
      const runFor = (key: string) =>
        Effect.map(projectionReads.getThreadProjection(threadId), ({ runs }) => {
          const run = runs.find((candidate) => candidate.userMessageId === messageId(key));
          assert.isDefined(run);
          return run;
        });
      yield* dispatch("active", true);
      yield* dispatch("first-queued", false);
      yield* dispatch("second-queued", false);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(`${threadId}:interrupt`),
        threadId,
        runId: (yield* runFor("active")).id,
      });
      const paused = yield* projectionReads.getThreadProjection(threadId);
      const pause = paused.thread.queuePause!;
      assert.isNotNull(pause.hold);
      yield* dispatch("continue-without-disposition", true).pipe(Effect.flip);
      for (const type of ["queue.resume", "queue.clear"] as const) {
        const stale = {
          type,
          commandId: CommandId.make(`${threadId}:${type}:stale`),
          threadId,
          expectedPauseVersion: pause.version + 1,
        };
        yield* orchestrator.dispatch(stale).pipe(Effect.flip);
      }
      assert.deepEqual(yield* projectionReads.getThreadProjection(threadId), paused);
      yield* dispatch("continue", true, {
        action: "resume_then_send",
        expectedPauseVersion: pause.version,
      });
      assert.equal((yield* runFor("first-queued")).status, "starting");
      assert.equal((yield* runFor("continue")).status, "queued");

      const startedRunIds = yield* Queue.unbounded<RunId>();
      const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({
        threadId: threadId,
      });
      yield* eventSink.stream({ threadId, afterSequence }).pipe(
        Stream.runForEach((stored) =>
          stored.event.type === "run.updated" && stored.event.payload.status === "starting"
            ? Queue.offer(startedRunIds, stored.event.payload.id)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      const complete = (key: string) =>
        Effect.gen(function* () {
          const run = yield* runFor(key);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`${threadId}:${key}:completed`),
                type: "run.updated",
                threadId,
                runId: run.id,
                ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: { ...run, status: "completed", startedAt: now, completedAt: now },
              },
            ],
          });
        });

      yield* complete("first-queued");
      assert.equal(yield* Queue.take(startedRunIds), (yield* runFor("second-queued")).id);
      yield* complete("second-queued");
      assert.equal(yield* Queue.take(startedRunIds), (yield* runFor("continue")).id);

      const keys = ["active", "first-queued", "second-queued", "continue"];
      const runs = yield* Effect.forEach(keys, runFor);
      const ordinals = runs.map((run) => run.ordinal);
      assert.deepEqual(
        ordinals,
        ordinals.toSorted((left, right) => left - right),
      );
      const { turnItems } = yield* projectionReads.getThreadProjection(threadId);
      const userItems = turnItems.filter((item) => item.type === "user_message");
      assert.deepEqual(
        userItems.map((item) => item.messageId),
        keys.map(messageId),
      );
    }),
  );

  it.effect.each([false, true])(
    "starts the queue before a send that arrives as the active run ends (worktree failed: %s)",
    (worktreeFailed) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectionReads = yield* ThreadManagementService;
        const eventSink = yield* EventSink.EventSinkV2;
        const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
        const threadId = ThreadId.make(`runtime-layer-send-after-run-end-${worktreeFailed}`);
        const messageId = (key: string) => MessageId.make(`${threadId}:${key}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          title: "Send after run end",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        const dispatch = (key: string, start: boolean) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "agent",
            creationSource: "server",
            commandId: CommandId.make(`${threadId}:message:${key}`),
            threadId,
            messageId: messageId(key),
            text: key,
            attachments: [],
            modelSelection,
            dispatchMode: { type: start ? "start_immediately" : "queue_after_active" },
          });
        const runFor = (key: string) =>
          Effect.map(projectionReads.getThreadProjection(threadId), ({ runs }) => {
            const run = runs.find((candidate) => candidate.userMessageId === messageId(key));
            assert.isDefined(run);
            return run;
          });
        yield* dispatch("active", true);
        yield* dispatch("queued", false);
        const active = yield* runFor("active");
        assert.equal((yield* runFor("queued")).status, "queued");

        // Hold the run-end handler before it takes the thread lock, as a busy handler stream
        // does, then let it run once and signal when its queue release has finished.
        const handlerHeld = yield* Deferred.make<void>();
        const releaseHandler = yield* Deferred.make<void>();
        const releaseAttempted = yield* Deferred.make<void>();
        let lockCalls = 0;
        let armed = false;
        const withLock = executor.withLock;
        const observeLock: ThreadCommandExecutor.ThreadCommandExecutor["Service"]["withLock"] = (
          key,
          effect,
        ) => {
          if (key !== threadId || !armed) return withLock(key, effect);
          lockCalls += 1;
          if (lockCalls === 1) {
            return Deferred.succeed(handlerHeld, undefined).pipe(
              Effect.andThen(Deferred.await(releaseHandler)),
              Effect.andThen(withLock(key, effect)),
            );
          }
          if (lockCalls === 3) {
            return withLock(key, effect).pipe(
              Effect.ensuring(Deferred.succeed(releaseAttempted, undefined)),
            );
          }
          return withLock(key, effect);
        };
        const lockSpy = vi.spyOn(executor, "withLock").mockImplementation(observeLock);
        yield* Effect.gen(function* () {
          armed = true;
          const now = yield* DateTime.now;
          const { thread } = yield* projectionReads.getThreadProjection(threadId);
          yield* eventSink.write({
            events: [
              // A failed worktree setup leaves the thread without its worktree.
              ...(worktreeFailed
                ? [
                    {
                      id: EventId.make(`${threadId}:worktree-missing`),
                      type: "thread.metadata-updated" as const,
                      threadId,
                      occurredAt: now,
                      payload: { ...thread, worktreePath: null },
                    },
                  ]
                : []),
              {
                id: EventId.make(`${threadId}:active:completed`),
                type: "run.updated",
                threadId,
                runId: active.id,
                ...(active.rootNodeId === null ? {} : { nodeId: active.rootNodeId }),
                providerInstanceId: active.providerInstanceId,
                occurredAt: now,
                payload: worktreeFailed
                  ? {
                      ...active,
                      status: "failed",
                      workspacePreparation: { type: "worktree", baseRef: "main" },
                      startedAt: null,
                      completedAt: now,
                    }
                  : { ...active, status: "completed", startedAt: now, completedAt: now },
              },
            ],
          });
          yield* Deferred.await(handlerHeld);
          yield* dispatch("newer", !worktreeFailed);
          // The thread is idle but has a queue, so the newer send waits behind it.
          assert.equal((yield* runFor("newer")).status, "queued");

          yield* Deferred.succeed(releaseHandler, undefined);
          yield* Deferred.await(releaseAttempted);
          const queued = yield* runFor("queued");
          if (worktreeFailed) {
            // Without a worktree the queue stays held instead of running in the project checkout.
            assert.equal(queued.status, "queued");
            assert.isTrue(queued.queueHeld);
          } else {
            assert.notEqual(queued.status, "queued");
          }
        }).pipe(Effect.ensuring(Effect.sync(() => lockSpy.mockRestore())));
      }),
  );

  it.effect("starts a provider wake queued beside a held queue", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
      const events = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("queue-hold-provider-wake");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Wake beside a held queue",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      const send = (index: number, text: string, source: "web" | "provider" | "server" = "web") =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: source === "web" ? "user" : "agent",
          creationSource: source,
          commandId: CommandId.make(`${threadId}:message:${index}`),
          threadId,
          messageId: MessageId.make(`${threadId}:message:${index}`),
          text,
          attachments: [],
          modelSelection,
          dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
        });
      yield* send(0, "Active");
      yield* send(1, "Queued before the restart");
      yield* recovery.reconcile("startup");
      yield* send(2, "First background task completed.", "provider");
      yield* send(3, "Background task completed.", "provider");
      yield* send(4, "Continue after the command completed.", "server");
      const queued = yield* projectionReads.getThreadProjection(threadId);
      const [held, active, wake] = [queued.runs[1]!, queued.runs[2]!, queued.runs[3]!];
      assert.equal(active.status, "starting");
      assert.isTrue(held.queueHeld);
      assert.equal(wake.status, "queued");
      assert.notEqual(wake.queueHeld, true);
      const textContinuation = queued.runs[4]!;
      assert.isTrue(textContinuation.queueHeld);
      const now = yield* DateTime.now;
      const afterSequence = yield* events.latestSequence({ threadId });
      yield* events.write({
        events: [
          {
            id: EventId.make(`${threadId}:active-done`),
            type: "run.updated",
            threadId,
            runId: active.id,
            occurredAt: now,
            payload: { ...active, status: "completed", completedAt: now },
          },
        ],
      });
      yield* waitForQueuedRunStart(threadId, wake.id, afterSequence);
      const after = yield* projectionReads.getThreadProjection(threadId);
      assert.equal(after.runs.find((run) => run.id === wake.id)?.status, "starting");
      assert.deepEqual(
        after.runs.find((run) => run.id === held.id),
        held,
      );
      // Nobody will resume a server message, so the completed run released it behind the wake.
      assert.deepEqual(
        after.runs.find((run) => run.id === textContinuation.id),
        { ...textContinuation, queueHeld: false },
      );
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(`${threadId}:user-stop`),
        threadId,
        runId: wake.id,
      });
      const paused = yield* projectionReads.getThreadProjection(threadId);
      assert.isNotNull(paused.thread.queuePause?.hold);
      yield* send(5, "New provider wake", "provider").pipe(Effect.flip);
      yield* send(6, "Another provider wake", "provider").pipe(Effect.flip);
      yield* send(7, "New server continuation", "server").pipe(Effect.flip);
      yield* TestClock.adjust("0 millis");
      assert.deepEqual(yield* projectionReads.getThreadProjection(threadId), paused);
    }),
  );

  it.effect("starts a provider wake queued behind a run that fails, holding the rest", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("queue-hold-provider-wake-after-failure");
      const messageId = (key: string) => MessageId.make(`${threadId}:${key}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Wake behind a failed run",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:message:active`),
        threadId,
        messageId: messageId("active"),
        text: "Active",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:message:queued`),
        threadId,
        messageId: messageId("queued"),
        text: "Queued by the user",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "queue_after_active" },
      });
      // The CLI started this execution itself as the active turn ended.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "agent",
        creationSource: "provider",
        commandId: CommandId.make(`${threadId}:message:wake`),
        threadId,
        messageId: messageId("wake"),
        text: "Background task completed.",
        notification: {
          source: { kind: "background_task" },
          outcome: "updated",
          summary: "Background activity updated",
        },
        attachments: [],
        modelSelection,
        dispatchMode: { type: "queue_after_active" },
      });
      const { runs } = yield* projectionReads.getThreadProjection(threadId);
      const runFor = (key: string) => runs.find((run) => run.userMessageId === messageId(key))!;
      const [active, wake, queued] = [runFor("active"), runFor("wake"), runFor("queued")];
      assert.equal(wake.status, "queued");
      assert.notEqual(wake.queueHeld, true);
      const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({
        threadId: threadId,
      });
      const firstUpdateOf = (runId: RunId) =>
        eventSink.stream({ threadId, afterSequence }).pipe(
          Stream.filter(
            (stored) => stored.event.type === "run.updated" && stored.event.payload.id === runId,
          ),
          Stream.runHead,
          Effect.forkScoped,
        );
      const wakeUpdate = yield* firstUpdateOf(wake.id);
      const queuedUpdate = yield* firstUpdateOf(queued.id);
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:active:error`),
            type: "turn-item.updated",
            threadId,
            runId: active.id,
            nodeId: active.rootNodeId!,
            providerInstanceId: active.providerInstanceId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`${threadId}:active:error`),
              type: "error",
              threadId,
              runId: active.id,
              nodeId: active.rootNodeId,
              providerThreadId: active.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Provider failure",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "provider_error",
                message: "Provider request failed with HTTP 502",
                code: null,
                retryable: null,
              },
            },
          },
          {
            id: EventId.make(`${threadId}:active:failed`),
            type: "run.updated",
            threadId,
            runId: active.id,
            providerInstanceId: active.providerInstanceId,
            occurredAt: now,
            payload: { ...active, status: "failed", startedAt: now, completedAt: now },
          },
        ],
      });
      const queuedEvent = Option.getOrUndefined(yield* Fiber.join(queuedUpdate))?.event;
      assert.deepInclude(
        queuedEvent?.type === "run.updated" ? queuedEvent.payload : undefined,
        { status: "queued", queueHeld: true },
        "the user's queued message waits after the provider failure",
      );
      const wakeEvent = Option.getOrUndefined(yield* Fiber.join(wakeUpdate))?.event;
      const wakeRun = wakeEvent?.type === "run.updated" ? wakeEvent.payload : undefined;
      assert.notEqual(
        wakeRun?.queueHeld,
        true,
        "the provider wake replays output the CLI already produced, so the failure must not hold it",
      );
      assert.equal(wakeRun?.status, "starting");
    }),
  );

  it.effect("edits and removes queued runs", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionReads = yield* ThreadManagementService;
      const threadId = ThreadId.make("runtime-layer-queued-edit-thread");

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-queued-edit-create"),
        threadId,
        projectId: ProjectId.make("runtime-layer-queued-edit-project"),
        title: "Edit queued work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-queued-edit",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-queued-edit-active-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-queued-edit-active-message"),
        text: "Keep the provider occupied.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-queued-edit-queued-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-queued-edit-queued-message"),
        text: "Original queued text.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "queue_after_active" },
      });

      const before = yield* projectionReads.getThreadProjection(threadId);
      const queuedRun = before.runs.find((run) => run.status === "queued");
      assert.isDefined(queuedRun);

      yield* orchestrator.dispatch({
        type: "queued-run.edit",
        expectedRevision: 0,
        commandId: CommandId.make("runtime-layer-queued-edit-edit"),
        threadId,
        runId: queuedRun.id,
        text: "Updated queued text.",
      });

      const afterEdit = yield* projectionReads.getThreadProjection(threadId);
      assert.equal(
        afterEdit.messages.find((message) => message.id === queuedRun.userMessageId)?.text,
        "Updated queued text.",
      );
      const editedItem = afterEdit.turnItems.find(
        (item) => item.type === "user_message" && item.messageId === queuedRun.userMessageId,
      );
      assert.isUndefined(editedItem, "editing queue state must not create a timeline turn item");

      const emptyEditError = yield* orchestrator
        .dispatch({
          type: "queued-run.edit",
          expectedRevision: 1,
          commandId: CommandId.make("runtime-layer-queued-edit-empty"),
          threadId,
          runId: queuedRun.id,
          text: "   ",
        })
        .pipe(Effect.flip);
      assert.equal(emptyEditError._tag, "OrchestratorCommandRejectedError");

      yield* orchestrator.dispatch({
        type: "queued-run.cancel",
        expectedRevision: 1,
        commandId: CommandId.make("runtime-layer-queued-edit-cancel"),
        threadId,
        runId: queuedRun.id,
      });

      const afterCancel = yield* projectionReads.getThreadProjection(threadId);
      assert.equal(afterCancel.runs.find((run) => run.id === queuedRun.id)?.status, "cancelled");
      assert.equal(
        afterCancel.attempts.find((attempt) => attempt.runId === queuedRun.id)?.status,
        "cancelled",
      );
      assert.equal(
        afterCancel.nodes.find((node) => node.runId === queuedRun.id)?.status,
        "cancelled",
      );
      assert.isFalse(
        afterCancel.visibleTurnItems.some(
          (row) => row.item.type === "user_message" && row.item.runId === queuedRun.id,
        ),
        "removed queued message must not surface as a transcript row",
      );
      yield* TestClock.adjust("0 millis");
      assert.isFalse(yield* (yield* ProjectionStoreV2).canStartQueuedRun(threadId));

      const cancelAgainError = yield* orchestrator
        .dispatch({
          type: "queued-run.cancel",
          expectedRevision: 2,
          commandId: CommandId.make("runtime-layer-queued-edit-cancel-again"),
          threadId,
          runId: queuedRun.id,
        })
        .pipe(Effect.flip);
      assert.equal(cancelAgainError._tag, "OrchestratorDispatchError");
    }),
  );
});
