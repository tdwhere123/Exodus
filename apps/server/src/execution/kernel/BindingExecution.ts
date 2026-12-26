import type {
  ExecutionSnapshotId,
  ExecutionServerCommand,
  ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type { CommandId, MessageId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

type InterruptRun = Extract<ExecutionServerCommand, { type: "run.interrupt" }>;
type QueueDisposition = Extract<ExecutionServerCommand, { type: "queue.resume" | "queue.clear" }>;
type QueueMutation = Extract<
  ExecutionServerCommand,
  { type: "queued-run.edit" | "queued-run.cancel" | "queued-message.promote-to-steer" }
>;

/** A public binding must name the exact attempt or queue generation it observed. */
export type BindingControlCommand =
  | (InterruptRun & Required<Pick<InterruptRun, "expectedVersion">>)
  | (QueueDisposition & Required<Pick<QueueDisposition, "expectedPauseVersion">>)
  | QueueMutation;

export function isBindingControlCommand(
  command: ExecutionServerCommand,
): command is BindingControlCommand {
  switch (command.type) {
    case "run.interrupt":
      return command.expectedVersion !== undefined;
    case "queue.resume":
    case "queue.clear":
      return command.expectedPauseVersion !== undefined;
    case "queued-run.edit":
    case "queued-run.cancel":
    case "queued-message.promote-to-steer":
      return true;
    default:
      return false;
  }
}

type ControlState = Pick<ExecutionThreadProjection, "thread" | "runs" | "attempts">;
type ExecutionStop = Extract<
  ExecutionServerCommand,
  { type: "queued-run.cancel" | "run.interrupt" | "thread.stop" }
>;
type OpenSegment = Extract<ExecutionServerCommand, { type: "thread.create" }>;
type ForkAtRun = {
  readonly commandId: CommandId;
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly runId: RunId;
  readonly title: string;
};
type Write = Effect.Effect<void, { readonly _tag: "BindingCommandFailed"; readonly cause: string }>;

export class BindingExecution extends Context.Service<
  BindingExecution,
  {
    readonly readControlState: (
      threadId: ThreadId,
    ) => Effect.Effect<ControlState, { readonly _tag: "BindingMissing" | "BindingReadFailed" }>;
    readonly dispatchBindingControl: (command: BindingControlCommand) => Write;
    readonly stopExecution: (command: ExecutionStop) => Write;
    readonly reconcileWorkerCompletion: (childThreadId: ThreadId) => Effect.Effect<void, Error>;
    readonly delegateWorker: (
      command: Extract<
        ExecutionServerCommand,
        { type: "delegated_task.request"; completionWake: "always" | "never" }
      >,
      snapshotId: ExecutionSnapshotId,
    ) => Effect.Effect<void, Error>;
    readonly forkAtRun: (input: ForkAtRun) => Write;
    readonly openSegment: (
      input: Omit<OpenSegment, "type" | "createdBy" | "creationSource">,
    ) => Write;
  }
>()("@exodus/server/execution/kernel/BindingExecution") {}

export function makeBindingExecution(
  readControlState: BindingExecution["Service"]["readControlState"],
  control: (command: BindingControlCommand | ExecutionStop) => Write,
  fork: (command: Extract<ExecutionServerCommand, { type: "thread.fork" }>) => Write,
  open: (command: OpenSegment) => Write,
  delegateWorker: BindingExecution["Service"]["delegateWorker"],
  reconcileWorkerCompletion: BindingExecution["Service"]["reconcileWorkerCompletion"],
) {
  return BindingExecution.of({
    readControlState,
    dispatchBindingControl: control,
    stopExecution: control,
    delegateWorker,
    reconcileWorkerCompletion,
    forkAtRun: Effect.fn("BindingExecution.forkAtRun")(({ runId, ...input }) =>
      fork({
        ...input,
        type: "thread.fork",
        sourcePoint: { type: "run", runId },
        createdBy: "user",
        creationSource: "web",
      }),
    ),
    openSegment: Effect.fn("BindingExecution.openSegment")((input) =>
      open({ ...input, type: "thread.create", createdBy: "user", creationSource: "web" }),
    ),
  });
}

type MessageCommand = Extract<ExecutionServerCommand, { type: "message.dispatch" }>;
type OriginNotice = Pick<MessageCommand, "commandId" | "threadId" | "messageId" | "text"> & {
  readonly notification: NonNullable<MessageCommand["notification"]>;
};

// Only the Work owner can attach admission; no wire field can manufacture it.
export const OriginNoticeAdmission = Context.Reference<
  | {
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
      readonly prepare: Effect.Effect<ExecutionSnapshotId, string>;
    }
  | undefined
>("@exodus/server/execution/kernel/BindingExecution/OriginNoticeAdmission", {
  defaultValue: () => undefined,
});

export class WorkOriginNoticeWrites extends Context.Service<
  WorkOriginNoticeWrites,
  {
    readonly deliver: (
      notice: OriginNotice,
      admit?: Effect.Effect<ExecutionSnapshotId, string>,
    ) => Write;
  }
>()("@exodus/server/execution/kernel/BindingExecution/WorkOriginNoticeWrites") {}

export function makeWorkOriginNoticeWrites(
  commit: (command: MessageCommand, admit?: Effect.Effect<ExecutionSnapshotId, string>) => Write,
) {
  return WorkOriginNoticeWrites.of({
    deliver: Effect.fn("ExecutionKernel.deliverOriginNotice")((notice, admit) =>
      commit(
        {
          type: "message.dispatch",
          commandId: notice.commandId,
          threadId: notice.threadId,
          messageId: notice.messageId,
          text: notice.text,
          notification: notice.notification,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        },
        admit,
      ),
    ),
  });
}
