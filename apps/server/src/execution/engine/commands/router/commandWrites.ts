import type { CommandId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionSnapshotId,
  OrchestrationV2LimitRecoveryUpdate,
  OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { OrchestratorV2DispatchResult } from "../../../kernel/commandPlan.ts";
import type { OrchestratorV2Error } from "../../../kernel/commandErrors.ts";
import type { ThreadLinkMutationCommand } from "../thread/threadLinks.ts";
import type { ThreadOrganizationWrite } from "../thread/threadOrganization.ts";
import type { ThreadRetentionCommand } from "../thread/retention/ThreadRetention.ts";
import type { RemoteTaskMutationCommand } from "../delegation/remoteDelegation.ts";
import type {
  AccessRequestRecordCommand,
  makeAccessRequestWriter,
} from "../thread/recordCommands.ts";

// Internal commands still pass binding grants, mode checks, receipts and the kernel lock.
// Dedicated writers below keep their own command families out of this capability.
export class InternalCommandWrites extends Context.Service<
  InternalCommandWrites,
  (
    command: Exclude<
      OrchestrationV2ServerCommand,
      | {
          type:
            | "delegated_task.request"
            | "thread.title.regeneration.complete"
            | "queue.reconcile-steer-clear";
        }
      | ThreadLinkMutationCommand
      | RemoteTaskMutationCommand
      | ThreadOrganizationWrite
      | ThreadRetentionCommand
      | AccessRequestRecordCommand
    >,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>
>()("@exodus/server/execution/engine/commands/router/commandWrites/InternalCommandWrites") {}

export class DelegatedTaskRequests extends Context.Service<
  DelegatedTaskRequests,
  (
    command: Extract<OrchestrationV2ServerCommand, { type: "delegated_task.request" }>,
    snapshotId?: ExecutionSnapshotId,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>
>()("@exodus/server/execution/engine/commands/router/commandWrites/DelegatedTaskRequests") {}

export class RemoteTaskWrites extends Context.Service<
  RemoteTaskWrites,
  (
    command: RemoteTaskMutationCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>
>()("@exodus/server/execution/engine/commands/router/commandWrites/RemoteTaskWrites") {}

export class AccessRequestWrites extends Context.Service<
  AccessRequestWrites,
  ReturnType<typeof makeAccessRequestWriter>
>()("@exodus/server/execution/engine/commands/router/commandWrites/AccessRequestWrites") {}

export class QueueRecoveryWrites extends Context.Service<
  QueueRecoveryWrites,
  {
    /** Record the native clear outcome, with original application message ids in delivery order when known. */
    readonly reconcileSteerClear: (input: {
      readonly threadId: ThreadId;
      readonly interruptCommandId: CommandId;
      readonly outcome: Extract<
        OrchestrationV2ServerCommand,
        { readonly type: "queue.reconcile-steer-clear" }
      >["outcome"];
    }) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
    readonly autoArmLimitRecovery: (input: {
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly limitRecovery: OrchestrationV2LimitRecoveryUpdate;
    }) => Effect.Effect<void, OrchestratorV2Error>;
  }
>()("@exodus/server/execution/engine/commands/router/commandWrites/QueueRecoveryWrites") {}
