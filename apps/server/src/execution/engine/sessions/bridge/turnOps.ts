/**
 * Turn operation builders adapting `AgentRuntimeSession` into the
 * server execution-engine session runtime.
 */
import { isCompactionCommandMessage } from "@exodus/contracts/execution";
import type { OrchestrationV2ProviderTurn } from "@exodus/contracts/execution";
import {
  MessageId,
  PositiveInt,
  type ProviderDriverKind,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import {
  ProviderAdapterInterruptError,
  ProviderAdapterProtocolError,
  ProviderAdapterRuntimeRequestResponseError,
  ProviderAdapterSteerRunError,
  ProviderAdapterTurnStartError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import type {
  ProviderAdapterV2InterruptInput,
  ProviderAdapterV2OpenSessionInput,
  ProviderAdapterV2RuntimeRequestResponseInput,
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2SteerClear,
  ProviderAdapterV2SteerInput,
  ProviderAdapterV2TurnInput,
} from "../../policy/runtime/providerRuntimeTypes.ts";
import {
  type BridgeMutableState,
  type BridgeTurnContext,
  type EmitEvent,
  publishSessionStatus,
} from "./types.ts";

interface BridgeTurnOpsCtx {
  readonly driver: ProviderDriverKind;
  readonly openInput: ProviderAdapterV2OpenSessionInput;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly emit: EmitEvent;
  readonly state: BridgeMutableState;
}

const finishStoppedRuntime = Effect.fn("AgentRuntimeBridge.finishStoppedRuntime")(function* (
  driver: ProviderDriverKind,
  state: BridgeMutableState,
  emit: EmitEvent,
  runtime: NonNullable<BridgeMutableState["currentRuntime"]>,
) {
  if (
    !state.stopRequested ||
    state.currentRuntime !== runtime ||
    runtime.owner.busy ||
    state.sessionEntity.status === "stopped"
  )
    return;
  const ts = yield* DateTime.now;
  yield* publishSessionStatus(driver, state, emit, (current) => ({
    ...current,
    extensionStatuses: [],
    status: "stopped",
    updatedAt: ts,
  }));
  if (state.endEvents) yield* state.endEvents();
});

const makeStartTurnOp = ({ driver, idAllocator, emit, state }: BridgeTurnOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.startTurn")(function* (turnInput: ProviderAdapterV2TurnInput) {
    const turnIdStr = idAllocator.derive.providerTurn({
      driver,
      nativeTurnId: `${turnInput.runId}:${turnInput.providerTurnOrdinal}`,
    });
    const t = yield* DateTime.now;
    const providerTurn: OrchestrationV2ProviderTurn = {
      id: turnIdStr,
      providerThreadId: turnInput.providerThread.id,
      nodeId: turnInput.rootNodeId,
      runAttemptId: turnInput.attemptId,
      nativeTurnRef: { driver, nativeId: turnIdStr, strength: "weak" },
      ...(turnInput.providerThread.nativeThreadRef === null
        ? {}
        : { nativeThreadRef: turnInput.providerThread.nativeThreadRef }),
      ordinal: PositiveInt.make(Math.max(1, turnInput.providerTurnOrdinal)),
      status: "running",
      startedAt: t,
      completedAt: null,
    };
    const turn: BridgeTurnContext = {
      threadId: turnInput.threadId,
      runId: turnInput.runId,
      runOrdinal: turnInput.runOrdinal,
      rootNodeId: turnInput.rootNodeId,
      providerThread: turnInput.providerThread,
      providerTurn,
      toolItems: new Map(),
      contentPositions: new Map(),
      nextItemOrdinal: 1,
    };
    const runtime = state.currentRuntime;
    if (
      !runtime ||
      state.stopRequested ||
      (state.activeThread !== null && state.activeThread.id !== turn.providerThread.id) ||
      !runtime.owner.claim(turn)
    ) {
      return yield* new ProviderAdapterTurnStartError({
        driver,
        threadId: turn.threadId,
        providerThreadId: turn.providerThread.id,
        runId: turn.runId,
        cause: "The runtime cannot accept this turn.",
      });
    }
    state.activeThread = turn.providerThread;
    // Stop discovers the provider turn from this event; never wait for Pi's ACK
    // to publish ownership. The run service owns durable startup failure.
    yield* emit({
      type: "provider_turn.updated",
      driver,
      threadId: turn.threadId,
      providerTurn,
    }).pipe(
      Effect.andThen(() => {
        if (
          turn.abortRequested ||
          state.currentRuntime !== runtime ||
          runtime.owner.current(turnIdStr) !== turn
        ) {
          return Effect.fail("Turn cancelled before dispatch.");
        }
        return runtime.session
          .startTurn({
            turnId: turnIdStr,
            prompt: turnInput.message.text,
            attachments: turnInput.message.attachments,
            modelSelection: turnInput.modelSelection,
            runtimeMode: turnInput.runtimePolicy.runtimeMode,
            interactionMode: turnInput.runtimePolicy.interactionMode,
            ...(turnInput.inlineContextLength !== undefined
              ? { inlineContextLength: turnInput.inlineContextLength }
              : {}),
            ...(turnInput.assembledContext ? { contextAssembly: turnInput.assembledContext } : {}),
          })
          .pipe(
            Effect.flatMap((started) =>
              started.turnId === turnIdStr
                ? Effect.void
                : Effect.fail("The driver acknowledged a different turn."),
            ),
          );
      }),
      Effect.onError(() => {
        runtime.owner.release(turn);
        return finishStoppedRuntime(driver, state, emit, runtime);
      }),
      Effect.mapError(
        (cause) =>
          new ProviderAdapterTurnStartError({
            driver,
            threadId: turnInput.threadId,
            providerThreadId: turnInput.providerThread.id,
            runId: turnInput.runId,
            cause,
          }),
      ),
    );
  });

const makeSteerAndInterruptOps = ({ driver, emit, state }: BridgeTurnOpsCtx) => ({
  steerTurn: Effect.fn("AgentRuntimeBridge.steerTurn")(function* (
    steerInput: ProviderAdapterV2SteerInput,
  ) {
    const runtime = state.currentRuntime;
    const turn = runtime?.owner.current(steerInput.providerTurnId);
    if (
      !runtime ||
      !turn ||
      turn.abortRequested ||
      turn.runId !== steerInput.runId ||
      turn.threadId !== steerInput.threadId ||
      turn.providerThread.id !== steerInput.providerThread.id ||
      !runtime.owner.owns(steerInput.providerThread)
    ) {
      return yield* new ProviderAdapterSteerRunError({
        driver,
        providerThreadId: steerInput.providerThread.id,
        providerTurnId: steerInput.providerTurnId,
        cause: "The requested turn is no longer active.",
      });
    }
    yield* runtime.session
      .steer({
        turnId: steerInput.providerTurnId,
        messageId: steerInput.message.messageId,
        prompt: steerInput.message.text,
        attachments: steerInput.message.attachments,
        mode: "steer",
        ...(steerInput.modelSelection ? { modelSelection: steerInput.modelSelection } : {}),
        ...(steerInput.assembledContext ? { contextAssembly: steerInput.assembledContext } : {}),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterSteerRunError({
              driver,
              providerThreadId: steerInput.providerThread.id,
              providerTurnId: steerInput.providerTurnId,
              cause,
            }),
        ),
      );
  }),
  interruptTurn: Effect.fn("AgentRuntimeBridge.interruptTurn")(
    function* (i: ProviderAdapterV2InterruptInput) {
      const runtime = state.currentRuntime;
      const turn = runtime?.owner.current(i.providerTurnId);
      // The Pi abort operation acts on its current turn, not its supplied ID.
      // A late Stop may still release an idle runtime, but never a different turn.
      if (
        !runtime ||
        !runtime.owner.owns(i.providerThread) ||
        (runtime.owner.busy && turn?.providerThread.id !== i.providerThread.id)
      ) {
        return yield* Effect.fail("The requested turn does not own this runtime.");
      }
      if (turn) turn.abortRequested = true;
      if (i.requestRuntimeRestart) state.stopRequested = true;
      const res = yield* runtime.session.abort({
        turnId: i.providerTurnId,
        reason: i.requestRuntimeRestart ? "shutdown" : "interrupt",
        ...(i.interruptCommandId ? { commandId: i.interruptCommandId } : {}),
      });
      yield* finishStoppedRuntime(driver, state, emit, runtime);
      return res && res.status === "cleared"
        ? ({
            status: "cleared",
            unreadMessageIds: (res.unconsumedMessageIds ?? []).map((id) => MessageId.make(id)),
          } satisfies ProviderAdapterV2SteerClear)
        : ({ status: "unknown" } satisfies ProviderAdapterV2SteerClear);
    },
    (effect, i) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterInterruptError({
              driver,
              providerThreadId: i.providerThread.id,
              providerTurnId: i.providerTurnId,
              cause,
            }),
        ),
      ),
  ),
});

const makeRespondToRuntimeRequestOp = ({ driver, state }: BridgeTurnOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.respondToRuntimeRequest")(function* (
    respInput: ProviderAdapterV2RuntimeRequestResponseInput,
  ) {
    const runtime = state.currentRuntime;
    const entry = runtime?.owner.responseTarget(respInput.requestId);
    if (!runtime || !entry) {
      return yield* new ProviderAdapterRuntimeRequestResponseError({
        driver,
        requestId: respInput.requestId,
        cause: "No matching request is pending in this runtime.",
      });
    }
    const decision =
      respInput.decision === "acceptAlways" || respInput.decision === "acceptForSession"
        ? "accept"
        : respInput.decision;
    yield* runtime.session
      .respondToInteraction({
        requestId: entry.nativeId,
        method: entry.request.method,
        ...(decision ? { decision } : {}),
        ...(respInput.answers ? { answers: respInput.answers } : {}),
        ...(respInput.feedback ? { text: respInput.feedback } : {}),
        confirmed: decision === "accept",
        cancelled: decision === "cancel",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterRuntimeRequestResponseError({
              driver,
              requestId: respInput.requestId,
              cause,
            }),
        ),
      );
  });

const normalizeCompactTurnInput = (c: ProviderAdapterV2TurnInput): ProviderAdapterV2TurnInput => {
  const trimmed = c.message.text.trim();
  if (isCompactionCommandMessage({ role: "user", ...c.message })) return c;
  return {
    ...c,
    message: {
      ...c.message,
      text: trimmed.length > 0 ? `/compact ${trimmed}` : "/compact",
    },
  };
};

const makeCompactThreadOp = (startTurn: ReturnType<typeof makeStartTurnOp>) =>
  Effect.fn("AgentRuntimeBridge.compactThread")(function* (c: ProviderAdapterV2TurnInput) {
    return yield* startTurn(normalizeCompactTurnInput(c));
  });

const makeObserveAndIdleCompactOps = ({ driver, openInput, state }: BridgeTurnOpsCtx) => ({
  ...(openInput.execution !== undefined
    ? {
        observeExecution: Effect.suspend(() =>
          state.currentRuntime!.session.readTranscript({ includeSkills: true }).pipe(
            Effect.map((tr) => ({
              ...(tr.executionLocation ? { executionLocation: tr.executionLocation } : {}),
              model: tr.activeModel ?? openInput.modelSelection.model,
              effort: tr.thinkingLevel ?? "",
              skills: tr.skills ?? [],
            })),
            Effect.mapError(
              (cause) =>
                new ProviderAdapterProtocolError({
                  driver,
                  detail: String(cause),
                  cause,
                }),
            ),
          ),
        ),
      }
    : {}),
  ...(driver === "pi"
    ? {
        compactIdle: (
          candidate: Parameters<NonNullable<ProviderAdapterV2SessionRuntime["compactIdle"]>>[0],
        ) =>
          state
            .currentRuntime!.session.compact({
              idleMaintenance: {
                sessionId: candidate.providerThread.nativeThreadRef?.nativeId ?? "",
                settledRunId: candidate.settledRunId,
                operationId: candidate.operationId,
                startDeadlineMs: candidate.startDeadlineMs,
              },
            })
            .pipe(
              Effect.map(
                (r) =>
                  r.outcome ?? {
                    status: "unknown" as const,
                    reason: "Pi did not confirm a maintenance compaction.",
                  },
              ),
              Effect.orElseSucceed(() => ({
                status: "unknown" as const,
                reason: "Maintenance compaction failed.",
              })),
            ),
      }
    : {}),
});

export function makeBridgeTurnOps(ctx: BridgeTurnOpsCtx) {
  const startTurn = makeStartTurnOp(ctx);
  return {
    startTurn,
    ...makeSteerAndInterruptOps(ctx),
    respondToRuntimeRequest: makeRespondToRuntimeRequestOp(ctx),
    compactThread: makeCompactThreadOp(startTurn),
    ...makeObserveAndIdleCompactOps(ctx),
  };
}
