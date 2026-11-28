import { modelSelectionsEqual } from "@exodus/shared/model";
import type { OrchestrationV2ProviderTurn } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { parsePiCompactCommand } from "../../protocol/commands.ts";
import { PiSteerQueue } from "../../execution/steerQueue.ts";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import { compactRpcRecord } from "../../execution/compaction.ts";
import { applySelection } from "../../execution/modelSelection.ts";
import { resolvePromptRecord, steerPromptRecord } from "../../execution/promptLifecycle.ts";
import { providerRef } from "../../execution/streamProjection.ts";
import type { PiSessionRpc } from "./sessionRpc.ts";
import type { PiTurnSettlement } from "./turnSettlement.ts";
import type { makePiExecutionContext } from "./executionContext.ts";
import type { PiSessionEventPump } from "./sessionEventPump.ts";
import {
  PI_PROVIDER,
  isLiveSessionOf,
  type ActivePiTurn,
  type PiSessionCore,
  type PiThreadState,
} from "./sessionCore.ts";

type SessionCore = Pick<
  PiSessionCore,
  | "deps"
  | "emit"
  | "lifecycle"
  | "sendPrompt"
  | "sessionTransitionInProgress"
  | "state"
  | "updateProviderSession"
  | "updateProviderThread"
>;

type Dependencies = {
  readonly request: PiSessionRpc["request"];
  readonly selectionCtx: PiSessionRpc["selectionCtx"];
  readonly finalizeTurn: PiTurnSettlement["finalizeTurn"];
  readonly captureTurnTreeRefs: PiTurnSettlement["captureTurnTreeRefs"];
  readonly adoptLiveSessionFile: PiTurnSettlement["adoptLiveSessionFile"];
  readonly armExodusContext: ReturnType<typeof makePiExecutionContext>["armExodusContext"];
  readonly registerExodusSteer: ReturnType<typeof makePiExecutionContext>["registerExodusSteer"];
  readonly finishExodusContext: ReturnType<typeof makePiExecutionContext>["finishExodusContext"];
  readonly finishExodusSteer: ReturnType<typeof makePiExecutionContext>["finishExodusSteer"];
  readonly handleSessionEvent: PiSessionEventPump["handleSessionEvent"];
  readonly stopPendingWake: PiSessionEventPump["stopPendingWake"];
};

export class PiTurnLifecycle {
  private readonly core: SessionCore;
  private readonly dependencies: Dependencies;

  constructor(core: SessionCore, dependencies: Dependencies) {
    this.core = core;
    this.dependencies = dependencies;
  }

  private readonly prepareTurn = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiTurnLifecycle,
      state: PiThreadState,
      turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
    ) {
      const self = this;
      // Fork adoption uses the orchestrator-allocated row; preserve that identity in later updates.
      const continuation =
        turnInput.message.createdBy === "agent" && turnInput.message.creationSource === "provider";
      if (!continuation)
        yield* applySelection(
          self.dependencies.selectionCtx,
          self.core.state.selectionState,
          turnInput.modelSelection,
        );
      if (turnInput.appThread.title !== self.core.state.appliedSessionName) {
        yield* self.dependencies
          .request({
            type: "set_session_name",
            name: turnInput.appThread.title,
          })
          .pipe(
            Effect.tap(() =>
              Effect.sync(() => (self.core.state.appliedSessionName = turnInput.appThread.title)),
            ),
            Effect.ignore,
          );
      }
      // Resolve attachments before turn installation so failures cannot strand activeTurn.
      const compactCommand = continuation ? null : parsePiCompactCommand(turnInput.message.text);
      const promptRecord =
        !continuation && compactCommand === null
          ? yield* resolvePromptRecord(self.core.deps.host, self.core.deps.fileSystem, turnInput)
          : null;
      const startedAt = yield* DateTime.now;
      const syntheticNativeTurnId = `${state.providerThread.id}:attempt:${turnInput.attemptId}`;
      const providerTurn: OrchestrationV2ProviderTurn = {
        id: self.core.deps.idAllocator.derive.providerTurn({
          driver: PI_PROVIDER,
          nativeTurnId: syntheticNativeTurnId,
        }),
        providerThreadId: turnInput.providerThread.id,
        nodeId: turnInput.rootNodeId,
        runAttemptId: turnInput.attemptId,
        nativeTurnRef: providerRef(syntheticNativeTurnId, "weak"),
        ...(state.providerThread.nativeThreadRef === null
          ? {}
          : { nativeThreadRef: state.providerThread.nativeThreadRef }),
        ordinal: turnInput.providerTurnOrdinal,
        status: "running",
        startedAt,
        completedAt: null,
      };
      const activeTurn: ActivePiTurn = {
        turnInput,
        providerTurn,
        startedAt,
        itemOrdinals: new Map(),
        nextItemOrdinal: turnInput.providerTurnOrdinal * 100 + 1,
        messageOrdinal: 0,
        streamItems: new Map(),
        toolArgs: new Map(),
        toolStartedAt: new Map(),
        commandOutputBytes: new Map(),
        interrupted: false,
        nativeAborted: false,
        sawAgentActivity: false,
        adoptedWake: false,
        promptMayBeCommandOnly:
          compactCommand !== null || (promptRecord?.message.trimStart().startsWith("/") ?? false),
        latestCompactionAfterTokens: null,
        lastLiveUsedTokens: null,
        lastMessageUsage: undefined,
        settledMessageUsage: new Map(),
        hasSubagents: false,
        settleProbeGeneration: 0,
        settleWhenIdle: false,
        compactionCancelled: false,
        manualCompactInFlight: compactCommand !== null,
        activeCompaction: null,
        activeProviderRetry: null,
        failure: null,
        rejectedPromptFailure: null,
        steerQueue: new PiSteerQueue(),
      };
      return { activeTurn, continuation, compactCommand, promptRecord };
    },
  );

  private readonly installTurn = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiTurnLifecycle,
      state: PiThreadState,
      prepared: Effect.Success<ReturnType<typeof this.prepareTurn>>,
    ) {
      const self = this;
      const { activeTurn, continuation, compactCommand, promptRecord } = prepared;
      const { turnInput, providerTurn } = activeTurn;
      if (
        self.core.state.threadState !== state ||
        self.core.sessionTransitionInProgress() ||
        state.activeTurn !== null ||
        self.core.state.closed ||
        self.core.state.stopRequested ||
        self.core.state.rollbackBarrier !== null ||
        !isLiveSessionOf(state, turnInput.providerThread.nativeThreadRef?.nativeId)
      ) {
        return yield* self.core.deps.protocolError(
          "Pi turn ownership changed before it could start",
        );
      }
      if (self.core.state.pendingPromptResponsesDrained !== null)
        return self.core.state.pendingPromptResponsesDrained;
      const wake =
        self.core.state.pendingWake?.state === state ? self.core.state.pendingWake : null;
      if (wake !== null && wake.state.providerThread.appThreadId !== turnInput.threadId) {
        return yield* self.core.deps.protocolError(
          "Pi native wake belongs to a different app thread",
        );
      }
      state.providerThread = {
        ...turnInput.providerThread,
        nativeThreadRef: state.providerThread.nativeThreadRef,
      };
      self.core.lifecycle.installTurn(state, activeTurn);
      if (!continuation) yield* self.dependencies.armExodusContext(turnInput.assembledContext);
      activeTurn.adoptedWake = wake !== null && !continuation;
      if (compactCommand !== null) {
        yield* self.core.state.connection.send(
          compactRpcRecord(compactCommand, turnInput.assembledContext),
        );
        self.core.state.pendingCompactResponses.push({
          providerTurnId: providerTurn.id,
          kind: "turn_start",
        });
      } else if (promptRecord !== null) {
        yield* self.core.sendPrompt({
          providerTurnId: providerTurn.id,
          kind: "turn_start",
          record: promptRecord,
        });
      }
      yield* self.core.emit({
        type: "provider_turn.updated",
        driver: PI_PROVIDER,
        threadId: turnInput.threadId,
        providerTurn,
      });
      yield* self.core.updateProviderThread(state, {
        status: "active",
        firstRunOrdinal: state.providerThread.firstRunOrdinal ?? turnInput.runOrdinal,
        lastRunOrdinal: turnInput.runOrdinal,
      });
      yield* self.core.updateProviderSession("running", null);
      if (wake !== null) {
        for (const event of wake.events) {
          if (!continuation && event["type"] === "agent_settled") {
            activeTurn.nativeAborted = event["aborted"] === true;
            activeTurn.settleWhenIdle = true;
            continue;
          }
          yield* self.dependencies.handleSessionEvent(event);
        }
      } else if (continuation) {
        yield* self.dependencies.finalizeTurn(state);
      }
      if (self.core.state.outOfTurnExtensionErrors.length > 0) {
        yield* Queue.offer(self.core.state.connection.events, {
          type: "exodus.flush_extension_errors",
        });
      }
      return null;
    },
    (effect, state, { activeTurn }) => {
      const { finishExodusContext } = this.dependencies;
      const { lifecycle } = this.core;
      return effect.pipe(
        // Leave correlated setup outside the permit so Pi can await interactive dialogs.
        this.core.deps.sessionEventPermit.withPermits(1),
        Effect.onError(() =>
          Effect.gen(function* () {
            if (state.activeTurn !== activeTurn) return;
            lifecycle.settleTurn(state, activeTurn);
            yield* finishExodusContext();
          }),
        ),
      );
    },
  );

  readonly startTurn: NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]> =
    Effect.fn("PiAdapter.startTurn")(
      { self: this },
      function* (this: PiTurnLifecycle, turnInput) {
        const self = this;
        if (
          self.core.deps.execution !== undefined &&
          (turnInput.runId !== self.core.deps.execution.identity.runId ||
            !modelSelectionsEqual(turnInput.modelSelection, self.core.deps.input.modelSelection))
        )
          return yield* self.core.deps.protocolError(
            "A protected Pi session can only start its frozen Run",
          );
        if (self.core.sessionTransitionInProgress())
          return yield* self.core.deps.protocolError("Cannot start a Pi turn during registration");
        if (self.core.state.rollbackBarrier !== null)
          return yield* self.core.deps.protocolError("Cannot start a Pi turn during rollback");
        const state = self.core.state.threadState;
        if (state === null)
          return yield* self.core.deps.protocolError("Pi session has no registered thread");
        while (true) {
          if (state.activeTurn !== null) {
            return yield* new ProviderAdapter.ProviderAdapterProtocolError({
              driver: PI_PROVIDER,
              detail: `Pi provider thread ${turnInput.providerThread.id} already has an active turn`,
              reason: "previous_turn_active",
            });
          }
          if (self.core.state.closed || self.core.state.stopRequested)
            return yield* self.core.deps.protocolError(
              "Cannot start a Pi turn after session closure",
            );
          if (self.core.state.pendingPromptResponsesDrained === null) break;
          yield* Deferred.await(self.core.state.pendingPromptResponsesDrained);
        }
        if (!isLiveSessionOf(state, turnInput.providerThread.nativeThreadRef?.nativeId))
          return yield* self.core.deps.protocolError(
            "Pi turn requested for a different native session",
          );
        const prepared = yield* self.prepareTurn(state, turnInput);
        while (true) {
          const pendingAck = yield* self.installTurn(state, prepared);
          if (pendingAck === null) break;
          // The native event pump needs the permit to consume the actual ACK.
          yield* Deferred.await(pendingAck);
        }
        // Pi acks `prompt` only after slash-command expansion completes,
        // and extension commands may block on user dialogs indefinitely.
        // Correlated responses therefore return later through the event pump.
      },
      (effect, turnInput) =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterTurnStartError({
                driver: PI_PROVIDER,
                threadId: turnInput.threadId,
                providerThreadId: turnInput.providerThread.id,
                runId: turnInput.runId,
                cause,
              }),
          ),
        ),
    );

  readonly steerTurn: NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["steerTurn"]> =
    Effect.fn("PiAdapter.steerTurn")(
      { self: this },
      function* (this: PiTurnLifecycle, steerInput: ProviderAdapter.ProviderAdapterV2SteerInput) {
        const self = this;
        const turn = self.core.state.threadState?.activeTurn ?? null;
        if (turn === null || turn.providerTurn.id !== steerInput.providerTurnId) {
          return yield* self.core.deps.protocolError(
            `Pi turn ${steerInput.providerTurnId} is not active`,
          );
        }
        const compactCommand = parsePiCompactCommand(steerInput.message.text);
        const assemblyId = steerInput.assembledContext?.assemblyId;
        const assembly = assemblyId === undefined ? {} : { assemblyId };
        const record =
          compactCommand === null
            ? yield* steerPromptRecord(self.core.deps.host, self.core.deps.fileSystem, steerInput)
            : null;
        if (
          self.core.deps.execution !== undefined &&
          steerInput.runId !== self.core.deps.execution.identity.runId
        ) {
          return yield* self.core.deps.protocolError(
            "Pi steering must target the active protected Run",
          );
        }
        // prompt with steer atomically queues or starts; fire-and-forget under the permit avoids dialog deadlocks.
        // /compact uses its RPC, which aborts the agent first.
        yield* self.core.deps.sessionEventPermit.withPermits(1)(
          Effect.gen(function* () {
            if (self.core.state.threadState?.activeTurn !== turn || turn.interrupted) {
              return yield* self.core.deps.protocolError(
                `Pi turn ${steerInput.providerTurnId} is not active`,
              );
            }
            yield* self.dependencies.registerExodusSteer(steerInput.assembledContext);
            if (compactCommand !== null) {
              yield* self.core.state.connection.send({
                ...compactRpcRecord(compactCommand, steerInput.assembledContext),
                ...assembly,
              });
              turn.manualCompactInFlight = true;
              self.core.state.pendingCompactResponses.push({
                providerTurnId: turn.providerTurn.id,
                kind: "steer",
                ...assembly,
              });
            } else if (record !== null) {
              yield* self.core.sendPrompt({
                providerTurnId: turn.providerTurn.id,
                kind: "steer",
                messageId: steerInput.message.messageId,
                ...assembly,
                record,
              });
            }
            turn.settleProbeGeneration += 1;
          }).pipe(Effect.onError(() => self.dependencies.finishExodusSteer(assemblyId))),
        );
      },
      (effect, steerInput) =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterSteerRunError({
                driver: PI_PROVIDER,
                providerThreadId: steerInput.providerThread.id,
                providerTurnId: steerInput.providerTurnId,
                cause,
              }),
          ),
        ),
    );

  readonly interruptTurn: NonNullable<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["interruptTurn"]
  > = Effect.fn("PiAdapter.interruptTurn")(
    { self: this },
    function* (this: PiTurnLifecycle, interruptInput) {
      const self = this;
      const turn = yield* self.core.deps.sessionEventPermit.withPermits(1)(
        Effect.gen(function* () {
          const candidate = self.core.state.threadState?.activeTurn ?? null;
          if (candidate === null && interruptInput.requestRuntimeRestart === true) {
            if (self.core.state.pendingWake !== null)
              yield* self.dependencies.stopPendingWake(self.core.state.pendingWake);
            return null;
          }
          if (candidate?.providerTurn.id !== interruptInput.providerTurnId) {
            return yield* self.core.deps.protocolError(
              `Pi turn ${interruptInput.providerTurnId} is not active`,
            );
          }
          if (self.core.state.clearingTurn !== null) return null;
          self.core.lifecycle.interrupt(candidate);
          return candidate;
        }),
      );
      if (turn === null) return { status: "unknown" } as const;
      const clear = yield* turn.steerQueue
        .clear(
          self.core.state.connection,
          interruptInput.interruptCommandId ?? turn.providerTurn.id,
        )
        .pipe(
          Effect.flatMap((outcome) =>
            self.core.deps.sessionEventPermit.withPermits(1)(
              self.core.state.compactionPrompts.clear(
                turn.providerTurn.id,
                outcome,
                self.dependencies.finishExodusSteer,
              ),
            ),
          ),
          Effect.ensuring(Effect.sync(() => self.core.lifecycle.finishInterrupt(turn))),
        );
      if (
        interruptInput.requestRuntimeRestart === true ||
        turn.settleWhenIdle ||
        turn.activeCompaction !== null ||
        turn.manualCompactInFlight ||
        self.core.state.compactionPrompts.compacting
      ) {
        // Generic abort misses manual compaction; terminate so Stop covers /compact and recovery.
        self.core.lifecycle.requestStop();
        if (interruptInput.requestRuntimeRestart === true && !turn.settleWhenIdle) {
          yield* self.dependencies.request({ type: "abort" }, 2_000).pipe(Effect.ignore);
        }
        // Capture session identity and rollback refs while Pi can still answer; serialize with settlement.
        yield* self.core.deps.sessionEventPermit.withPermits(1)(
          Effect.gen(function* () {
            const state = self.core.state.threadState;
            if (state?.activeTurn === turn) {
              // Probes answered before Stop may carry a session file the extension already left.
              turn.settleProbeGeneration += 1;
              const liveState = yield* self.dependencies
                .request({ type: "get_state" }, 2_000)
                .pipe(Effect.orElseSucceed(() => undefined));
              self.dependencies.adoptLiveSessionFile(state, liveState);
              if (turn.stopTreeRefs === undefined) {
                turn.stopTreeRefs = yield* self.dependencies.captureTurnTreeRefs(2_000);
              }
            }
            yield* self.core.state.connection.terminate;
          }),
        );
        return clear;
      }
      yield* self.dependencies
        .request({ type: "abort" })
        .pipe(Effect.tapError(() => Effect.sync(() => (turn.interrupted = false))));
      return clear;
    },
    (effect, interruptInput) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapter.ProviderAdapterInterruptError({
              driver: PI_PROVIDER,
              providerThreadId: interruptInput.providerThread.id,
              providerTurnId: interruptInput.providerTurnId,
              cause,
            }),
        ),
      ),
  );
}
