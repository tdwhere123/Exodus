import {
  EnvironmentId,
  MessageId,
  RunId,
  RuntimeRequestId,
  ProviderThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  presentThreadShell,
  resolveThreadWorkingStartedAt,
} from "../../../../src/execution/engine/projection/models.ts";
import { v2Projection, v2ThreadShell } from "../../../testkit/orchestrationV2TestFixtures.ts";
import {
  deriveLatestThreadRun,
  deriveThreadRuntime,
} from "../../../../src/execution/engine/runtime/threadExecution.ts";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "../../../../src/execution/engine/projection/models.ts";

function isThreadWorking(shell: EnvironmentThreadShell): boolean {
  if (shell.hasPendingApprovals || shell.hasPendingUserInput) return false;
  if (shell.pendingSubagentRequest != null) return false;
  if (!threadRuntimeIsActive(shell.runtime) && shell.runtime?.status !== "idle") return false;
  const run = shell.latestRun;
  const runSettled =
    run !== null &&
    run.status !== "preparing" &&
    run.status !== "queued" &&
    run.status !== "starting" &&
    run.status !== "running" &&
    run.status !== "waiting" &&
    shell.runtime?.activeRunId !== run.runId;
  return !(shell.interactionMode === "plan" && shell.hasActionableProposedPlan && runSettled);
}

function canSnooze(shell: EnvironmentThreadShell): boolean {
  if (shell.hasPendingApprovals) return false;
  const request = shell.source.pendingRuntimeRequest;
  if (request != null && request.kind !== "user_input") return false;
  if (shell.pendingSubagentRequest != null) return false;
  return true;
}

function effectiveSnoozed(
  shell: EnvironmentThreadShell,
  options: { readonly now: string },
): boolean {
  if (shell.snoozedUntil == null) return false;
  const wakeAtMs = Date.parse(shell.snoozedUntil);
  if (Number.isNaN(wakeAtMs) || wakeAtMs <= Date.parse(options.now)) return false;
  if (shell.hasPendingApprovals) return false;
  const request = shell.source.pendingRuntimeRequest;
  if (request != null && request.kind !== "user_input") return false;
  if (shell.hasPendingUserInput || request?.kind === "user_input") {
    const questionAt =
      request?.kind === "user_input" ? DateTime.formatIso(request.createdAt) : null;
    if (
      shell.snoozedAt == null ||
      questionAt == null ||
      !(Date.parse(questionAt) <= Date.parse(shell.snoozedAt))
    ) {
      return false;
    }
  }
  return true;
}

const environmentId = EnvironmentId.make("environment-v2");

describe("V2 client presentation", () => {
  it("an async question allows snooze and wakes an older snooze", () => {
    const runId = RunId.make("run-async-question");
    const running = {
      ...v2ThreadShell,
      snoozedAt: DateTime.makeUnsafe("2026-06-19T23:59:00.000Z"),
      snoozedUntil: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      latestRunId: runId,
      activeRunId: runId,
      status: "running" as const,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("request-async-question"),
        kind: "user_input" as const,
        createdAt: v2ThreadShell.updatedAt,
        blocking: false,
      },
    };
    const active = presentThreadShell(environmentId, running);
    expect(active.hasPendingUserInput).toBe(true);
    expect(isThreadWorking(active)).toBe(false);
    expect(canSnooze(active)).toBe(true);

    const completed = presentThreadShell(environmentId, {
      ...running,
      activeRunId: null,
      status: "completed",
    });
    expect(completed.hasPendingUserInput).toBe(true);
    expect(isThreadWorking(completed)).toBe(false);
    expect(effectiveSnoozed(active, { now: "2026-06-20T00:05:00.000Z" })).toBe(false);
  });

  it("moves a running thread with any question out of Working", () => {
    for (const capability of [{ blocking: false }, { blocking: true }, {}]) {
      const shell = presentThreadShell(environmentId, {
        ...v2ThreadShell,
        latestRunId: RunId.make("run-blocking-question"),
        activeRunId: RunId.make("run-blocking-question"),
        status: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("request-blocking-question"),
          kind: "user_input",
          createdAt: v2ThreadShell.updatedAt,
          ...capability,
        },
      });
      expect(shell.hasPendingUserInput).toBe(true);
      expect(isThreadWorking(shell)).toBe(false);
    }
  });

  it("parks a thread that never ran at idle while a pull request watch holds it", () => {
    const watch = {
      taskId: "pull-request-watch:github.com/acme/app#1",
      kind: "monitor" as const,
      awaited: true as const,
    };
    const watched = presentThreadShell(environmentId, {
      ...v2ThreadShell,
      latestRunId: null,
      activeProviderThreadId: null,
      activeRunId: null,
      status: "idle",
      pendingBackgroundTasks: [watch],
    });
    expect(watched.runtime).toMatchObject({ status: "idle", activeRunId: null });
    expect(
      presentThreadShell(environmentId, {
        ...v2ThreadShell,
        latestRunId: null,
        activeProviderThreadId: null,
        status: "idle",
        pendingBackgroundTasks: [],
      }).runtime,
    ).toBeNull();
  });

  it("keeps an idle thread without runs out of Working", () => {
    const idle = presentThreadShell(environmentId, {
      ...v2ThreadShell,
      activeProviderThreadId: ProviderThreadId.make("provider-thread-idle"),
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingBackgroundTasks: [],
    });
    expect(isThreadWorking(idle)).toBe(false);
  });

  it.each([
    { kinds: ["command"], expected: "completed" },
    { kinds: ["command", "subagent"], expected: "idle" },
    { kinds: ["background_task"], expected: "idle" },
  ] as const)("presents a completed shell with $kinds as $expected", ({ kinds, expected }) => {
    const pendingBackgroundTasks = kinds.map((kind, index) => ({
      taskId: `bg-${index}`,
      kind,
    }));
    const shell = presentThreadShell(environmentId, {
      ...v2ThreadShell,
      latestRunId: RunId.make("run-completed"),
      activeRunId: null,
      status: "completed",
      pendingBackgroundTasks,
    });

    expect(shell.latestRun?.status).toBe("completed");
    expect(shell.runtime).toMatchObject({ status: expected, activeRunId: null });
    expect(shell.pendingBackgroundTasks).toEqual(pendingBackgroundTasks);
  });

  it.each(["running", "waiting"] as const)(
    "preserves shell %s while only commands remain in the roster",
    (status) => {
      const runId = RunId.make("run-command");
      const shell = presentThreadShell(environmentId, {
        ...v2ThreadShell,
        latestRunId: runId,
        activeRunId: runId,
        status,
        pendingBackgroundTasks: [{ taskId: "dev-server", kind: "command" }],
      });

      expect(shell.latestRun?.status).toBe(status);
      expect(shell.runtime).toMatchObject({ status, activeRunId: runId });
      expect(shell.pendingBackgroundTasks).toEqual([{ taskId: "dev-server", kind: "command" }]);
    },
  );

  it("keeps a failed latest run failed while background tasks are still pending", () => {
    const shell = presentThreadShell(environmentId, {
      ...v2ThreadShell,
      latestRunId: RunId.make("run-failed"),
      activeRunId: null,
      status: "failed",
      lastError: "Provider turn failed",
      pendingBackgroundTasks: [
        { taskId: "bg-1", description: "Watch build", kind: "monitor", awaited: true },
      ],
    });

    expect(shell.runtime).toMatchObject({ status: "failed", lastError: "Provider turn failed" });
    expect(shell.pendingBackgroundTasks).toHaveLength(1);
  });

  it("keeps an older active run visible over a newer cancelled run", () => {
    const activeRunId = RunId.make("run-active");
    const cancelledRunId = RunId.make("run-cancelled");
    const shell = presentThreadShell(environmentId, {
      ...v2ThreadShell,
      latestRunId: cancelledRunId,
      latestRunStartedAt: null,
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:05:00.000Z"),
      activeRunId,
      activityRunStatus: "running",
      status: "cancelled",
      pendingBackgroundTasks: [],
    });

    expect(shell.latestRun).toMatchObject({ runId: cancelledRunId, status: "cancelled" });
    expect(shell.runtime).toMatchObject({
      status: "running",
      activeRunId,
    });
  });

  it("keeps a post-settlement background roster ahead of activity status", () => {
    const activeRunId = RunId.make("run-active");
    const shell = presentThreadShell(environmentId, {
      ...v2ThreadShell,
      latestRunId: RunId.make("run-cancelled"),
      activeRunId,
      activityRunStatus: "running",
      status: "cancelled",
      pendingBackgroundTasks: [
        { taskId: "bg-activity", description: "background work", kind: "background_task" },
      ],
    });

    expect(shell.runtime).toMatchObject({ status: "idle", activeRunId });
  });

  it("parks runtime idle over stale shell running when the roster is nonempty", () => {
    const runId = RunId.make("run-stale-running");
    const shell = presentThreadShell(environmentId, {
      ...v2ThreadShell,
      latestRunId: runId,
      activeRunId: runId,
      status: "running",
      pendingBackgroundTasks: [
        { taskId: "bg-1", description: "Watch build", kind: "monitor", awaited: true },
      ],
    });

    expect(shell.latestRun).toMatchObject({ runId, status: "running" });
    expect(shell.runtime).toMatchObject({
      status: "idle",
      activeRunId: runId,
    });
    expect(shell.pendingBackgroundTasks).toEqual([
      { taskId: "bg-1", description: "Watch build", kind: "monitor", awaited: true },
    ]);
  });

  it("derives execution summaries without wrapping or copying the projection", () => {
    const runId = RunId.make("run-1");
    const now = DateTime.makeUnsafe("2026-06-20T01:00:00.000Z");
    const projection = {
      ...v2Projection,
      runs: [
        {
          id: runId,
          threadId: v2Projection.thread.id,
          ordinal: 1,
          providerInstanceId: v2Projection.thread.providerInstanceId,
          modelSelection: v2Projection.thread.modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make("message-user"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running" as const,
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      messages: [
        {
          id: MessageId.make("message-user"),
          threadId: v2Projection.thread.id,
          runId,
          nodeId: null,
          role: "user" as const,
          text: "Hello",
          attachments: [],
          streaming: false,
          createdBy: "user" as const,
          creationSource: "web" as const,
          createdAt: now,
          updatedAt: now,
        },
      ],
      updatedAt: now,
    };

    expect(deriveLatestThreadRun(projection)).toMatchObject({
      runId,
      status: "running",
      requestedAt: "2026-06-20T01:00:00.000Z",
      assistantMessageId: null,
    });
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "running",
      activeRunId: runId,
      providerInstanceId: projection.thread.providerInstanceId,
    });
    for (const status of ["queued", "cancelled"] as const) {
      const later = DateTime.add(now, { hours: 1 });
      const latest = {
        ...projection.runs[0]!,
        id: RunId.make("newer-run"),
        ordinal: 2,
        status,
        requestedAt: later,
        startedAt: null,
        completedAt: status === "cancelled" ? later : null,
      };
      const detail = { ...projection, runs: [...projection.runs, latest], updatedAt: later };
      const shell = presentThreadShell(environmentId, {
        ...v2ThreadShell,
        latestRunId: latest.id,
        latestRunStartedAt: null,
        latestRunRequestedAt: later,
        latestRunCompletedAt: latest.completedAt,
        status,
        activeRunId: runId,
        activityRunStatus: "running",
        activityRunStartedAt: now,
        updatedAt: later,
      });
      expect(resolveThreadWorkingStartedAt(shell)).toBe(DateTime.formatIso(now));
      expect(
        resolveThreadWorkingStartedAt({
          latestRun: deriveLatestThreadRun(detail),
          runtime: deriveThreadRuntime(detail),
        }),
      ).toBe(resolveThreadWorkingStartedAt(shell));
      const stopped = {
        ...detail,
        runs: detail.runs.map((run) => ({
          ...run,
          status: "completed" as const,
          completedAt: later,
        })),
      };
      expect(
        resolveThreadWorkingStartedAt({
          latestRun: deriveLatestThreadRun(stopped),
          runtime: deriveThreadRuntime(stopped),
        }),
      ).toBeNull();
    }
  });
});
