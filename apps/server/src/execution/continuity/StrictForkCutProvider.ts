import type { ExecutionProviderTurn } from "@exodus/contracts/execution";
import type { ProviderAdapterProtocolError } from "../policy/runtime/providerRuntimeErrors.ts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

export class StrictForkCutProvider extends Context.Service<
  StrictForkCutProvider,
  {
    readonly proveStrictForkCut: (
      target: ExecutionProviderTurn,
      providerThreadTurns: ReadonlyArray<ExecutionProviderTurn>,
    ) => Effect.Effect<
      { readonly boundary: { readonly entryId: string } },
      ProviderAdapterProtocolError,
      FileSystem.FileSystem
    >;
  }
>()("@exodus/server/execution/continuity/StrictForkCutProvider") {}
