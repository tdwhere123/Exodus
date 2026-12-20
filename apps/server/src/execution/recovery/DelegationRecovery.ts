import type { NodeId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { OrchestratorProjectionError } from "../kernel/commandErrors.ts";

export class DelegationRecovery extends Context.Service<
  DelegationRecovery,
  {
    readonly recoverDelegatedTasks: Effect.Effect<void>;
    readonly recoverDelegatedTask: (
      threadId: ThreadId,
      options?: { readonly sourceRunId?: RunId; readonly completedRunId?: RunId },
    ) => Effect.Effect<void, OrchestratorProjectionError>;
    readonly delegatedTaskResultPending: (
      childThreadId: ThreadId,
      taskId?: NodeId,
    ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  }
>()("@exodus/server/execution/recovery/DelegationRecovery") {}
