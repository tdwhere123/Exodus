import type { CommandError, InternalFault } from "@exodus/contracts/protocol/command";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";

import type { BindingDelivery, BindingSender } from "../../binding/DispatchEffect.ts";
import type { OrchestrationEventStoreError } from "../../../platform/sqlite/Errors.ts";
import type {
  OrchestrationEffectV2,
  OrchestrationEffectRequestV2,
} from "../journal/EffectOutbox.ts";

export type ClaimedRichContinuationEffect = Omit<OrchestrationEffectV2, "request"> & {
  readonly request: Extract<
    OrchestrationEffectRequestV2,
    { readonly type: "exodus.rich.continue" | "exodus.main-question.continue" }
  >;
};

export class RichContinuationScopeLost extends Schema.TaggedError<RichContinuationScopeLost>()(
  "RichContinuationScopeLost",
  {},
) {}

type RichContinuationDispatch = (
  effect: ClaimedRichContinuationEffect,
) => Effect.Effect<void, CommandError | SqlError | RichContinuationScopeLost>;

export class RichContinuationPort extends Context.Reference<RichContinuationDispatch | undefined>(
  "@exodus/server/execution/engine/effects/RichContinuationPort",
  { defaultValue: () => undefined },
) {}

export class OutboxEffectHandlers extends Context.Reference<{
  readonly dispatchWorker?:
    | ((
        effect: BindingDelivery,
        willRetry: boolean,
        send: BindingSender<Error>,
      ) => Effect.Effect<void, Error>)
    | undefined;
  readonly dispatchRichContinuation?: RichContinuationDispatch | undefined;
  readonly dispatchRoom: (
    effect: BindingDelivery,
    send: BindingSender,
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
