import {
  InternalCommandWrites,
  QueueRecoveryWrites,
} from "../../../src/execution/kernel/writeAuthority.ts";
import { ThreadRetentionWrites } from "../../../src/execution/commands/thread/retention/ThreadRetention.ts";
import { createExecutionTurnItemVisibility } from "@exodus/shared/executionTimeline";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  TurnItemId,
  ProjectId,
  ProviderTurnId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ModelSelection, ExecutionRun } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as TestClock from "effect/testing/TestClock";
import { ServerSettingsService } from "../../../src/host/settings/serverSettings.ts";

import { limitRecoveryCommand } from "../../../src/execution/reactions/UsageLimitRecoveryWorker.ts";
import * as EventSink from "../../../src/execution/commit/EventSink.ts";
import * as ProviderRuntimeRecoveryService from "../../../src/execution/reactions/ProviderRuntimeRecoveryService.ts";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import {
  alternateInstanceId,
  layerQueueResumeDisabledInstanceTest,
  layerTest,
  modelSelection,
  queueResumeDisabledInstanceProjectId,
  seedProject,
} from "./runtimeLayer.testkit.ts";

it.layer(layerTest)("usage-limit recovery", (it) => {
  it.effect.each([
    ["interrupted", false],
    ["usage_limit", false],
    ["interrupted", true],
    ["usage_limit", true],
  ] as const)(
    "resumes a %s run only when its binding is unpaused (stopped: %s)",
    ([reason, stopped]) =>
      Effect.gen(function* () {
        const orchestrator = yield* InternalCommandWrites;
        const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
        const events = yield* EventSink.EventSinkV2;
        const caseKey = `${reason}:${stopped}`;
        const threadId = ThreadId.make(`manual-resume:${caseKey}`);
        const projectId = ProjectId.make(`manual-resume:project:${caseKey}`);
        const now = yield* DateTime.now;
        const createdAt = DateTime.formatIso(now);
        yield* seedProject({
          projectId,
          title: "Resume project",
          workspaceRoot: process.cwd(),
          defaultModelSelection: modelSelection,
          createdAt,
        });
        yield* orchestrator({
          type: "thread.create",
          commandId: CommandId.make(`manual-resume:create:${caseKey}`),
          threadId,
          projectId,
          title: "Interrupted thread",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator({
          type: "message.dispatch",
          commandId: CommandId.make(`manual-resume:start:${caseKey}`),
          threadId,
          messageId: MessageId.make(`manual-resume:start:${caseKey}`),
          text: "Start work.",
          attachments: [],
          dispatchMode: { type: "defer_start" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator({
          type: "message.dispatch",
          commandId: CommandId.make(`manual-resume:queue:${caseKey}`),
          threadId,
          messageId: MessageId.make(`manual-resume:queue:${caseKey}`),
          text: "Follow up.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        const [source, queued] = (yield* projectionReads.getThreadProjection(threadId)).runs as [
          ExecutionRun,
          ExecutionRun,
        ];
        // Keep this row held while the thread's last run ends.
        yield* events.write({
          events: [
            {
              id: EventId.make(`manual-resume:hold:${caseKey}`),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: { ...queued, queueHeld: true },
            },
            {
              id: EventId.make(`manual-resume:stop:${caseKey}`),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: {
                ...source,
                status: reason === "interrupted" ? "interrupted" : "failed",
                completedAt: now,
              },
            },
          ],
        });
        let scheduledResume: ReturnType<typeof limitRecoveryCommand> = null;
        if (reason === "usage_limit") {
          const resetAt = DateTime.formatIso(DateTime.add(now, { minutes: 1 }));
          yield* events.write({
            events: [
              {
                id: EventId.make(`manual-resume:error:${caseKey}`),
                type: "turn-item.updated",
                threadId,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make(`manual-resume:error:${caseKey}`),
                  type: "error",
                  threadId,
                  runId: source.id,
                  nodeId: source.rootNodeId,
                  providerThreadId: null,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 2,
                  status: "failed",
                  title: "Usage limit reached",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  failure: {
                    class: "usage_limit",
                    message: "Plan limit reached.",
                    code: "usageLimitExceeded",
                    retryable: null,
                    resetAt,
                  },
                },
              },
            ],
          });
          const shell = (yield* projectionReads.getShellSnapshot()).threads.find(
            (thread) => thread.id === threadId,
          )!;
          yield* orchestrator(limitRecoveryCommand(shell, true, DateTime.toEpochMillis(now))!);
          const armed = (yield* projectionReads.getShellSnapshot()).threads.find(
            (thread) => thread.id === threadId,
          )!;
          scheduledResume = limitRecoveryCommand(armed, true, Date.parse(resetAt));
          assert.isNotNull(scheduledResume);
        }
        const resume = (suffix: string) => ({
          type: "message.dispatch" as const,
          commandId: CommandId.make(`manual-resume:${suffix}:${caseKey}`),
          threadId,
          messageId: MessageId.make(`manual-resume:${suffix}:${caseKey}`),
          manualContinuationOfRunId: source.id,
          text: "Continue where you left off.",
          attachments: [],
          dispatchMode: { type: "start_immediately" as const },
          createdBy: "user" as const,
          creationSource: "web" as const,
        });
        if (stopped) {
          yield* orchestrator({
            type: "thread.stop",
            commandId: CommandId.make(`manual-resume:user-stop:${caseKey}`),
            threadId,
          });
          const paused = yield* projectionReads.getThreadProjection(threadId);
          assert.equal(paused.thread.queuePause?.hold?.reason, "user_stop");
          yield* orchestrator(resume("while-stopped")).pipe(Effect.flip);
          if (scheduledResume !== null) {
            yield* TestClock.adjust("1 minute");
            yield* orchestrator(scheduledResume);
          }
          yield* TestClock.adjust("0 millis");
          assert.deepEqual(yield* projectionReads.getThreadProjection(threadId), paused);
          return;
        }
        yield* orchestrator(resume("first"));
        const after = yield* projectionReads.getThreadProjection(threadId);
        assert.lengthOf(after.runs, 3);
        assert.equal(after.runs[1]?.status, "queued");
        assert.equal(after.runs[2]?.status, "starting");
        assert.equal(after.runs[2]?.manualContinuationOfRunId, source.id);
        const resumeMessage = after.messages.find(
          (message) => message.id === resume("first").messageId,
        );
        assert.equal(resumeMessage?.text, "");
        assert.equal(resumeMessage?.notification?.summary, "Resumed thread");
        assert.isFalse(
          after.turnItems.some(
            (item) => item.runId === after.runs[2]?.id && item.type === "user_message",
          ),
        );
        assert.equal((yield* orchestrator(resume("second")).pipe(Effect.exit))._tag, "Failure");
        if (scheduledResume !== null) {
          yield* TestClock.adjust("1 minute");
          yield* orchestrator(scheduledResume);
        }
        assert.lengthOf((yield* projectionReads.getThreadProjection(threadId)).runs, 3);
      }),
  );

  it.effect(
    "admits manual retry for a failed provider_error run without duplicating user messages and rejects non-retryable failures",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* InternalCommandWrites;
        const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
        const events = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make("manual-retry:provider-error");
        const projectId = ProjectId.make("manual-retry:project:provider-error");
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        yield* seedProject({
          projectId,
          title: "Manual retry project",
          workspaceRoot: `${process.cwd()}/manual-retry-provider-error`,
          defaultModelSelection: modelSelection,
          createdAt,
        });
        yield* orchestrator({
          type: "thread.create",
          commandId: CommandId.make("manual-retry:create"),
          threadId,
          projectId,
          title: "Provider error retry",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator({
          type: "message.dispatch",
          commandId: CommandId.make("manual-retry:send-1"),
          threadId,
          messageId: MessageId.make("manual-retry:msg-1"),
          text: "ERR500 E36R",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const before = yield* projectionReads.getThreadProjection(threadId);
        const source = before.runs[0]!;
        const now = yield* DateTime.now;
        yield* events.write({
          events: [
            {
              id: EventId.make("manual-retry:fail-run"),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: { ...source, status: "failed", completedAt: now },
            },
            {
              id: EventId.make("manual-retry:fail-item"),
              type: "turn-item.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("manual-retry:error-item"),
                type: "error",
                threadId,
                runId: source.id,
                nodeId: source.rootNodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 2,
                status: "failed",
                title: "Model service error",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                failure: {
                  class: "provider_error",
                  message: "500 Internal Server Error",
                  code: "500",
                  retryable: true,
                },
              },
            },
          ],
        });

        yield* orchestrator({
          type: "message.dispatch",
          commandId: CommandId.make("manual-retry:retry-1"),
          threadId,
          messageId: MessageId.make("manual-retry:msg-retry-1"),
          manualContinuationOfRunId: source.id,
          text: "",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const after = yield* projectionReads.getThreadProjection(threadId);
        assert.lengthOf(after.runs, 2);
        assert.equal(after.runs[1]?.status, "starting");
        assert.equal(after.runs[1]?.manualContinuationOfRunId, source.id);
        assert.lengthOf(
          after.turnItems.filter((item) => item.type === "user_message"),
          1,
        );

        // A non-retryable validation_error must still be rejected.
        const secondRun = after.runs[1]!;
        yield* events.write({
          events: [
            {
              id: EventId.make("manual-retry:fail-run-2"),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: { ...secondRun, status: "failed", completedAt: now },
            },
            {
              id: EventId.make("manual-retry:fail-item-2"),
              type: "turn-item.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("manual-retry:error-item-2"),
                type: "error",
                threadId,
                runId: secondRun.id,
                nodeId: secondRun.rootNodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 3,
                status: "failed",
                title: "Request validation failed",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                failure: {
                  class: "validation_error",
                  message: "Invalid request",
                  code: "400",
                  retryable: false,
                },
              },
            },
          ],
        });
        const rejected = yield* orchestrator({
          type: "message.dispatch",
          commandId: CommandId.make("manual-retry:retry-2"),
          threadId,
          messageId: MessageId.make("manual-retry:msg-retry-2"),
          manualContinuationOfRunId: secondRun.id,
          text: "",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        }).pipe(Effect.exit);
        assert.equal(rejected._tag, "Failure");
      }),
  );

  it.effect.each([
    "resume",
    "resume-started",
    "resume-untagged",
    "queued-resume",
    "rearm",
    "snooze-race",
    "archive",
    "replacement",
    "manual-snooze",
    "invalid-snooze",
    "settled",
    "cancel-resume-keep-snooze",
    "independent-patches",
    "expired-snooze",
    "wake",
    "stop",
    "stop-before-arm",
    "stop-before-arm-mismatched-recovery",
  ] as const)("guards a scheduled usage-limit continuation against %s", (scenario) =>
    Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
      const events = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make(`recovery:${scenario}`);
      const projectId = ProjectId.make(`recovery:project:${scenario}`);
      yield* seedProject({
        projectId,
        title: "Recovery project",
        workspaceRoot: process.cwd(),
        defaultModelSelection: modelSelection,
        createdAt: DateTime.formatIso(yield* DateTime.now),
      });
      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make(`recovery:create:${scenario}`),
        threadId,
        projectId,
        title: "Limited thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator({
        type: "message.dispatch",
        commandId: CommandId.make(`recovery:message:${scenario}`),
        threadId,
        messageId: MessageId.make(`recovery:message:${scenario}`),
        text: "Work on this.",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      if (scenario === "queued-resume") {
        yield* orchestrator({
          type: "message.dispatch",
          commandId: CommandId.make(`recovery:queued:${scenario}`),
          threadId,
          messageId: MessageId.make(`recovery:queued:${scenario}`),
          text: "Run after recovery.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
      }
      const projection = yield* projectionReads.getThreadProjection(threadId);
      const run = projection.runs[0]!;
      const now = yield* DateTime.now;
      const resetAt =
        scenario === "invalid-snooze"
          ? "not-a-date"
          : DateTime.formatIso(DateTime.add(now, { minutes: 1 })).replace(
              "Z",
              scenario === "wake" ? "+00:00" : "Z",
            );
      yield* events.write({
        commandId: CommandId.make(`recovery:failure:${scenario}`),
        events: [
          {
            id: EventId.make(`recovery:run:${scenario}`),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status: "failed", completedAt: now },
          },
          {
            id: EventId.make(`recovery:error:${scenario}`),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`recovery:error:${scenario}`),
              type: "error",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Usage limit reached",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "usage_limit",
                message: "Plan limit reached.",
                code: "usageLimitExceeded",
                retryable: null,
                resetAt,
              },
            },
          },
        ],
      });
      if (scenario === "queued-resume") {
        const queuedRun = projection.runs[1]!;
        yield* events.write({
          events: [
            {
              id: EventId.make("recovery:held:queued-resume"),
              type: "run.updated",
              threadId,
              runId: queuedRun.id,
              occurredAt: now,
              payload: { ...queuedRun, queueHeld: true },
            },
          ],
        });
        const resumeHeldQueue = yield* orchestrator({
          type: "queue.resume",
          commandId: CommandId.make("recovery:resume-held:queued-resume"),
          threadId,
        }).pipe(Effect.exit);
        assert.equal(resumeHeldQueue._tag, "Failure");
        assert.isTrue((yield* projectionReads.getThreadProjection(threadId)).runs[1]?.queueHeld);
      }
      const shell = (yield* projectionReads.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      )!;
      assert.isNull(limitRecoveryCommand(shell, false, DateTime.toEpochMillis(now)));
      if (scenario === "invalid-snooze") {
        const result = yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:invalid-snooze"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, snooze: true },
        }).pipe(Effect.exit);
        assert.equal(result._tag, "Failure");
        const current = yield* projectionReads.getThreadProjection(threadId);
        assert.isNull(current.thread.limitRecovery ?? null);
        assert.isNull(current.thread.snoozedUntil);
        return;
      }
      if (scenario === "settled") {
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:arm-before-settle:settled"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: true, snooze: true },
        });
        yield* orchestrator({
          type: "thread.settle",
          commandId: CommandId.make("recovery:settle:settled"),
          threadId,
        });
        const error = yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:arm:settled"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: true },
        }).pipe(Effect.flip);
        assert(error._tag === "OrchestratorDispatchError");
        assert.equal(error.cause, "The thread is settled. Un-settle it to resume at the reset.");
        assert.deepInclude(
          (yield* projectionReads.getThreadProjection(threadId)).thread.limitRecovery,
          {
            runId: run.id,
            autoResume: false,
            snooze: false,
          },
        );
        return;
      }
      const snooze = scenario === "wake" || scenario === "cancel-resume-keep-snooze";
      const autoResume = scenario !== "wake";
      const arm = limitRecoveryCommand(shell, autoResume, DateTime.toEpochMillis(now), snooze);
      assert(arm?.type === "thread.metadata.update" && arm.limitRecovery != null);
      const automaticArm = {
        commandId: arm.commandId,
        threadId,
        limitRecovery: arm.limitRecovery,
      };
      const stopBeforeArm =
        scenario === "stop-before-arm" || scenario === "stop-before-arm-mismatched-recovery";
      if (stopBeforeArm) {
        if (scenario === "stop-before-arm-mismatched-recovery") {
          const current = yield* projectionReads.getThreadProjection(threadId);
          yield* events.write({
            events: [
              {
                id: EventId.make(`recovery:older-window:${scenario}`),
                type: "thread.metadata-updated",
                threadId,
                occurredAt: now,
                payload: {
                  ...current.thread,
                  limitRecovery: {
                    runId: run.id,
                    resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 2 })),
                    autoResume: true,
                    snooze: false,
                  },
                },
              },
            ],
          });
        }
        yield* orchestrator({
          type: "thread.stop",
          commandId: CommandId.make(`recovery:stop:${scenario}`),
          threadId,
        });
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        assert.isUndefined(
          (yield* projections.getLimitRecoveryCandidates({
            now,
            autoResume: true,
            snooze: false,
          })).find((row) => row.id === threadId),
        );
        const stoppedShell = (yield* projectionReads.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        assert.isNull(limitRecoveryCommand(stoppedShell, true, DateTime.toEpochMillis(now)));
        yield* (yield* QueueRecoveryWrites).autoArmLimitRecovery(automaticArm);
        assert.deepEqual((yield* projections.getThreadProjection(threadId)).thread.limitRecovery, {
          runId: run.id,
          resetAt,
          autoResume: false,
          snooze: false,
          requestId: CommandId.make(`recovery:stop:${scenario}`),
        });
      }
      const armCommand = stopBeforeArm
        ? { ...arm, commandId: CommandId.make(`recovery:explicit-rearm:${scenario}`) }
        : arm;
      if (stopBeforeArm) yield* orchestrator(armCommand);
      else yield* (yield* QueueRecoveryWrites).autoArmLimitRecovery(automaticArm);
      let armedShell = (yield* projectionReads.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      )!;
      assert.deepEqual(armedShell.limitRecovery, {
        runId: run.id,
        resetAt,
        autoResume,
        snooze,
        requestId: armCommand.commandId,
      });
      if (snooze)
        assert.equal(DateTime.toEpochMillis(armedShell.snoozedUntil!), Date.parse(resetAt));
      const resolveStoppedRecovery = Effect.fn("RuntimeTest.resolveStoppedRecovery")(function* () {
        const paused = yield* projectionReads.getThreadProjection(threadId);
        const pause = paused.thread.queuePause!;
        assert.equal(pause.hold?.reason, "user_stop");
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const sweep = { now: yield* DateTime.now, autoResume: true, snooze: false };
        const currentShell = (yield* projectionReads.getShellSnapshot()).threads.find(
          (row) => row.id === threadId,
        )!;
        const stale = limitRecoveryCommand(currentShell, true, DateTime.toEpochMillis(sweep.now));
        assert(stale?.type === "message.dispatch");
        yield* orchestrator(stale);
        assert.deepEqual(yield* projections.getThreadProjection(threadId), paused);
        assert.isUndefined(
          (yield* projections.getLimitRecoveryCandidates(sweep)).find((row) => row.id === threadId),
        );
        const resolve = {
          type: "queue.resume",
          commandId: CommandId.make(`recovery:resolve-stop:${scenario}`),
          threadId,
          expectedPauseVersion: pause.version,
        } as const;
        yield* orchestrator(resolve);
        yield* orchestrator(stale);
        assert.lengthOf((yield* projections.getThreadProjection(threadId)).runs, 1);
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:rearm-after-resolution:${scenario}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: true },
        });
        const fresh = (yield* projections.getLimitRecoveryCandidates(sweep)).find(
          (row) => row.id === threadId,
        )!;
        const retry = limitRecoveryCommand(fresh, true, DateTime.toEpochMillis(sweep.now));
        assert(retry?.type === "message.dispatch");
        assert.notEqual(retry.commandId, stale.commandId);
        yield* orchestrator(retry);
        assert.equal(
          (yield* projections.getThreadProjection(threadId)).runs.at(-1)?.status,
          "starting",
        );
      });
      if (stopBeforeArm) {
        yield* TestClock.adjust("1 minute");
        yield* resolveStoppedRecovery();
        return;
      }
      if (scenario === "cancel-resume-keep-snooze") {
        yield* TestClock.adjust("10 seconds");
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:independent-choice:${scenario}`),
          threadId,
          limitRecovery: {
            runId: run.id,
            resetAt,
            autoResume: false,
            snooze: true,
          },
        });
        armedShell = (yield* projectionReads.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        assert.equal(DateTime.toEpochMillis(armedShell.snoozedUntil!), Date.parse(resetAt));
        assert.equal(
          DateTime.toEpochMillis(armedShell.snoozedAt!),
          DateTime.toEpochMillis(armedShell.updatedAt),
        );
        assert.isFalse(armedShell.limitRecovery!.autoResume);
      }
      if (scenario === "independent-patches") {
        yield* TestClock.adjust("10 seconds");
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:patch-snooze"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, snooze: true },
        });
        let current = yield* projectionReads.getThreadProjection(threadId);
        assert.isTrue(current.thread.limitRecovery!.autoResume);
        assert.isTrue(current.thread.limitRecovery!.snooze);
        yield* TestClock.adjust("10 seconds");
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:patch-cancel-resume"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: false },
        });
        current = yield* projectionReads.getThreadProjection(threadId);
        assert.isFalse(current.thread.limitRecovery!.autoResume);
        assert.isTrue(current.thread.limitRecovery!.snooze);
        assert.equal(DateTime.toEpochMillis(current.thread.snoozedUntil!), Date.parse(resetAt));
        assert.equal(
          DateTime.toEpochMillis(current.thread.snoozedAt!),
          DateTime.toEpochMillis(current.thread.updatedAt),
        );
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:patch-resume"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: true },
        });
        armedShell = (yield* projectionReads.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        assert.isTrue(armedShell.limitRecovery!.autoResume);
        assert.isTrue(armedShell.limitRecovery!.snooze);
      }
      if (scenario === "manual-snooze") {
        yield* orchestrator({
          type: "thread.snooze",
          commandId: CommandId.make(`recovery:manual-snooze:${scenario}`),
          threadId,
          snoozedUntil: resetAt,
        });
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:manual-cancel:${scenario}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: false, snooze: false },
        });
        assert.equal(
          DateTime.toEpochMillis(
            (yield* projectionReads.getThreadProjection(threadId)).thread.snoozedUntil!,
          ),
          Date.parse(resetAt),
        );
        yield* orchestrator({
          type: "thread.unsnooze",
          commandId: CommandId.make(`recovery:manual-wake:${scenario}`),
          threadId,
          reason: "user",
        });
        assert.isNull((yield* projectionReads.getThreadProjection(threadId)).thread.snoozedUntil);
      }
      if (scenario === "wake") {
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:wake:${scenario}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: false, snooze: false },
        });
        assert.isNull((yield* projectionReads.getThreadProjection(threadId)).thread.snoozedUntil);
      }
      assert.isNull(limitRecoveryCommand(armedShell, true, DateTime.toEpochMillis(now)));
      yield* orchestrator({
        type: "message.dispatch",
        commandId: CommandId.make(`recovery:early:${scenario}`),
        messageId: MessageId.make(`recovery:early:${scenario}`),
        threadId,
        usageLimitContinuationOfRunId: run.id,
        text: "Continue where you left off.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "server",
      });
      assert.lengthOf(
        (yield* projectionReads.getThreadProjection(threadId)).runs,
        scenario === "queued-resume" ? 2 : 1,
      );
      yield* TestClock.adjust("1 minute");
      const resume = limitRecoveryCommand(
        armedShell,
        true,
        DateTime.toEpochMillis(yield* DateTime.now),
      );
      if (autoResume && scenario !== "cancel-resume-keep-snooze") assert.isNotNull(resume);
      else assert.isNull(resume);
      if (scenario === "snooze-race") {
        const wakeAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 1 }));
        yield* orchestrator({
          type: "thread.snooze",
          commandId: CommandId.make("recovery:raced-snooze"),
          threadId,
          snoozedUntil: wakeAt,
        });
        yield* orchestrator(resume!);
        assert.lengthOf((yield* projectionReads.getThreadProjection(threadId)).runs, 1);
        yield* TestClock.adjust("1 minute");
        const current = (yield* projectionReads.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        const freshResume = limitRecoveryCommand(
          current,
          true,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
        assert.isNotNull(freshResume);
        assert.notEqual(freshResume!.commandId, resume!.commandId);
        yield* orchestrator(freshResume!);
        yield* orchestrator(freshResume!);
        assert.lengthOf((yield* projectionReads.getThreadProjection(threadId)).runs, 2);
      }
      if (scenario === "expired-snooze") {
        const staleSnooze = yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:expired-snooze"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, snooze: true },
        }).pipe(Effect.exit);
        assert.equal(staleSnooze._tag, "Failure");
        const current = yield* projectionReads.getThreadProjection(threadId);
        assert.isNull(current.thread.snoozedUntil);
        assert.isFalse(current.thread.limitRecovery!.snooze);
        assert.isTrue(current.thread.limitRecovery!.autoResume);
      }

      if (scenario === "rearm")
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:cancel:${scenario}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: false },
        });
      if (scenario === "archive")
        yield* (yield* ThreadRetentionWrites)({
          type: "thread.archive",
          commandId: CommandId.make(`recovery:archive:${scenario}`),
          threadId,
        });
      if (scenario === "stop") {
        yield* orchestrator({
          type: "thread.stop",
          commandId: CommandId.make(`recovery:stop:${scenario}`),
          threadId,
        });
        const stoppedShell = (yield* projectionReads.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        assert.deepInclude(stoppedShell.limitRecovery, { runId: run.id, autoResume: false });
      }
      if (scenario === "replacement") {
        const current = yield* projectionReads.getThreadProjection(threadId);
        const error = current.turnItems.find((item) => item.type === "error")!;
        if (error.type !== "error") throw new Error("Expected provider error");
        yield* events.write({
          commandId: CommandId.make(`recovery:replacement:${scenario}`),
          events: [
            {
              id: EventId.make(`recovery:replacement:${scenario}`),
              type: "turn-item.updated",
              threadId,
              occurredAt: yield* DateTime.now,
              payload: {
                ...error,
                failure: {
                  ...error.failure,
                  class: "provider_error",
                  message: "A replacement failure.",
                },
              },
            },
          ],
        });
      }
      if (scenario === "rearm") {
        yield* orchestrator(resume!);
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:rearm:${scenario}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: true },
        });
        yield* orchestrator(resume!);
        assert.lengthOf((yield* projectionReads.getThreadProjection(threadId)).runs, 1);
        const rearmedShell = (yield* projectionReads.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        const freshResume = limitRecoveryCommand(
          rearmedShell,
          true,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
        assert.isNotNull(freshResume);
        assert.notEqual(freshResume!.commandId, resume!.commandId);
        yield* orchestrator(freshResume!);
        yield* orchestrator(freshResume!);
        assert.lengthOf((yield* projectionReads.getThreadProjection(threadId)).runs, 2);
      }
      const before = yield* projectionReads.getThreadProjection(threadId);
      if (resume !== null) {
        yield* orchestrator(resume);
        yield* orchestrator(resume);
      }
      const after = yield* projectionReads.getThreadProjection(threadId);
      if (
        scenario === "resume" ||
        scenario === "resume-started" ||
        scenario === "resume-untagged"
      ) {
        assert.deepInclude(after.messages.at(-1), {
          text: "Continue where you left off.",
          createdBy: "agent",
          creationSource: "server",
        });
        const continuation = after.runs.at(-1)!;
        assert.equal(continuation.status, "starting");
        if (scenario === "resume-started") {
          const startedAt = yield* DateTime.now;
          yield* events.write({
            events: [
              {
                id: EventId.make("recovery:continuation-started:resume-started"),
                type: "run.updated",
                threadId,
                runId: continuation.id,
                occurredAt: startedAt,
                payload: { ...continuation, status: "running", startedAt },
              },
              {
                id: EventId.make("recovery:continuation-accepted:resume-started"),
                type: "provider-turn.updated",
                threadId,
                runId: continuation.id,
                occurredAt: startedAt,
                payload: {
                  id: ProviderTurnId.make("recovery:continuation-turn:resume-started"),
                  providerThreadId: continuation.providerThreadId!,
                  nodeId: continuation.rootNodeId!,
                  runAttemptId: continuation.activeAttemptId,
                  nativeTurnRef: null,
                  ordinal: 1,
                  status: "running",
                  startedAt,
                  completedAt: null,
                },
              },
            ],
          });
        }
        if (scenario === "resume-untagged") {
          // A server older than the run tag stored the resume run without it.
          const { usageLimitContinuationOfRunId: _, ...untagged } = continuation;
          yield* events.write({
            events: [
              {
                id: EventId.make("recovery:continuation-untagged"),
                type: "run.updated",
                threadId,
                runId: continuation.id,
                occurredAt: yield* DateTime.now,
                payload: untagged,
              },
            ],
          });
        }
        yield* (yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService).reconcile(
          "startup",
        );
        const restartedShell = (yield* projectionReads.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        const retry = limitRecoveryCommand(
          restartedShell,
          true,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
        if (scenario === "resume-started") assert.isNull(retry);
        else assert(retry?.type === "message.dispatch");
        if (scenario === "resume") {
          assert.notEqual(retry!.commandId, resume!.commandId);
        } else {
          assert.equal(
            restartedShell.limitRecovery?.requestId,
            after.thread.limitRecovery?.requestId,
          );
        }
        if (retry !== null) {
          yield* orchestrator(retry);
          yield* orchestrator(retry);
        }
        const resumed = yield* projectionReads.getThreadProjection(threadId);
        const visible = createExecutionTurnItemVisibility({
          runs: resumed.runs,
          attempts: resumed.attempts,
          items: resumed.turnItems,
        });
        assert.deepEqual(
          resumed.turnItems.flatMap((item) =>
            item.type === "user_message" && visible(item) ? [item.runId] : [],
          ),
          [run.id, resumed.runs.at(-1)!.id],
        );
        assert.deepEqual(
          resumed.turnItems.flatMap((item) =>
            item.type === "system_notice" && item.title === "Server restarted" ? [item.runId] : [],
          ),
          scenario === "resume" ? [] : [continuation.id],
        );
        assert.deepEqual(
          resumed.runs.map((row) => row.status),
          scenario === "resume" ? ["failed", "cancelled", "starting"] : ["failed", "cancelled"],
        );
      }
      assert.lengthOf(
        after.runs,
        before.runs.length +
          (scenario === "resume" ||
          scenario === "resume-started" ||
          scenario === "resume-untagged" ||
          scenario === "queued-resume" ||
          scenario === "independent-patches" ||
          scenario === "expired-snooze"
            ? 1
            : 0),
      );
      assert.lengthOf(
        after.messages,
        before.messages.length +
          (scenario === "resume" ||
          scenario === "resume-started" ||
          scenario === "resume-untagged" ||
          scenario === "queued-resume" ||
          scenario === "independent-patches" ||
          scenario === "expired-snooze"
            ? 1
            : 0),
      );
      if (scenario === "stop") {
        assert.deepInclude(after.thread.limitRecovery, { runId: run.id, autoResume: false });
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const sweep = { now: yield* DateTime.now, autoResume: true, snooze: false };
        assert.isUndefined(
          (yield* projections.getLimitRecoveryCandidates(sweep)).find((row) => row.id === threadId),
        );
        yield* orchestrator({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:rearm-after-stop"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: true },
        });
        yield* resolveStoppedRecovery();
      }
      if (scenario === "queued-resume") {
        const held = after.runs[1]!;
        assert.equal(held.status, "queued");
        assert.isTrue(held.queueHeld);
        const continuation = after.runs[2]!;
        assert.equal(continuation.status, "starting");
        assert.equal(continuation.usageLimitContinuationOfRunId, run.id);
        const completedAt = yield* DateTime.now;
        yield* events.write({
          events: [
            {
              id: EventId.make("recovery:continuation-completed:queued-resume"),
              type: "run.updated",
              threadId,
              runId: continuation.id,
              occurredAt: completedAt,
              payload: { ...continuation, status: "completed", completedAt },
            },
          ],
        });
        yield* orchestrator({
          type: "queue.resume",
          commandId: CommandId.make("recovery:resume-held-after-limit:queued-resume"),
          threadId,
        });
        const resumed = yield* projectionReads.getThreadProjection(threadId);
        assert.deepEqual(
          resumed.runs.map((run) => run.id),
          [run.id, continuation.id, held.id],
        );
        assert.equal(resumed.runs[2]?.status, "starting");
        assert.isFalse(resumed.runs[2]?.queueHeld);
      }
    }),
  );
});

it.effect.each(["project-disabled", "removed"] as const)(
  "queue.resume holds a queued run when the Pi instance is %s",
  (reason) =>
    Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
      const events = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make(`queue-resume-${reason}-instance-thread`);
      const queuedModelSelection = {
        instanceId: alternateInstanceId,
        model: "gpt-5.5",
      } satisfies ModelSelection;

      yield* orchestrator({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId:
          reason === "project-disabled"
            ? queueResumeDisabledInstanceProjectId
            : ProjectId.make("other-project"),
        title: "Queue resume disabled instance",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:message:active`),
        threadId,
        messageId: MessageId.make(`${threadId}:message:active`),
        text: "Active",
        attachments: [],
        dispatchMode: { type: "defer_start" },
      });
      yield* orchestrator({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:message:queued`),
        threadId,
        messageId: MessageId.make(`${threadId}:message:queued`),
        text: "Queued",
        attachments: [],
        modelSelection: queuedModelSelection,
        dispatchMode: { type: "queue_after_active" },
      });

      const before = yield* projectionReads.getThreadProjection(threadId);
      const activeRun = before.runs.find((run) => run.status !== "queued")!;
      const queuedRun = before.runs.find((run) => run.status === "queued")!;
      if (reason === "removed") {
        const settings = yield* ServerSettingsService;
        yield* settings.updateProviderInstance({
          operation: "remove",
          instanceId: alternateInstanceId,
        });
      }
      const now = yield* DateTime.now;
      yield* events.write({
        events: [
          {
            id: EventId.make(`${threadId}:active-completed`),
            type: "run.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: now,
            payload: { ...activeRun, status: "completed", completedAt: now },
          },
        ],
      });

      yield* orchestrator({
        type: "queue.resume",
        commandId: CommandId.make(`${threadId}:resume`),
        threadId,
      });

      const resumed = yield* projectionReads.getThreadProjection(threadId);
      const resumedQueuedRun = resumed.runs.find((run) => run.id === queuedRun.id);
      assert.equal(
        resumedQueuedRun?.status,
        "queued",
        "a disabled instance must not start the queued run",
      );
      assert.isTrue(
        resumedQueuedRun?.queueHeld,
        "a refused resume re-holds the queue instead of leaving it looking resumable",
      );
    }).pipe(Effect.provide(layerQueueResumeDisabledInstanceTest)),
);
