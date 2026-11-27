import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { SqlError } from "effect/sql/SqlError";

import type { ExodusDispatchEffect } from "../../binding/DispatchEffect.ts";
import type { OrchestrationEventStoreError } from "../../../platform/sqlite/Errors.ts";

interface ClaimedDispatchEffect {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly request: ExodusDispatchEffect;
}

export class OutboxEffectHandlers extends Context.Service<
  OutboxEffectHandlers,
  {
    readonly dispatchWorker?:
      | ((effect: ClaimedDispatchEffect, willRetry: boolean) => Effect.Effect<void, Error>)
      | undefined;
    readonly dispatchRoom: (
      effect: ClaimedDispatchEffect,
    ) => Effect.Effect<
      void,
      | SqlError
      | OrchestrationEventStoreError
      | InternalFault
      | { readonly _tag: "configuration_unavailable" }
    >;
  }
>()("@exodus/server/execution/engine/effects/outboxEffectHandlers") {}
