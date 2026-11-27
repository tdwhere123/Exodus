import {
  OrchestratorMcpFailure,
  type OrchestratorMcpDeleteScheduledTaskInput,
  type OrchestratorMcpDeleteScheduledTaskResult,
  type OrchestratorMcpListScheduledTasksInput,
  type OrchestratorMcpListScheduledTasksResult,
  type OrchestratorMcpScheduleTaskInput,
  type OrchestratorMcpScheduleTaskResult,
  type OrchestratorMcpUpdateScheduledTaskInput,
} from "@exodus/contracts/protocol/mcp";
import { type ScheduledTask } from "@exodus/contracts/legacy-ade";
import type { ScheduledTaskId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  PullRequestChecksState,
  PullRequestUnavailableError,
  PullRequestWatchUntil,
} from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type {
  McpInvocationContext,
  McpInvocationScope,
} from "../../../protocol/command/McpInvocationContext.ts";
import type {
  PullRequestTarget,
  PullRequestTargetError,
  ResolvedTarget,
} from "../../../workspace/source-control/pull-request/core/pullRequestTarget.ts";
import {
  PullRequestWatchFailedError,
  type PullRequestWatchFromSubagentError,
  type PullRequestWatchThreadNotFoundError,
} from "../../../workspace/source-control/pull-request/observation/pullRequestWatchEvaluation.ts";

export interface LegacyOrchestratorScheduledTaskMcpShape {
  readonly scheduleTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpScheduleTaskInput,
  ) => Effect.Effect<OrchestratorMcpScheduleTaskResult, OrchestratorMcpFailure>;
  readonly listScheduledTasks: (
    scope: McpInvocationScope,
    input: OrchestratorMcpListScheduledTasksInput,
  ) => Effect.Effect<OrchestratorMcpListScheduledTasksResult, OrchestratorMcpFailure>;
  readonly updateScheduledTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpUpdateScheduledTaskInput,
  ) => Effect.Effect<OrchestratorMcpScheduleTaskResult, OrchestratorMcpFailure>;
  readonly deleteScheduledTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpDeleteScheduledTaskInput,
  ) => Effect.Effect<OrchestratorMcpDeleteScheduledTaskResult, OrchestratorMcpFailure>;
}

const scheduledTasksUnavailable = Effect.fail(
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "Scheduled tasks are not registered in this runtime.",
  }),
);

export const LegacyOrchestratorScheduledTaskMcpExtension =
  Context.Reference<LegacyOrchestratorScheduledTaskMcpShape>(
    "@exodus/server/transport/mcp/access/legacyExtensions/LegacyOrchestratorScheduledTaskMcpExtension",
    {
      defaultValue: () => ({
        scheduleTask: () => scheduledTasksUnavailable,
        listScheduledTasks: () => scheduledTasksUnavailable,
        updateScheduledTask: () => scheduledTasksUnavailable,
        deleteScheduledTask: () => scheduledTasksUnavailable,
      }),
    },
  );

export interface LegacyThreadScheduledTaskMcpShape {
  readonly runScheduledTaskNow: (input: {
    readonly taskId: ScheduledTaskId;
  }) => Effect.Effect<
    {
      readonly taskId: ScheduledTaskId;
      readonly threadId: ThreadId | null;
      readonly link?: string;
      readonly lastRunStatus: ScheduledTask["lastRunStatus"];
      readonly lastRunError: ScheduledTask["lastRunError"];
      readonly runCount: ScheduledTask["runCount"];
      readonly nextRunAt: ScheduledTask["nextRunAt"];
    },
    OrchestratorMcpFailure,
    McpInvocationContext
  >;
}

export const LegacyThreadScheduledTaskMcpExtension =
  Context.Reference<LegacyThreadScheduledTaskMcpShape>(
    "@exodus/server/transport/mcp/access/legacyExtensions/LegacyThreadScheduledTaskMcpExtension",
    {
      defaultValue: () => ({
        runScheduledTaskNow: () => scheduledTasksUnavailable,
      }),
    },
  );

export interface LegacyPullRequestWatchMcpShape {
  readonly setWatching: (input: {
    readonly threadId: ThreadId;
    readonly target: PullRequestTarget;
    readonly watching: boolean;
    readonly until?: PullRequestWatchUntil | undefined;
  }) => Effect.Effect<
    ResolvedTarget & {
      readonly watching: boolean;
      readonly wasWatching: boolean;
      readonly state?: "merged" | "closed";
      readonly checksState?: PullRequestChecksState;
    },
    | PullRequestWatchFailedError
    | PullRequestWatchFromSubagentError
    | PullRequestWatchThreadNotFoundError
    | PullRequestTargetError
    | PullRequestUnavailableError
  >;
}

export const LegacyPullRequestWatchMcpExtension =
  Context.Reference<LegacyPullRequestWatchMcpShape>(
    "@exodus/server/transport/mcp/access/legacyExtensions/LegacyPullRequestWatchMcpExtension",
    {
      defaultValue: () => ({
        setWatching: () =>
          Effect.fail(
            new PullRequestWatchFailedError({
              cause: "Pull request watching is not registered in this runtime.",
            }),
          ),
      }),
    },
  );
