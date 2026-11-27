import type {
  OrchestrationV2Command,
  OrchestrationV2ProviderTurn,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { ProviderThreadId } from "@exodus/contracts/protocol/identity";
import { pendingBackgroundTurnItems } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";

export const threadBackgroundInterrupts = Effect.fn("Orchestrator.threadBackgroundInterrupts")(
  function* (input: {
    readonly command: Extract<OrchestrationV2Command, { type: "thread.stop" }>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "providerTurns" | "providerThreads" | "turnItems"
    >;
    readonly targetProviderThreadId: ProviderThreadId | null;
    readonly providerSessions: Pick<ProviderSessionManagerV2["Service"], "get">;
  }) {
    const { command, projection, targetProviderThreadId, providerSessions } = input;
    const runOrdinals = new Map(projection.runs.map((run) => [run.id, run.ordinal]));
    const turns = new Map(projection.providerTurns.map((turn) => [turn.id, turn]));
    const latest = new Map<
      ProviderThreadId,
      { turn: OrchestrationV2ProviderTurn; ordinal: number }
    >();
    for (const item of pendingBackgroundTurnItems(projection)) {
      if (item.providerTurnId == null) continue;
      const turn = turns.get(item.providerTurnId);
      if (turn === undefined || turn.providerThreadId === targetProviderThreadId) continue;
      const ordinal = item.runId === null ? -1 : (runOrdinals.get(item.runId) ?? -1);
      if (ordinal > (latest.get(turn.providerThreadId)?.ordinal ?? -2)) {
        latest.set(turn.providerThreadId, { turn, ordinal });
      }
    }
    const effects: PendingOrchestrationEffectV2[] = [];
    for (const { turn } of latest.values()) {
      const sessionId = projection.providerThreads.find(
        (thread) => thread.id === turn.providerThreadId,
      )?.providerSessionId;
      if (sessionId == null) continue;
      const session = yield* providerSessions
        .get(sessionId)
        .pipe(Effect.orElseSucceed(Option.none));
      if (Option.isNone(session)) continue;
      effects.push({
        id: `effect:${command.commandId}:provider-turn.interrupt:${turn.id}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-turn.interrupt",
          providerSessionId: sessionId,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
        },
      });
    }
    return effects;
  },
);
