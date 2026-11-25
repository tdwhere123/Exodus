import {
  OrchestrationV2GetNativeChildWorkError,
  type OrchestrationV2GetNativeChildWorkInput,
  type OrchestrationV2GetNativeChildWorkResult,
} from "@exodus/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** Reads what a provider-native subagent's children did, on demand. Pi has no native child sessions. */
export class NativeChildWorkQuery extends Context.Service<
  NativeChildWorkQuery,
  {
    readonly getNativeChildWork: (
      input: OrchestrationV2GetNativeChildWorkInput,
    ) => Effect.Effect<
      OrchestrationV2GetNativeChildWorkResult,
      OrchestrationV2GetNativeChildWorkError
    >;
  }
>()("@exodus/server/orchestration-v2/execution/NativeChildWorkQuery") {}

const NO_CHILDREN: OrchestrationV2GetNativeChildWorkResult = { children: [] };

export const layer = Layer.succeed(
  NativeChildWorkQuery,
  NativeChildWorkQuery.of({
    getNativeChildWork: Effect.fn("NativeChildWorkQuery.getNativeChildWork")(
      (_input: OrchestrationV2GetNativeChildWorkInput) => Effect.succeed(NO_CHILDREN),
    ),
  }),
);
