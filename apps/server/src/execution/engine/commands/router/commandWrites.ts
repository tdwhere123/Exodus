import type { CommandId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionSnapshotId,
  OrchestrationV2LimitRecoveryUpdate,
} from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type {
  OrchestratorV2DispatchResult,
  WriteFor,
  WriteOwner,
} from "../../../kernel/commandPlan.ts";
import type { OrchestratorV2Error } from "../../../kernel/commandErrors.ts";

type Writer<Owner extends WriteOwner> = (
  command: WriteFor<Owner>,
) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;

// Internal commands still pass binding grants, mode checks, receipts and the kernel lock.
// Dedicated writers below keep their own command families out of this capability.
export class InternalCommandWrites extends Context.Service<
  InternalCommandWrites,
  Writer<"internal">
>()("@exodus/server/execution/engine/commands/router/commandWrites/InternalCommandWrites") {}

export class DelegatedTaskRequests extends Context.Service<
  DelegatedTaskRequests,
  (
    command: WriteFor<"delegation">,
    snapshotId?: ExecutionSnapshotId,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>
>()("@exodus/server/execution/engine/commands/router/commandWrites/DelegatedTaskRequests") {}

export class RemoteTaskWrites extends Context.Service<RemoteTaskWrites, Writer<"remote">>()(
  "@exodus/server/execution/engine/commands/router/commandWrites/RemoteTaskWrites",
) {}

export class AccessRequestWrites extends Context.Service<AccessRequestWrites, Writer<"access">>()(
  "@exodus/server/execution/engine/commands/router/commandWrites/AccessRequestWrites",
) {}

export class QueueRecoveryWrites extends Context.Service<
  QueueRecoveryWrites,
  {
    /** Record the native clear outcome, with original application message ids in delivery order when known. */
    readonly reconcileSteerClear: (input: {
      readonly threadId: ThreadId;
      readonly interruptCommandId: CommandId;
      readonly outcome: WriteFor<"steerClear">["outcome"];
    }) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
    readonly autoArmLimitRecovery: (input: {
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly limitRecovery: OrchestrationV2LimitRecoveryUpdate;
    }) => Effect.Effect<void, OrchestratorV2Error>;
  }
>()("@exodus/server/execution/engine/commands/router/commandWrites/QueueRecoveryWrites") {}
