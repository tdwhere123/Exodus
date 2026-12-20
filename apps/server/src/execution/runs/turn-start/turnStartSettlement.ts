import type { OrchestrationV2ContextTransfer } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import { startFailureMessage } from "./turnStartTypes.ts";
import type { captureTurnStartDependencies } from "./turnStartDependencies.ts";
import type { freezeTurnStartInput } from "./freezeTurnStartInput.ts";

export const makeTurnStartSettlement = ({
  settleRunBeforeStart,
  projection,
  run,
  rootNode,
  attempt,
  providerThread,
}: Pick<Effect.Success<ReturnType<typeof captureTurnStartDependencies>>, "settleRunBeforeStart"> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof freezeTurnStartInput>>>,
    "projection" | "run" | "rootNode" | "attempt" | "providerThread"
  >) => {
  const settleStartFailure = Effect.fn("ProviderTurnStartService.settleStartFailure")(
    function* (failed: {
      readonly signal: string;
      readonly title: string;
      readonly error: Error;
      readonly message?: string;
      readonly forkTransfer?: OrchestrationV2ContextTransfer;
    }) {
      const now = yield* DateTime.now;
      yield* settleRunBeforeStart({
        run,
        rootNode,
        attempt,
        turnItems: projection.turnItems,
        signal: failed.signal,
        status: "failed",
        now,
        providerInstanceId: run.providerInstanceId,
        itemProviderThreadId: providerThread.id,
        item: {
          type: "error",
          title: failed.title,
          failure: makeProviderFailure({
            cause: failed.error,
            message: failed.message ?? startFailureMessage(failed.error),
            class: "provider_error",
          }),
        },
        ...(failed.forkTransfer === undefined
          ? {}
          : {
              failedFork: {
                ...failed.forkTransfer,
                status: "failed" as const,
                resolution: null,
                error: failed.error.message,
                updatedAt: now,
              },
            }),
      });
    },
  );
  return { settleStartFailure };
};
