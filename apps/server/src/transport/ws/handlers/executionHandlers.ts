import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  EXECUTION_WS_METHODS,
  ExecutionDispatchCommandError,
  ExecutionGetShellSnapshotError,
  ExecutionGetThreadProjectionError,
  ExecutionThreadLaunchError,
} from "@exodus/contracts/execution";
import { OrchestrationGetTurnDiffError } from "@exodus/contracts/workspace";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { WS_METHODS, EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import {
  commandRequiresHumanPrincipal,
  type CommandEnvelope,
} from "@exodus/contracts/protocol/command";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { RpcGroup } from "effect/rpc";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as CheckpointDiffQuery from "../../../workspace/source-control/git/checkpoint/CheckpointDiffQuery.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import { rpcAuthorizationError } from "../../../access/session/RpcAuthorization.ts";
import { CommandDispatcher } from "../../../protocol/command/CommandDispatcher.ts";
import {
  verifyHumanOperatePrincipal,
  verifyHumanReadPrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import * as CommandOutputHub from "../../../execution/sessions/CommandOutputHub.ts";
import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";
import {
  loadOlderSettledThreadsPage,
  loadShellSnapshotParts,
} from "../../../execution/streams/ShellStream.ts";
import * as ThreadLaunchService from "../../../execution/threads/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../execution/threads/ThreadManagementService.ts";
import { ProjectionStoreV2 } from "../../../execution/projection/ProjectionStore.ts";
import { makeTurnItemQuery } from "../../../execution/threads/ThreadHistory.ts";
import type { ThreadTitleWrites } from "../../../execution/commands/title/threadTitle.ts";
import type { ThreadLinkWrites } from "../../../execution/commands/thread/threadLinks.ts";
import * as ThreadMessageIntake from "../../../execution/threads/ThreadMessageIntake.ts";
import { userFacingDispatchErrorMessage } from "../../../execution/policy/messages/UserFacingErrors.ts";
import * as OrchestrationEventStore from "../../../platform/sqlite/OrchestrationEventStore.ts";
import * as DocumentText from "../../../content/attachment/DocumentText.ts";
import * as SecretRequests from "../../../access/secrets/SecretRequests.ts";
import * as ServerRuntimeStartup from "../../../host/diagnostics/serverRuntimeStartupPort.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import type {
  ServerExodusCommandRpcGroup,
  ServerExecutionRpcGroup,
} from "../session/rpcSessionSetup.ts";
import { enrichProjectShells, subscribeExecutionShell } from "../streams/shellStreams.ts";
import { subscribeExecutionThread } from "../streams/threadStreams.ts";
import { resolveVerifiedHostWsSession } from "./exodusQueryHandlers.ts";

export const makeExodusCommandHandlers = Effect.fn("ws.handlers.exodusCommandDispatch")(
  function* (options?: { readonly currentSession?: EnvironmentAuth.AuthenticatedSession }) {
    const commandDispatcher = yield* CommandDispatcher;
    const dispatch = Effect.fn("ws.handlers.exodus.dispatchCommand")(function* (
      envelope: CommandEnvelope,
    ) {
      const session = yield* resolveVerifiedHostWsSession(options);
      if (commandRequiresHumanPrincipal(envelope.command)) {
        const operatePrincipal = verifyHumanOperatePrincipal(session);
        if (operatePrincipal === undefined) {
          return yield* rpcAuthorizationError(AuthOrchestrationOperateScope);
        }
        return yield* commandDispatcher.dispatch(envelope, { principal: operatePrincipal });
      }
      const readPrincipal = verifyHumanReadPrincipal(session);
      return yield* commandDispatcher.dispatch(
        envelope,
        readPrincipal === undefined ? undefined : { principal: readPrincipal },
      );
    });
    return {
      [EXODUS_WS_METHODS.dispatchCommand]: dispatch,
    } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerExodusCommandRpcGroup>>;
  },
);

type ExecutionHandlers = RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerExecutionRpcGroup>>;

type ThreadCommandDependencies =
  | ThreadLinkWrites
  | ThreadTitleWrites
  | ThreadManagementService.ThreadManagementService
  | ThreadLaunchService.ThreadLaunchService
  | FileSystem.FileSystem
  | ServerConfig.ServerConfig
  | ServerSettings.ServerSettingsService
  | DocumentText.DocumentText;

type DispatchCommandHandler = ExecutionHandlers[typeof EXECUTION_WS_METHODS.dispatchCommand];
type LaunchThreadHandler = ExecutionHandlers[typeof EXECUTION_WS_METHODS.launchThread];

const commandSpanAnnotations = (command: Parameters<DispatchCommandHandler>[0]) => ({
  "execution.command_id": command.commandId,
  "execution.command_type": command.type,
  "execution.thread_id":
    command.type === "thread.fork" || command.type === "thread.merge_back"
      ? command.targetThreadId
      : command.type === "delegated_task.request" ||
          command.type === "delegated_task.wake-policy" ||
          command.type === "delegated_task.completion-delivery.acknowledge" ||
          command.type === "delegated_task.completion-delivery.dispose" ||
          command.type === "thread.created.record"
        ? command.parentThreadId
        : command.threadId,
  ...(command.type === "thread.fork" || command.type === "thread.merge_back"
    ? { "execution.source_thread_id": command.sourceThreadId }
    : {}),
});

const makeDispatchCommandHandler =
  (
    startup: ServerRuntimeStartup.ServerRuntimeStartup["Service"],
    threadLaunch: ThreadLaunchService.ThreadLaunchService["Service"],
    intakeContext: Context.Context<ThreadCommandDependencies>,
  ) =>
  (command: Parameters<DispatchCommandHandler>[0]) =>
    Effect.annotateCurrentSpan(commandSpanAnnotations(command)).pipe(
      Effect.andThen(
        startup
          .enqueueCommand(
            (command.type === "prepared-run.retry"
              ? threadLaunch.retryPreparation(command)
              : ThreadMessageIntake.dispatchCommand(
                  ThreadManagementService.withCreationProvenance(command, {
                    createdBy: "user",
                    creationSource: "creationSource" in command ? command.creationSource : "web",
                  }),
                )
            ).pipe(Effect.provide(intakeContext)),
          )
          .pipe(
            Effect.map((result) => ({ sequence: result.sequence })),
            Effect.mapError((cause) => {
              const detail = userFacingDispatchErrorMessage(cause);
              return new ExecutionDispatchCommandError({
                commandId: command.commandId,
                commandType: command.type,
                message: detail ?? "Failed to dispatch orchestration V2 command",
                ...(detail === undefined ? {} : { detail }),
                cause,
              });
            }),
          ),
      ),
    );

const launchError = (
  input: Pick<Parameters<LaunchThreadHandler>[0], "commandId" | "projectId">,
  message: string,
  cause: unknown,
) =>
  new ExecutionThreadLaunchError({
    commandId: input.commandId,
    projectId: input.projectId,
    message,
    cause,
  });

const makeLaunchThreadHandler =
  (
    startup: ServerRuntimeStartup.ServerRuntimeStartup["Service"],
    threadLaunch: ThreadLaunchService.ThreadLaunchService["Service"],
    intakeContext: Context.Context<ThreadCommandDependencies>,
  ) =>
  (input: Parameters<LaunchThreadHandler>[0]) =>
    Effect.annotateCurrentSpan({
      "execution.command_id": input.commandId,
      "execution.project_id": input.projectId,
    }).pipe(
      Effect.andThen(
        startup
          .enqueueCommand(
            threadLaunch
              .checkWorktreeBase({
                commandId: input.commandId,
                projectId: input.projectId,
                workspaceStrategy: input.workspaceStrategy,
              })
              .pipe(
                Effect.andThen(
                  ThreadMessageIntake.launchThread({
                    commandId: input.commandId,
                    ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
                    ...(input.reuseExistingThread === undefined
                      ? {}
                      : { reuseExistingThread: input.reuseExistingThread }),
                    projectId: input.projectId,
                    title: input.title,
                    ...(input.generateTitle === undefined
                      ? {}
                      : { generateTitle: input.generateTitle }),
                    modelSelection: input.modelSelection,
                    runtimeMode: input.runtimeMode,
                    interactionMode: input.interactionMode,
                    workspaceStrategy: input.workspaceStrategy,
                    ...(input.initialMessage === undefined
                      ? {}
                      : {
                          initialMessage: {
                            ...(input.initialMessage.messageId === undefined
                              ? {}
                              : { messageId: input.initialMessage.messageId }),
                            text: input.initialMessage.text,
                            attachments: input.initialMessage.attachments,
                            ...(input.initialMessage.context === undefined
                              ? {}
                              : { context: input.initialMessage.context }),
                          },
                        }),
                    createdBy: "user",
                    creationSource: input.creationSource ?? "web",
                  }),
                ),
                Effect.provide(intakeContext),
              ),
          )
          .pipe(
            Effect.map(({ threadId, resumed, sequence }) =>
              sequence === undefined ? { threadId, resumed } : { threadId, resumed, sequence },
            ),
            Effect.catchTags({
              AttachmentClaimError: (cause) => launchError(input, cause.message, cause),
              ThreadLaunchError: (cause) => launchError(input, "Failed to launch thread", cause),
              ServerRuntimeStartupError: (cause) =>
                launchError(input, "Failed to launch thread", cause),
              ThreadManagementProviderInstanceDisabledError: (cause) =>
                launchError(input, cause.message, cause),
              ThreadLaunchBaseRefError: (cause) => launchError(input, cause.message, cause),
              ThreadLaunchBranchExistsError: (cause) => launchError(input, cause.message, cause),
              ThreadLaunchBranchConflictError: (cause) => launchError(input, cause.message, cause),
              ThreadLaunchNotRepositoryError: (cause) => launchError(input, cause.message, cause),
              TaskFolderError: (cause) => launchError(input, cause.message, cause),
            }),
          ),
      ),
    );

// Shares the orchestration WS handler span when assembling archived shell snapshots.
const loadArchivedShellSnapshot = Effect.fnUntraced(
  function* (deps: {
    readonly sql: SqlClient.SqlClient;
    readonly projections: ProjectionStoreV2["Service"];
    readonly projectStore: ProjectStore.ProjectStoreV2["Service"];
    readonly applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"];
  }) {
    const { threads, projects, snapshotSequence } = yield* loadShellSnapshotParts({
      sql: deps.sql,
      readThreads: deps.projections.readShellSnapshot({ location: "archive" }),
      listProjects: deps.projectStore.listShells(),
      latestSequence: deps.applicationEvents.latestApplicationSequence,
    });
    const enriched = yield* enrichProjectShells(projects);
    return {
      schemaVersion: threads.schemaVersion,
      snapshotSequence,
      projects: enriched.projects,
      threads: threads.archivedThreads,
    } as const;
  },
  (effect) =>
    Effect.mapError(
      effect,
      (cause) =>
        new ExecutionGetShellSnapshotError({
          message: "Failed to load archived thread snapshot",
          cause,
        }),
    ),
);

// Rows the shell can omit, read with the same snapshot sequence the shell uses.
const makeReadThreadFamily = (deps: {
  readonly sql: SqlClient.SqlClient;
  readonly projections: ProjectionStoreV2["Service"];
  readonly applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"];
}) =>
  Effect.fn("ws.execution.readThreadFamily")(function* (familyOf: ThreadId) {
    const { threads, snapshotSequence } = yield* loadShellSnapshotParts({
      sql: deps.sql,
      readThreads: deps.projections.readShellSnapshot({ location: "active", familyOf }),
      listProjects: Effect.succeed([]),
      latestSequence: deps.applicationEvents.latestApplicationSequence,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ExecutionGetShellSnapshotError({
            message: "Failed to load the thread family",
            cause,
          }),
      ),
    );
    return { snapshotSequence, threads: threads.threads };
  });

export const makeExecutionHandlers = Effect.fn("ws.handlers.orchestration")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStoreV2;
  const getTurnItem = makeTurnItemQuery(projections.getTurnItem);
  const intakeContext = yield* Effect.context<ThreadCommandDependencies>();
  const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const commandOutputHub = yield* CommandOutputHub.CommandOutputHub;
  const secretRequests = yield* SecretRequests.SecretRequests;
  const checkpointDiffQuery = yield* CheckpointDiffQuery.CheckpointDiffQuery;
  const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
  const getExecutionArchivedShellSnapshot = loadArchivedShellSnapshot({
    sql,
    projections,
    projectStore,
    applicationEvents,
  });
  const readThreadFamily = makeReadThreadFamily({ sql, projections, applicationEvents });

  return {
    [EXECUTION_WS_METHODS.dispatchCommand]: makeDispatchCommandHandler(
      startup,
      threadLaunch,
      intakeContext,
    ),
    [EXECUTION_WS_METHODS.getTurnItem]: (input) =>
      getTurnItem(input).pipe(
        Effect.mapError(
          (cause) =>
            new ExecutionGetThreadProjectionError({
              threadId: input.threadId,
              message: "Failed to load turn item",
              cause,
            }),
        ),
      ),
    [EXECUTION_WS_METHODS.getTurnDiff]: (input) =>
      checkpointDiffQuery.getTurnDiff(input).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationGetTurnDiffError({
              message: "Failed to load turn diff",
              cause,
            }),
        ),
      ),
    [EXECUTION_WS_METHODS.getArchivedShellSnapshot]: (_input) => getExecutionArchivedShellSnapshot,
    [EXECUTION_WS_METHODS.getThreadFamily]: (input) => readThreadFamily(input.threadId),
    [EXECUTION_WS_METHODS.getOlderSettledThreads]: (input) =>
      loadOlderSettledThreadsPage({
        sql,
        listThreads: projections.listOlderSettledThreads(input),
        readThreads: (threadIds) =>
          projections.readShellSnapshot({ location: "active", threadIds }),
        latestSequence: applicationEvents.latestApplicationSequence,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ExecutionGetShellSnapshotError({
              message: "Failed to load older settled threads",
              cause,
            }),
        ),
      ),
    [EXECUTION_WS_METHODS.launchThread]: makeLaunchThreadHandler(
      startup,
      threadLaunch,
      intakeContext,
    ),
    [EXECUTION_WS_METHODS.subscribeShell]: (input) => Stream.unwrap(subscribeExecutionShell(input)),
    [EXECUTION_WS_METHODS.subscribeThread]: (input) =>
      Stream.unwrap(
        Effect.annotateCurrentSpan({ "execution.thread_id": input.threadId }).pipe(
          Effect.andThen(subscribeExecutionThread(input)),
        ),
      ),
    [EXECUTION_WS_METHODS.subscribeCommandOutput]: (input) =>
      Stream.unwrap(
        Effect.annotateCurrentSpan({ "execution.thread_id": input.threadId }).pipe(
          Effect.as(commandOutputHub.subscribe(input)),
        ),
      ),
    [WS_METHODS.secretsAnswerRequest]: (input) =>
      Effect.annotateCurrentSpan({ "execution.thread_id": input.threadId }).pipe(
        Effect.andThen(secretRequests.answer(input)),
      ),
  } satisfies ExecutionHandlers;
});
