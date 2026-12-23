import * as ProjectCloneTracker from "../../../workspace/project/clone/ProjectCloneTracker.ts";
import {
  CommandId,
  ProjectId,
  type ThreadId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionRun } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { validateThreadCommandReceipt } from "../../kernel/commandPlan.ts";
import { DispatchModeLimit } from "../../kernel/commandScope.ts";
import type {
  ThreadLaunchWorkspaceStrategy,
  ThreadLaunchInput,
  PreparationInput,
  ThreadLaunchService,
} from "../threadLaunchContract.ts";
import type { captureThreadLaunchDependencies } from "./threadLaunchDependencies.ts";

type LaunchDependencies = Effect.Success<ReturnType<typeof captureThreadLaunchDependencies>>;

function launchReadOperation(replayed: boolean | undefined) {
  return replayed === true ? "read-replayed-launch" : "read-committed-launch";
}

const verifyLaunchProject = Effect.fn("ThreadLaunchService.verifyLaunchProject")(function* (
  threads: LaunchDependencies["threads"],
  input: ThreadLaunchInput,
  threadId: ThreadId,
  failure: ReturnType<LaunchDependencies["mapError"]>,
) {
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(failure));
  if (shell === null) return yield* failure("Thread not found.");
  if (shell.projectId !== input.projectId) return yield* failure("Project identity changed.");
});

// On replay the committed IDs own the attachment claims, even if the caller
// proposed fresh ones or the thread has since accepted other messages.
const readLaunchRecords = Effect.fn("ThreadLaunchService.readLaunchRecords")(function* (
  threads: LaunchDependencies["threads"],
  threadId: ThreadId,
  accepted: ExecutionRun | undefined,
) {
  const { thread, runs, messages } = yield* threads.getThreadRecords(
    threadId,
    ["runs", "messages"],
    {
      runIds: accepted ? [accepted.id] : [],
      messageIds: accepted ? [accepted.userMessageId] : [],
    },
  );
  if (accepted && (runs[0]?.id !== accepted.id || messages[0]?.id !== accepted.userMessageId)) {
    return yield* Effect.fail("The committed launch records are unavailable.");
  }
  return { thread, initialRun: runs[0] ?? null, initialMessage: messages[0] ?? null };
});

type AdmissionDependencies = Pick<
  LaunchDependencies,
  | "projects"
  | "cloneTracker"
  | "ids"
  | "threads"
  | "managedFolders"
  | "launchBranch"
  | "mapError"
  | "readReceipt"
  | "validateReusableThread"
> & {
  readonly reservePreparation: (commandId: CommandId) => Effect.Effect<boolean>;
  readonly releasePreparation: (commandId: CommandId) => Effect.Effect<void>;
  readonly schedulePreparation: (
    input: PreparationInput,
    threadId: ThreadId,
    runId: RunId | null,
  ) => Effect.Effect<void>;
};

// These phases run inside the uninterruptible ThreadLaunchService.launch span.
const resolveLaunch = Effect.fnUntraced(function* (
  {
    projects,
    cloneTracker,
    managedFolders,
    mapError,
    threads,
    readReceipt,
    ids,
    validateReusableThread,
    launchBranch,
  }: AdmissionDependencies,
  request: ThreadLaunchInput,
) {
  // Scratch has no Git repository. Normalize before folder allocation so
  // durable preparation and retries use the thread's own Scratch folder.
  const isScratchLaunch = request.projectId === null;
  const input: ThreadLaunchInput =
    isScratchLaunch && request.workspaceStrategy.type === "worktree"
      ? { ...request, workspaceStrategy: { type: "root" } }
      : request;
  let projectWorkspaceRoot: string | null = null;
  if (input.projectId !== null) {
    yield* ProjectCloneTracker.rejectCommandsDuringClone(cloneTracker, {
      type: "thread.create",
      projectId: input.projectId,
    }).pipe(Effect.mapError(mapError(input, "resolve-project")));
    const project = yield* projects.getById(input.projectId).pipe(
      Effect.mapError(mapError(input, "resolve-project")),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(mapError(input, "resolve-project")("Project not found.")),
          onSome: Effect.succeed,
        }),
      ),
    );
    projectWorkspaceRoot = project.workspaceRoot;
  } else {
    yield* managedFolders.ensureScratchRoot.pipe(
      Effect.mapError((cause) => mapError(input, "resolve-project")(cause.message)),
    );
  }
  if (input.reuseExistingThread === true && input.threadId === undefined) {
    return yield* mapError(
      input,
      "prepare-launch",
    )("Reusing an existing thread requires a thread id.");
  }

  const launchReceipt = yield* readReceipt(input, input.commandId);
  yield* threads.assertProviderInstanceEnabled({
    projectId: input.projectId,
    commandId: input.commandId,
    instanceId: input.modelSelection.instanceId,
  });
  // Recover ids from accepted launch receipts before allocating; retries have no client id and new ids collide with receipts.
  const reusableLaunchReceipt =
    input.threadId === undefined &&
    Option.isSome(launchReceipt) &&
    launchReceipt.value.status === "accepted" &&
    launchReceipt.value.commandType === "thread.create"
      ? launchReceipt.value
      : undefined;
  const candidateThreadId =
    input.threadId ??
    reusableLaunchReceipt?.threadId ??
    (yield* ids.allocate
      .thread({ projectId: input.projectId ?? ProjectId.make("scratch") })
      .pipe(Effect.mapError(mapError(input, "prepare-launch"))));

  if (reusableLaunchReceipt !== undefined) {
    yield* verifyLaunchProject(
      threads,
      input,
      candidateThreadId,
      mapError(input, "resolve-project", candidateThreadId),
    );
  }

  if (input.reuseExistingThread === true && Option.isNone(launchReceipt)) {
    yield* validateReusableThread(input, candidateThreadId);
  }

  const workspaceStrategy: ThreadLaunchWorkspaceStrategy =
    input.workspaceStrategy.type === "root" && Option.isNone(launchReceipt)
      ? Option.match(
          yield* managedFolders
            .folderForThread({
              projectId: input.projectId,
              threadId: candidateThreadId,
              text: input.initialMessage?.text ?? input.title,
            })
            .pipe(Effect.mapError(mapError(input, "prepare-launch", candidateThreadId))),
          {
            onNone: () => input.workspaceStrategy,
            onSome: (worktreePath) => ({ type: "existing_worktree", worktreePath }),
          },
        )
      : input.workspaceStrategy;
  const initialBranch =
    projectWorkspaceRoot === null
      ? null
      : yield* Effect.interruptible(launchBranch(workspaceStrategy, projectWorkspaceRoot));
  const initialWorktreePath =
    workspaceStrategy.type === "existing_worktree" ? workspaceStrategy.worktreePath : null;
  return {
    input,
    launchReceipt,
    candidateThreadId,
    workspaceStrategy,
    initialBranch,
    initialWorktreePath,
  };
});

type ResolvedLaunch = Effect.Success<ReturnType<typeof resolveLaunch>>;

// Keep claim and replay validation under the launch span.
const claimLaunch = Effect.fnUntraced(function* (
  { ids, threads, mapError }: AdmissionDependencies,
  {
    input,
    candidateThreadId,
    workspaceStrategy,
    initialBranch,
    initialWorktreePath,
  }: ResolvedLaunch,
) {
  const baseThreadCreateCommand = {
    type: "thread.create" as const,
    commandId: input.commandId,
    threadId: candidateThreadId,
    projectId: input.projectId,
    title: input.title,
    ...(input.titleRenamed === true ? { titleRenamed: true as const } : {}),
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    branch: initialBranch,
    worktreePath: initialWorktreePath,
    ...(input.importedNativeThread === undefined
      ? {}
      : { importedNativeThread: input.importedNativeThread }),
    ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
    ...(input.delegatedFrom === undefined ? {} : { delegatedFrom: input.delegatedFrom }),
    ...(input.workflowRun === undefined ? {} : { workflowRun: input.workflowRun }),
    createdBy: input.createdBy,
    creationSource: input.creationSource,
  };
  const initialMessage =
    input.initialMessage === undefined
      ? undefined
      : {
          messageId:
            input.initialMessage.messageId ??
            (yield* ids.allocate
              .message({ threadId: candidateThreadId, ordinal: 1 })
              .pipe(Effect.mapError(mapError(input, "prepare-launch", candidateThreadId)))),
          text: input.initialMessage.text,
          ...(input.initialMessage.senderThreadId === undefined
            ? {}
            : { senderThreadId: input.initialMessage.senderThreadId }),
          attachments: input.initialMessage.attachments,
          ...(input.initialMessage.context ? { context: input.initialMessage.context } : {}),
          ...(input.initialMessage.outputSchema === undefined
            ? {}
            : { outputSchema: input.initialMessage.outputSchema }),
          ...(input.generateTitle === true ? { titleSeed: input.title } : {}),
        };
  const claimDispatch =
    input.reuseExistingThread === true
      ? threads.dispatch({
          type: "thread.metadata.update",
          commandId: input.commandId,
          threadId: candidateThreadId,
          expectedEmpty: true,
          launchHasInitialMessage: initialMessage !== undefined,
        })
      : threads.dispatch({
          ...baseThreadCreateCommand,
          ...(initialMessage === undefined
            ? {}
            : { initialMessage: { ...initialMessage, workspaceStrategy } }),
        });
  const claimed = yield* claimDispatch.pipe(
    Effect.mapError(
      mapError(
        input,
        input.reuseExistingThread === true ? "prepare-launch" : "create-thread",
        candidateThreadId,
      ),
    ),
  );
  const threadId =
    claimed.storedEvents.find((stored) => stored.event.type.startsWith("thread."))?.event
      .threadId ?? candidateThreadId;
  // A new thread can commit its first message in the claim itself.
  const includesRun = claimed.storedEvents.some(({ event }) => event.type === "run.created");
  yield* verifyLaunchProject(
    threads,
    input,
    threadId,
    mapError(
      input,
      includesRun ? launchReadOperation(claimed.replayed) : "resolve-project",
      threadId,
    ),
  );
  return { initialMessage, claimed, threadId, includesRun };
});

// The initial dispatch shares the launch span, including receipt replay.
const acceptInitialMessage = Effect.fnUntraced(function* (
  { threads, mapError, readReceipt }: AdmissionDependencies,
  { input, workspaceStrategy }: ResolvedLaunch,
  {
    initialMessage,
    claimed,
    threadId,
    includesRun,
  }: Effect.Success<ReturnType<typeof claimLaunch>>,
) {
  let acceptedRun: ExecutionRun | undefined;
  let messageSequence: number | undefined;
  let messageWasAlreadyAccepted = false;
  let accepted = claimed;
  if (initialMessage !== undefined) {
    // A new thread's claim carries its first message. A reused thread, or a replayed
    // claim that carried none, takes it in a command of its own.
    if (!includesRun) {
      const messageCommandId = CommandId.make(`${input.commandId}:initial-message`);
      const messageReceipt = yield* readReceipt(input, messageCommandId);
      messageWasAlreadyAccepted = Option.isSome(messageReceipt);
      if (
        Option.isSome(messageReceipt) &&
        messageReceipt.value.status === "accepted" &&
        messageReceipt.value.commandType === "message.dispatch" &&
        messageReceipt.value.threadId === threadId
      ) {
        const records = yield* threads
          .getThreadRecords(threadId, ["runs"])
          .pipe(Effect.mapError(mapError(input, "read-replayed-launch", threadId)));
        const existingRun = records.runs[0];
        if (existingRun !== undefined) {
          const replayMessageCommand = {
            ...initialMessage,
            messageId: input.initialMessage?.messageId ?? existingRun.userMessageId,
            type: "message.dispatch" as const,
            commandId: messageCommandId,
            threadId,
            modelSelection: input.modelSelection,
            dispatchMode: { type: "defer_start" as const, workspaceStrategy },
            createdBy: input.createdBy,
            creationSource: input.creationSource,
          };
          yield* validateThreadCommandReceipt(replayMessageCommand, messageReceipt.value).pipe(
            Effect.mapError(mapError(input, "dispatch-message", threadId)),
          );
          return {
            accepted,
            acceptedRun: existingRun,
            messageSequence: messageReceipt.value.resultSequence,
            messageWasAlreadyAccepted: true,
          };
        }
      }
      accepted = yield* threads
        .dispatch({
          ...initialMessage,
          type: "message.dispatch",
          commandId: messageCommandId,
          threadId,
          modelSelection: input.modelSelection,
          dispatchMode: { type: "defer_start", workspaceStrategy },
          createdBy: input.createdBy,
          creationSource: input.creationSource,
        })
        .pipe(
          // An agent's launch can land on a thread that a replay, or a concurrent
          // launch with the same key, created with broader modes. The orchestrator
          // refuses the message under the thread's lock; the user's own clients
          // launch into their own drafts, whatever modes those hold.
          input.createdBy === "agent"
            ? Effect.provideService(DispatchModeLimit, {
                runtimeMode: input.runtimeMode,
                interactionMode: input.interactionMode,
              })
            : (effect) => effect,
          Effect.mapError(mapError(input, "dispatch-message", threadId)),
        );
    }
    // A concurrent retry can read no receipt and still replay the dispatch.
    messageWasAlreadyAccepted ||= accepted.replayed === true;
    messageSequence = accepted.sequence;
    const runCreated = accepted.storedEvents.find((stored) => stored.event.type === "run.created");
    if (runCreated?.event.type !== "run.created") {
      return yield* mapError(
        input,
        "dispatch-message",
        threadId,
      )("Initial message was accepted without a durable run.");
    }
    acceptedRun = runCreated.event.payload;
  }
  return { accepted, acceptedRun, messageSequence, messageWasAlreadyAccepted };
});

export const makeThreadLaunchAdmission = (deps: AdmissionDependencies) => {
  const { threads, mapError, reservePreparation, releasePreparation, schedulePreparation } = deps;
  const launch: ThreadLaunchService["Service"]["launch"] = Effect.fn("ThreadLaunchService.launch")(
    function* (request) {
      const resolved = yield* resolveLaunch(deps, request);
      const { input, launchReceipt, workspaceStrategy } = resolved;
      const claim = yield* claimLaunch(deps, resolved);
      const { claimed, threadId } = claim;
      const { accepted, acceptedRun, messageSequence, messageWasAlreadyAccepted } =
        yield* acceptInitialMessage(deps, resolved, claim);
      // Preparation belongs to the committed launch even if reading the reply fails.
      const readFailure = mapError(input, launchReadOperation(accepted.replayed), threadId);
      const runId = acceptedRun?.id ?? null;
      const shouldSchedule = runId !== null || Option.isNone(launchReceipt);
      if (shouldSchedule && (yield* reservePreparation(input.commandId))) {
        yield* Effect.gen(function* () {
          const current =
            runId === null
              ? null
              : yield* threads
                  .getThreadRecords(threadId, ["runs"], { runIds: [runId] })
                  .pipe(Effect.mapError(readFailure));
          const run = current?.runs.find((candidate) => candidate.id === runId);
          if (current !== null && run?.status !== "preparing") {
            return yield* releasePreparation(input.commandId);
          }
          const boundWorktreePath = current?.thread.worktreePath ?? null;
          // A retry prepares the worktree the accepted launch asked for, not the
          // retry's own strategy, whose defaults may resolve differently.
          const preparation = run?.workspacePreparation;
          const preparationStrategy: ThreadLaunchWorkspaceStrategy =
            Option.isSome(launchReceipt) &&
            (preparation?.type === "worktree" || preparation?.type === "existing_worktree")
              ? preparation
              : Option.isSome(launchReceipt) &&
                  workspaceStrategy.type === "root" &&
                  boundWorktreePath !== null
                ? {
                    type: "existing_worktree",
                    worktreePath: boundWorktreePath,
                    branch: workspaceStrategy.branch,
                  }
                : workspaceStrategy;
          yield* schedulePreparation(
            { ...input, workspaceStrategy: preparationStrategy },
            threadId,
            runId,
          );
        }).pipe(Effect.onError(() => releasePreparation(input.commandId)));
      }
      const records = yield* readLaunchRecords(threads, threadId, acceptedRun).pipe(
        Effect.mapError(readFailure),
      );
      return {
        threadId,
        ...records,
        // An attempt that failed after claiming the thread recorded nothing, so
        // only a repeat of the final write counts as resumed.
        resumed:
          input.initialMessage === undefined
            ? Option.isSome(launchReceipt) || claimed.replayed === true
            : messageWasAlreadyAccepted,
        ...(messageSequence === undefined ? {} : { sequence: messageSequence }),
      };
    },
    // The message commits a preparing run that only this call schedules, so a
    // caller that goes away must not stop the launch between the two.
    Effect.uninterruptible,
  );
  return { launch };
};
