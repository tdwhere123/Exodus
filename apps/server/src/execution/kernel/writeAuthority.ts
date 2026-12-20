import type { CommandId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
  ExecutionSnapshotId,
  OrchestrationV2LimitRecoveryUpdate,
} from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { OrchestratorDispatchError, type OrchestratorV2Error } from "./commandErrors.ts";

// This table owns both the service input types and runtime admission. Thread writers
// that supply their own plans never enter the shared planner.
const plannedOwners = {
  "run.interrupt": "internal",
  "thread.stop": "internal",
  "queued-run.start": "internal",
  "queue.reconcile-steer-clear": "steerClear",
  "queue.resume": "internal",
  "queue.clear": "internal",
  "queued-run.edit": "internal",
  "queued-run.cancel": "internal",
  "queued-message.promote-to-steer": "internal",
  "runtime-request.respond": "internal",
  "thread.user-input.dismiss": "internal",
  "runtime-request.delivery.fail": "internal",
  "message.dispatch": "internal",
  "delegated_task.request": "delegation",
  "thread.create": "internal",
  "thread.auto-settle": "internal",
  "thread.settle": "internal",
  "thread.unsettle": "internal",
  "thread.snooze": "internal",
  "thread.unsnooze": "internal",
  "thread.auto-settle.set": "internal",
  "thread.runtime-mode.set": "internal",
  "thread.interaction-mode.set": "internal",
  "thread.model-selection.set": "internal",
  "provider.switch": "internal",
  "thread.metadata.update": "internal",
  "provider-session.detach": "internal",
  "thread.project.adopt-folder": "internal",
  "notification.delivery.accept": "internal",
  "prepared-run.release": "internal",
  "prepared-run.progress": "internal",
  "prepared-run.fail": "internal",
  "prepared-run.retry": "internal",
  "subagent.stop": "internal",
  "run.output.submit": "internal",
  "checkpoint.rollback": "internal",
  "checkpoint.rollback.fail": "internal",
  "thread.background-work.settle": "internal",
  "thread.interrupt.unresponsive": "internal",
  "thread.fork": "internal",
  "thread.merge_back": "internal",
  "delegated_task.wake-policy": "internal",
  "delegated_task.completion-delivery.acknowledge": "internal",
  "delegated_task.completion-delivery.dispose": "internal",
  "thread.created.record": "internal",
  "delegated_task.remote.request": "remote",
  "delegated_task.remote.complete": "remote",
  "delegated_task.remote.stop": "remote",
  "secret_request.record": "access",
  "link_request.record": "access",
} as const satisfies Partial<Record<OrchestrationV2ServerCommand["type"], string>>;

const threadOwners = {
  "thread.visit": "organization",
  "thread.pin": "organization",
  "thread.unpin": "organization",
  "thread.pin.reorder": "organization",
  "thread.active.reorder": "organization",
  "thread.tag.set": "organization",
  "thread.mark-unread": "organization",
  "thread.pull-request.link": "links",
  "thread.pull-request.unlink": "links",
  "thread.pull-request-link.sync": "links",
  "thread.issue.link": "links",
  "thread.issue.unlink": "links",
  "thread.pull-request.sync": "links",
  "thread.archive": "retention",
  "thread.unarchive": "retention",
  "thread.delete": "retention",
  "thread.title.regeneration.complete": "title",
} as const satisfies Partial<
  Record<Exclude<OrchestrationV2ServerCommand["type"], keyof typeof plannedOwners>, string>
>;

const writeOwners = { ...plannedOwners, ...threadOwners };
type Owners = typeof writeOwners;
export type WriteOwner = (typeof plannedOwners)[keyof typeof plannedOwners];
export type ThreadWriteOwner = (typeof threadOwners)[keyof typeof threadOwners];
export type WriteFor<Owner extends WriteOwner | ThreadWriteOwner> = Extract<
  OrchestrationV2ServerCommand,
  { type: { [K in keyof Owners]: Owners[K] extends Owner ? K : never }[keyof Owners] }
>;
export type PlannedWriteCommand = WriteFor<WriteOwner>;

function hasWriteOwner(
  command: OrchestrationV2ServerCommand,
): command is WriteFor<WriteOwner | ThreadWriteOwner> {
  return Object.hasOwn(writeOwners, command.type);
}

export function isWriteFor<Owner extends WriteOwner | ThreadWriteOwner>(
  command: OrchestrationV2ServerCommand,
  owner: Owner,
): command is WriteFor<Owner> {
  return hasWriteOwner(command) && writeOwners[command.type] === owner;
}

export function validateWriteCommand<Owner extends WriteOwner | ThreadWriteOwner>(
  command: OrchestrationV2ServerCommand,
  owner: Owner,
): Effect.Effect<WriteFor<Owner>, OrchestratorDispatchError> {
  return isWriteFor(command, owner)
    ? Effect.succeed(command)
    : Effect.fail(
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Command does not belong to this writer.",
        }),
      );
}

export interface OrchestratorV2DispatchResult {
  readonly sequence: number;
  readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
  /** The command id was already accepted; analytics skip it. */
  readonly replayed?: true;
}

type Writer<Owner extends WriteOwner> = (
  command: WriteFor<Owner>,
) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;

// Internal commands still pass binding grants, mode checks, receipts and the kernel lock.
// Dedicated writers below keep their own command families out of this capability.
export class InternalCommandWrites extends Context.Service<
  InternalCommandWrites,
  Writer<"internal">
>()("@exodus/server/execution/kernel/writeAuthority/InternalCommandWrites") {}

export class DelegatedTaskRequests extends Context.Service<
  DelegatedTaskRequests,
  (
    command: WriteFor<"delegation">,
    snapshotId?: ExecutionSnapshotId,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>
>()("@exodus/server/execution/kernel/writeAuthority/DelegatedTaskRequests") {}

export class RemoteTaskWrites extends Context.Service<RemoteTaskWrites, Writer<"remote">>()(
  "@exodus/server/execution/kernel/writeAuthority/RemoteTaskWrites",
) {}

export class AccessRequestWrites extends Context.Service<AccessRequestWrites, Writer<"access">>()(
  "@exodus/server/execution/kernel/writeAuthority/AccessRequestWrites",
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
>()("@exodus/server/execution/kernel/writeAuthority/QueueRecoveryWrites") {}
