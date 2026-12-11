import { CommandId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ContextHandoff } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { mergeRoomRefs } from "./turnStartParticipants.ts";
import {
  deliverContextHandoffs,
  protectedSegmentDelivery,
  withInlineContext,
} from "../../continuity/ContextHandoffDelivery.ts";
import {
  ProviderAdapterTurnStartError,
  ProviderResumeUnsupportedError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import type { ProviderAdapterV2HistoricalContext } from "../../policy/runtime/providerRuntimeTypes.ts";
import * as RunExecutionService from "../RunExecutionService.ts";
import { makeDeliverySession } from "../turnHandoffContext.ts";
import { refusedBeforePrompt, isAdapterTurnStartError, RESUME_PROMPT } from "./turnStartTypes.ts";
import type { captureTurnStartDependencies } from "./turnStartDependencies.ts";
import type { freezeTurnStartInput } from "./freezeTurnStartInput.ts";
import type { prepareTurnStartPermit } from "./turnStartPermit.ts";
import type { prepareTurnStartContext } from "./prepareTurnStartContext.ts";
import type { commitTurnStart } from "./commitTurnStart.ts";

export const submitProviderTurn = Effect.fnUntraced(function* ({
  eventSink,
  exodusTurnServices,
  contextHandoff,
  roomContext,
  idAllocator,
  runExecution,
  projection,
  snapshot,
  run,
  attempt,
  providerThread,
  message,
  checkpointScope,
  sideChatHandoff,
  manualResume,
  unsentResumeMessage,
  providerMessage,
  providerSessionId,
  runControls,
  isCurrentAttemptInStatus,
  resolvedRuntimePolicy,
  baseline,
  session,
  effectiveHandoffs,
  slashCommand,
  userText,
  noteContinuation,
  restartNote,
  sameNativeThread,
  deliveredItemIds,
  acceptedAttempts,
  nativeInputRunIds,
  legacyInputRunIds,
  budget,
  retryHandoff,
  carriesPendingContext,
  runningProviderThread,
  runningRun,
  runningAttempt,
  runningRootNode,
}: Pick<
  Effect.Success<ReturnType<typeof captureTurnStartDependencies>>,
  | "eventSink"
  | "exodusTurnServices"
  | "contextHandoff"
  | "roomContext"
  | "idAllocator"
  | "runExecution"
> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof freezeTurnStartInput>>>,
    | "projection"
    | "snapshot"
    | "run"
    | "attempt"
    | "providerThread"
    | "message"
    | "checkpointScope"
    | "sideChatHandoff"
    | "manualResume"
    | "unsentResumeMessage"
    | "providerMessage"
  > &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof prepareTurnStartPermit>>>,
    | "providerSessionId"
    | "runControls"
    | "isCurrentAttemptInStatus"
    | "resolvedRuntimePolicy"
    | "baseline"
    | "session"
  > &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof prepareTurnStartContext>>>,
    "effectiveHandoffs" | "slashCommand" | "userText" | "noteContinuation" | "restartNote"
  > &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof commitTurnStart>>>,
    | "sameNativeThread"
    | "deliveredItemIds"
    | "acceptedAttempts"
    | "nativeInputRunIds"
    | "legacyInputRunIds"
    | "budget"
    | "retryHandoff"
    | "carriesPendingContext"
    | "runningProviderThread"
    | "runningRun"
    | "runningAttempt"
    | "runningRootNode"
  >) {
  // Delegated (app_owned) children run their own runs; routing them here ingests their items twice.
  const routableSubagents = projection.subagents.filter(
    (subagent) =>
      subagent.origin === "provider_native" &&
      RunExecutionService.canRouteRelatedSubagent(subagent.status),
  );
  const persistHandoff = Effect.fn("ProviderTurnStartService.persist")(function* (
    handoff: OrchestrationV2ContextHandoff,
  ) {
    const updatedAt = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: yield* idAllocator.allocate.event({
            threadId: projection.thread.id,
          }),
          type: "context-handoff.updated",
          threadId: projection.thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: updatedAt,
          payload: { ...handoff, updatedAt },
        },
      ],
    });
  });
  let inlineDeliveredHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff> = [];
  let promptDroppedOnTerminal = false;
  const inlineDeliveryLock = yield* Semaphore.make(1);
  const retryHandoffIds = new Set(retryHandoff.handoffs.map((handoff) => handoff.id));
  const startWithHandoffs = Effect.fn("ProviderTurnStartService.startWithHandoffs")(
    function* (turnInput: Parameters<typeof session.startTurn>[0], compact = false) {
      const protectedExecution = snapshot !== undefined;
      const segment = protectedSegmentDelivery(
        exodusTurnServices,
        snapshot,
        turnInput,
        contextHandoff,
      );
      const delivery = yield* deliverContextHandoffs({
        handoffs: [...effectiveHandoffs, ...retryHandoff.handoffs],
        deferInline: compact || slashCommand,
        requireSourceAuthorization: protectedExecution,
        ...segment.options,
        providerThread: runningProviderThread,
        budget,
        alreadyDeliveredItemIds: deliveredItemIds,
        ...(protectedExecution || session.injectHistory === undefined
          ? {}
          : {
              inject: (history: ProviderAdapterV2HistoricalContext) =>
                session.injectHistory!({
                  providerThread: runningProviderThread,
                  ...history,
                }),
            }),
        persist: persistHandoff,
      });
      if (!(yield* isCurrentAttemptInStatus("running"))) return;

      // Like history, the side chat context waits for a turn that sends a prompt.
      const sideChatContext =
        sideChatHandoff === undefined || compact || slashCommand || protectedExecution
          ? ""
          : sideChatHandoff.summaryText;
      // Record inline handoffs before startTurn so an immediate dropped terminal can restore them.
      inlineDeliveredHandoffs = [
        ...delivery.inlineHandoffs.map((handoff) =>
          retryHandoffIds.has(handoff.id) ? { ...handoff, status: "superseded" as const } : handoff,
        ),
        ...(sideChatContext === "" || sideChatHandoff === undefined ? [] : [sideChatHandoff]),
      ];
      const context = [delivery.context, sideChatContext, protectedExecution ? "" : restartNote]
        .filter((part) => part !== "")
        .join("\n\n");
      const { restartContinuationOfRunId: _resumedRunId, ...promptedInput } = turnInput;
      const startInput = noteContinuation ? promptedInput : turnInput;
      const { resume: _resume, ...contextInput } = startInput;
      const { message: resumeMessage, resume: _resumeIntent, ...resumeInput } = startInput;
      const missedAttachments =
        compact || slashCommand || protectedExecution
          ? []
          : retryHandoff.attachments.filter(
              (missed) =>
                !turnInput.message.attachments.some((current) => current.id === missed.id),
            );
      // Like pending history, pending images need a prompt; native resume carries none.
      const protectedPrompt = protectedExecution && !compact;
      const prompted = context !== "" || missedAttachments.length > 0 || protectedPrompt;
      // A resume that must be prompted still needs a request, or the agent has nothing to do.
      const requestText =
        turnInput.resume && prompted && userText === "" ? RESUME_PROMPT : userText;
      const text = slashCommand ? userText : withInlineContext(context, requestText);
      const excludedHistory =
        delivery.excludedUnverifiedHistory ||
        (protectedExecution &&
          (sideChatHandoff !== undefined ||
            restartNote !== "" ||
            retryHandoff.attachments.length > 0));
      const protectedReferences = yield* mergeRoomRefs(
        roomContext,
        snapshot,
        compact,
        turnInput,
        delivery.protectedReferences,
      );
      const boundSession = segment.bind(
        session,
        protectedReferences === delivery.protectedReferences
          ? delivery
          : { ...delivery, protectedReferences },
        excludedHistory,
      );
      const start = compact ? boundSession.compactThread! : boundSession.startTurn;
      const operation =
        turnInput.resume && !prompted
          ? (session.resumeTurn?.({ ...resumeInput, messageId: resumeMessage.messageId }) ??
            Effect.fail(
              new ProviderResumeUnsupportedError({
                driver: session.driver,
                providerThreadId: providerThread.id,
              }),
            ))
          : start({
              ...(prompted ? contextInput : startInput),
              message: {
                ...turnInput.message,
                text,
                ...(missedAttachments.length === 0
                  ? {}
                  : { attachments: [...missedAttachments, ...turnInput.message.attachments] }),
              },
              ...(text === userText ? {} : { inlineContextLength: text.length - userText.length }),
            });
      yield* operation.pipe(
        // Clear pending handoff markers for refused prompts so the next turn retains the native session.
        Effect.tapError((error) =>
          refusedBeforePrompt(error)
            ? delivery.unsent.pipe(
                Effect.catchCause(() =>
                  Effect.logWarning("Failed to restore unsent context handoffs", {
                    runId: run.id,
                  }),
                ),
              )
            : Effect.void,
        ),
      );
      // Serialize acceptance writes against dropped-terminal restoration so neither overwrites the other.
      yield* inlineDeliveryLock.withPermits(1)(
        Effect.gen(function* () {
          if (promptDroppedOnTerminal) return;
          // After provider acceptance, failed delivery bookkeeping must not stop live ingestion.
          const nativeThreadId = runningProviderThread.nativeThreadRef?.nativeId;
          const warnPending = Effect.catchCause(() =>
            Effect.logWarning("Failed to record accepted context handoff delivery", {
              runId: run.id,
              deliveryStatus: "pending",
            }),
          );
          yield* segment.accepted;
          yield* delivery.delivered.pipe(warnPending);
          if (sideChatContext !== "" && sideChatHandoff && nativeThreadId != null) {
            yield* persistHandoff({
              ...sideChatHandoff,
              toProviderThreadId: runningProviderThread.id,
              delivery: { nativeThreadId, status: "inline" as const, itemIds: [] },
            }).pipe(warnPending);
          }
        }),
      );
    },
    Effect.mapError((cause) =>
      isAdapterTurnStartError(cause)
        ? cause
        : new ProviderAdapterTurnStartError({
            driver: session.driver,
            threadId: projection.thread.id,
            providerThreadId: providerThread.id,
            runId: run.id,
            cause,
          }),
    ),
  );
  const deliverySession =
    carriesPendingContext || snapshot !== undefined
      ? makeDeliverySession(session, startWithHandoffs)
      : session;
  return runExecution.startRootRun({
    commandId: CommandId.make(`command:effect:provider-turn.start:${run.id}`),
    appThread: projection.thread,
    providerSessionId,
    session: deliverySession,
    run: runningRun,
    rootNode: runningRootNode,
    checkpointScope,
    providerThread: runningProviderThread,
    attempt: runningAttempt,
    attemptId: attempt.id,
    baseline,
    loadInheritedBackgroundTurnItems: runControls.loadInheritedBackgroundTurnItems,
    relatedThreadIds: routableSubagents.flatMap((subagent) =>
      subagent.childThreadId === null ? [] : [subagent.childThreadId],
    ),
    relatedProviderThreadIds: routableSubagents.flatMap((subagent) =>
      subagent.providerThreadId === null ? [] : [subagent.providerThreadId],
    ),
    providerTurnOrdinal:
      Math.max(
        0,
        ...projection.providerTurns
          .filter((turn) => turn.providerThreadId === providerThread.id)
          .map((turn) => turn.ordinal),
      ) + 1,
    resume: manualResume && unsentResumeMessage === undefined,
    nativeThreadHasTurns:
      nativeInputRunIds.size > 0 ||
      (legacyInputRunIds.size > 0 &&
        sameNativeThread &&
        !acceptedAttempts.some((source) => source.nativeThreadId !== undefined)),
    shouldStartProviderTurn: runControls.shouldStartProviderTurn,
    shouldFinalizeRun: runControls.shouldFinalizeRun,
    hasUnpairedRunInterruptRequest: runControls.hasUnpairedRunInterruptRequest,
    loadRunInterruptReason: runControls.loadRunInterruptReason,
    hasWorkspaceMoved: runControls.hasWorkspaceMoved,
    loadDroppedInlineHandoffs: () =>
      inlineDeliveryLock.withPermits(1)(
        Effect.sync(() => {
          promptDroppedOnTerminal = true;
          return inlineDeliveredHandoffs;
        }),
      ),
    loadUnsettledWork: runControls.loadUnsettledWork,
    message: {
      messageId: message.id,
      text: userText,
      attachments: providerMessage.attachments,
      createdBy: providerMessage.createdBy,
      creationSource: providerMessage.creationSource,
      ...(providerMessage.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: providerMessage.scheduledTaskId }),
      ...(providerMessage.senderThreadId === undefined
        ? {}
        : { senderThreadId: providerMessage.senderThreadId }),
      ...(providerMessage.linkedSender === undefined
        ? {}
        : { linkedSender: providerMessage.linkedSender }),
    },
    modelSelection: run.modelSelection,
    runtimePolicy: resolvedRuntimePolicy,
  });
});
