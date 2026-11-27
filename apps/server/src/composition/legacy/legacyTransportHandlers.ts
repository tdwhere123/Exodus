import { OrchestrationDispatchCommandError } from "@exodus/contracts/execution";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  authorizeScheduledTask,
  readScheduledTaskCaller,
} from "../../access/session/McpAccess.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import * as ThreadManagementService from "../../execution/engine/threads/ThreadManagementService.ts";
import * as PullRequestWatchService from "../../legacy-ade/pull-request-watch/PullRequestWatchService.ts";
import * as ScheduledTasks from "../../legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.ts";
import { makeScheduledTasks } from "../../legacy-ade/scheduled-tasks/schedule/scheduledTasks.ts";
import * as ScratchThreadPromotion from "../../legacy-ade/threads/ScratchThreadPromotion.ts";
import * as McpInvocationContext from "../../protocol/command/McpInvocationContext.ts";
import { makeCallerContext } from "../../transport/mcp/access/callerContext.ts";
import {
  LegacyOrchestratorScheduledTaskMcpExtension,
  LegacyPullRequestWatchMcpExtension,
  LegacyThreadScheduledTaskMcpExtension,
} from "../../transport/mcp/access/legacyExtensions.ts";
import {
  assertFullAccess,
  assertTargetWithinLimits,
  failure,
  readCaller,
  threadManagementFailure,
  unavailable,
} from "../../transport/mcp/access/threadAccess.ts";
import { LegacyCollaborationRpcExtension } from "../../transport/ws/handlers/collaborationHandlers.ts";
import { LegacyScratchThreadPromotionExtension } from "../../transport/ws/handlers/projectWorkspaceHandlers.ts";
import { withVisibleWebhookUrls } from "../../transport/ws/session/rpcSessionSetup.ts";
import * as ProjectService from "../../workspace/project/store/ProjectService.ts";
import * as GitVcsDriver from "../../workspace/source-control/git/driver/GitVcsDriver.ts";

export const layerLegacyCollaborationWsExtension = Layer.effect(
  LegacyCollaborationRpcExtension,
  Effect.gen(function* () {
    const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
    return ({ currentSession }) =>
      Effect.succeed({
        [WS_METHODS.scheduledTasksSubscribe]: (_input) =>
          scheduledTasks
            .subscribeList()
            .pipe(Stream.map((result) => withVisibleWebhookUrls(currentSession.scopes, result))),
        [WS_METHODS.scheduledTasksUpsert]: (input) => scheduledTasks.upsert(input),
        [WS_METHODS.scheduledTasksSetEnabled]: (input) =>
          Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
            Effect.andThen(scheduledTasks.setEnabled(input)),
          ),
        [WS_METHODS.scheduledTasksDelete]: (input) =>
          Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
            Effect.andThen(scheduledTasks.delete(input)),
          ),
        [WS_METHODS.scheduledTasksRunNow]: (input) =>
          Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
            Effect.andThen(scheduledTasks.runNow(input)),
          ),
        [WS_METHODS.scheduledTasksRotateWebhookToken]: (input) =>
          Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
            Effect.andThen(scheduledTasks.rotateWebhookToken(input)),
          ),
        [WS_METHODS.scheduledTasksListWebhookDeliveries]: (input) =>
          Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
            Effect.andThen(scheduledTasks.listWebhookDeliveries(input)),
          ),
        [WS_METHODS.scheduledTasksGetWebhookDelivery]: (input) =>
          Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
            Effect.andThen(scheduledTasks.getWebhookDelivery(input)),
          ),
      });
  }),
);

export const layerLegacyScratchPromotionWsExtension = Layer.effect(
  LegacyScratchThreadPromotionExtension,
  Effect.gen(function* () {
    const scratchThreadPromotion = yield* ScratchThreadPromotion.ScratchThreadPromotion;
    return (input) =>
      scratchThreadPromotion
        .promote(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestrationDispatchCommandError({ message: cause.message, cause }),
          ),
        );
  }),
);

export const layerLegacyWsExtensions = Layer.merge(
  layerLegacyCollaborationWsExtension,
  layerLegacyScratchPromotionWsExtension,
);

const captureOptionalSql = (sql: Option.Option<SqlClient.SqlClient>) => {
  const provide = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Option.isNone(sql)
      ? effect
      : Effect.serviceOption(SqlClient.SqlClient).pipe(
          Effect.flatMap((active) =>
            Option.isSome(active) ? effect : Effect.provideService(effect, SqlClient.SqlClient, sql.value),
          ),
        );
  return provide;
};

export const layerOrchestratorScheduledTaskMcpExtension = Layer.effect(
  LegacyOrchestratorScheduledTaskMcpExtension,
  Effect.gen(function* () {
    const scheduledTaskService = yield* ScheduledTasks.ScheduledTaskService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const gitDriver = yield* GitVcsDriver.GitVcsDriver;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const projects = yield* ProjectService.ProjectService;
    const withCapturedSql = captureOptionalSql(yield* Effect.serviceOption(SqlClient.SqlClient));
    const wrapWithCapturedSql = <Args extends ReadonlyArray<unknown>, A, E>(
      fn: (...args: Args) => Effect.Effect<A, E>,
    ) =>
      // Untraced: the wrapped scheduled-task method already establishes its own operation span.
      Effect.fnUntraced(function* (...args: Args) {
        return yield* withCapturedSql(fn(...args));
      });
    const requireProject = (projectId: ProjectId) =>
      projects.getById(projectId).pipe(
        Effect.mapError((error) =>
          failure("orchestration_error", `Unable to read project ${projectId}: ${error.message}`),
        ),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(failure("invalid_request", `Project ${projectId} was not found.`)),
            onSome: Effect.succeed,
          }),
        ),
      );
    const callerContext = makeCallerContext(threadManagement);
    const { scheduleTask, listScheduledTasks, updateScheduledTask, deleteScheduledTask } =
      makeScheduledTasks({
        threadManagement,
        callerContext,
        mapThreadManagementError: threadManagementFailure,
        scheduledTasks: scheduledTaskService,
        gitDriver,
        serverSettings,
        requireProject,
      });

    return {
      scheduleTask: wrapWithCapturedSql(scheduleTask),
      listScheduledTasks: wrapWithCapturedSql(listScheduledTasks),
      updateScheduledTask: wrapWithCapturedSql(updateScheduledTask),
      deleteScheduledTask: wrapWithCapturedSql(deleteScheduledTask),
    };
  }),
);

export const layerThreadScheduledTaskMcpExtension = Layer.effect(
  LegacyThreadScheduledTaskMcpExtension,
  Effect.gen(function* () {
    const scheduler = yield* ScheduledTasks.ScheduledTaskService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const withCapturedSql = captureOptionalSql(yield* Effect.serviceOption(SqlClient.SqlClient));
    return {
      runScheduledTaskNow: Effect.fn("LegacyThreadScheduledTaskMcpExtension.runScheduledTaskNow")(
        function* (input) {
          const caller = yield* readCaller().pipe(
            Effect.provideService(ThreadManagementService.ThreadManagementService, threadManagement),
          );
          const { scope } = caller;
          const owner = yield* readScheduledTaskCaller(scope);
          if (owner === undefined) {
            yield* assertFullAccess(
              caller,
              "Changing projects or environment settings needs a live full-access/default calling thread or a full-access client.",
            );
          }
          const { tasks } = yield* scheduler.list().pipe(Effect.mapError(unavailable));
          const target = tasks.find((task) => task.id === input.taskId);
          if (target === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "The scheduled task was not found.",
            });
          }
          yield* withCapturedSql(
            authorizeScheduledTask(scope, target, scheduler.readObservation),
          );
          if (owner !== undefined) {
            yield* assertTargetWithinLimits(caller.limits, { ...target, id: owner.threadId });
          }
          const { task, threadId } = yield* scheduler
            .runNow({ id: input.taskId }, target)
            .pipe(
              Effect.mapError(
                (error) =>
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: error.message,
                  }),
              ),
            );
          return {
            taskId: task.id,
            threadId,
            ...(threadId === null
              ? {}
              : {
                  link: McpInvocationContext.threadLinkFor(scope, threadId),
                }),
            lastRunStatus: task.lastRunStatus,
            lastRunError: task.lastRunError,
            runCount: task.runCount,
            nextRunAt: task.nextRunAt,
          };
        },
      ),
    };
  }),
);

export const layerPullRequestWatchMcpExtension = Layer.effect(
  LegacyPullRequestWatchMcpExtension,
  Effect.map(PullRequestWatchService.PullRequestWatchService, (service) => ({
    setWatching: service.setWatching,
  })),
).pipe(Layer.provide(PullRequestWatchService.layer));

export const layerLegacyMcpExtensions = Layer.mergeAll(
  layerOrchestratorScheduledTaskMcpExtension,
  layerThreadScheduledTaskMcpExtension,
  layerPullRequestWatchMcpExtension,
);

export const layerLegacyTransportHandlers = Layer.merge(
  layerLegacyWsExtensions,
  layerLegacyMcpExtensions,
);
