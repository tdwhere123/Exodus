import type { NodeId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpCapabilitiesInput,
  type OrchestratorMcpCapabilitiesResult,
  type OrchestratorMcpCreateThreadsInput,
  type OrchestratorMcpCreateThreadsResult,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpDelegateTaskResult,
  type OrchestratorMcpDeleteScheduledTaskInput,
  type OrchestratorMcpDeleteScheduledTaskResult,
  type OrchestratorMcpListScheduledTasksInput,
  type OrchestratorMcpListScheduledTasksResult,
  type OrchestratorMcpRequestSecretInput,
  type OrchestratorMcpRequestSecretResult,
  type OrchestratorMcpScheduleTaskInput,
  type OrchestratorMcpScheduleTaskResult,
  type OrchestratorMcpTaskCancelInput,
  type OrchestratorMcpTaskCancelResult,
  type OrchestratorMcpThreadInterruptInput,
  type OrchestratorMcpThreadInterruptResult,
  type OrchestratorMcpThreadListInput,
  type OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadReadInput,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadSendInput,
  type OrchestratorMcpThreadSendResult,
  type OrchestratorMcpThreadWaitInput,
  type OrchestratorMcpThreadWaitResult,
  type OrchestratorMcpUpdateScheduledTaskInput,
} from "@exodus/contracts/legacy-ade";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProviderAdapterRegistry from "../../../execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../../execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as RemoteDelegation from "../../../host/connection/peer/RemoteDelegation.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import * as ProviderRegistry from "../../../execution/provider/registry/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.ts";
import * as SecretRequests from "../../../access/secrets/SecretRequests.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as GitVcsDriver from "../../../workspace/source-control/git/driver/GitVcsDriver.ts";
import { makeCallerContext } from "../access/callerContext.ts";
import type { McpInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
import { makeCapabilities } from "../orchestrator/capabilities.ts";
import { makeDelegation } from "../orchestrator/delegation.ts";
import { makeDelegationStatus } from "../orchestrator/delegationStatus.ts";
import { makeScheduledTasks } from "../../../legacy-ade/scheduled-tasks/schedule/scheduledTasks.ts";
import { makeThreadControl } from "../orchestrator/threadControl.ts";
import { makeThreadCreation } from "../orchestrator/threadCreation.ts";
import { makeThreadRead } from "../orchestrator/threadRead.ts";
import { errorMessage, failure } from "../access/threadAccess.ts";

export { isThreadManagementError, threadManagementFailure } from "../access/threadAccess.ts";
export { requireAdvertisedModel, withWorkspaceModels } from "../orchestrator/capabilities.ts";

export interface OrchestratorMcpServiceShape {
  readonly capabilities: (
    scope: McpInvocationScope,
    input?: OrchestratorMcpCapabilitiesInput,
  ) => Effect.Effect<OrchestratorMcpCapabilitiesResult, OrchestratorMcpFailure>;
  readonly delegateTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpDelegateTaskInput,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly taskStatus: (
    scope: McpInvocationScope,
    taskId: NodeId,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly cancelTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpTaskCancelInput,
  ) => Effect.Effect<OrchestratorMcpTaskCancelResult, OrchestratorMcpFailure>;
  readonly createThreads: (
    scope: McpInvocationScope,
    input: OrchestratorMcpCreateThreadsInput,
  ) => Effect.Effect<OrchestratorMcpCreateThreadsResult, OrchestratorMcpFailure>;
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
  /** Only status reaches the agent, never this value. */
  readonly requestSecret: (
    scope: McpInvocationScope,
    input: OrchestratorMcpRequestSecretInput,
  ) => Effect.Effect<OrchestratorMcpRequestSecretResult, OrchestratorMcpFailure>;
  readonly listThreads: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadListInput,
  ) => Effect.Effect<OrchestratorMcpThreadListResult, OrchestratorMcpFailure>;
  readonly readThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadReadInput,
  ) => Effect.Effect<OrchestratorMcpThreadReadResult, OrchestratorMcpFailure>;
  readonly sendToThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadSendInput,
  ) => Effect.Effect<OrchestratorMcpThreadSendResult, OrchestratorMcpFailure>;
  readonly waitForThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadWaitInput,
  ) => Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>;
  readonly interruptThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadInterruptInput,
  ) => Effect.Effect<OrchestratorMcpThreadInterruptResult, OrchestratorMcpFailure>;
}

export class OrchestratorMcpService extends Context.Service<
  OrchestratorMcpService,
  OrchestratorMcpServiceShape
>()("@exodus/server/transport/mcp/services/OrchestratorMcpService") {}

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const providerAdapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const scheduledTaskService = yield* ScheduledTaskService.ScheduledTaskService;
  const projects = yield* ProjectService.ProjectService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const gitDriver = yield* GitVcsDriver.GitVcsDriver;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const remoteDelegation = yield* RemoteDelegation.RemoteDelegation;
  const secretRequests = yield* SecretRequests.SecretRequests;
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const withCapturedSql = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Option.isNone(sql)
      ? effect
      : Effect.serviceOption(SqlClient.SqlClient).pipe(
          Effect.flatMap((active) =>
            Option.isSome(active)
              ? effect
              : Effect.provideService(effect, SqlClient.SqlClient, sql.value),
          ),
        );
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

  // A dispatcher thread holds thousands of tasks, each with its full prompt; read only the ones named.
  const loadTasks = (threadId: ThreadId, taskIds: ReadonlyArray<NodeId>) =>
    threadManagement.getThreadRecords(threadId, ["subagents"], { subagentIds: taskIds }).pipe(
      Effect.map(({ subagents }) => subagents),
      Effect.mapError((error) =>
        failure("orchestration_error", `Unable to read thread ${threadId}: ${errorMessage(error)}`),
      ),
    );

  const requestKey = (clientRequestId: string | undefined): Effect.Effect<string> =>
    clientRequestId === undefined ? random.uuidV4() : Effect.succeed(clientRequestId);

  const {
    capabilities,
    loadProviders,
    parentWorkspaceCwd,
    resolveTargetRechecking,
    assertTargetEnabledForProject,
  } = makeCapabilities({
    threadManagement,
    callerContext,
    providerRegistry,
    providerAdapters,
    projects,
    serverSettings,
  });

  const status = makeDelegationStatus({
    threadManagement,
    callerContext,
    remoteDelegation,
    loadTasks,
    requestKey,
  });
  const { taskStatus, acknowledgeReadTaskResults } = status;

  const { delegateTask, cancelTask } = makeDelegation({
    threadManagement,
    callerContext,
    remoteDelegation,
    threadLaunch,
    gitDriver,
    status,
    loadTasks,
    requestKey,
    requireProject,
    loadProviders,
    parentWorkspaceCwd,
    resolveTargetRechecking,
  });

  const { listThreads, readThread } = makeThreadRead({
    threadManagement,
    callerContext,
    requireProject,
    acknowledgeReadTaskResults,
  });

  const { createThreads } = makeThreadCreation({
    threadManagement,
    callerContext,
    requestKey,
    loadProviders,
    parentWorkspaceCwd,
    resolveTargetRechecking,
    assertTargetEnabledForProject,
  });

  const { sendToThread, waitForThread, interruptThread } = makeThreadControl({
    threadManagement,
    callerContext,
    requestKey,
    loadTasks,
  });

  const {
    scheduleTask,
    listScheduledTasks,
    updateScheduledTask,
    deleteScheduledTask,
    requestSecret,
  } = makeScheduledTasks({
    threadManagement,
    callerContext,
    scheduledTasks: scheduledTaskService,
    gitDriver,
    serverSettings,
    secretRequests,
    requireProject,
    requestKey,
  });

  return OrchestratorMcpService.of({
    capabilities,
    delegateTask,
    taskStatus,
    cancelTask,
    createThreads,
    scheduleTask: wrapWithCapturedSql(scheduleTask),
    listScheduledTasks: wrapWithCapturedSql(listScheduledTasks),
    updateScheduledTask: wrapWithCapturedSql(updateScheduledTask),
    deleteScheduledTask: wrapWithCapturedSql(deleteScheduledTask),
    requestSecret,
    listThreads,
    readThread,
    sendToThread,
    waitForThread,
    interruptThread,
  });
});

export const layer: Layer.Layer<
  OrchestratorMcpService,
  never,
  | SecureRandom.SecureRandom
  | ThreadManagementService.ThreadManagementService
  | ThreadLaunchService.ThreadLaunchService
  | GitVcsDriver.GitVcsDriver
  | ProviderRegistry.ProviderRegistry
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
  | ScheduledTaskService.ScheduledTaskService
  | ProjectService.ProjectService
  | SecretRequests.SecretRequests
  | ServerSettings.ServerSettingsService
  | RemoteDelegation.RemoteDelegation
> = Layer.effect(OrchestratorMcpService, make);
