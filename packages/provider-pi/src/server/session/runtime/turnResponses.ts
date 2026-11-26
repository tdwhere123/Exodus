import * as Effect from "effect/Effect";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
  type PiRpcRecord,
} from "../../protocol/rpc.ts";
import { PI_COMPACTING_PROMPT_REJECTION } from "../../execution/compaction.ts";
import { emitSteerStatus } from "../../execution/promptLifecycle.ts";
import type { PiTurnSettlement } from "./turnSettlement.ts";
import type { makePiExecutionContext } from "./executionContext.ts";
import {
  SETTLE_PROBE_MAX_ATTEMPTS,
  SETTLE_PROBE_RETRY_DELAY,
  type ActivePiTurn,
  type PiThreadState,
  type PiSessionCore,
} from "./sessionCore.ts";

type SessionCore = Pick<
  PiSessionCore,
  | "pendingCompactResponses"
  | "takePromptResponse"
  | "compactionPrompts"
  | "pendingPromptResponses"
  | "emit"
  | "scope"
  | "stopRequested"
  | "connection"
>;

type Dependencies = {
  readonly finalizeTurn: PiTurnSettlement["finalizeTurn"];
  readonly scheduleSettleProbe: PiTurnSettlement["scheduleSettleProbe"];
  readonly adoptLiveSessionFile: PiTurnSettlement["adoptLiveSessionFile"];
  readonly finishExodusSteer: ReturnType<typeof makePiExecutionContext>["finishExodusSteer"];
};

export class PiTurnResponses {
  private readonly core: SessionCore;
  private readonly dependencies: Dependencies;

  constructor(core: SessionCore, dependencies: Dependencies) {
    this.core = core;
    this.dependencies = dependencies;
  }

  private readonly handleCompactResponse = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiTurnResponses,
      event: PiRpcRecord,
      state: PiThreadState | null,
      turn: ActivePiTurn | null,
    ) {
      const self = this;
      const pendingCompact = self.core.pendingCompactResponses.shift();
      yield* self.dependencies.finishExodusSteer(pendingCompact?.assemblyId);
      const compactTurn = pendingCompact?.providerTurnId === turn?.providerTurn.id ? turn : null;
      if (compactTurn !== null) compactTurn.manualCompactInFlight = false;
      if (event["success"] === true) {
        if (
          compactTurn !== null &&
          (compactTurn.settleWhenIdle ||
            (compactTurn.promptMayBeCommandOnly && !compactTurn.sawAgentActivity))
        ) {
          yield* self.dependencies.scheduleSettleProbe(compactTurn, compactTurn.settleWhenIdle);
        }
        return;
      }
      if (event["success"] !== false) return;
      if (compactTurn === null) return;
      if (compactTurn.activeCompaction !== null) return;
      if (pendingCompact?.kind === "steer") {
        yield* Effect.logWarning("Pi rejected a compact steer.", {
          errorLength: recordString(event, "error")?.length,
        });
        if (
          compactTurn.settleWhenIdle ||
          (compactTurn.promptMayBeCommandOnly && !compactTurn.sawAgentActivity)
        ) {
          yield* self.dependencies.scheduleSettleProbe(compactTurn, compactTurn.settleWhenIdle);
        }
        return;
      }
      if (!compactTurn.compactionCancelled) {
        compactTurn.failure = makeProviderFailure({
          message: recordString(event, "error") ?? "Pi compact failed.",
          class: "provider_error",
        });
        if (state !== null) yield* self.dependencies.finalizeTurn(state);
        return;
      }
      if (!compactTurn.sawAgentActivity) {
        yield* self.dependencies.scheduleSettleProbe(compactTurn);
      }
      return;
    },
  );

  readonly handleRpcResponse = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiTurnResponses,
      event: PiRpcRecord,
      state: PiThreadState | null,
      turn: ActivePiTurn | null,
    ) {
      const self = this;
      const command = recordString(event, "command");
      if (command === "compact") return yield* self.handleCompactResponse(event, state, turn);
      const pendingPrompt =
        command === "prompt"
          ? yield* self.core.takePromptResponse(recordString(event, "id"))
          : undefined;
      const responseTurn = pendingPrompt?.providerTurnId === turn?.providerTurn.id ? turn : null;
      if (
        event["success"] === false &&
        self.core.compactionPrompts.compacting &&
        recordString(event, "error")?.startsWith(PI_COMPACTING_PROMPT_REJECTION) === true &&
        pendingPrompt !== undefined &&
        responseTurn !== null
      ) {
        self.core.compactionPrompts.holdRejected(pendingPrompt);
        return;
      }
      if (
        event["success"] === true &&
        pendingPrompt?.kind === "turn_start" &&
        responseTurn !== null &&
        recordString(event["data"], "disposition") === "handled"
      ) {
        responseTurn.promptMayBeCommandOnly = true;
      }
      const consumedInputIsIdleCandidate =
        responseTurn !== null &&
        (responseTurn.settleWhenIdle ||
          (responseTurn.promptMayBeCommandOnly && !responseTurn.sawAgentActivity)) &&
        !self.core.pendingPromptResponses.some(
          (pending) => pending.providerTurnId === responseTurn.providerTurn.id,
        );
      if (
        pendingPrompt?.messageId !== undefined &&
        responseTurn !== null &&
        responseTurn.steerQueue.acknowledge(pendingPrompt.messageId, pendingPrompt.record, event)
      ) {
        yield* emitSteerStatus(self.core.emit, responseTurn, pendingPrompt.messageId, "pending");
      }
      if (event["success"] === true) {
        // Consumed input may emit no agent_settled; probe idle behind preceding native events.
        if (
          responseTurn !== null &&
          (consumedInputIsIdleCandidate ||
            (pendingPrompt?.kind === "turn_start" &&
              responseTurn.adoptedWake &&
              (responseTurn.settleWhenIdle || responseTurn.promptMayBeCommandOnly)))
        ) {
          yield* self.dependencies.scheduleSettleProbe(
            responseTurn,
            responseTurn.adoptedWake || responseTurn.settleWhenIdle,
          );
        }
        return;
      }
      if (event["success"] !== false) return;
      if (command === "steer" || pendingPrompt?.kind === "steer") {
        yield* self.dependencies.finishExodusSteer(pendingPrompt?.assemblyId);
        // A rejected steer refuses only that message; its target turn keeps running.
        yield* Effect.logWarning("Pi rejected a steer message.", {
          errorLength: recordString(event, "error")?.length,
        });
        if (consumedInputIsIdleCandidate && responseTurn !== null)
          yield* self.dependencies.scheduleSettleProbe(responseTurn, responseTurn.settleWhenIdle);
        return;
      }
      const failedTurn =
        command === "prompt" && pendingPrompt?.kind === "turn_start"
          ? responseTurn
          : command === "parse"
            ? turn
            : null;
      if (failedTurn !== null) {
        const failure = makeProviderFailure({
          message: recordString(event, "error") ?? "Pi rejected the prompt.",
          class: "provider_error",
        });
        if (failedTurn.adoptedWake && command === "prompt") {
          failedTurn.rejectedPromptFailure = failure;
          failedTurn.settleWhenIdle = true;
          yield* self.dependencies.scheduleSettleProbe(failedTurn, true);
        } else {
          failedTurn.failure = failure;
          if (state !== null) yield* self.dependencies.finalizeTurn(state);
        }
      }
      return;
    },
  );

  readonly handleSettleProbe = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiTurnResponses,
      event: PiRpcRecord,
      state: PiThreadState | null,
      turn: ActivePiTurn | null,
    ) {
      const self = this;
      const data = event["data"];
      const probeFailed = event["probeFailed"] === true;
      const settleAfterAgentActivity = event["settleAfterAgentActivity"] === true;
      const attempt = Math.max(1, Math.trunc(recordNumber(event, "attempt") ?? 1));
      if (
        turn === null ||
        turn.providerTurn.id !== event["providerTurnId"] ||
        turn.settleProbeGeneration !== event["settleProbeGeneration"] ||
        (!settleAfterAgentActivity && turn.sawAgentActivity) ||
        turn.activeCompaction !== null
      ) {
        return;
      }
      if (
        turn.manualCompactInFlight ||
        self.core.pendingCompactResponses.some(
          (pending) => pending.providerTurnId === turn.providerTurn.id,
        ) ||
        self.core.pendingPromptResponses.some(
          (pending) => pending.providerTurnId === turn.providerTurn.id,
        )
      ) {
        turn.settleWhenIdle = true;
        return;
      }
      if (probeFailed) {
        if (!settleAfterAgentActivity) {
          if (state !== null) yield* self.dependencies.finalizeTurn(state);
          return;
        }
        if (attempt < SETTLE_PROBE_MAX_ATTEMPTS) {
          yield* Effect.sleep(SETTLE_PROBE_RETRY_DELAY).pipe(
            Effect.andThen(self.dependencies.scheduleSettleProbe(turn, true, attempt + 1)),
            Effect.forkIn(self.core.scope),
          );
          return;
        }
        self.core.stopRequested = true;
        yield* self.core.connection.terminate;
        return;
      }
      if (
        recordField(data, "isStreaming") !== true &&
        recordField(data, "isCompacting") !== true &&
        (recordNumber(data, "pendingMessageCount") ?? 0) === 0
      ) {
        turn.settleWhenIdle = false;
        if (state === null) return;
        self.dependencies.adoptLiveSessionFile(state, data);
        yield* self.dependencies.finalizeTurn(state);
      }
      return;
    },
  );
}
