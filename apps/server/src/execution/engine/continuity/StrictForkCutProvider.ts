import type { OrchestrationV2ProviderTurn } from "@exodus/contracts/execution";
import type { ProviderAdapterProtocolError } from "../policy/runtime/providerRuntimeErrors.ts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

export class StrictForkCutProvider extends Context.Service<
  StrictForkCutProvider,
  {
    readonly proveStrictForkCut: (
      target: OrchestrationV2ProviderTurn,
      providerThreadTurns: ReadonlyArray<OrchestrationV2ProviderTurn>,
    ) => Effect.Effect<
      { readonly boundary: { readonly entryId: string } },
      ProviderAdapterProtocolError,
      FileSystem.FileSystem
    >;
  }
>()("@exodus/server/execution/engine/continuity/StrictForkCutProvider") {}
