import { PositiveInt, ProviderTurnId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import type { ProviderAdapterV2Event } from "../../../src/execution/engine/policy/runtime/providerRuntimeEvents.ts";
import type { ProviderAdapterV2TurnInput } from "../../../src/execution/engine/policy/runtime/providerRuntimeTypes.ts";

export function nativeTurn(input: ProviderAdapterV2TurnInput, startedAt: DateTime.Utc) {
  const { providerThread, threadId, runId, rootNodeId, attemptId } = input;
  const { driver, nativeThreadRef } = providerThread;
  const providerTurnId = ProviderTurnId.make(`provider-turn:${attemptId}`);
  const owner = {
    driver,
    providerThreadId: providerThread.id,
    providerTurnId,
    turnId: providerTurnId,
  };
  const admitted = {
    ...owner,
    type: "turn.admitted",
    threadId,
    runId,
    rootNodeId,
    attemptId,
    providerTurnOrdinal: PositiveInt.make(input.providerTurnOrdinal),
    startedAt,
    timestamp: startedAt,
    ...(nativeThreadRef === null ? {} : { nativeThreadRef }),
  } satisfies ProviderAdapterV2Event;
  return {
    ...input,
    admitted,
    settle: (outcome: "completed" | "interrupted" | "cancelled", timestamp: DateTime.Utc) =>
      ({
        ...owner,
        type: "turn.settled",
        origin: "native",
        timestamp,
        providerThread,
        rootNodeId,
        attemptId,
        providerTurnOrdinal: admitted.providerTurnOrdinal,
        startedAt,
        nativeEntryId: `native:${attemptId}`,
        runOrdinal: PositiveInt.make(input.runOrdinal),
        failureItemOrdinal: PositiveInt.make(1),
        outcome,
        failure: null,
        threadDisposition: "reusable",
      }) satisfies ProviderAdapterV2Event,
  };
}

export type NativeTurn = ReturnType<typeof nativeTurn>;
