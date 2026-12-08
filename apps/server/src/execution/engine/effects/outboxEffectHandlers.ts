import type { CommandError, InternalFault } from "@exodus/contracts/protocol/command";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";

import type { ExodusDispatchEffect } from "../../../protocol/command/DispatchEffect.ts";
import type { OrchestrationEventStoreError } from "../../../platform/sqlite/Errors.ts";
import type {
  OrchestrationEffectV2,
  OrchestrationEffectRequestV2,
} from "../journal/EffectOutbox.ts";

interface ClaimedDispatchEffect {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly request: ExodusDispatchEffect;
}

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
