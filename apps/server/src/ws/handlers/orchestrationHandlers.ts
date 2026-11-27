import {
  AuthOrchestrationOperateScope,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetTurnDiffError,
  OrchestrationSearchThreadsError,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2SearchThreadError,
  OrchestrationV2ThreadLaunchError,
  type ThreadId,
  WS_METHODS,
} from "@exodus/contracts";
import {
  type CommandEnvelope,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_WS_METHODS,
  ObservationHumanCommands,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type { Rpc, RpcGroup } from "effect/rpc";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as CheckpointDiffQuery from "../../checkpointing/CheckpointDiffQuery.ts";
import * as ServerConfig from "../../config.ts";
import type * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { rpcAuthorizationError } from "../../auth/RpcAuthorization.ts";
import { makeCommandDispatch } from "../../exodus/admission/CommandDispatch.ts";
import {
  verifyHumanOperatePrincipal,
  verifyHumanReadPrincipal,
} from "../../exodus/authorization/HumanPrincipal.ts";
import { makeEvidenceQuery } from "../../exodus/evidence/EvidenceQuery.ts";
import { PersonaDocuments } from "../../exodus/persona/PersonaDocuments.ts";
import { makePersonaQuery } from "../../exodus/persona/PersonaQuery.ts";
import { makeProjectionSubscription } from "../../exodus/projections/ProjectionStream.ts";
import * as TimelineQuery from "../../exodus/timeline/timelineQuery.ts";
import * as CommandOutputHub from "../../orchestration-v2/sessions/CommandOutputHub.ts";
import * as ProjectStore from "../../orchestration-v2/projects/ProjectStore.ts";
import * as ProviderSessionManager from "../../orchestration-v2/sessions/ProviderSessionManager.ts";
import {
  loadOlderSettledThreadsPage,
  loadShellSnapshotParts,
} from "../../orchestration-v2/streams/ShellStream.ts";
import * as ThreadLaunchService from "../../orchestration-v2/threads/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/threads/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../../orchestration-v2/threads/ThreadMessageIntake.ts";
import * as ThreadSearch from "../../orchestration-v2/streams/ThreadSearch.ts";
import * as ThreadViewers from "../../orchestration-v2/live/ThreadViewers.ts";
import { userFacingDispatchErrorMessage } from "../../orchestration-v2/policy/messages/UserFacingErrors.ts";
import { projectThreadProjectionForWire } from "../../orchestration-v2/history/WireProjection.ts";
import {
  buildBoundedThreadProjection,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "../../orchestration-v2/history/threadHistoryPaging.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as DocumentText from "../../attachments/DocumentText.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as ServerRuntimeStartup from "../../host/startup/serverRuntimeStartup.ts";
import * as ServerSettings from "../../settings/serverSettings.ts";
import type { CoreWsRpcGroup } from "../rpcSessionSetup.ts";
import { enrichProjectShells, subscribeOrchestrationV2Shell } from "../shellStreams.ts";
import { subscribeOrchestrationV2Thread } from "../threadStreams.ts";
import { makeExodusQueryHandlers, resolveVerifiedHostWsSession } from "./exodusQueryHandlers.ts";

const observationHumanCommands = new Set<string>(ObservationHumanCommands);

export const makeExodusDispatchCommandHandler = Effect.fn("ws.handlers.exodusCommandDispatch")(
  function* (options?: { readonly currentSession?: EnvironmentAuth.AuthenticatedSession }) {
    const dispatchExodusCommand = yield* makeCommandDispatch();
    return Effect.fn("ws.handlers.orchestration.dispatchCommand")(function* (
      envelope: CommandEnvelope,
    ) {
      const session = yield* resolveVerifiedHostWsSession(options);
      if (observationHumanCommands.has(envelope.command)) {
        const operatePrincipal = verifyHumanOperatePrincipal(session);
        if (operatePrincipal === undefined) {
          return yield* rpcAuthorizationError(AuthOrchestrationOperateScope);
        }
        return yield* dispatchExodusCommand(envelope, { principal: operatePrincipal });
      }
      const readPrincipal = verifyHumanReadPrincipal(session);
      return yield* dispatchExodusCommand(
        envelope,
        readPrincipal === undefined ? undefined : { principal: readPrincipal },
      );
    });
  },
);

type CoreWsRpc = RpcGroup.Rpcs<typeof CoreWsRpcGroup>;
type OrchestrationRpcTag = Extract<
  CoreWsRpc["_tag"],
  `exodus.${string}` | `orchestration.${string}` | typeof WS_METHODS.secretsAnswerRequest
>;

const resolveTimelineHandlers = Effect.fn("ws.handlers.timeline")(function* () {
  const timelineQuery = Option.getOrUndefined(
    yield* Effect.serviceOption(TimelineQuery.TimelineQuery),
  );
  if (timelineQuery !== undefined) {
    return TimelineQuery.makeTimelineRpcHandlers(timelineQuery);
  }
  const unavailable = () => Effect.fail({ _tag: "internal_fault" as const });
  return {
    [EXODUS_TIMELINE_QUERY_METHODS.ruler]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.windowAround]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.search]: unavailable,
  };
});

export const makeOrchestrationHandlers = Effect.fn("ws.handlers.orchestration")(
  function* (options?: { readonly currentSession?: EnvironmentAuth.AuthenticatedSession }) {
    const subscribeExodusProjection = yield* makeProjectionSubscription();
    const dispatchExodusCommand = yield* makeExodusDispatchCommandHandler(options);
    const evidenceQuery = yield* makeEvidenceQuery();
    const personaDocuments = Option.getOrUndefined(yield* Effect.serviceOption(PersonaDocuments));
    const personaQuery =
      personaDocuments === undefined
        ? {
            current: () => Effect.fail({ _tag: "internal_fault" as const }),
            history: () => Effect.fail({ _tag: "internal_fault" as const }),
          }
        : yield* makePersonaQuery(personaDocuments);
    const timelineHandlers = yield* resolveTimelineHandlers();
    const exodusQueryHandlers = yield* makeExodusQueryHandlers(options);

    const sql = yield* SqlClient.SqlClient;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const intakeContext = yield* Effect.context<
      | ThreadManagementService.ThreadManagementService
      | ThreadLaunchService.ThreadLaunchService
      | FileSystem.FileSystem
      | ServerConfig.ServerConfig
      | ServerSettings.ServerSettingsService
      | DocumentText.DocumentText
    >();
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const threadSearch = yield* ThreadSearch.ThreadSearch;
    const providerSessionManager = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
    const commandOutputHub = yield* CommandOutputHub.CommandOutputHub;
    const threadViewers = yield* ThreadViewers.ThreadViewers;
    const secretRequests = yield* SecretRequests.SecretRequests;
    const checkpointDiffQuery = yield* CheckpointDiffQuery.CheckpointDiffQuery;
    const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;

    const getOrchestrationV2ArchivedShellSnapshot = Effect.gen(function* () {
      const { threads, projects, snapshotSequence } = yield* loadShellSnapshotParts({
        sql,
        readThreads: threadManagement.readShellSnapshot({ location: "archive" }),
        listProjects: projectStore.listShells(),
        latestSequence: applicationEvents.latestApplicationSequence,
      });
      return {
        schemaVersion: threads.schemaVersion,
        snapshotSequence,
        projects,
        threads: threads.archivedThreads,
      } as const;
    }).pipe(
      Effect.flatMap((snapshot) =>
        enrichProjectShells(snapshot.projects).pipe(
          Effect.map(({ projects }) => ({ ...snapshot, projects })),
        ),
      ),
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetShellSnapshotError({
            message: "Failed to load archived thread snapshot",
            cause,
          }),
      ),
    );

    // Rows the shell can omit, read with the same snapshot sequence the shell uses.
    const readOmittableShellRows = Effect.fn("ws.orchestrationV2.readOmittableShellRows")(
      function* (
        options: { readonly familyOf: ThreadId } | { readonly worktreePath: string },
        message: string,
      ) {
        const { threads, snapshotSequence } = yield* loadShellSnapshotParts({
          sql,
          readThreads: threadManagement.readShellSnapshot({ location: "active", ...options }),
          listProjects: Effect.succeed([]),
          latestSequence: applicationEvents.latestApplicationSequence,
        }).pipe(
          Effect.mapError((cause) => new OrchestrationV2GetShellSnapshotError({ message, cause })),
        );
        return { snapshotSequence, threads: threads.threads };
      },
    );

    const handlers = {
      [EXODUS_WS_METHODS.subscribeProjection]: subscribeExodusProjection,
      [EXODUS_WS_METHODS.dispatchCommand]: dispatchExodusCommand,
      [EXODUS_WS_METHODS.queryEvidence]: evidenceQuery,
      [EXODUS_PERSONA_QUERY_METHODS.current]: personaQuery.current,
      [EXODUS_PERSONA_QUERY_METHODS.history]: personaQuery.history,
      ...timelineHandlers,
      ...exodusQueryHandlers,
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command) =>
        Effect.annotateCurrentSpan({
          "orchestration_v2.command_id": command.commandId,
          "orchestration_v2.command_type": command.type,
          "orchestration_v2.thread_id":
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
            ? { "orchestration_v2.source_thread_id": command.sourceThreadId }
            : {}),
        }).pipe(
          Effect.andThen(
            startup
              .enqueueCommand(
                (command.type === "prepared-run.retry"
                  ? threadLaunch.retryPreparation(command)
                  : ThreadMessageIntake.dispatchCommand(
                      ThreadManagementService.withCreationProvenance(command, {
                        createdBy: "user",
                        creationSource:
                          "creationSource" in command ? command.creationSource : "web",
                      }),
                    )
                ).pipe(Effect.provide(intakeContext)),
              )
              .pipe(
                Effect.map((result) => ({ sequence: result.sequence })),
                Effect.mapError((cause) => {
                  const detail = userFacingDispatchErrorMessage(cause);
                  return new OrchestrationV2DispatchCommandError({
                    commandId: command.commandId,
                    commandType: command.type,
                    message: detail ?? "Failed to dispatch orchestration V2 command",
                    ...(detail === undefined ? {} : { detail }),
                    cause,
                  });
                }),
              ),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: (input) =>
        threadManagement.forceStopThread(input),
      [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: (input) =>
        threadManagement.getTurnItem(input).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: "Failed to load turn item",
                cause,
              }),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.getTurnDiff]: (input) =>
        checkpointDiffQuery.getTurnDiff(input).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationGetTurnDiffError({
                message: "Failed to load turn diff",
                cause,
              }),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]: (input) =>
        checkpointDiffQuery.getFullThreadDiff(input).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationGetFullThreadDiffError({
                message: "Failed to load full thread diff",
                cause,
              }),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.searchThread]: (input) =>
        threadManagement
          .searchThread(input)
          .pipe(Effect.mapError((cause) => new OrchestrationV2SearchThreadError({ cause }))),
      [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: (input) =>
        threadManagement
          .searchThreadStream(input)
          .pipe(Stream.mapError((cause) => new OrchestrationV2SearchThreadError({ cause }))),
      [ORCHESTRATION_V2_WS_METHODS.searchThreads]: (input) =>
        ThreadSearch.searchThreadsWithOlderSettledRows({
          request: input,
          search: threadSearch.search,
          searchOlderSettled: threadSearch.searchOlderSettled,
          sql,
          readThreads: (threadIds) =>
            threadManagement.readShellSnapshot({ location: "active", threadIds }),
          latestSequence: applicationEvents.latestApplicationSequence,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationSearchThreadsError({
                message: "Failed to search threads",
                cause,
              }),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: (_input) =>
        getOrchestrationV2ArchivedShellSnapshot,
      [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: (input) =>
        readOmittableShellRows({ familyOf: input.threadId }, "Failed to load the thread family"),
      [ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata]: (input) =>
        threadManagement.getThreadLinkMetadata(input.threadIds).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetShellSnapshotError({
                message: "Failed to load thread link metadata",
                cause,
              }),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: (input) =>
        threadManagement.getThreadTitles(input.threadIds).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetShellSnapshotError({
                message: "Failed to load thread titles",
                cause,
              }),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: (input) =>
        loadOlderSettledThreadsPage({
          sql,
          listThreads: threadManagement.listOlderSettledThreads(input),
          readThreads: (threadIds) =>
            threadManagement.readShellSnapshot({ location: "active", threadIds }),
          latestSequence: applicationEvents.latestApplicationSequence,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetShellSnapshotError({
                message: "Failed to load older settled threads",
                cause,
              }),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds]: (input) =>
        readOmittableShellRows(
          { worktreePath: input.worktreePath },
          "Failed to load the worktree's threads",
        ).pipe(Effect.map(({ threads }) => ({ threadIds: threads.map((thread) => thread.id) }))),
      [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: (input) =>
        Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
          Effect.andThen(
            // Bound compatibility snapshots so pre-pagination clients cannot materialize unlimited transcripts.
            threadManagement
              .getThreadSnapshotWindow(input.threadId, {
                rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
              })
              .pipe(
                Effect.map(
                  (snapshot) =>
                    buildBoundedThreadProjection({
                      projection: projectThreadProjectionForWire(snapshot.projection),
                      snapshotSequence: snapshot.snapshotSequence,
                    }).projection,
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationV2GetThreadProjectionError({
                      threadId: input.threadId,
                      message: `Failed to load orchestration V2 thread ${input.threadId}`,
                      cause,
                    }),
                ),
              ),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.launchThread]: (input) =>
        Effect.annotateCurrentSpan({
          "orchestration_v2.command_id": input.commandId,
          "orchestration_v2.project_id": input.projectId,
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
                Effect.map((result) => ({
                  ...result,
                  projection: projectThreadProjectionForWire(result.projection),
                })),
                Effect.catchTags({
                  AttachmentClaimError: (cause) =>
                    new OrchestrationV2ThreadLaunchError({
                      commandId: input.commandId,
                      projectId: input.projectId,
                      message: cause.message,
                      cause,
                    }),
                  ThreadLaunchError: (cause) =>
                    new OrchestrationV2ThreadLaunchError({
                      commandId: input.commandId,
                      projectId: input.projectId,
                      message: "Failed to launch thread",
                      cause,
                    }),
                  ServerRuntimeStartupError: (cause) =>
                    new OrchestrationV2ThreadLaunchError({
                      commandId: input.commandId,
                      projectId: input.projectId,
                      message: "Failed to launch thread",
                      cause,
                    }),
                  ThreadManagementProviderInstanceDisabledError: (cause) =>
                    new OrchestrationV2ThreadLaunchError({
                      commandId: input.commandId,
                      projectId: input.projectId,
                      message: cause.message,
                      cause,
                    }),
                  ThreadLaunchBaseRefError: (cause) =>
                    new OrchestrationV2ThreadLaunchError({
                      commandId: input.commandId,
                      projectId: input.projectId,
                      message: cause.message,
                      cause,
                    }),
                  ThreadLaunchBranchExistsError: (cause) =>
                    new OrchestrationV2ThreadLaunchError({
                      commandId: input.commandId,
                      projectId: input.projectId,
                      message: cause.message,
                      cause,
                    }),
                  ThreadLaunchBranchConflictError: (cause) =>
                    new OrchestrationV2ThreadLaunchError({
                      commandId: input.commandId,
                      projectId: input.projectId,
                      message: cause.message,
                      cause,
                    }),
                  ThreadLaunchNotRepositoryError: (cause) =>
                    new OrchestrationV2ThreadLaunchError({
                      commandId: input.commandId,
                      projectId: input.projectId,
                      message: cause.message,
                      cause,
                    }),
                  TaskFolderError: (cause) =>
                    new OrchestrationV2ThreadLaunchError({
                      commandId: input.commandId,
                      projectId: input.projectId,
                      message: cause.message,
                      cause,
                    }),
                }),
              ),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: (input) =>
        Stream.unwrap(subscribeOrchestrationV2Shell(input)),
      [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input) =>
        Stream.unwrap(
          Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
            Effect.andThen(threadViewers.view(input.threadId)),
            Effect.andThen(subscribeOrchestrationV2Thread(input)),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: (input) =>
        Stream.unwrap(
          Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
            Effect.as(commandOutputHub.subscribe(input)),
          ),
        ),
      [ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion]: (input) =>
        providerSessionManager.subscribePromptSuggestion(input.threadId),
      [WS_METHODS.secretsAnswerRequest]: (input) =>
        Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
          Effect.andThen(secretRequests.answer(input)),
        ),
    } satisfies RpcGroup.HandlersFrom<Rpc.ExtractTag<CoreWsRpc, OrchestrationRpcTag>>;

    return handlers;
  },
);
