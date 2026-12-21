import { projectComposerContextForProvider } from "@exodus/shared/composerContextReferences";
import { expandAssistantCitationsForProvider } from "@exodus/shared/assistantCitations";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@exodus/contracts/content";
import {
  isCompactionCommandMessage,
  StartValidationFailure,
  type ExecutionRun,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { ExecutionPolicy, validateExecutionStart } from "../../binding/executionStart.ts";
import * as ProviderInstanceRegistry from "../../provider/registry/ProviderInstanceRegistry.ts";
import type * as ProjectionStore from "../../projection/ProjectionStore.ts";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import * as RunExecutionService from "../RunExecutionService.ts";
import { abandonedProviderTurns, makeRunControls } from "../turnStartPreparation.ts";
import { isProviderAdapterOpenSessionError } from "./turnStartTypes.ts";
import type { captureTurnStartDependencies } from "./turnStartDependencies.ts";
import type { freezeTurnStartInput } from "./freezeTurnStartInput.ts";
import type { makeTurnStartSettlement } from "./turnStartSettlement.ts";
import type { TurnStartInput } from "./turnStartTypes.ts";

type TurnStartPermitParams = Pick<
  Effect.Success<ReturnType<typeof captureTurnStartDependencies>>,
  | "eventSink"
  | "managedFolders"
  | "instances"
  | "idAllocator"
  | "fileSystem"
  | "providerAuth"
  | "projectionStore"
  | "providerSessions"
  | "runExecution"
  | "runtimePolicy"
  | "restoreMissingWorktree"
  | "settleRunBeforeStart"
  | "resolveStartExecutionSkills"
> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof freezeTurnStartInput>>>,
    | "runId"
    | "projection"
    | "snapshot"
    | "run"
    | "rootNode"
    | "attempt"
    | "providerThread"
    | "providerSessionId"
    | "checkpointScope"
    | "providerMessage"
  > &
  Pick<ReturnType<typeof makeTurnStartSettlement>, "settleStartFailure"> & {
    readonly input: TurnStartInput;
  };

// Shares the enclosing turn-start permit span without allocating a separate child span.
const rejectOversizedPrompt = Effect.fnUntraced(function* ({
  settleRunBeforeStart,
  run,
  rootNode,
  attempt,
  projection,
  providerThread,
  providerMessage,
}: Pick<
  TurnStartPermitParams,
  | "settleRunBeforeStart"
  | "run"
  | "rootNode"
  | "attempt"
  | "projection"
  | "providerThread"
  | "providerMessage"
>) {
  if (
    expandAssistantCitationsForProvider(providerMessage.text).length <=
    PROVIDER_SEND_TURN_MAX_INPUT_CHARS
  ) {
    return false;
  }
  yield* settleRunBeforeStart({
    run,
    rootNode,
    attempt,
    turnItems: projection.turnItems,
    signal: "expanded-input-too-long",
    status: "failed",
    now: yield* DateTime.now,
    providerInstanceId: run.providerInstanceId,
    itemProviderThreadId: providerThread.id,
    item: {
      type: "error",
      title: "Message is too long",
      failure: makeProviderFailure({
        class: "validation_error",
        message: `Message exceeds ${PROVIDER_SEND_TURN_MAX_INPUT_CHARS.toLocaleString("en-US")} characters after expanding quotes. Shorten it and try again.`,
      }),
    },
  });
  return true;
});

function resolveCommandTargetThread(
  projection: TurnStartPermitParams["projection"],
  run: TurnStartPermitParams["run"],
  providerThread: TurnStartPermitParams["providerThread"],
) {
  // Preparation may select a new provider; account commands still target the last native session.
  const nativeThreads = new Map(
    projection.providerThreads
      .filter((candidate) => candidate.ownerNodeId === null && candidate.nativeThreadRef !== null)
      .map((candidate) => [candidate.id, candidate]),
  );
  const previousNativeRun = projection.runs.reduce<ExecutionRun | undefined>(
    (previous, candidate) =>
      candidate.ordinal < run.ordinal &&
      candidate.providerThreadId !== null &&
      nativeThreads.has(candidate.providerThreadId) &&
      (previous === undefined || candidate.ordinal > previous.ordinal)
        ? candidate
        : previous,
    undefined,
  );
  return nativeThreads.get(
    previousNativeRun?.providerThreadId ??
      projection.thread.activeProviderThreadId ??
      providerThread.id,
  );
}

function buildSlashCommandSettlement({
  isEmptyCompaction,
  authResult,
  providerMessage,
  providerThread,
  now,
}: {
  readonly isEmptyCompaction: boolean;
  readonly authResult:
    | { readonly _tag: "Failure"; readonly failure: { readonly detail: string } }
    | { readonly _tag: "Success"; readonly success: boolean }
    | null;
  readonly providerMessage: TurnStartPermitParams["providerMessage"];
  readonly providerThread: TurnStartPermitParams["providerThread"];
  readonly now: DateTime.Utc;
}) {
  const failure = isEmptyCompaction
    ? makeProviderFailure({
        class: "validation_error",
        message: "Start a conversation before compacting this thread.",
      })
    : authResult?._tag === "Failure"
      ? makeProviderFailure({
          class: "permission_error",
          message: authResult.failure.detail,
        })
      : undefined;
  return {
    signal: isEmptyCompaction ? ("empty-compaction" as const) : ("provider-sign-out" as const),
    status: failure === undefined ? ("completed" as const) : ("failed" as const),
    item:
      failure !== undefined
        ? {
            type: "error" as const,
            title: isEmptyCompaction
              ? "Cannot compact an empty thread"
              : "Provider sign-out failed",
            failure,
          }
        : {
            type: "command_execution" as const,
            title: "Provider signed out",
            input: providerMessage.text.trim(),
            output: "Provider signed out",
            exitCode: 0,
          },
    providerThreadUpdate: {
      ...providerThread,
      status:
        providerThread.status === "error"
          ? ("error" as const)
          : providerThread.nativeThreadRef === null
            ? ("not_loaded" as const)
            : ("idle" as const),
      updatedAt: now,
    },
  };
}

// Shares the enclosing turn-start permit span without allocating a separate child span.
const tryHandleSlashCommandBeforeStart = Effect.fnUntraced(function* ({
  providerAuth,
  settleRunBeforeStart,
  run,
  rootNode,
  attempt,
  projection,
  providerThread,
  providerMessage,
}: Pick<
  TurnStartPermitParams,
  | "providerAuth"
  | "settleRunBeforeStart"
  | "run"
  | "rootNode"
  | "attempt"
  | "projection"
  | "providerThread"
  | "providerMessage"
>) {
  if (
    providerMessage.attachments.length !== 0 ||
    !providerMessage.text.trimStart().startsWith("/")
  ) {
    return false;
  }
  const isEmptyCompaction =
    isCompactionCommandMessage(providerMessage) && !projection.hasConversation;
  const nativeThread = resolveCommandTargetThread(projection, run, providerThread);
  const authInstanceId = nativeThread?.providerInstanceId ?? run.providerInstanceId;
  const authResult = isEmptyCompaction
    ? null
    : yield* Effect.result(
        providerAuth.tryHandlePromptCommand({
          instanceId: authInstanceId,
          text: projectComposerContextForProvider({
            text: providerMessage.text,
            records: providerMessage.context?.records ?? [],
          }),
          hasAttachments: false,
          // A scheduled delivery keeps its task author's createdBy.
          sentByPerson:
            providerMessage.createdBy === "user" && providerMessage.scheduledTaskId === undefined,
        }),
      );
  if (!isEmptyCompaction && authResult?._tag !== "Failure" && !authResult?.success) {
    return false;
  }
  const now = yield* DateTime.now;
  yield* settleRunBeforeStart({
    run,
    rootNode,
    attempt,
    turnItems: projection.turnItems,
    now,
    startedAt: now,
    providerInstanceId: authInstanceId,
    itemProviderThreadId: nativeThread?.id ?? providerThread.id,
    ...buildSlashCommandSettlement({
      isEmptyCompaction,
      authResult,
      providerMessage,
      providerThread,
      now,
    }),
  });
  return true;
});

// Shares the enclosing turn-start permit span without allocating a separate child span.
const loadRunControlsForStart = Effect.fnUntraced(function* ({
  projectionStore,
  idAllocator,
  projection,
  run,
  attempt,
  providerThread,
  settleStartFailure,
  input,
}: Pick<
  TurnStartPermitParams,
  | "projectionStore"
  | "idAllocator"
  | "projection"
  | "run"
  | "attempt"
  | "providerThread"
  | "settleStartFailure"
  | "input"
>) {
  const selectInheritedBackgroundItems = (
    current: ProjectionStore.ProjectionRuntimeRecoveryState,
  ): ReturnType<typeof RunExecutionService.selectInheritedBackgroundTurnItems> =>
    RunExecutionService.selectInheritedBackgroundTurnItems({
      threadId: current.thread.id,
      currentProviderThreadId: providerThread.id,
      currentRunOrdinal: run.ordinal,
      runs: current.runs,
      turnItems: current.turnItems,
    });
  const recoveryResult = yield* Effect.result(
    projectionStore.getRuntimeRecoveryProjection(projection.thread.id),
  );
  if (recoveryResult._tag === "Failure") {
    if (input.willRetry === true) return yield* recoveryResult.failure;
    yield* settleStartFailure({
      signal: "runtime-recovery-read-failure",
      title: "Couldn't read thread state",
      error: recoveryResult.failure,
    });
    return;
  }
  const inheritedBackgroundTurnItems = selectInheritedBackgroundItems(recoveryResult.success);
  return makeRunControls(projectionStore, idAllocator, {
    threadId: projection.thread.id,
    runId: run.id,
    attemptId: attempt.id,
    providerThreadId: providerThread.id,
    runOrdinal: run.ordinal,
    worktreePath: projection.thread.worktreePath,
    inheritedBackgroundTurnItems,
  });
});

// Shares the enclosing turn-start permit span without allocating a separate child span.
const resolvePermitPolicyAndSkills = Effect.fnUntraced(function* ({
  managedFolders,
  instances,
  fileSystem,
  runtimePolicy,
  resolveStartExecutionSkills,
  projection,
  snapshot,
  run,
  settleStartFailure,
}: Pick<
  TurnStartPermitParams,
  | "managedFolders"
  | "instances"
  | "fileSystem"
  | "runtimePolicy"
  | "resolveStartExecutionSkills"
  | "projection"
  | "snapshot"
  | "run"
  | "settleStartFailure"
>) {
  const frozenStart =
    snapshot === undefined
      ? undefined
      : yield* (
          Option.isNone(instances)
            ? Effect.fail(
                new StartValidationFailure({
                  snapshotId: snapshot.snapshotId,
                  reason: "provider_unavailable",
                }),
              )
            : validateExecutionStart(
                snapshot,
                projection.thread,
                managedFolders?.isScratchProject,
              ).pipe(
                Effect.provideService(ExecutionPolicy, runtimePolicy),
                Effect.provideService(
                  ProviderInstanceRegistry.ProviderInstanceRegistry,
                  instances.value,
                ),
                Effect.provideService(FileSystem.FileSystem, fileSystem),
              )
        ).pipe(Effect.result);
  if (frozenStart?._tag === "Failure") {
    yield* settleStartFailure({
      signal: "execution-validation",
      title: "Frozen execution could not start",
      error: frozenStart.failure,
    });
    return;
  }
  const resolvedPolicy =
    frozenStart?._tag === "Success"
      ? { _tag: "Success" as const, success: frozenStart.success.policy }
      : yield* runtimePolicy
          .resolve({
            thread: projection.thread,
            modelSelection: run.modelSelection,
          })
          .pipe(Effect.result);
  if (resolvedPolicy._tag === "Failure") {
    return yield* resolvedPolicy.failure;
  }
  const skillsOpt = yield* resolveStartExecutionSkills(snapshot, settleStartFailure);
  if (Option.isNone(skillsOpt)) return;
  return {
    frozenStart,
    resolvedRuntimePolicy: resolvedPolicy.success,
    skills: skillsOpt.value,
  };
});

// Shares the enclosing turn-start permit span without allocating a separate child span.
const recoverAbandonedProviderTurns = Effect.fnUntraced(function* ({
  eventSink,
  idAllocator,
  providerSessions,
  projection,
  run,
  attempt,
  providerThread,
  providerSessionId,
  settleStartFailure,
  input,
}: Pick<
  TurnStartPermitParams,
  | "eventSink"
  | "idAllocator"
  | "providerSessions"
  | "projection"
  | "run"
  | "attempt"
  | "providerThread"
  | "providerSessionId"
  | "settleStartFailure"
  | "input"
>) {
  // A run that ended without completing can leave its provider turn projected as
  // running when the agent ignored Stop or an interrupt timed out. Every attempt
  // of such a run owns a possible abandoned turn, including superseded attempts,
  // and the session cannot be reused until those turns stop.
  const abandonedTurns = abandonedProviderTurns(projection, run, providerThread.id);
  const abandonedTurn = abandonedTurns.at(-1)?.turn;
  if (abandonedTurn === undefined) return true;
  const liveSession = yield* providerSessions.get(providerSessionId);
  if (Option.isSome(liveSession)) {
    // The run already ended without stopping its provider — a failed start, an
    // ignored Stop, or an interrupt that never confirmed. Recover that exact
    // turn before reusing its native conversation.
    const recovered = yield* Effect.result(
      liveSession.value.interruptTurn({
        providerThread,
        providerTurnId: abandonedTurn.id,
        requestRuntimeRestart: true,
      }),
    );
    if (recovered._tag === "Failure") {
      if (input.willRetry === true) return yield* recovered.failure;
      yield* settleStartFailure({
        signal: "provider-turn-recovery-failure",
        title: "Provider turn recovery failed",
        error: recovered.failure,
      });
      return false;
    }
  }
  const completedAt = yield* DateTime.now;
  const repaired = yield* eventSink.writeIfRunCurrent({
    threadId: projection.thread.id,
    runId: run.id,
    activeAttemptId: attempt.id,
    expectedStatus: "starting",
    events: yield* Effect.forEach(abandonedTurns, ({ turn, run: abandonedRun }) =>
      Effect.map(idAllocator.allocate.event({ threadId: projection.thread.id }), (id) => ({
        id,
        type: "provider-turn.updated" as const,
        threadId: projection.thread.id,
        runId: abandonedRun.id,
        nodeId: turn.nodeId,
        providerInstanceId: abandonedRun.providerInstanceId,
        occurredAt: completedAt,
        payload: { ...turn, status: "interrupted" as const, completedAt },
      })),
    ),
  });
  return repaired.committed;
});

// Shares the enclosing turn-start permit span without allocating a separate child span.
const openProviderSessionForStart = Effect.fnUntraced(function* ({
  providerSessions,
  runId,
  projection,
  snapshot,
  run,
  providerThread,
  providerSessionId,
  resolvedRuntimePolicy,
  skills,
  settleStartFailure,
  input,
}: Pick<
  TurnStartPermitParams,
  | "providerSessions"
  | "runId"
  | "projection"
  | "snapshot"
  | "run"
  | "providerThread"
  | "providerSessionId"
  | "settleStartFailure"
  | "input"
> & {
  readonly resolvedRuntimePolicy: NonNullable<
    Effect.Success<ReturnType<typeof resolvePermitPolicyAndSkills>>
  >["resolvedRuntimePolicy"];
  readonly skills: NonNullable<
    Effect.Success<ReturnType<typeof resolvePermitPolicyAndSkills>>
  >["skills"];
}) {
  const brokenNativeThread = providerThread.status === "error";
  // Opened without the broken native id, a session that was not live starts fresh.
  const opensFreshSession =
    brokenNativeThread &&
    providerThread.nativeThreadRef !== null &&
    !(yield* providerSessions.isLive(providerSessionId));
  const sessionResult = yield* Effect.result(
    providerSessions.open({
      threadId: projection.thread.id,
      providerSessionId,
      modelSelection: run.modelSelection,
      runtimePolicy: resolvedRuntimePolicy,
      ...(snapshot === undefined
        ? {}
        : {
            execution: {
              identity: {
                runId,
                bindingId: snapshot.bindingId,
                bindingGeneration: snapshot.bindingGeneration,
              },
              projectId: snapshot.projectId,
              allowedToolIds: snapshot.allowedToolIds,
              skills,
            },
          }),
      ...(providerThread.nativeThreadRef?.nativeId == null || brokenNativeThread
        ? {}
        : { initialNativeThreadId: providerThread.nativeThreadRef.nativeId }),
    }),
  );
  if (sessionResult._tag === "Failure") {
    const failure = sessionResult.failure;
    const requiresSignIn =
      "cause" in failure &&
      isProviderAdapterOpenSessionError(failure.cause) &&
      failure.cause.requiresSignIn === true;
    if (input.willRetry === true && !requiresSignIn) return yield* failure;
    yield* settleStartFailure({
      signal: "provider-session-open-failure",
      title: "Provider session failed to open",
      error: sessionResult.failure,
    });
    return;
  }
  return { opensFreshSession, session: sessionResult.success };
});

// The manager replaces sessions with different mounts; abandoned starts retain permit cleanup.
export const prepareTurnStartPermit = Effect.fnUntraced(function* (params: TurnStartPermitParams) {
  if (yield* rejectOversizedPrompt(params)) return;
  if (yield* tryHandleSlashCommandBeforeStart(params)) return;
  const recreateResult = yield* Effect.result(
    params.restoreMissingWorktree(params.projection.thread),
  );
  if (recreateResult._tag === "Failure") {
    if (params.input.willRetry === true) return yield* recreateResult.failure;
    yield* params.settleStartFailure({
      signal: "worktree-recreate-failure",
      title: "Couldn't recreate thread workspace",
      error: recreateResult.failure,
      message: recreateResult.failure.message,
    });
    return;
  }
  const runControls = yield* loadRunControlsForStart(params);
  if (runControls === undefined) return;
  const { isCurrentAttemptInStatus } = runControls;
  const policyAndSkills = yield* resolvePermitPolicyAndSkills(params);
  if (policyAndSkills === undefined) return;
  const { frozenStart, resolvedRuntimePolicy, skills } = policyAndSkills;
  if (!(yield* isCurrentAttemptInStatus("starting"))) return;
  if (!(yield* recoverAbandonedProviderTurns(params))) return;
  // Opening a session does not prompt the provider, so the workspace is still unchanged.
  const baseline = yield* params.runExecution.forkBaseline({
    appThread: params.projection.thread,
    run: params.run,
    checkpointScope: params.checkpointScope,
  });
  const opened = yield* openProviderSessionForStart({
    ...params,
    resolvedRuntimePolicy,
    skills,
  });
  if (opened === undefined) return;
  if (!(yield* isCurrentAttemptInStatus("starting"))) return;
  return {
    providerSessionId: params.providerSessionId,
    runControls,
    isCurrentAttemptInStatus,
    frozenStart,
    resolvedRuntimePolicy,
    skills,
    baseline,
    opensFreshSession: opened.opensFreshSession,
    session: opened.session,
  };
}, Effect.scoped);
