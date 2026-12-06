import type { CommandError, InternalFault } from "@exodus/contracts/protocol/command";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ClaimedRichContinuationEffect,
  RichContinuationScopeLost,
} from "../../../content/rich/richContinuationDispatch.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { SqlError } from "effect/sql/SqlError";

import type { ExodusDispatchEffect } from "../../../protocol/command/DispatchEffect.ts";
import type { OrchestrationEventStoreError } from "../../../platform/sqlite/Errors.ts";

interface ClaimedDispatchEffect {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly request: ExodusDispatchEffect;
}

type RichContinuationDispatch = (
  effect: ClaimedRichContinuationEffect,
) => Effect.Effect<void, CommandError | SqlError | RichContinuationScopeLost>;

export class RichContinuationPort extends Context.Reference<RichContinuationDispatch | undefined>(
  "@exodus/server/execution/engine/effects/RichContinuationPort",
  { defaultValue: () => undefined },
) {}

export class OutboxEffectHandlers extends Context.Reference<{
  readonly dispatchWorker?:
    | ((effect: ClaimedDispatchEffect, willRetry: boolean) => Effect.Effect<void, Error>)
    | undefined;
  readonly dispatchRichContinuation?: RichContinuationDispatch | undefined;
  readonly dispatchRoom: (
    effect: ClaimedDispatchEffect,
  ) => Effect.Effect<
    void,
    | SqlError
    | OrchestrationEventStoreError
    | InternalFault
    | { readonly _tag: "configuration_unavailable" }
  >;
}>("@exodus/server/execution/engine/effects/outboxEffectHandlers", {
  defaultValue: () => ({
    dispatchRoom: () => Effect.fail({ _tag: "configuration_unavailable" } as const),
  }),
}) {}
