import { CommandId } from "@exodus/contracts/protocol/identity";
import type { ExecutionContextHandoff } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { mergeRoomRefs } from "./turnStartParticipants.ts";
import {
  deliverContextHandoffs,
  protectedSegmentDelivery,
} from "../../continuity/ContextHandoffDelivery.ts";
import { ProviderAdapterTurnStartError } from "../../policy/runtime/providerRuntimeErrors.ts";
import type { ProviderAdapterV2TurnInput } from "../../policy/runtime/providerRuntimeTypes.ts";
import {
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

type SubmitProviderTurnParams = Pick<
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
    | "deliveredItemIds"
    | "budget"
    | "retryHandoff"
    | "carriesPendingContext"
    | "runningProviderThread"
    | "runningRun"
    | "runningAttempt"
    | "runningRootNode"
  >;

type InlineDeliveryState = {
  inlineDeliveredHandoffs: ReadonlyArray<ExecutionContextHandoff>;
  promptDroppedOnTerminal: boolean;
};

function makePersistHandoff({
  eventSink,
  idAllocator,
  projection,
  run,
}: Pick<SubmitProviderTurnParams, "eventSink" | "idAllocator" | "projection" | "run">) {
  return Effect.fn("ProviderTurnStartService.persist")(function* (
    handoff: ExecutionContextHandoff,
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
}

function prepareHandoffSubmission({
  turnInput,
  requested,
  compact,
  protectedExecution,
  delivery,
  sideChatHandoff,
  retryHandoffIds,
  retryAttachments,
  restartNote,
  userText,
  slashCommand,
  noteContinuation,
}: {
  readonly turnInput: ProviderAdapterV2TurnInput;
  readonly requested: ProviderTurnOperation;
  readonly compact: boolean;
  readonly protectedExecution: boolean;
  readonly delivery: Effect.Success<ReturnType<typeof deliverContextHandoffs>>;
  readonly sideChatHandoff: SubmitProviderTurnParams["sideChatHandoff"];
  readonly retryHandoffIds: ReadonlySet<ExecutionContextHandoff["id"]>;
  readonly retryAttachments: SubmitProviderTurnParams["retryHandoff"]["attachments"];
  readonly restartNote: string;
  readonly userText: string;
  readonly slashCommand: boolean;
  readonly noteContinuation: boolean;
}) {
  // Like history, the side chat context waits for a turn that sends a prompt.
  const sideChatContext =
    sideChatHandoff === undefined || compact || slashCommand || protectedExecution
      ? ""
      : sideChatHandoff.summaryText;
  const inlineDeliveredHandoffs = [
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
    retryAttachments,
  });
  const excludedHistory =
    delivery.excludedUnverifiedHistory ||
    (protectedExecution &&
      (sideChatHandoff !== undefined || restartNote !== "" || retryAttachments.length > 0));
  return { sideChatContext, inlineDeliveredHandoffs, prepared, excludedHistory };
}

// Runs inside ProviderTurnStartService.startWithHandoffs's span.
const recordAcceptedInlineDelivery = Effect.fnUntraced(function* ({
  inlineDeliveryLock,
  state,
  runId,
  runningProviderThread,
  segmentAccepted,
  deliveryDelivered,
  sideChatContext,
  sideChatHandoff,
  persistHandoff,
}: {
  readonly inlineDeliveryLock: Semaphore.Semaphore;
  readonly state: InlineDeliveryState;
  readonly runId: SubmitProviderTurnParams["run"]["id"];
  readonly runningProviderThread: SubmitProviderTurnParams["runningProviderThread"];
  readonly segmentAccepted: ReturnType<typeof protectedSegmentDelivery>["accepted"];
  readonly deliveryDelivered: Effect.Success<
    ReturnType<typeof deliverContextHandoffs>
  >["delivered"];
  readonly sideChatContext: string;
  readonly sideChatHandoff: SubmitProviderTurnParams["sideChatHandoff"];
  readonly persistHandoff: ReturnType<typeof makePersistHandoff>;
}) {
  // Serialize acceptance writes against dropped-terminal restoration so neither overwrites the other.
  yield* inlineDeliveryLock.withPermits(1)(
    Effect.gen(function* () {
      if (state.promptDroppedOnTerminal) return;
      // After provider acceptance, failed delivery bookkeeping must not stop live ingestion.
      const nativeThreadId = runningProviderThread.nativeThreadRef?.nativeId;
      const warnPending = Effect.catchCause(() =>
        Effect.logWarning("Failed to record accepted context handoff delivery", {
          runId,
          deliveryStatus: "pending",
        }),
      );
      yield* segmentAccepted;
      yield* deliveryDelivered.pipe(warnPending);
      if (sideChatContext !== "" && sideChatHandoff && nativeThreadId != null) {
        yield* persistHandoff({
          ...sideChatHandoff,
          toProviderThreadId: runningProviderThread.id,
          delivery: { nativeThreadId, status: "inline" as const, itemIds: [] },
        }).pipe(warnPending);
      }
    }),
  );
});

function makeStartWithHandoffs(context: {
  readonly params: SubmitProviderTurnParams;
  readonly persistHandoff: ReturnType<typeof makePersistHandoff>;
  readonly inlineDeliveryLock: Semaphore.Semaphore;
  readonly state: InlineDeliveryState;
  readonly retryHandoffIds: ReadonlySet<ExecutionContextHandoff["id"]>;
}) {
  const { params, persistHandoff, inlineDeliveryLock, state, retryHandoffIds } = context;
  return Effect.fn("ProviderTurnStartService.startWithHandoffs")(
    function* (turnInput: ProviderAdapterV2TurnInput, requested: ProviderTurnOperation) {
      const compact = requested === "compact";
      const protectedExecution = params.snapshot !== undefined;
      const segment = protectedSegmentDelivery(
        params.exodusTurnServices,
        params.snapshot,
        turnInput,
        params.contextHandoff,
      );
      const delivery = yield* deliverContextHandoffs({
        handoffs: [...params.effectiveHandoffs, ...params.retryHandoff.handoffs],
        deferInline: compact || params.slashCommand,
        requireSourceAuthorization: protectedExecution,
        ...segment.options,
        providerThread: params.runningProviderThread,
        budget: params.budget,
        alreadyDeliveredItemIds: params.deliveredItemIds,
        persist: persistHandoff,
      });
      if (!(yield* params.isCurrentAttemptInStatus("running"))) return;
      const submission = prepareHandoffSubmission({
        turnInput,
        requested,
        compact,
        protectedExecution,
        delivery,
        sideChatHandoff: params.sideChatHandoff,
        retryHandoffIds,
        retryAttachments: params.retryHandoff.attachments,
        restartNote: params.restartNote,
        userText: params.userText,
        slashCommand: params.slashCommand,
        noteContinuation: params.noteContinuation,
      });
      // Record inline handoffs before startTurn so an immediate dropped terminal can restore them.
      state.inlineDeliveredHandoffs = submission.inlineDeliveredHandoffs;
      const protectedReferences = yield* mergeRoomRefs(
        params.roomContext,
        params.snapshot,
        compact,
        turnInput,
        delivery.protectedReferences,
      );
      // Room reference resolution can outlive Stop or a replacement attempt.
      if (
        params.roomContext !== undefined &&
        params.snapshot !== undefined &&
        !compact &&
        !(yield* params.isCurrentAttemptInStatus("running"))
      )
        return;
      const deliverySession =
        submission.prepared.operation === "resume"
          ? params.session
          : segment.bind(params.session, { protectedReferences }, submission.excludedHistory);
      yield* submitNativeProviderTurn(
        deliverySession,
        submission.prepared.turn,
        submission.prepared.operation,
      ).pipe(
        // Clear pending handoff markers for refused prompts so the next turn retains the native session.
        Effect.tapError((error) =>
          refusedBeforePrompt(error)
            ? delivery.unsent.pipe(
                Effect.catchCause(() =>
                  Effect.logWarning("Failed to restore unsent context handoffs", {
                    runId: params.run.id,
                  }),
                ),
              )
            : Effect.void,
        ),
      );
      yield* recordAcceptedInlineDelivery({
        inlineDeliveryLock,
        state,
        runId: params.run.id,
        runningProviderThread: params.runningProviderThread,
        segmentAccepted: segment.accepted,
        deliveryDelivered: delivery.delivered,
        sideChatContext: submission.sideChatContext,
        sideChatHandoff: params.sideChatHandoff,
        persistHandoff,
      });
    },
    Effect.mapError((cause) =>
      isAdapterTurnStartError(cause)
        ? cause
        : new ProviderAdapterTurnStartError({
            driver: params.session.driver,
            threadId: params.projection.thread.id,
            providerThreadId: params.providerThread.id,
            runId: params.run.id,
            cause,
          }),
    ),
  );
}

function buildStartRootRunInput(
  params: SubmitProviderTurnParams,
  inlineDeliveryLock: Semaphore.Semaphore,
  state: InlineDeliveryState,
) {
  const {
    projection,
    providerSessionId,
    session,
    runningRun,
    runningRootNode,
    checkpointScope,
    runningProviderThread,
    runningAttempt,
    baseline,
    runControls,
    providerThread,
    manualResume,
    unsentResumeMessage,
    message,
    userText,
    providerMessage,
    run,
    resolvedRuntimePolicy,
  } = params;
  return {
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
    providerTurnOrdinal:
      Math.max(
        0,
        ...projection.providerTurns
          .filter((turn) => turn.providerThreadId === providerThread.id)
          .map((turn) => turn.ordinal),
      ) + 1,
    resume: manualResume && unsentResumeMessage === undefined,
    shouldStartProviderTurn: runControls.shouldStartProviderTurn,
    shouldFinalizeRun: runControls.shouldFinalizeRun,
    hasUnpairedRunInterruptRequest: runControls.hasUnpairedRunInterruptRequest,
    loadRunInterruptReason: runControls.loadRunInterruptReason,
    hasWorkspaceMoved: runControls.hasWorkspaceMoved,
    loadDroppedInlineHandoffs: () =>
      inlineDeliveryLock.withPermits(1)(
        Effect.sync(() => {
          state.promptDroppedOnTerminal = true;
          return state.inlineDeliveredHandoffs;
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
  };
}

export const submitProviderTurn = Effect.fnUntraced(function* (params: SubmitProviderTurnParams) {
  const persistHandoff = makePersistHandoff(params);
  const state: InlineDeliveryState = {
    inlineDeliveredHandoffs: [],
    promptDroppedOnTerminal: false,
  };
  const inlineDeliveryLock = yield* Semaphore.make(1);
  const retryHandoffIds = new Set(params.retryHandoff.handoffs.map((handoff) => handoff.id));
  const startWithHandoffs = makeStartWithHandoffs({
    params,
    persistHandoff,
    inlineDeliveryLock,
    state,
    retryHandoffIds,
  });
  const submitTurn = (turn: ProviderAdapterV2TurnInput) => {
    const requested = requestedProviderTurn(turn);
    if (
      (!params.carriesPendingContext && params.snapshot === undefined) ||
      (requested === "compact" && params.session.driver !== "pi")
    )
      return submitNativeProviderTurn(params.session, turn, requested);
    return startWithHandoffs(
      requested === "resume"
        ? {
            ...turn,
            message: {
              messageId: turn.message.messageId,
              text: "",
              attachments: [],
              createdBy: "user",
              creationSource: "server",
            },
          }
        : turn,
      requested,
    );
  };
  return params.runExecution.startRootRun(
    buildStartRootRunInput(params, inlineDeliveryLock, state),
    submitTurn,
  );
});
