import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import {
  scheduledTaskThreadMode,
  type OrchestratorMcpDeleteScheduledTaskInput,
  type OrchestratorMcpFailure,
  type OrchestratorMcpListScheduledTasksInput,
  type OrchestratorMcpRequestSecretInput,
  type OrchestratorMcpScheduledTask,
  type OrchestratorMcpScheduleTaskInput,
  type OrchestratorMcpUpdateScheduledTaskInput,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
} from "@exodus/contracts/legacy-ade";
import type { Project } from "@exodus/contracts/workspace";
import {
  TurnItemId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { SECRET_REQUEST_UNSAVED_NOTE } from "@exodus/contracts/access";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import * as ExodusMcpAccess from "../../../access/session/McpAccess.ts";
import * as Metrics from "../../../platform/observability/Metrics.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import type { ScheduledTaskService } from "./ScheduledTaskService.ts";
import type { SecretRequests } from "../../../access/secrets/SecretRequests.ts";
import type { ServerSettingsService } from "../../../host/settings/serverSettings.ts";
import type { GitVcsDriver } from "../../../workspace/source-control/git/driver/GitVcsDriver.ts";
import type { makeCallerContext } from "../../../transport/mcp/access/callerContext.ts";
import {
  interactionModeRank,
  resolveInteractionMode,
  resolveRuntimeMode,
  runtimeModeRank,
} from "../../../protocol/command/delegatedTaskModes.ts";
import type { McpInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
import {
  type CallerLimits,
  errorMessage,
  failure,
  threadManagementFailure,
} from "../../../transport/mcp/access/threadAccess.ts";
import { stableCommandId, stablePart } from "../../../transport/mcp/orchestrator/threadControl.ts";

const DEFAULT_SECRET_REQUEST_TIMEOUT_MS = 10 * 60 * 1_000;
const MAX_SECRET_REQUEST_TIMEOUT_MS = 60 * 60 * 1_000;
const SECRET_REQUEST_POLL_INTERVAL_MS = 500;

function scheduledTaskSummary(task: ScheduledTask, mayRun: boolean): OrchestratorMcpScheduledTask {
  return {
    scheduledTaskId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    projectId: task.projectId,
    boundThreadId: task.threadId,
    freshSession: scheduledTaskThreadMode(task) === "fresh_session",
    schedule: task.schedule,
    nextRunAt: task.nextRunAt,
    lastRunStatus: task.lastRunStatus,
    ...(task.webhook?.url == null || !mayRun || task.blockedByPolicy !== undefined
      ? {}
      : { webhookUrl: task.webhook.url }),
    ...(task.webhook === undefined
      ? {}
      : { webhookSignature: task.webhook.hasSecret ? "set" : "none" }),
    ...(task.blockedByPolicy === undefined ? {} : { blockedByPolicy: task.blockedByPolicy }),
  };
}

const withinLimits = (limits: CallerLimits, modes: CallerLimits) =>
  runtimeModeRank(modes.runtimeMode) <= runtimeModeRank(limits.runtimeMode) &&
  interactionModeRank(modes.interactionMode) <= interactionModeRank(limits.interactionMode);

const orchestrationFailure = (prefix?: string) =>
  Effect.mapError((error: unknown) =>
    failure(
      "orchestration_error",
      prefix === undefined ? errorMessage(error) : `${prefix}: ${errorMessage(error)}`,
    ),
  );

function assertBindableToCurrentThread(
  bindToCurrentThread: boolean | undefined,
  parent: Pick<OrchestrationV2ThreadProjection, "thread"> | undefined,
  projectId: ProjectId,
) {
  if (!bindToCurrentThread || (parent !== undefined && parent.thread.projectId === projectId)) {
    return Effect.void;
  }
  return Effect.fail(
    failure(
      "invalid_request",
      parent === undefined
        ? "bindToCurrentThread needs an agent running inside an Exodus thread."
        : "bindToCurrentThread binds to this thread, which belongs to a different project.",
    ),
  );
}

interface ScheduledTasksDependencies {
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "getThreadShell" | "getThreadRecords" | "dispatch"
  >;
  readonly callerContext: ReturnType<typeof makeCallerContext>;
  readonly scheduledTasks: Pick<
    ScheduledTaskService["Service"],
    "list" | "upsert" | "delete" | "readObservation"
  >;
  readonly gitDriver: Pick<
    GitVcsDriver["Service"],
    "resolveCommit" | "resolvePrimaryRemoteName" | "resolveDefaultBranchName"
  >;
  readonly serverSettings: Pick<ServerSettingsService["Service"], "getSettings">;
  readonly secretRequests: Pick<
    SecretRequests["Service"],
    "savePasted" | "saveToFile" | "savedRef"
  >;
  readonly requireProject: (projectId: ProjectId) => Effect.Effect<Project, OrchestratorMcpFailure>;
  readonly requestKey: (clientRequestId: string | undefined) => Effect.Effect<string>;
}

const readSecretRecords = <K extends "runs" | "turnItems">(
  threadManagement: ScheduledTasksDependencies["threadManagement"],
  threadId: ThreadId,
  fields: ReadonlyArray<K>,
) =>
  threadManagement
    .getThreadRecords(threadId, fields, { turnItemTypes: ["secret_request"], messageRoles: [] })
    .pipe(orchestrationFailure("Unable to read the secret request"));

// Shares OrchestratorMcpService.requestSecret's span while waiting for a user decision.
const awaitSecretRequestCard = Effect.fnUntraced(function* (
  threadManagement: ScheduledTasksDependencies["threadManagement"],
  threadId: ThreadId,
  runId: RunId,
  nodeId: NonNullable<OrchestrationV2ThreadProjection["runs"][number]["rootNodeId"]>,
  turnItemId: TurnItemId,
  requestedTimeoutMs: number | undefined,
  record: (status: "pending" | "cancelled") => Effect.Effect<unknown, OrchestratorMcpFailure>,
) {
  const closeCard = record("cancelled").pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not close a secret request card", { error: error.message }),
    ),
  );
  const timeoutMs = Math.min(
    requestedTimeoutMs ?? DEFAULT_SECRET_REQUEST_TIMEOUT_MS,
    MAX_SECRET_REQUEST_TIMEOUT_MS,
  );
  const answered = yield* Effect.gen(function* () {
    while (true) {
      const projection = yield* readSecretRecords(threadManagement, threadId, [
        "runs",
        "turnItems",
      ]);
      const item = projection.turnItems.find((candidate) => candidate.id === turnItemId);
      if (item?.type === "secret_request" && item.secretStatus !== "pending") {
        return item.secretStatus;
      }
      const current = projection.runs.find((candidate) => candidate.id === runId);
      // Stop waiting when the run finishes or a steering restart replaces its root node.
      if (
        current === undefined ||
        ThreadManagementService.isTerminalRunStatus(current.status) ||
        current.rootNodeId !== nodeId
      ) {
        yield* record("cancelled");
        return "cancelled" as const;
      }
      yield* Effect.sleep(Duration.millis(SECRET_REQUEST_POLL_INTERVAL_MS));
    }
  }).pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : closeCard)),
  );
  if (Option.isSome(answered)) return answered.value;
  yield* closeCard;
  return yield* readSecretRecords(threadManagement, threadId, ["turnItems"]).pipe(
    Effect.map((records) => {
      const item = records.turnItems.find((candidate) => candidate.id === turnItemId);
      return item?.type === "secret_request" &&
        (item.secretStatus === "saved" || item.secretStatus === "declined")
        ? item.secretStatus
        : ("timed_out" as const);
    }),
    Effect.orElseSucceed(() => "timed_out" as const),
  );
});

/** Only status (plus file path or secretRef when saved) reaches the agent, never the secret value. */
const makeRequestSecret = (
  deps: Pick<
    ScheduledTasksDependencies,
    "threadManagement" | "callerContext" | "secretRequests" | "requestKey"
  >,
) => {
  const { threadManagement, callerContext, secretRequests } = deps;
  const requestSecret = Effect.fn("OrchestratorMcpService.requestSecret")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpRequestSecretInput,
  ) {
    const { scope: threadScope, parent } = yield* callerContext.loadThreadCaller(
      scope,
      "request_secret",
    );
    const threadId = threadScope.thread.threadId;
    const run = ThreadManagementService.latestActiveRun(parent);
    if (
      run === undefined ||
      run.rootNodeId === null ||
      run.providerInstanceId !== threadScope.thread.providerInstanceId
    ) {
      return yield* failure(
        "parent_not_active",
        "Asking for a secret requires an active run owned by this MCP provider session.",
      );
    }
    if (
      input.fields !== undefined &&
      (input.value !== undefined || input.delivery === "secretRef")
    ) {
      return yield* failure(
        "invalid_request",
        '`fields` values are saved as files. Leave out `value` and `delivery: "secretRef"`.',
      );
    }
    const delivery = input.fields === undefined ? input.delivery : "file";
    // A secret the user already pasted needs no card: it goes straight to a file.
    if (input.value !== undefined) {
      if (input.delivery === "secretRef") {
        return yield* failure(
          "invalid_request",
          'A pasted `value` is saved as a file. Leave out `delivery: "secretRef"`.',
        );
      }
      const file = yield* secretRequests
        .savePasted({
          threadId,
          requestNamespace: scope.requestNamespace,
          requestKey: yield* deps.requestKey(input.clientRequestId),
          value: input.value,
        })
        .pipe(orchestrationFailure());
      yield* Effect.annotateCurrentSpan({ "secret_request.status": "saved_pasted" });
      yield* Metrics.increment(Metrics.secretRequestsTotal, { status: "saved_pasted" });
      return { status: "saved" as const, file };
    }
    const runId = run.id;
    const nodeId = run.rootNodeId;
    const key = `${runId}:${yield* deps.requestKey(input.clientRequestId)}`;
    const turnItemId = TurnItemId.make(
      `turn-item:secret-request:${stablePart(threadId)}:${stablePart(key)}`,
    );
    const record = (secretStatus: "pending" | "cancelled") =>
      threadManagement
        .dispatch({
          type: "secret_request.record",
          commandId: stableCommandId({
            scope,
            requestKey: key,
            operation: `secret-${secretStatus}`,
          }),
          threadId,
          runId,
          nodeId,
          turnItemId,
          label: input.label,
          reason: input.reason,
          ...(input.url === undefined ? {} : { url: input.url }),
          ...(input.placeholder === undefined ? {} : { placeholder: input.placeholder }),
          ...(delivery === "file" ? { delivery: "file" as const } : {}),
          ...(input.fields === undefined ? {} : { fields: input.fields }),
          secretStatus,
        })
        .pipe(orchestrationFailure("Could not record the secret request"));
    yield* record("pending");
    // Only this call can hand the agent its ref, so the card must not
    // outlive it: a timeout, a failed wait or an aborted call closes it as cancelled.
    const status = yield* awaitSecretRequestCard(
      threadManagement,
      threadId,
      runId,
      nodeId,
      turnItemId,
      input.timeoutMs,
      record,
    );
    yield* Effect.annotateCurrentSpan({ "secret_request.status": status });
    yield* Metrics.increment(Metrics.secretRequestsTotal, { status });
    if (status !== "saved") return { status, note: SECRET_REQUEST_UNSAVED_NOTE[status] };
    if (delivery === "file") {
      const saved = yield* secretRequests
        .saveToFile({ threadId, turnItemId })
        .pipe(orchestrationFailure());
      return { status, ...saved };
    }
    const secretRef = yield* secretRequests.savedRef({ threadId, turnItemId });
    if (Option.isNone(secretRef)) {
      return yield* failure(
        "orchestration_error",
        "The user saved the secret, but it could not be read. Ask again with a new clientRequestId.",
      );
    }
    return { status, secretRef: secretRef.value };
  });

  return requestSecret;
};

const refExists = (
  gitDriver: ScheduledTasksDependencies["gitDriver"],
  cwd: string,
  revision: string,
) =>
  gitDriver.resolveCommit({ cwd, revision }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const resolveScheduledTaskBaseRef = Effect.fn("OrchestratorMcpService.resolveScheduledTaskBaseRef")(
  function* (gitDriver: ScheduledTasksDependencies["gitDriver"], cwd: string) {
    const remoteName = yield* gitDriver
      .resolvePrimaryRemoteName(cwd)
      .pipe(Effect.orElseSucceed(() => null));
    const conventional = ["main", "master"];
    if (remoteName !== null) {
      const remoteDefault = yield* gitDriver
        .resolveDefaultBranchName(cwd, remoteName)
        .pipe(Effect.orElseSucceed(() => null));
      // Fetch does not update a recorded HEAD, so it can outlive the branch it names.
      for (const branch of remoteDefault === null
        ? conventional
        : [remoteDefault, ...conventional]) {
        // Launch resolves a bare name through a local branch's upstream, or else assumes `origin`.
        if (yield* refExists(gitDriver, cwd, `refs/remotes/${remoteName}/${branch}`)) {
          return `${remoteName}/${branch}`;
        }
      }
    }
    // Local-only repositories, or a remote with neither a usable HEAD nor a conventional branch.
    for (const branch of conventional) {
      if (yield* refExists(gitDriver, cwd, `refs/heads/${branch}`)) return branch;
    }
    return "main";
  },
);

const requireNativeScheduleThread = ExodusMcpAccess.requireNativeScheduleThread;

const projectDefaultModelSelection = Effect.fn(
  "OrchestratorMcpService.projectDefaultModelSelection",
)(function* (serverSettings: ScheduledTasksDependencies["serverSettings"], project: Project) {
  const settings = yield* serverSettings.getSettings.pipe(
    Effect.mapError(() => failure("orchestration_error", "Unable to read server settings.")),
  );
  const selection = resolveProjectSettings(settings, project.id, project).settings
    .defaultModelSelection;
  if (selection === null) {
    return yield* failure(
      "invalid_request",
      `Project ${project.id} has no default model, so this caller cannot pick one for it.`,
    );
  }
  return selection;
});

const scheduledTaskWorkspaceStrategy = Effect.fn(
  "OrchestratorMcpService.scheduledTaskWorkspaceStrategy",
)(function* (
  deps: Pick<ScheduledTasksDependencies, "gitDriver" | "requireProject">,
  boundToThread: boolean,
  projectId: ProjectId,
) {
  if (boundToThread) return { type: "root" as const };
  const { workspaceRoot } = yield* deps.requireProject(projectId);
  return {
    type: "worktree" as const,
    baseRef: yield* resolveScheduledTaskBaseRef(deps.gitDriver, workspaceRoot),
    startFromOrigin: true,
  };
});

export const makeScheduledTasks = (deps: ScheduledTasksDependencies) => {
  const { threadManagement, callerContext, scheduledTasks } = deps;

  const scheduledTaskRunModes = Effect.fn("OrchestratorMcpService.scheduledTaskRunModes")(
    function* (task: ScheduledTask) {
      const modes = [{ runtimeMode: task.runtimeMode, interactionMode: task.interactionMode }];
      if (task.threadId === null) return modes;
      const bound = yield* threadManagement
        .getThreadShell(task.threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      return bound === null || bound.deletedAt !== null ? modes : [...modes, bound];
    },
  );

  /**
   * Creation returns a webhook URL only to callers allowed to start its runs: never a read-only
   * client, and a thread caller only with a live turn at modes covering every mode the task runs at.
   */
  const summarizeScheduledTask = Effect.fn("OrchestratorMcpService.summarizeScheduledTask")(
    function* (
      scope: McpInvocationScope,
      parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined,
      limits: CallerLimits,
      task: ScheduledTask,
    ) {
      const live =
        parent === undefined
          ? scope.client?.access !== "read-only"
          : Exit.isSuccess(yield* Effect.exit(callerContext.assertLiveCaller(scope, parent)));
      const modes = yield* scheduledTaskRunModes(task).pipe(Effect.option);
      return scheduledTaskSummary(
        task,
        live && Option.isSome(modes) && modes.value.every((mode) => withinLimits(limits, mode)),
      );
    },
  );

  /**
   * A scheduled task the caller may change: one whose runs execute at modes no
   * broader than the caller's own, so editing its prompt cannot run work above
   * the caller's limits.
   */
  const loadScheduledTask = Effect.fn("OrchestratorMcpService.loadScheduledTask")(function* (
    scope: McpInvocationScope,
    scheduledTaskId: ScheduledTask["id"],
    limits: CallerLimits,
  ) {
    const { tasks } = yield* scheduledTasks
      .list()
      .pipe(orchestrationFailure("Could not load scheduled task"));
    const task = tasks.find((candidate) => candidate.id === scheduledTaskId);
    if (task === undefined) {
      return yield* failure("task_not_found", `Scheduled task ${scheduledTaskId} was not found.`);
    }
    const owner = yield* authorizeSchedule(scope, task);
    if (owner !== undefined) return { task, owner };
    for (const modes of yield* scheduledTaskRunModes(task)) {
      yield* resolveRuntimeMode(limits.runtimeMode, modes.runtimeMode);
      yield* resolveInteractionMode(limits.interactionMode, modes.interactionMode);
    }
    return { task, owner };
  });

  const authorizeSchedule = Effect.fn("OrchestratorMcpService.authorizeSchedule")(function* (
    scope: McpInvocationScope,
    task: ScheduledTask,
  ) {
    const owner = yield* ExodusMcpAccess.readScheduledTaskCaller(scope);
    yield* ExodusMcpAccess.authorizeTarget(scope, { projectId: task.projectId });
    const observation = yield* (
      scheduledTasks
        .readObservation?.(task)
        .pipe(orchestrationFailure("Could not read schedule ownership")) ?? Effect.undefined
    );
    if (owner === undefined && observation === undefined) {
      if (task.threadId != null || scheduledTaskThreadMode(task) === "fresh_session") {
        yield* requireNativeScheduleThread(scope, scope.thread?.threadId, task.projectId);
        if (task.threadId != null)
          yield* requireNativeScheduleThread(scope, task.threadId, task.projectId);
      }
      return;
    }
    if (
      owner === undefined ||
      observation?.subscription.exclusiveBotId !== owner.botId ||
      observation.subscription.status !== "active" ||
      observation.subscription.projectId !== task.projectId
    ) {
      return yield* failure(
        "capability_denied",
        "The caller does not own this Automation schedule.",
      );
    }
    return owner;
  });

  const scheduleTask = Effect.fn("OrchestratorMcpService.scheduleTask")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpScheduleTaskInput,
  ) {
    const owner = yield* ExodusMcpAccess.readScheduledTaskCaller(scope);
    const { parent, limits } = yield* callerContext.loadCaller(scope, ["runs"]);
    const projectId = yield* callerContext.resolveProjectTarget(parent, input.projectId);
    const bindToCurrentThread =
      owner === undefined &&
      (input.bindToCurrentThread ??
        (parent !== undefined && parent.thread.projectId === projectId));
    yield* callerContext.assertLiveCallerForOtherProject(scope, parent, projectId);
    yield* ExodusMcpAccess.authorizeTarget(scope, { projectId });
    const project = yield* deps.requireProject(projectId);
    yield* assertBindableToCurrentThread(bindToCurrentThread, parent, projectId);
    const threadId = bindToCurrentThread && parent !== undefined ? parent.thread.id : null;
    if (
      owner !== undefined &&
      (owner.projectId !== projectId ||
        input.bindToCurrentThread !== undefined ||
        input.freshSession !== undefined)
    ) {
      return yield* failure(
        "capability_denied",
        "Bot schedules use Automation Workers in the caller's authorized project.",
      );
    }
    if (threadId !== null || input.freshSession === true)
      yield* requireNativeScheduleThread(scope, parent?.thread.id, projectId);
    const modelSelection =
      parent?.thread.modelSelection ??
      (yield* projectDefaultModelSelection(deps.serverSettings, project));
    // Never end on a lone high surrogate, which renders as a broken character.
    const derivedTitle = (input.prompt.split("\n")[0]?.trim() ?? "")
      .slice(0, 80)
      .replace(/[\uD800-\uDBFF]$/, "");
    // Scope the idempotency key by provider session so two callers
    // reusing the same clientRequestId cannot collide on one task row.
    const commandId =
      input.clientRequestId === undefined
        ? undefined
        : stableCommandId({
            scope,
            requestKey: input.clientRequestId,
            operation: "schedule-task",
          });
    const upsertInput: ScheduledTaskUpsertInput = {
      title: input.title ?? (derivedTitle.length > 0 ? derivedTitle : "Scheduled task"),
      prompt: input.prompt,
      enabled: input.enabled ?? true,
      schedule: input.schedule,
      projectId,
      threadId,
      threadMode: input.freshSession
        ? "fresh_session"
        : bindToCurrentThread
          ? "continue"
          : "new_thread",
      workspaceStrategy: yield* scheduledTaskWorkspaceStrategy(
        deps,
        bindToCurrentThread,
        projectId,
      ),
      modelSelection,
      runtimeMode: limits.runtimeMode,
      interactionMode: limits.interactionMode,
      createdBy: "agent",
      creationSource: "mcp",
      ...(commandId === undefined ? {} : { commandId }),
    };
    const { task } = yield* scheduledTasks
      .upsert(upsertInput, undefined, owner)
      .pipe(orchestrationFailure("Could not schedule task"));
    return owner === undefined
      ? yield* summarizeScheduledTask(scope, parent, limits, task)
      : scheduledTaskSummary(task, false);
  });

  const listScheduledTasks = Effect.fn("OrchestratorMcpService.listScheduledTasks")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpListScheduledTasksInput,
  ) {
    yield* ExodusMcpAccess.readScheduledTaskCaller(scope);
    const { parent } = yield* callerContext.loadCaller(scope, []);
    const projectId =
      input.projectId ??
      (input.scheduledTaskId === undefined ? parent?.thread.projectId : undefined);
    if (projectId !== undefined) yield* ExodusMcpAccess.authorizeTarget(scope, { projectId });
    const { tasks } = yield* scheduledTasks
      .list()
      .pipe(orchestrationFailure("Could not list scheduled tasks"));
    const matching = tasks.filter(
      (task) =>
        (projectId === undefined || task.projectId === projectId) &&
        (input.scheduledTaskId === undefined || task.id === input.scheduledTaskId),
    );
    const visible = yield* Effect.filter(matching, (task) =>
      authorizeSchedule(scope, task).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.code === "capability_denied" && input.scheduledTaskId === undefined,
          () => Effect.succeed(false),
        ),
      ),
    );
    return { tasks: visible.map((task) => scheduledTaskSummary(task, false)) };
  });

  const updateScheduledTask = Effect.fn("OrchestratorMcpService.updateScheduledTask")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpUpdateScheduledTaskInput,
  ) {
    yield* ExodusMcpAccess.readScheduledTaskCaller(scope);
    const { parent, limits } = yield* callerContext.loadCaller(scope, ["runs"]);
    const { task: existing, owner } = yield* loadScheduledTask(
      scope,
      input.scheduledTaskId,
      limits,
    );
    yield* callerContext.assertLiveCallerForOtherProject(scope, parent, existing.projectId);
    yield* assertBindableToCurrentThread(input.bindToCurrentThread, parent, existing.projectId);
    // A save keeps a bound thread unless the task goes back to new threads, so this pair
    // would leave runs in the old thread.
    if (
      input.bindToCurrentThread === false &&
      input.freshSession === true &&
      existing.threadId !== null
    ) {
      return yield* failure(
        "invalid_request",
        "To move this task to a new thread with fresh sessions, first unbind it with bindToCurrentThread: false, then set freshSession: true in a second call.",
      );
    }
    const threadId =
      owner !== undefined
        ? null
        : input.bindToCurrentThread === undefined
          ? existing.threadId
          : input.bindToCurrentThread && parent !== undefined
            ? parent.thread.id
            : null;
    if (
      owner !== undefined &&
      (input.bindToCurrentThread !== undefined || input.freshSession !== undefined)
    ) {
      return yield* failure(
        "capability_denied",
        "Bot schedules cannot bind or reset a native conversation.",
      );
    }
    if (threadId !== null && threadId !== existing.threadId) {
      yield* requireNativeScheduleThread(scope, threadId, existing.projectId);
    }
    if (input.freshSession === true)
      yield* requireNativeScheduleThread(scope, scope.thread?.threadId, existing.projectId);
    // Reset the workspace only when the binding flips, so unbinding cannot leave runs in the shared checkout.
    const workspaceStrategy =
      (threadId === null) === (existing.threadId === null)
        ? existing.workspaceStrategy
        : yield* scheduledTaskWorkspaceStrategy(deps, threadId !== null, existing.projectId);
    const existingMode = scheduledTaskThreadMode(existing);
    const upsertInput: ScheduledTaskUpsertInput = {
      id: existing.id,
      requireExisting: true,
      title: input.title ?? existing.title,
      prompt: input.prompt ?? existing.prompt,
      enabled: input.enabled ?? existing.enabled,
      schedule: input.schedule ?? existing.schedule,
      projectId: existing.projectId,
      threadId,
      threadMode:
        owner !== undefined
          ? "new_thread"
          : input.freshSession === undefined && input.bindToCurrentThread === undefined
            ? existingMode
            : (input.freshSession ??
                (input.bindToCurrentThread !== false && existingMode === "fresh_session"))
              ? "fresh_session"
              : threadId === null &&
                  (input.bindToCurrentThread === false || existingMode === "new_thread")
                ? "new_thread"
                : "continue",
      workspaceStrategy,
      modelSelection: existing.modelSelection,
      runtimeMode: existing.runtimeMode,
      interactionMode: existing.interactionMode,
      createdBy: existing.createdBy,
      creationSource: existing.creationSource,
    };
    const { task } = yield* scheduledTasks
      .upsert(upsertInput, existing, owner)
      .pipe(orchestrationFailure("Could not update scheduled task"));
    return scheduledTaskSummary(task, false);
  });

  const deleteScheduledTask = Effect.fn("OrchestratorMcpService.deleteScheduledTask")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpDeleteScheduledTaskInput,
  ) {
    yield* ExodusMcpAccess.readScheduledTaskCaller(scope);
    const { parent, limits } = yield* callerContext.loadCaller(scope, ["runs"]);
    const { task: existing } = yield* loadScheduledTask(scope, input.scheduledTaskId, limits);
    yield* callerContext.assertLiveCallerForOtherProject(scope, parent, existing.projectId);
    yield* scheduledTasks
      .delete({ id: existing.id }, existing)
      .pipe(orchestrationFailure("Could not delete scheduled task"));
    return { scheduledTaskId: existing.id, deleted: true };
  });

  return {
    scheduleTask,
    listScheduledTasks,
    updateScheduledTask,
    deleteScheduledTask,
    requestSecret: makeRequestSecret(deps),
  };
};
