import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import {
  piRecordString as recordString,
  type PiRpcError,
  type PiRpcRecord,
} from "../../protocol/rpc.ts";
import { isPiInteractiveExtensionUiEvent } from "../../protocol/extensionUi.ts";
import {
  compactionNativeItemId,
  emitCompaction,
  emitProviderRetry,
  readPiCompactionOutcome,
  readPiProviderRetry,
  readPiProviderRetryRecovery,
  type PiCompactionState,
} from "../../execution/compaction.ts";
import { emitSteerStatus } from "../../execution/promptLifecycle.ts";
import {
  completeOpenStreamItems,
  extractPiAssistantMessageMetadata,
  projectPiAssistantMessageDelta,
  reportLiveUsage,
  settledPiMessageUsage,
} from "../../execution/streamProjection.ts";
import { emitToolItem } from "../../execution/toolProjection.ts";
import type { PiSessionRpc } from "./sessionRpc.ts";
import type { PiTurnSettlement } from "./turnSettlement.ts";
import type { makePiExecutionContext } from "./executionContext.ts";
import type { PiExtensionUiBridge } from "./extensionUiBridge.ts";
import type { PiTurnResponses } from "./turnResponses.ts";
import {
  PI_PROVIDER,
  PI_UNSOLICITED_ACTIVITY_ERROR,
  type PiWake,
  type PiSessionCore,
  type PiThreadState,
  type ActivePiTurn,
} from "./sessionCore.ts";

type SessionCore = Pick<
  PiSessionCore,
  | "pendingWake"
  | "threadState"
  | "closed"
  | "stopRequested"
  | "connection"
  | "extensionStatusReset"
  | "sessionEntity"
  | "updateProviderSession"
  | "rollbackBarrier"
  | "sessionEventPermit"
  | "unsolicitedActivityDetected"
  | "emit"
  | "projectionCtx"
  | "selectionState"
  | "streamProjectionCtx"
  | "toolProjectionCtx"
  | "releasedPromptTurnId"
  | "pendingPromptResponses"
  | "outOfTurnExtensionErrors"
  | "initialActivationPending"
  | "initialActivationDone"
  | "compactionPrompts"
  | "clearingTurn"
  | "sendPrompt"
  | "idleCompaction"
  | "runtimeRetired"
  | "pendingPromptResponsesDrained"
  | "events"
  | "scope"
  | "input"
  | "protocolError"
  | "continuationRequests"
>;

type Dependencies = {
  readonly request: PiSessionRpc["request"];
  readonly finalizeTurn: PiTurnSettlement["finalizeTurn"];
  readonly scheduleSettleProbe: PiTurnSettlement["scheduleSettleProbe"];
  readonly adoptLiveSessionFile: PiTurnSettlement["adoptLiveSessionFile"];
  readonly finishExodusSteer: ReturnType<typeof makePiExecutionContext>["finishExodusSteer"];
  readonly cancelPendingPrompts: PiExtensionUiBridge["cancelPendingPrompts"];
  readonly updateExtensionStatus: PiExtensionUiBridge["updateExtensionStatus"];
  readonly clearExtensionStatuses: PiExtensionUiBridge["clearExtensionStatuses"];
  readonly handleExtensionUiRequest: PiExtensionUiBridge["handleExtensionUiRequest"];
  readonly emitExtensionError: PiExtensionUiBridge["emitExtensionError"];
  readonly expirePrompt: PiExtensionUiBridge["expirePrompt"];
  readonly handleRpcResponse: PiTurnResponses["handleRpcResponse"];
  readonly handleSettleProbe: PiTurnResponses["handleSettleProbe"];
};

export class PiSessionEventPump {
  private readonly core: SessionCore;
  private readonly dependencies: Dependencies;

  constructor(core: SessionCore, dependencies: Dependencies) {
    this.core = core;
    this.dependencies = dependencies;
  }

  readonly stopPendingWake = Effect.fnUntraced(
    { self: this },
    function* (this: PiSessionEventPump, wake: PiWake) {
      const self = this;
      if (
        self.core.pendingWake !== wake ||
        self.core.threadState !== wake.state ||
        self.core.closed
      )
        return;
      self.core.pendingWake = null;
      self.core.stopRequested = true;
      yield* self.dependencies.cancelPendingPrompts(yield* DateTime.now);
      yield* self.core.connection.terminate;
    },
  );

  private readonly handleAgentStart = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiSessionEventPump,
      event: PiRpcRecord,
      state: PiThreadState | null,
      turn: ActivePiTurn | null,
    ) {
      const self = this;
      if (
        turn === null &&
        state?.providerThread.appThreadId != null &&
        self.core.continuationRequests !== undefined &&
        !self.core.closed &&
        !self.core.stopRequested
      ) {
        const wake: PiWake = { state, events: [event] };
        self.core.pendingWake = wake;
        if (self.core.rollbackBarrier !== null) {
          yield* self.stopPendingWake(wake);
          return;
        }
        yield* self.core.updateProviderSession("running", null);
        yield* self.core.continuationRequests
          .offer({
            threadId: state.providerThread.appThreadId,
            providerThreadId: state.providerThread.id,
            driver: PI_PROVIDER,
            detail: null,
            delivery: "adapter_buffered",
            dispatchIfCurrent: (dispatch) =>
              self.core.sessionEventPermit.withPermits(1)(
                Effect.suspend(() =>
                  self.core.pendingWake === wake &&
                  self.core.threadState === state &&
                  !self.core.closed
                    ? dispatch.pipe(
                        Effect.asSome,
                        Effect.tapError(() => self.stopPendingWake(wake)),
                      )
                    : Effect.succeedNone,
                ),
              ),
            clearIfCurrent: () =>
              self.core.sessionEventPermit.withPermits(1)(self.stopPendingWake(wake)),
          })
          .pipe(Effect.tapError(() => self.stopPendingWake(wake)));
        return;
      }
      if (turn === null) {
        self.core.unsolicitedActivityDetected = true;
        yield* self.core.updateProviderSession("error", PI_UNSOLICITED_ACTIVITY_ERROR);
        yield* self.core.connection.terminate;
        return;
      }
      turn.sawAgentActivity = true;
      turn.nativeAborted = false;
      turn.settleProbeGeneration += 1;
    },
  );

  private readonly handleMessageDelta = Effect.fnUntraced(
    { self: this },
    function* (this: PiSessionEventPump, event: PiRpcRecord, turn: ActivePiTurn | null) {
      const self = this;
      if (turn === null) return;
      turn.sawAgentActivity = true;
      // Pi sends auto_retry_end only after the message ends; streamed output is recovery.
      if (turn.activeProviderRetry !== null) {
        const recoveredAt = yield* DateTime.now;
        yield* emitProviderRetry(
          self.core.projectionCtx,
          turn,
          turn.activeProviderRetry,
          "completed",
          recoveredAt,
        );
        turn.activeProviderRetry = null;
      }
      yield* reportLiveUsage(
        self.core.projectionCtx,
        turn,
        event["usage"],
        self.core.selectionState.contextWindow,
      );
      yield* projectPiAssistantMessageDelta(
        self.core.streamProjectionCtx,
        turn,
        event["assistantMessageEvent"],
      );
    },
  );

  private readonly handleMessageEnd = Effect.fnUntraced(
    { self: this },
    function* (this: PiSessionEventPump, event: PiRpcRecord, turn: ActivePiTurn | null) {
      const self = this;
      if (turn === null) return;
      const message = event["message"];
      if (recordString(message, "role") !== "assistant") return;
      turn.settledMessageUsage.set(turn.messageOrdinal, settledPiMessageUsage(message));
      yield* completeOpenStreamItems(self.core.projectionCtx, turn);
      const outcome = extractPiAssistantMessageMetadata(message);
      if (outcome.reportedModel !== undefined) {
        turn.reportedModel = outcome.reportedModel;
      }
      if (outcome.errorMessage !== undefined && turn.failure === null) {
        turn.failure = makeProviderFailure({
          message: outcome.errorMessage,
          class: "provider_error",
        });
      }
    },
  );

  private readonly handleCompactionStart = Effect.fnUntraced(
    { self: this },
    function* (this: PiSessionEventPump, turn: ActivePiTurn | null) {
      const self = this;
      if (turn === null) return;
      turn.settleProbeGeneration += 1;
      if (turn.activeCompaction !== null) {
        yield* emitCompaction(self.core.projectionCtx, turn, turn.activeCompaction, "cancelled");
      }
      const startedAt = yield* DateTime.now;
      const compaction = {
        nativeItemId: compactionNativeItemId(turn),
        startedAt,
      } satisfies PiCompactionState;
      turn.activeCompaction = compaction;
      yield* emitCompaction(self.core.projectionCtx, turn, compaction, "running");
    },
  );

  private readonly handleCompactionEnd = Effect.fnUntraced(
    { self: this },
    function* (this: PiSessionEventPump, event: PiRpcRecord, turn: ActivePiTurn | null) {
      const self = this;
      if (turn === null) return;
      const observedAt = yield* DateTime.now;
      const compaction = turn.activeCompaction ?? {
        nativeItemId: compactionNativeItemId(turn),
        startedAt: observedAt,
      };
      turn.activeCompaction = null;
      const outcome = readPiCompactionOutcome(event);
      turn.compactionCancelled = outcome.cancelled;
      if (outcome.status === "completed") {
        // Clear overflow failures only when compaction will retry; ordinary compaction must retain exhausted retries.
        if (outcome.willRetry) turn.failure = null;
        turn.latestCompactionAfterTokens = outcome.details.afterTokenCount ?? null;
      }
      yield* emitCompaction(
        self.core.projectionCtx,
        turn,
        compaction,
        outcome.status,
        outcome.details,
      );
      if (
        (turn.settleWhenIdle || !turn.sawAgentActivity) &&
        self.core.releasedPromptTurnId !== turn.providerTurn.id
      ) {
        yield* self.dependencies.scheduleSettleProbe(turn, turn.settleWhenIdle);
      }
    },
  );

  private readonly handleRetryEnd = Effect.fnUntraced(
    { self: this },
    function* (this: PiSessionEventPump, event: PiRpcRecord, turn: ActivePiTurn | null) {
      const self = this;
      if (turn === null) return;
      const emittedAt = yield* DateTime.now;
      if (event["success"] === true) {
        // Successful retries supersede the failure agent_settled would reuse.
        if (turn.activeProviderRetry !== null) {
          const recoveredRetry = readPiProviderRetryRecovery(turn.activeProviderRetry, event);
          yield* emitProviderRetry(
            self.core.projectionCtx,
            turn,
            recoveredRetry,
            "completed",
            emittedAt,
          );
          turn.activeProviderRetry = null;
        }
        turn.failure = null;
        return;
      }
      const providerRetry = readPiProviderRetry(
        turn,
        turn.activeProviderRetry,
        event,
        "failed",
        emittedAt,
      );
      turn.activeProviderRetry = providerRetry;
      turn.failure = providerRetry.failure;
      yield* emitProviderRetry(self.core.projectionCtx, turn, providerRetry, "failed", emittedAt);
    },
  );

  private readonly handleAgentSettled = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiSessionEventPump,
      event: PiRpcRecord,
      state: PiThreadState | null,
      turn: ActivePiTurn | null,
    ) {
      const self = this;
      if (turn?.interrupted === true) {
        if (state === null) return;
        const liveState = yield* self.dependencies
          .request({ type: "get_state" }, 2_000)
          .pipe(Effect.orElseSucceed(() => undefined));
        self.dependencies.adoptLiveSessionFile(state, liveState);
        yield* self.dependencies.finalizeTurn(state);
        return;
      }
      if (turn !== null) {
        turn.nativeAborted = event["aborted"] === true;
        turn.settleWhenIdle = true;
        turn.settleProbeGeneration += 1;
        if (
          turn.adoptedWake &&
          self.core.pendingPromptResponses.some(
            (pending) =>
              pending.providerTurnId === turn.providerTurn.id && pending.kind === "turn_start",
          )
        )
          return;
        yield* self.dependencies.scheduleSettleProbe(turn, true);
      }
    },
  );

  readonly handleSessionEvent = Effect.fnUntraced(
    { self: this },
    function* (this: PiSessionEventPump, event: PiRpcRecord) {
      const self = this;
      if (event["type"] === "exodus.extension_status_reset") {
        const reset = self.core.extensionStatusReset;
        if (reset !== null && event["reset"] === reset) {
          reset.previous = self.core.sessionEntity.extensionStatuses ?? [];
          reset.touched.clear();
          yield* self.dependencies.clearExtensionStatuses();
          yield* Deferred.succeed(reset.ready, undefined);
        }
        return;
      }
      // A native wake may wait for a turn owner; status belongs to the live session immediately.
      if (event["type"] === "extension_ui_request" && event["method"] === "setStatus") {
        yield* self.dependencies.updateExtensionStatus(event);
        return;
      }
      // Model hooks can show dialogs before turn ownership; keep requests session-scoped and buffer output.
      const interactiveUiRequest = isPiInteractiveExtensionUiEvent(event);
      if (
        self.core.threadState?.activeTurn === null &&
        self.core.pendingWake !== null &&
        !interactiveUiRequest &&
        !String(event["type"]).startsWith("exodus.") &&
        event["type"] !== "response"
      ) {
        self.core.pendingWake.events.push(event);
        if (event["type"] === "agent_start")
          yield* self.core.updateProviderSession("running", null);
        if (event["type"] === "agent_settled")
          yield* self.core.updateProviderSession("ready", null);
        return;
      }
      const state = self.core.threadState;
      const turn = state?.activeTurn ?? null;
      switch (event["type"]) {
        case "agent_start":
          return yield* self.handleAgentStart(event, state, turn);
        case "queue_update":
          turn?.steerQueue.observe(event);
          return;
        case "message_start": {
          const role = recordString(event["message"], "role");
          if (turn !== null && role === "assistant") {
            turn.sawAgentActivity = true;
            turn.messageOrdinal += 1;
          }
          const readSteer =
            role === "user" ? turn?.steerQueue.consume(event["message"]) : undefined;
          if (turn !== null && readSteer !== undefined) {
            yield* emitSteerStatus(self.core.emit, turn, readSteer, "completed");
          }
          return;
        }
        case "message_update":
          return yield* self.handleMessageDelta(event, turn);
        case "message_end":
          return yield* self.handleMessageEnd(event, turn);
        case "tool_execution_start":
          if (turn !== null) {
            turn.sawAgentActivity = true;
            turn.hasSubagents ||= event["toolName"] === "subagent";
            yield* emitToolItem(self.core.toolProjectionCtx, turn, event, "start");
          }
          return;
        case "tool_execution_update":
          if (turn !== null)
            yield* emitToolItem(self.core.toolProjectionCtx, turn, event, "update");
          return;
        case "tool_execution_end":
          if (turn !== null) yield* emitToolItem(self.core.toolProjectionCtx, turn, event, "end");
          return;
        case "compaction_start":
          return yield* self.handleCompactionStart(turn);
        case "compaction_end":
          return yield* self.handleCompactionEnd(event, turn);
        case "auto_retry_start": {
          if (turn === null) return;
          const emittedAt = yield* DateTime.now;
          const providerRetry = readPiProviderRetry(
            turn,
            turn.activeProviderRetry,
            event,
            "running",
            emittedAt,
          );
          turn.activeProviderRetry = providerRetry;
          yield* emitProviderRetry(
            self.core.projectionCtx,
            turn,
            providerRetry,
            "running",
            emittedAt,
          );
          return;
        }
        case "auto_retry_end":
          return yield* self.handleRetryEnd(event, turn);
        case "extension_ui_request":
          yield* self.dependencies.handleExtensionUiRequest(event);
          return;
        case "extension_error": {
          yield* self.dependencies.emitExtensionError(event);
          return;
        }
        case "agent_settled":
          return yield* self.handleAgentSettled(event, state, turn);
        case "response":
          return yield* self.dependencies.handleRpcResponse(event, state, turn);
        case "exodus.ui_request_expired":
          return yield* self.dependencies.expirePrompt(event);
        case "exodus.flush_extension_errors": {
          for (const extensionError of self.core.outOfTurnExtensionErrors.splice(0)) {
            yield* self.dependencies.emitExtensionError(extensionError);
          }
          return;
        }
        case "exodus.rollback_barrier": {
          if (self.core.rollbackBarrier !== null && event["barrier"] === self.core.rollbackBarrier)
            yield* Deferred.succeed(self.core.rollbackBarrier, undefined);
          return;
        }
        case "exodus.settle_probe":
          return yield* self.dependencies.handleSettleProbe(event, state, turn);
        default:
          return;
      }
    },
  );

  private readonly retireRuntime = Effect.fnUntraced(
    { self: this },
    function* (this: PiSessionEventPump, cause: Cause.Cause<unknown>) {
      const self = this;
      self.core.runtimeRetired = true;
      const state = self.core.threadState;
      self.core.closed = true;
      if (self.core.pendingPromptResponsesDrained !== null)
        yield* Deferred.fail(
          self.core.pendingPromptResponsesDrained,
          self.core.protocolError("Pi transport closed while awaiting prompt acknowledgment"),
        );
      if (self.core.extensionStatusReset !== null)
        yield* Deferred.fail(
          self.core.extensionStatusReset.ready,
          self.core.protocolError("Pi transport closed during status reset"),
        );
      if (self.core.rollbackBarrier !== null)
        yield* Deferred.fail(
          self.core.rollbackBarrier,
          self.core.protocolError("Pi transport closed during rollback"),
        );
      self.core.pendingWake = null;
      const interrupted = state?.activeTurn?.interrupted === true;
      if (state?.activeTurn != null) {
        state.activeTurn.failure = interrupted
          ? null
          : makeProviderFailure({
              cause,
              message: "Pi process exited unexpectedly.",
              class: "transport_error",
            });
        yield* self.dependencies.finalizeTurn(state, false);
      } else {
        yield* self.dependencies.cancelPendingPrompts(yield* DateTime.now);
      }
      if (self.core.unsolicitedActivityDetected) {
        yield* self.core.updateProviderSession("error", PI_UNSOLICITED_ACTIVITY_ERROR);
        yield* Queue.end(self.core.events);
      } else if (self.core.stopRequested) {
        yield* self.core.updateProviderSession("stopped", null);
        yield* Queue.end(self.core.events);
      } else {
        yield* self.core.updateProviderSession(
          "error",
          interrupted ? "Pi process was stopped." : "Pi process exited unexpectedly.",
        );
        yield* Queue.fail(
          self.core.events,
          new ProviderAdapter.ProviderAdapterEventStreamError({
            driver: PI_PROVIDER,
            providerSessionId: self.core.input.providerSessionId,
            cause,
          }),
        );
      }
    },
    (effect) => this.core.sessionEventPermit.withPermits(1)(effect),
  );

  runEventPump() {
    const self = this;
    return Effect.gen(function* () {
      while (true) {
        const activeConnection = self.core.connection;
        const event = yield* Queue.take(activeConnection.events).pipe(
          Effect.catchTags({
            // Untraced: this runs inside the per-event pump loop.
            PiRpcError: Effect.fnUntraced(function* (error: PiRpcError) {
              // Let activation replace the failed startup before publishing its transport error.
              if (self.core.initialActivationPending)
                yield* Deferred.await(self.core.initialActivationDone);
              if (activeConnection !== self.core.connection) return undefined;
              return yield* error;
            }),
          }),
        );
        if (event === undefined || activeConnection !== self.core.connection) continue;
        yield* self.core.sessionEventPermit.withPermits(1)(
          Effect.gen(function* () {
            // Tracked here rather than in handleSessionEvent, which also
            // replays buffered wake events after they were observed.
            if (event["type"] === "compaction_start") self.core.compactionPrompts.start();
            if (event["type"] === "compaction_end") {
              // Release before the settlement probe. Clear drains its interrupted turn.
              for (const held of self.core.compactionPrompts.end(
                self.core.clearingTurn?.providerTurn.id,
              )) {
                const turn = self.core.threadState?.activeTurn;
                if (
                  turn?.providerTurn.id !== held.providerTurnId ||
                  turn.interrupted ||
                  self.core.stopRequested
                ) {
                  yield* self.dependencies.finishExodusSteer(held.assemblyId);
                  continue;
                }
                yield* self.core.sendPrompt(held);
                self.core.releasedPromptTurnId = held.providerTurnId;
              }
            }
            const clearing = self.core.clearingTurn;
            if (clearing !== null && event["type"] === "response") {
              const reply = clearing.steerQueue.acceptClearReply(
                event,
                () =>
                  self.core.threadState?.activeTurn !== clearing ||
                  self.core.pendingPromptResponses.some(
                    (prompt) => prompt.providerTurnId === clearing.providerTurn.id,
                  ),
              );
              if (reply !== undefined) return yield* Effect.asVoid(reply);
            }
            if (
              self.core.threadState?.activeTurn === null &&
              self.core.idleCompaction.observe(event)
            )
              return;
            yield* self
              .handleSessionEvent(event)
              .pipe(Effect.ensuring(Effect.sync(() => (self.core.releasedPromptTurnId = null))));
          }),
        );
      }
    }).pipe(Effect.catchCause(this.retireRuntime), Effect.forkIn(self.core.scope));
  }
}
