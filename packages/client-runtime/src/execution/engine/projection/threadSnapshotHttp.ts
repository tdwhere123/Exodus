import type { OrchestrationV2ThreadDetailSnapshot } from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { PreparedConnection } from "../../../host/connection/model/model.ts";

export type ThreadSnapshotLoadResult =
  | {
      readonly _tag: "present";
      readonly snapshot: OrchestrationV2ThreadDetailSnapshot;
    }
  | { readonly _tag: "missing" }
  | { readonly _tag: "unavailable" };

export class ThreadSnapshotLoader extends Context.Service<
  ThreadSnapshotLoader,
  {
    readonly load: (
      prepared: PreparedConnection,
      threadId: ThreadId,
    ) => Effect.Effect<ThreadSnapshotLoadResult>;
  }
>()("@exodus/client-runtime/execution/engine/projection/threadSnapshotHttp/ThreadSnapshotLoader") {}
