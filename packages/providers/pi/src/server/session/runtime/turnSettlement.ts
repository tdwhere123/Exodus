import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { notePiFileWriterAttemptSettled } from "../../execution/fileToolPhase.ts";
import * as Queue from "effect/Queue";
import { piRecordString as recordString } from "../../protocol/rpc.ts";
import { capturePiTurnTreeRefs, type PiTurnTreeRefs } from "../../session/sessionTree.ts";
import {
  emitCompaction,
  emitProviderRetry,
  readPiSettledUsage,
} from "../../execution/compaction.ts";
import { emitSteerStatus } from "../../execution/promptLifecycle.ts";
import {
  aggregatePiTurnUsage,
  baseItemFields,
  completeOpenStreamItems,
  itemOrdinal,
  providerRef,
} from "../../execution/streamProjection.ts";
import type { PiSessionRpc } from "./sessionRpc.ts";
import type { PiExtensionUiBridge } from "./extensionUiBridge.ts";
import type { makePiExecutionContext } from "./executionContext.ts";
import {
  PI_REQUEST_TIMEOUT_MS,
  PI_PROVIDER,
  type ActivePiTurn,
  type PiThreadState,
  type PiSessionCore,
} from "./sessionCore.ts";

type SessionCore = Pick<
  PiSessionCore,
  | "deps"
  | "emit"
  | "lifecycle"
  | "projectionCtx"
  | "state"
  | "updateProviderSession"
  | "updateProviderThread"
>;

type Dependencies = {
  readonly request: PiSessionRpc["request"];
  readonly cancelPendingPrompts: PiExtensionUiBridge["cancelPendingPrompts"];
  readonly finishExodusContext: ReturnType<typeof makePiExecutionContext>["finishExodusContext"];
};

export class PiTurnSettlement {
  private readonly core: SessionCore;
  private readonly dependencies: Dependencies;

  constructor(core: SessionCore, dependencies: Dependencies) {
    this.core = core;
    this.dependencies = dependencies;
  }

  private readonly readTokenUsage = (turn: ActivePiTurn, at: DateTime.Utc) =>
    readPiSettledUsage(this.dependencies.request, turn, at, this.core.deps.execution !== undefined);

  readonly captureTurnTreeRefs = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiTurnSettlement,
      timeoutMs = PI_REQUEST_TIMEOUT_MS,
    ): Effect.fn.Return<PiTurnTreeRefs | null> {
      const self = this;
      const captured = yield* capturePiTurnTreeRefs(self.core.state.sessionTreeCursor, (since) =>
        self.dependencies.request(
          { type: "get_entries", ...(since === null ? {} : { since }) },
          timeoutMs,
        ),
      );
      self.core.state.sessionTreeCursor = captured.cursor;
      return captured.refs;
    },
  );

  private readonly emitTerminalTurn = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiTurnSettlement,
      providerThreadId: PiThreadState["providerThread"]["id"],
      turn: ActivePiTurn,
      interrupted: boolean,
      failure: ActivePiTurn["failure"],
      completedAt: DateTime.Utc,
    ) {
      const self = this;
      if (failure !== null) {
        const failureItemId = `terminal-failure:${turn.providerTurn.id}`;
        if (turn.activeProviderRetry !== null) {
          yield* emitProviderRetry(
            self.core.projectionCtx,
            turn,
            { ...turn.activeProviderRetry, failure },
            "failed",
            completedAt,
          );
        } else {
          yield* self.core.emit({
            type: "turn_item.updated",
            driver: PI_PROVIDER,
            turnItem: {
              ...baseItemFields(
                self.core.deps.idAllocator.derive,
                turn,
                failureItemId,
                completedAt,
                completedAt,
              ),
              status: "failed",
              title: null,
              completedAt,
              type: "error",
              failure,
            },
          });
        }
        yield* self.core.emit({
          type: "turn.terminal",
          driver: PI_PROVIDER,
          providerThreadId: providerThreadId,
          providerTurnId: turn.providerTurn.id,
          runOrdinal: turn.turnInput.runOrdinal,
          failureItemOrdinal: itemOrdinal(turn, failureItemId),
          status: "failed",
          failure,
          ...(turn.activeProviderRetry === null
            ? {}
            : {
                retry: turn.activeProviderRetry.retry,
                retryStartedAt: turn.activeProviderRetry.startedAt,
              }),
          threadDisposition: "reusable",
        });
      } else {
        yield* self.core.emit({
          type: "turn.terminal",
          driver: PI_PROVIDER,
          providerThreadId: providerThreadId,
          providerTurnId: turn.providerTurn.id,
          runOrdinal: turn.turnInput.runOrdinal,
          status: interrupted ? "interrupted" : "completed",
          failure: null,
          threadDisposition: "reusable",
        });
      }
    },
  );

  readonly finalizeTurn = Effect.fnUntraced(
    { self: this },
    function* (this: PiTurnSettlement, state: PiThreadState, readUsage = true) {
      const self = this;
      const turn = state.activeTurn;
      if (turn === null) return;
      yield* notePiFileWriterAttemptSettled(turn.turnInput);
      self.core.lifecycle.settleTurn(state, turn);
      yield* self.dependencies.finishExodusContext();
      const interrupted = turn.interrupted || turn.nativeAborted;
      const completedAt = yield* DateTime.now;
      yield* completeOpenStreamItems(self.core.projectionCtx, turn);
      if (turn.activeCompaction !== null) {
        const status = interrupted ? "cancelled" : turn.failure === null ? "completed" : "failed";
        yield* emitCompaction(self.core.projectionCtx, turn, turn.activeCompaction, status);
        turn.activeCompaction = null;
      }
      if (turn.activeProviderRetry !== null) {
        const retryStatus = interrupted
          ? "interrupted"
          : turn.failure === null
            ? "completed"
            : null;
        if (retryStatus !== null) {
          yield* emitProviderRetry(
            self.core.projectionCtx,
            turn,
            turn.activeProviderRetry,
            retryStatus,
            completedAt,
          );
          turn.activeProviderRetry = null;
        }
      }
      yield* self.dependencies.cancelPendingPrompts(completedAt);
      if (!interrupted)
        for (const messageId of turn.steerQueue.remaining())
          yield* emitSteerStatus(self.core.emit, turn, messageId, "completed");
      const treeRefs =
        turn.stopTreeRefs !== undefined ? turn.stopTreeRefs : yield* self.captureTurnTreeRefs();
      const nativeTurnRef = treeRefs?.nativeTurnRef;
      const tokenUsage = readUsage ? yield* self.readTokenUsage(turn, completedAt) : undefined;
      const failure = interrupted ? null : (turn.rejectedPromptFailure ?? turn.failure);
      const turnTokenUsage = aggregatePiTurnUsage(
        turn.settledMessageUsage.values(),
        interrupted || failure !== null,
        turn.hasSubagents,
      );
      yield* self.core.emit({
        type: "provider_turn.updated",
        driver: PI_PROVIDER,
        threadId: turn.turnInput.threadId,
        providerTurn: {
          ...turn.providerTurn,
          ...(nativeTurnRef === undefined ? {} : { nativeTurnRef }),
          ...(state.providerThread.nativeThreadRef === null
            ? {}
            : { nativeThreadRef: state.providerThread.nativeThreadRef }),
          status: interrupted ? "interrupted" : failure !== null ? "failed" : "completed",
          completedAt,
          ...(tokenUsage === undefined ? {} : { tokenUsage }),
          ...(turnTokenUsage === undefined ? {} : { turnTokenUsage }),
          ...(turn.reportedModel === undefined ? {} : { model: turn.reportedModel }),
        },
      });
      yield* self.core.updateProviderThread(
        state,
        {
          status: "idle",
          ...(treeRefs === null
            ? {}
            : {
                nativeConversationHeadRef:
                  treeRefs.leafId === null ? null : providerRef(treeRefs.leafId),
              }),
        },
        treeRefs?.retainedNativeTurnIds,
      );
      yield* self.core.updateProviderSession(
        failure !== null ? "error" : "ready",
        failure?.message ?? null,
      );
      yield* self.emitTerminalTurn(
        state.providerThread.id,
        turn,
        interrupted,
        failure,
        completedAt,
      );
    },
  );

  // Extensions can move Pi to another session file (ctx.newSession); resume that one.
  readonly adoptLiveSessionFile = (state: PiThreadState, stateData: unknown) => {
    const sessionFile = recordString(stateData, "sessionFile");
    const previousFile = state.providerThread.nativeThreadRef?.nativeId;
    if (sessionFile === undefined || sessionFile === previousFile) return;
    if (previousFile != null) state.supersededSessionFiles.add(previousFile);
    state.supersededSessionFiles.delete(sessionFile);
    state.providerThread = {
      ...state.providerThread,
      nativeThreadRef: providerRef(sessionFile),
    };
    this.core.state.lastNativeThreadId = sessionFile;
  };

  readonly scheduleSettleProbe = (
    turn: ActivePiTurn,
    settleAfterAgentActivity = false,
    attempt = 1,
  ) => {
    const providerTurnId = turn.providerTurn.id;
    const settleProbeGeneration = turn.settleProbeGeneration;
    return this.dependencies.request({ type: "get_state" }, 2_000).pipe(
      Effect.matchEffect({
        onSuccess: (data) =>
          Queue.offer(this.core.state.connection.events, {
            type: "exodus.settle_probe",
            providerTurnId,
            settleAfterAgentActivity,
            settleProbeGeneration,
            attempt,
            data,
          }),
        // Failed probes must reach the pump; command-only turns emit no agent events to settle them.
        onFailure: () =>
          Queue.offer(this.core.state.connection.events, {
            type: "exodus.settle_probe",
            providerTurnId,
            settleAfterAgentActivity,
            settleProbeGeneration,
            attempt,
            probeFailed: true,
          }),
      }),
      Effect.ignore,
      Effect.forkIn(this.core.deps.scope),
    );
  };
}
