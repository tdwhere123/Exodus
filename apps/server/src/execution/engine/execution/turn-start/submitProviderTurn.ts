import { CommandId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ContextHandoff } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { mergeRoomRefs } from "./turnStartParticipants.ts";
import {
  deliverContextHandoffs,
  protectedSegmentDelivery,
} from "../../continuity/ContextHandoffDelivery.ts";
import { ProviderAdapterTurnStartError } from "../../policy/runtime/providerRuntimeErrors.ts";
import {
  resumeTurnInput,
  type ProviderAdapterV2HistoricalContext,
  type ProviderAdapterV2TurnInput,
} from "../../policy/runtime/providerRuntimeTypes.ts";
import * as RunExecutionService from "../RunExecutionService.ts";
import {
  nativeResumeInput,
  prepareProviderPrompt,
  requestedProviderTurn,
  submitNativeProviderTurn,
  type ProviderTurnOperation,
} from "./providerTurnSubmission.ts";
import { refusedBeforePrompt, isAdapterTurnStartError } from "./turnStartTypes.ts";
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
    function* (turnInput: ProviderAdapterV2TurnInput, requested: ProviderTurnOperation) {
      const compact = requested === "compact";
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
      const prepared = prepareProviderPrompt(turnInput, requested, {
        context,
        userText,
        slashCommand,
        protectedExecution,
        noteContinuation,
        retryAttachments: retryHandoff.attachments,
      });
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
      // Room reference resolution can outlive Stop or a replacement attempt.
      if (
        roomContext !== undefined &&
        snapshot !== undefined &&
        !compact &&
        !(yield* isCurrentAttemptInStatus("running"))
      )
        return;
      const deliverySession =
        prepared.operation === "resume"
          ? session
          : segment.bind(session, { protectedReferences }, excludedHistory);
      const operation = submitNativeProviderTurn(
        deliverySession,
        prepared.turn,
        prepared.operation,
      );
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
  const submitTurn = (turn: ProviderAdapterV2TurnInput) => {
    const requested = requestedProviderTurn(turn);
    if (
      (!carriesPendingContext && snapshot === undefined) ||
      (requested === "compact" && session.compactThread === undefined)
    )
      return submitNativeProviderTurn(session, turn, requested);
    return startWithHandoffs(
      requested === "resume" ? resumeTurnInput(nativeResumeInput(turn)) : turn,
      requested,
    );
  };
  return runExecution.startRootRun(
    {
      commandId: CommandId.make(`command:effect:provider-turn.start:${run.id}`),
      appThread: projection.thread,
      providerSessionId,
      session,
      run: runningRun,
      rootNode: runningRootNode,
      checkpointScope,
      providerThread: runningProviderThread,
      attempt: runningAttempt,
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
    },
    submitTurn,
  );
});
