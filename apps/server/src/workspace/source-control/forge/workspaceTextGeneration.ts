import type { ServerProvider } from "@exodus/contracts/host";
import type { ProviderTextGeneration } from "@exodus/provider-core/server/textGeneration";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export class WorkspaceTextGeneration extends Context.Service<
  WorkspaceTextGeneration,
  Pick<
    ProviderTextGeneration,
    "generateCommitMessage" | "generatePrContent" | "generateReviewGuide"
  > & {
    readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  }
>()("@exodus/server/workspace/source-control/forge/workspaceTextGeneration") {}
